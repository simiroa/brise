#!/usr/bin/env node
/**
 * 동사 카탈로그(specs/brain/verb-catalog.yaml) ↔ 어휘(lexicon/*.yaml) ↔ 레지스트리(registry.rs) ↔ 프런트(verbCatalog.ts) ↔ i18n(roles.json) 표류 검사.
 * PLAN-2026-11-13 §6 W2 게이트.
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOCALES = ["ko", "en", "fr"];
const EXPECTED_IDS = [
  "summarize",
  "rewrite",
  "tidy",
  "move",
  "meta",
  "wiki_add",
  "wiki_update",
  "wiki_rewrite",
  "lint",
  "report",
];
const ENGINE_STATUSES = new Set(["shipped", "planned_w5"]);
const DEST_RULES = new Set(["required", "in_place", "candidates", "wiki_fixed", "none"]);
const USES_AI = new Set(["yes", "no", "conditional"]);
const MODIFIES_SOURCE = new Set(["no", "yes", "location_only", "tags_only", "topic_note"]);
const INPUT_SOURCES = new Set(["folder", "folder_or_prev"]);

const errors = [];
const fail = (msg) => errors.push(msg);

function readJsonOrYaml(relPath) {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) {
    fail(`파일 없음: ${relPath}`);
    return null;
  }
  try {
    return parseYaml(fs.readFileSync(full, "utf8"));
  } catch (err) {
    fail(`YAML/JSON 파싱 실패 (${relPath}): ${err.message}`);
    return null;
  }
}

function sameArray(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

function parseRegistryKinds(relPath) {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) {
    fail(`파일 없음: ${relPath}`);
    return new Map();
  }
  const src = fs.readFileSync(full, "utf8");
  const start = src.indexOf("pub const KINDS");
  if (start === -1) {
    fail(`${relPath}: pub const KINDS 를 찾지 못함`);
    return new Map();
  }
  const block = src.slice(start);
  const kinds = new Map();
  const chunks = block.split("KindSpec {").slice(1);
  for (const chunk of chunks) {
    const kindMatch = chunk.match(/\bid:\s*"([^"]+)"/);
    if (!kindMatch) continue;
    const parseStrSlice = (field) => {
      const m = chunk.match(new RegExp(`\\b${field}:\\s*&\\[([^\\]]*)\\]`, "s"));
      if (!m) return null;
      return [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]);
    };
    const scopeFields = parseStrSlice("scope_fields");
    const configFields = parseStrSlice("config_fields");
    if (scopeFields === null || configFields === null) {
      fail(`${relPath}: kind "${kindMatch[1]}" 의 scope_fields/config_fields 파싱 실패`);
      continue;
    }
    kinds.set(kindMatch[1], { scopeFields, configFields });
  }
  return kinds;
}

function parseTsVerbCatalog(relPath) {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) {
    fail(`파일 없음: ${relPath}`);
    return null;
  }
  const src = fs.readFileSync(full, "utf8");
  const match = src.match(/export const VERB_CATALOG\s*:\s*readonly VerbCatalogEntry\[\]\s*=\s*(\[[\s\S]*?\n\]);/);
  if (!match) {
    fail(`${relPath}: export const VERB_CATALOG 배열 리터럴을 찾지 못함`);
    return null;
  }
  try {
    return vm.runInNewContext(`(${match[1]})`, Object.create(null));
  } catch (err) {
    fail(`${relPath}: VERB_CATALOG 평가 실패: ${err.message}`);
    return null;
  }
}

function checkCatalog() {
  const catalog = readJsonOrYaml("specs/brain/verb-catalog.yaml");
  if (!catalog || typeof catalog !== "object") return;

  if (catalog.version !== 1) {
    fail(`specs/brain/verb-catalog.yaml: version 은 1 이어야 함 (실제: ${catalog.version})`);
  }
  if (!Array.isArray(catalog.verbs)) {
    fail("specs/brain/verb-catalog.yaml: verbs 배열이 없음");
    return;
  }

  // ① 구조·필수 필드·10개 동사 완비
  const actualIds = catalog.verbs.map((v) => v?.id);
  if (!sameArray(actualIds, EXPECTED_IDS)) {
    fail(`verb-catalog.yaml 동사 ID 목록 불일치: expected=[${EXPECTED_IDS.join(", ")}] actual=[${actualIds.join(", ")}]`);
  }

  const byId = new Map();
  for (const v of catalog.verbs) {
    if (!v || typeof v !== "object" || typeof v.id !== "string") {
      fail("verb-catalog.yaml: id 가 없는 항목 존재");
      continue;
    }
    if (byId.has(v.id)) fail(`verb-catalog.yaml: 중복 id "${v.id}"`);
    byId.set(v.id, v);

    if (typeof v.engine_kind !== "string" || !v.engine_kind) fail(`${v.id}: engine_kind 누락`);
    if (v.wiki_mode !== null && !["add", "update", "rewrite"].includes(v.wiki_mode)) {
      fail(`${v.id}: 잘못된 wiki_mode "${v.wiki_mode}"`);
    }
    if (!ENGINE_STATUSES.has(v.engine_status)) fail(`${v.id}: 잘못된 engine_status "${v.engine_status}"`);
    if (!MODIFIES_SOURCE.has(v.modifies_source)) fail(`${v.id}: 잘못된 modifies_source "${v.modifies_source}"`);
    if (typeof v.creates !== "string" || !v.creates) fail(`${v.id}: creates 누락`);
    if (!DEST_RULES.has(v.dest_rule)) fail(`${v.id}: 잘못된 dest_rule "${v.dest_rule}"`);
    if (!USES_AI.has(v.uses_ai)) fail(`${v.id}: 잘못된 uses_ai "${v.uses_ai}"`);

    for (const locField of ["canonical", "one_line_meaning", "undo_summary"]) {
      const obj = v[locField];
      if (!obj || typeof obj !== "object") {
        fail(`${v.id}: ${locField} 객체 누락`);
        continue;
      }
      for (const loc of LOCALES) {
        if (typeof obj[loc] !== "string" || !obj[loc].trim()) {
          fail(`${v.id}: ${locField}.${loc} 비어 있음`);
        }
      }
    }

    const sf = v.storage_fields;
    if (!sf || typeof sf !== "object") {
      fail(`${v.id}: storage_fields 누락`);
    } else {
      for (const arrField of ["scope_fields", "config_fields", "result_fields", "planned_scope_fields", "planned_config_fields"]) {
        if (!Array.isArray(sf[arrField])) fail(`${v.id}: storage_fields.${arrField} 는 배열이어야 함`);
      }
      if (!INPUT_SOURCES.has(sf.input_source)) {
        fail(`${v.id}: 잘못된 storage_fields.input_source "${sf.input_source}"`);
      }
    }

    for (const keyField of ["preview_label_key", "check_label_key", "history_label_key"]) {
      if (typeof v[keyField] !== "string" || !v[keyField].includes(".")) {
        fail(`${v.id}: ${keyField} 가 "<ns>.<key>" 형식이 아님 (${v[keyField]})`);
      }
    }
  }

  // ② lexicon/{ko,en,fr}.yaml 의 verbs 와 1:1 키·kind·wiki_mode·canonical 일치
  for (const loc of LOCALES) {
    const lex = readJsonOrYaml(`specs/brain/lexicon/${loc}.yaml`);
    if (!lex || typeof lex !== "object" || !lex.verbs || typeof lex.verbs !== "object") {
      fail(`specs/brain/lexicon/${loc}.yaml: verbs 객체 누락`);
      continue;
    }
    const lexKeys = Object.keys(lex.verbs).sort();
    const expectedSorted = [...EXPECTED_IDS].sort();
    if (!sameArray(lexKeys, expectedSorted)) {
      fail(`lexicon/${loc}.yaml verbs 키 불일치: expected=[${expectedSorted.join(", ")}] actual=[${lexKeys.join(", ")}]`);
    }
    for (const id of EXPECTED_IDS) {
      const cv = byId.get(id);
      const lv = lex.verbs[id];
      if (!cv || !lv) continue;
      if (lv.kind !== cv.engine_kind) {
        fail(`lexicon/${loc}.yaml verbs.${id}.kind ("${lv.kind}") !== catalog.engine_kind ("${cv.engine_kind}")`);
      }
      const lexMode = lv.wiki_mode ?? null;
      if (lexMode !== (cv.wiki_mode ?? null)) {
        fail(`lexicon/${loc}.yaml verbs.${id}.wiki_mode (${lexMode}) !== catalog.wiki_mode (${cv.wiki_mode})`);
      }
      if (lv.canonical !== cv.canonical?.[loc]) {
        fail(`lexicon/${loc}.yaml verbs.${id}.canonical ("${lv.canonical}") !== catalog.canonical.${loc} ("${cv.canonical?.[loc]}")`);
      }
    }
  }

  // ③ src-tauri/src/automation/registry.rs 의 shipped kind 및 scope_fields/config_fields 일치
  const registryKinds = parseRegistryKinds("src-tauri/src/automation/registry.rs");
  for (const v of catalog.verbs) {
    if (!v || typeof v.id !== "string") continue;
    if (v.engine_status === "shipped" && !registryKinds.has(v.engine_kind)) {
      fail(`registry.rs: shipped 동사 "${v.id}" 의 engine_kind "${v.engine_kind}" 가 KINDS 에 없음`);
      continue;
    }
    const reg = registryKinds.get(v.engine_kind);
    if (reg && v.storage_fields) {
      if (!sameArray(v.storage_fields.scope_fields, reg.scopeFields)) {
        fail(`${v.id}: storage_fields.scope_fields [${v.storage_fields.scope_fields.join(", ")}] !== registry(${v.engine_kind}).scope_fields [${reg.scopeFields.join(", ")}]`);
      }
      if (!sameArray(v.storage_fields.config_fields, reg.configFields)) {
        fail(`${v.id}: storage_fields.config_fields [${v.storage_fields.config_fields.join(", ")}] !== registry(${v.engine_kind}).config_fields [${reg.configFields.join(", ")}]`);
      }
    }
  }

  // ④ src/components/brain/verbCatalog.ts 와 ID·engine_kind·dest_rule 등 일치
  const tsEntries = parseTsVerbCatalog("src/components/brain/verbCatalog.ts");
  if (Array.isArray(tsEntries)) {
    const tsIds = tsEntries.map((e) => e?.id);
    if (!sameArray(tsIds, EXPECTED_IDS)) {
      fail(`verbCatalog.ts VERB_CATALOG ID 불일치: expected=[${EXPECTED_IDS.join(", ")}] actual=[${tsIds.join(", ")}]`);
    }
    const tsById = new Map(tsEntries.map((e) => [e?.id, e]));
    for (const cv of catalog.verbs) {
      const te = tsById.get(cv.id);
      if (!te) continue;
      const checks = [
        ["engineKind", cv.engine_kind],
        ["wikiMode", cv.wiki_mode ?? null],
        ["engineStatus", cv.engine_status],
        ["modifiesSource", cv.modifies_source],
        ["creates", cv.creates],
        ["destRule", cv.dest_rule],
        ["usesAi", cv.uses_ai],
        ["previewLabelKey", cv.preview_label_key],
        ["checkLabelKey", cv.check_label_key],
        ["historyLabelKey", cv.history_label_key],
      ];
      for (const [field, expected] of checks) {
        if (te[field] !== expected) {
          fail(`verbCatalog.ts ${cv.id}.${field} (${JSON.stringify(te[field])}) !== verb-catalog.yaml (${JSON.stringify(expected)})`);
        }
      }
      const sf = cv.storage_fields;
      const tsf = te.storageFields;
      if (!tsf || typeof tsf !== "object") {
        fail(`verbCatalog.ts ${cv.id}.storageFields 누락`);
      } else {
        if (!sameArray(tsf.scopeFields, sf.scope_fields)) fail(`verbCatalog.ts ${cv.id}.storageFields.scopeFields 불일치`);
        if (!sameArray(tsf.configFields, sf.config_fields)) fail(`verbCatalog.ts ${cv.id}.storageFields.configFields 불일치`);
        if (!sameArray(tsf.resultFields, sf.result_fields)) fail(`verbCatalog.ts ${cv.id}.storageFields.resultFields 불일치`);
        if (tsf.inputSource !== sf.input_source) fail(`verbCatalog.ts ${cv.id}.storageFields.inputSource 불일치`);
        if (!sameArray(tsf.plannedScopeFields, sf.planned_scope_fields)) fail(`verbCatalog.ts ${cv.id}.storageFields.plannedScopeFields 불일치`);
        if (!sameArray(tsf.plannedConfigFields, sf.planned_config_fields)) fail(`verbCatalog.ts ${cv.id}.storageFields.plannedConfigFields 불일치`);
      }
    }
  }

  // ⑤ 참조된 i18n 키가 ko/en/fr 모두에 존재
  const i18nCache = new Map();
  const loadNs = (loc, ns) => {
    const cacheKey = `${loc}:${ns}`;
    if (!i18nCache.has(cacheKey)) {
      const data = readJsonOrYaml(`src/i18n/${loc}/${ns}.json`);
      i18nCache.set(cacheKey, data && typeof data === "object" ? data : {});
    }
    return i18nCache.get(cacheKey);
  };

  for (const cv of catalog.verbs) {
    for (const keyField of ["preview_label_key", "check_label_key", "history_label_key"]) {
      const fullKey = cv[keyField];
      if (typeof fullKey !== "string" || !fullKey.includes(".")) continue;
      const [ns, key] = fullKey.split(".", 2);
      for (const loc of LOCALES) {
        const dict = loadNs(loc, ns);
        if (typeof dict[key] !== "string" || !dict[key].trim()) {
          fail(`i18n 키 누락: src/i18n/${loc}/${ns}.json["${key}"] (${cv.id}.${keyField})`);
        }
      }
    }
  }
}

checkCatalog();

if (errors.length > 0) {
  console.error(`[check:verb-catalog] ${errors.length}개 오류 발견:`);
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}
console.log(`[check:verb-catalog] OK — 10개 동사 카탈로그 ↔ lexicon(ko/en/fr) ↔ registry.rs ↔ verbCatalog.ts ↔ i18n 일치`);
