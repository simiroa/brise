#!/usr/bin/env node
/**
 * Z-LADDER GUARD — z-index 층 규칙(사다리 SSOT = src/styles/tokens.css 의 `--z-*`).
 *
 *   ⓐ 사다리: `--z-*` 는 tokens.css 에서 한 번만 선언하고 LADDER 순서대로 커야 한다. 새 토큰은 LADDER 에 자리를 정한다.
 *      (같은 이름을 두 번 적으면 뒤가 이겨 앞의 값은 죽은 값이 된다 — 2026-08-30 사고.) 래칫 아님, 즉시 실패.
 *   ⓑ body 직행: `createPortal(…, document.body)` · `document.body.appendChild(…)` — 모달 위에서 열리면 스크림 뒤에
 *      깔리고 inert 라 안 눌린다. 앵커가 있는 떠 있는 표면은 `popoverRoot(anchor)`(lib/ui.ts)를 쓴다.
 *   ⓒ 본문 컨트롤의 떠 있는 층: `--z-dropdown`/`--z-popover` 를 쓰는 style 객체·CSS 블록에 `position: fixed` 가 없으면
 *      본문 안 요소다 — `--z-overlay` 이하의 지역 층을 쓴다.
 *   ⓓ check:type-scale ⓔ(`zIndex:` · CSS `z-index:`)가 못 보는 생값 ≥ 4 — `.style.zIndex =` · `setProperty("z-index", …)` ·
 *      TS 문자열 속 `z-index:`.
 *
 * 면제: 해당 줄이나 바로 윗줄에 `z-ok: <이유>` (이유 없으면 실패).
 * 래칫(ⓑⓒⓓ): scripts/check-z-ladder.allow.json 의 파일별 개수. 늘면 실패, 줄면 `--update` 로 함께 줄인다(올리기는 거부).
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const TOKENS = "src/styles/tokens.css";
const BASELINE = "scripts/check-z-ladder.allow.json";

/** 아래 → 위. */
export const LADDER = [
  "sheet-frozen", "table-handle", "overlay", // 본문 안 지역 층
  "sidebar", "sticky", // 페이지 크롬
  "dropdown", "popover", // 떠 있는 표면
  "backdrop", "modal", "toast", "tooltip", "drag",
];

// 문자열 속 "image/*"·"https://" 를 주석으로 오인하지 않게, 앞이 공백·구두점일 때만 주석으로 본다. 줄 번호는 보존.
const blank = (m, head) => head + m.slice(head.length).replace(/[^\n]/g, " ");
const strip = (text, isCss) => {
  const noBlock = text.replace(/(^|[\s{};(,])\/\*[\s\S]*?\*\//gm, blank);
  return isCss ? noBlock : noBlock.replace(/(^|[\s{};(,])\/\/.*/gm, blank);
};
const lineOf = (text, index) => text.slice(0, index).split("\n").length;

/** ⓐ [{file, text}] (CSS 전부) → 오류 문자열 목록. */
export function checkLadder(cssFiles) {
  const errors = [];
  const values = new Map();
  for (const { file, text } of cssFiles) {
    for (const m of strip(text, true).matchAll(/--z-([\w-]+)\s*:\s*([^;}]+)/g)) {
      const [, name, raw] = m;
      const at = `${file}:${lineOf(text, m.index)}`;
      if (file !== TOKENS) errors.push(`${at}: --z-${name} 은 ${TOKENS} 에서만 선언합니다`);
      else if (values.has(name)) errors.push(`${at}: --z-${name} 이 두 번 선언됐습니다(앞의 값은 죽습니다)`);
      else if (!LADDER.includes(name)) errors.push(`${at}: --z-${name} 이 사다리에 없습니다 — LADDER 에 자리를 정하세요`);
      else if (!/^\d+$/.test(raw.trim())) errors.push(`${at}: --z-${name} 은 정수여야 합니다("${raw.trim()}")`);
      else values.set(name, Number(raw));
    }
  }
  let below = null;
  for (const name of LADDER) {
    if (!values.has(name)) {
      errors.push(`${TOKENS}: --z-${name} 선언이 없습니다`);
      continue;
    }
    if (below && values.get(name) <= values.get(below)) {
      errors.push(`${TOKENS}: 사다리 위반 — --z-${below}(${values.get(below)}) < --z-${name}(${values.get(name)}) 이어야 합니다`);
    }
    below = name;
  }
  return errors;
}

/** `index` 를 감싸는 가장 안쪽 `{…}` 본문. */
function enclosingBlock(text, index) {
  let start = index;
  for (let depth = 0; start >= 0; start--) {
    if (text[start] === "}") depth++;
    else if (text[start] === "{" && depth-- === 0) break;
  }
  let end = index;
  for (let depth = 0; end < text.length; end++) {
    if (text[end] === "{") depth++;
    else if (text[end] === "}" && depth-- === 0) break;
  }
  return text.slice(Math.max(0, start), end);
}

/** ⓑⓒⓓ 한 파일 → { hits: [{rule, line, snippet}], badExempt: [line] }. */
export function scanFile(file, raw) {
  const isCss = file.endsWith(".css");
  const rawLines = raw.split("\n");
  const text = strip(raw, isCss);
  const found = [];
  const add = (rule, index) => found.push({ rule, line: lineOf(text, index) });

  if (!isCss) {
    if (text.includes("createPortal")) {
      for (const m of text.matchAll(/,\s*(?:[\w.]+\s*\?\?\s*)?document\.body\s*,?\s*\)/g)) add("b", m.index + m[0].indexOf("document"));
    }
    for (const m of text.matchAll(/document\.body\.append(?:Child)?\(/g)) add("b", m.index);

    for (const re of [/\.style\.zIndex\s*=(?!=)\s*([^;\n]+)/g, /setProperty\(\s*["']z-index["']\s*,([^)\n]+)/g, /z-index\s*:\s*([^;"'`\n]+)/g]) {
      for (const m of text.matchAll(re)) {
        const value = m[1].replace(/var\([^)]*\)/g, "");
        if ((value.match(/\d+/g) ?? []).some((n) => Number(n) >= 4) && !m[1].includes("var(--z-")) add("d", m.index);
      }
    }
  }

  const zUse = isCss
    ? /(?<![\w-])z-index\s*:[^;}]*var\(--z-(?:dropdown|popover)\b/g
    : /(?:zIndex\s*[:=]|z-index\s*:)[^,;}\n]*var\(--z-(?:dropdown|popover)\b/g;
  const fixed = isCss ? /position\s*:\s*fixed/ : /position\s*:\s*["'`]?fixed/;
  for (const m of text.matchAll(zUse)) if (!fixed.test(enclosingBlock(text, m.index))) add("c", m.index);

  const exempt = new Set();
  const badExempt = [];
  rawLines.forEach((line, i) => {
    const m = line.match(/z-ok\b(.*)/);
    if (!m) return;
    if (/^\s*:\s*[^\s*/}]/.test(m[1])) exempt.add(i + 1).add(i + 2);
    else badExempt.push(i + 1);
  });
  return {
    hits: found.filter((h) => !exempt.has(h.line)).map((h) => ({ ...h, snippet: rawLines[h.line - 1].trim().slice(0, 140) })),
    badExempt,
  };
}

const HINT = {
  b: "body 직행 — popoverRoot(anchor) 를 쓰세요",
  c: "본문 안 요소의 --z-dropdown/--z-popover — --z-overlay 이하를 쓰세요(position: fixed 표면이면 같은 블록에 명시)",
  d: "생값 z-index ≥ 4 — var(--z-*) 를 쓰세요",
};

function main() {
  const files = readdirSync("src", { recursive: true })
    .map((p) => `src/${p.replace(/\\/g, "/")}`)
    .filter((p) => /\.(tsx?|css)$/.test(p) && !/\.test\.tsx?$/.test(p))
    .sort();
  const errors = checkLadder(files.filter((f) => f.endsWith(".css")).map((file) => ({ file, text: readFileSync(file, "utf8") })));

  const current = { b: {}, c: {}, d: {} };
  const details = new Map();
  for (const file of files) {
    const { hits, badExempt } = scanFile(file, readFileSync(file, "utf8"));
    for (const line of badExempt) errors.push(`${file}:${line}: z-ok 에는 이유가 필요합니다 (z-ok: <이유>)`);
    for (const h of hits) {
      current[h.rule][file] = (current[h.rule][file] ?? 0) + 1;
      const key = `${h.rule} ${file}`;
      details.set(key, [...(details.get(key) ?? []), `    - L${h.line}: ${h.snippet}`]);
    }
  }

  const update = process.argv.includes("--update");
  const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : null;
  if (!baseline && !update) errors.push(`${BASELINE} 이 없습니다 — --update 로 만드세요`);
  let stale = false;
  if (baseline) {
    for (const rule of ["b", "c", "d"]) {
      for (const [file, n] of Object.entries(current[rule])) {
        const allowed = baseline[rule]?.[file] ?? 0;
        if (n > allowed) errors.push(`[${file}] ${HINT[rule]} (허용 ${allowed} → 실제 ${n})\n${details.get(`${rule} ${file}`).join("\n")}`);
      }
      for (const [file, allowed] of Object.entries(baseline[rule] ?? {})) {
        const n = current[rule][file] ?? 0;
        if (n < allowed) {
          stale = true;
          if (!update) errors.push(`[${file}] 규칙 ${rule}: 허용치 ${allowed} → 실제 ${n} — --update 로 베이스라인을 줄이세요`);
        }
      }
    }
  }

  if (errors.length) {
    console.error(`check-z-ladder: 실패\n  ${errors.join("\n  ")}`);
    process.exit(1);
  }
  if (update && (!baseline || stale)) writeFileSync(BASELINE, JSON.stringify(current, null, 2) + "\n");
  const total = (rule) => Object.values(current[rule]).reduce((a, b) => a + b, 0);
  console.log(`check-z-ladder: OK — 사다리 ${LADDER.length}단, 베이스라인 ⓑ ${total("b")} · ⓒ ${total("c")} · ⓓ ${total("d")}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
