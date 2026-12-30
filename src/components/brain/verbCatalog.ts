/**
 * 세컨드 브레인 자연어 액션 동사 카탈로그 — `specs/brain/verb-catalog.yaml` (SSOT) 의 프런트엔드 공유 모듈.
 * 미리 보기·검사·실행 기록 문구와 결과/AI 프로필 판정을 한 표에서 읽는다(scripts/check-verb-catalog.mjs 가 YAML 과 대조).
 */
import { t } from "../../i18n/t";

export type VerbId = "summarize" | "rewrite" | "tidy" | "move" | "meta" | "wiki_add" | "wiki_update" | "wiki_rewrite" | "lint" | "report";
export type WikiMode = "add" | "update" | "rewrite";
export type EngineStatus = "shipped" | "planned_w5";
export type ModifiesSource = "no" | "yes" | "location_only" | "tags_only" | "topic_note";
export type DestRule = "required" | "in_place" | "candidates" | "wiki_fixed" | "none";
export type UsesAi = "yes" | "no" | "conditional";
export type InputSourceRule = "folder" | "folder_or_prev";

export interface VerbStorageFields {
  readonly scopeFields: readonly string[];
  readonly configFields: readonly string[];
  readonly resultFields: readonly string[];
  readonly inputSource: InputSourceRule;
  readonly plannedScopeFields: readonly string[];
  readonly plannedConfigFields: readonly string[];
}

export interface VerbCatalogEntry {
  readonly id: VerbId;
  readonly engineKind: string;
  readonly wikiMode: WikiMode | null;
  readonly engineStatus: EngineStatus;
  readonly modifiesSource: ModifiesSource;
  readonly creates: string;
  readonly destRule: DestRule;
  readonly usesAi: UsesAi;
  readonly storageFields: VerbStorageFields;
  readonly previewLabelKey: string;
  readonly checkLabelKey: string;
  readonly historyLabelKey: string;
}

export const VERB_CATALOG: readonly VerbCatalogEntry[] = [
  {
    id: "summarize",
    engineKind: "summarize",
    wikiMode: null,
    engineStatus: "shipped",
    modifiesSource: "no",
    creates: "summary_notes",
    destRule: "required",
    usesAi: "yes",
    storageFields: {
      scopeFields: ["roles", "folders", "tags", "conds", "missing_folders", "notes"],
      configFields: ["profile_id", "scope_mode", "guide_note_id", "line", "verb_word"],
      resultFields: ["into"],
      inputSource: "folder_or_prev",
      plannedScopeFields: [],
      plannedConfigFields: [],
    },
    previewLabelKey: "roles.v_summarize",
    checkLabelKey: "roles.vc_summarize",
    historyLabelKey: "roles.vc_summarize",
  },
  {
    id: "rewrite",
    engineKind: "rewrite",
    wikiMode: null,
    engineStatus: "shipped",
    modifiesSource: "yes",
    creates: "none",
    destRule: "in_place",
    usesAi: "yes",
    storageFields: {
      scopeFields: ["roles", "folders", "tags", "conds", "missing_folders", "notes"],
      configFields: ["profile_id", "scope_mode", "guide_note_id", "line", "verb_word"],
      resultFields: [],
      inputSource: "folder_or_prev",
      plannedScopeFields: [],
      plannedConfigFields: [],
    },
    previewLabelKey: "roles.v_rewrite",
    checkLabelKey: "roles.vc_rewrite",
    historyLabelKey: "roles.vc_rewrite",
  },
  {
    id: "tidy",
    engineKind: "tidy",
    wikiMode: null,
    engineStatus: "shipped",
    modifiesSource: "location_only",
    creates: "none",
    destRule: "candidates",
    usesAi: "yes",
    storageFields: {
      scopeFields: ["roles", "folders", "tags", "status", "period", "source", "conds", "notes"],
      configFields: ["profile_id", "scope_mode", "guide_note_id", "line", "verb_word", "inbox_keep_status"],
      resultFields: ["move_to"],
      inputSource: "folder",
      plannedScopeFields: [],
      plannedConfigFields: [],
    },
    previewLabelKey: "roles.v_classify",
    checkLabelKey: "roles.cat_classify",
    historyLabelKey: "roles.vc_hist_tidy",
  },
  {
    id: "move",
    engineKind: "move",
    wikiMode: null,
    engineStatus: "shipped",
    modifiesSource: "location_only",
    creates: "none",
    destRule: "required",
    usesAi: "no",
    storageFields: {
      scopeFields: ["roles", "folders", "tags", "conds", "missing_folders", "notes"],
      configFields: ["profile_id", "scope_mode", "guide_note_id", "line", "verb_word"],
      resultFields: ["move_to"],
      inputSource: "folder_or_prev",
      plannedScopeFields: [],
      plannedConfigFields: [],
    },
    previewLabelKey: "roles.v_move",
    checkLabelKey: "roles.detail_move",
    historyLabelKey: "roles.kind_move",
  },
  {
    id: "meta",
    engineKind: "meta",
    wikiMode: null,
    engineStatus: "shipped",
    modifiesSource: "tags_only",
    creates: "none",
    destRule: "none",
    usesAi: "conditional",
    storageFields: {
      scopeFields: ["roles", "folders", "tags", "conds", "missing_folders", "notes"],
      configFields: ["fields", "profile_id", "scope_mode", "guide_note_id", "line", "verb_word", "tag_values"],
      resultFields: [],
      inputSource: "folder_or_prev",
      plannedScopeFields: [],
      plannedConfigFields: [],
    },
    previewLabelKey: "roles.v_meta",
    checkLabelKey: "roles.detail_meta",
    historyLabelKey: "roles.kind_meta",
  },
  {
    id: "wiki_add",
    engineKind: "wiki",
    wikiMode: "add",
    engineStatus: "shipped",
    modifiesSource: "no",
    creates: "topic_log_lines",
    destRule: "wiki_fixed",
    usesAi: "yes",
    storageFields: {
      scopeFields: ["notes"],
      configFields: ["profile_id", "wiki_mode", "scope_mode", "guide_note_id", "line", "verb_word"],
      resultFields: ["into"],
      inputSource: "folder_or_prev",
      plannedScopeFields: [],
      plannedConfigFields: [],
    },
    previewLabelKey: "roles.v_wiki_add",
    checkLabelKey: "roles.vc_wiki_add",
    historyLabelKey: "roles.vc_wiki_add",
  },
  {
    id: "wiki_update",
    engineKind: "wiki",
    wikiMode: "update",
    engineStatus: "shipped",
    modifiesSource: "no",
    creates: "topic_notes",
    destRule: "wiki_fixed",
    usesAi: "yes",
    storageFields: {
      scopeFields: ["notes"],
      configFields: ["profile_id", "wiki_mode", "scope_mode", "guide_note_id", "line", "verb_word"],
      resultFields: ["into"],
      inputSource: "folder_or_prev",
      plannedScopeFields: [],
      plannedConfigFields: [],
    },
    previewLabelKey: "roles.v_wiki",
    checkLabelKey: "roles.cat_wiki",
    historyLabelKey: "roles.cat_wiki",
  },
  {
    id: "wiki_rewrite",
    engineKind: "wiki",
    wikiMode: "rewrite",
    engineStatus: "shipped",
    modifiesSource: "topic_note",
    creates: "topic_notes",
    destRule: "wiki_fixed",
    usesAi: "yes",
    storageFields: {
      scopeFields: ["notes"],
      configFields: ["profile_id", "wiki_mode", "scope_mode", "guide_note_id", "line", "verb_word"],
      resultFields: ["into"],
      inputSource: "folder_or_prev",
      plannedScopeFields: [],
      plannedConfigFields: [],
    },
    previewLabelKey: "roles.v_wiki_rewrite",
    checkLabelKey: "roles.vc_wiki_rewrite",
    historyLabelKey: "roles.vc_wiki_rewrite",
  },
  {
    id: "lint",
    engineKind: "lint",
    wikiMode: null,
    engineStatus: "shipped",
    modifiesSource: "no",
    creates: "lint_report",
    destRule: "none",
    usesAi: "conditional",
    storageFields: {
      scopeFields: ["roles", "folders", "missing_folders"],
      configFields: ["line", "verb_word"],
      resultFields: [],
      inputSource: "folder",
      plannedScopeFields: [],
      plannedConfigFields: [],
    },
    previewLabelKey: "roles.v_check",
    checkLabelKey: "roles.cat_check",
    historyLabelKey: "roles.cat_check",
  },
  {
    id: "report",
    engineKind: "report",
    wikiMode: null,
    engineStatus: "shipped",
    modifiesSource: "no",
    creates: "report_note",
    destRule: "required",
    usesAi: "yes",
    storageFields: {
      scopeFields: ["notes"],
      configFields: ["scope_mode", "guide_note_id", "line", "verb_word"],
      resultFields: ["into"],
      inputSource: "folder_or_prev",
      plannedScopeFields: [],
      plannedConfigFields: [],
    },
    previewLabelKey: "roles.v_report",
    checkLabelKey: "roles.work_report",
    historyLabelKey: "roles.work_report",
  },
];

const BY_ID = new Map<string, VerbCatalogEntry>(VERB_CATALOG.map((entry) => [entry.id, entry]));

const KIND_ALIASES: Record<string, string | undefined> = {
  classify: "tidy",
  check: "lint",
};

/** 동사 ID(`wiki_add`, `summarize`, …)로 카탈로그 항목을 찾는다. */
export const verbById = (id: string): VerbCatalogEntry | undefined => BY_ID.get(id);

/** 엔진 `kind` 와 선택적 `wiki_mode` 로 카탈로그 항목을 찾는다. `wiki` 에 `wikiMode` 가 비어 있으면 `wiki_update` 로 본다. */
export function verbByKindAndMode(kind: string, wikiMode?: string | null): VerbCatalogEntry | undefined {
  const normalizedKind = KIND_ALIASES[kind] ?? kind;
  if (normalizedKind === "wiki") {
    const targetMode = wikiMode || "update";
    return VERB_CATALOG.find((v) => v.engineKind === "wiki" && v.wikiMode === targetMode);
  }
  return VERB_CATALOG.find((v) => v.engineKind === normalizedKind && v.wikiMode === null);
}

/** 동사 ID 또는 엔진 `kind`(레거시 별칭 포함) + `config.wiki_mode` 로 카탈로그 항목을 해석한다. */
export function resolveVerb(kindOrId: string, config?: Record<string, unknown> | null): VerbCatalogEntry | undefined {
  const byId = verbById(kindOrId);
  if (byId) return byId;
  const rawMode = config?.wiki_mode;
  const wikiMode = typeof rawMode === "string" && rawMode.trim() ? rawMode.trim() : null;
  return verbByKindAndMode(kindOrId, wikiMode);
}

/** 한 줄 미리 보기 문장 속 동사 문구. */
export function verbPreviewLabel(kindOrId: string, config?: Record<string, unknown> | null): string {
  const entry = resolveVerb(kindOrId, config);
  if (entry) return t(entry.previewLabelKey);
  if (kindOrId === "answer") return t("roles.v_answer");
  return kindOrId;
}

/** 검사 결과·접힌 요약·새 줄 이름용 명사형 문구. */
export function verbCheckLabel(kindOrId: string, config?: Record<string, unknown> | null): string {
  const entry = resolveVerb(kindOrId, config);
  if (entry) return t(entry.checkLabelKey);
  if (kindOrId === "answer") return t("roles.kind_answer");
  return kindOrId;
}

/** 실행 기록 탭용 동사 이름. 카탈로그 밖의 특수 유형(`answer`, `fetch_*` 등)은 `null` 을 돌려 호출 측 기본 라벨을 쓰게 한다. */
export function verbHistoryLabel(kindOrId: string, config?: Record<string, unknown> | null): string | null {
  const entry = resolveVerb(kindOrId, config);
  return entry ? t(entry.historyLabelKey) : null;
}

/** `result` 객체에서 도착 폴더 참조를 담는 키(`"move_to"` | `"into"`), 도착지가 없으면 `null`. */
export function verbResultField(kindOrId: string, config?: Record<string, unknown> | null): "move_to" | "into" | null {
  const field = resolveVerb(kindOrId, config)?.storageFields.resultFields[0];
  return field === "move_to" || field === "into" ? field : null;
}

/** 상세 모달에서 별도 AI 프로필 선택 칸을 여는 단계인지 카탈로그 기준으로 판정한다. */
export function verbSupportsAiProfile(
  kindOrId: string,
  opts?: { ridesTidy?: boolean; config?: Record<string, unknown> | null },
): boolean {
  if (kindOrId === "answer") return true;
  const entry = resolveVerb(kindOrId, opts?.config);
  if (!entry) return false;
  if (!entry.storageFields.configFields.includes("profile_id")) return false;
  if (entry.usesAi === "no") return false;
  if (entry.id === "meta" && opts?.ridesTidy) return false;
  return true;
}
