/**
 * 줄의 조건(`scope_json.conds`, Y1 계약) — 앱이 SQL/코드로 거르는 조건들(AI 호출 전). **배열 = 그리고**, 없음/빈 배열 = 조건 없음.
 * 조건 한 개 = `{field, op, value?, n?, unit?, from?}` — 날짜(created·edited·opened·event) · tag · type · link_in · status · favorite · title · length.
 * 칩의 낱말 값은 **조건 배열의 JSON 문자열**("" = 조건 없음)이라 저장 모양과 서로 바뀐다. 계약 밖 모양(모르는 field)은 낱말 글만 `field` 로 그리고 저장 때 건드리지 않는다.
 * 5차의 낱 조건 `scope.cond`(8종)는 서버 마이그레이션이 `conds` 로 옮긴다 — 저장 관문이 옛 `cond` 를 거부하므로 `withCond` 가 옛 키를 걷어 낸다.
 */
import { t } from "../../i18n/t";
import { obj } from "./sentenceKit";

export const COND_TYPES = ["clip", "voice", "image"] as const;
export const DATE_FIELDS = ["created", "edited", "opened", "event"] as const;
export const DATE_OPS = ["before", "within", "after"] as const;
export const DATE_UNITS = ["day", "week", "month"] as const;
export const DATE_FROMS = ["today", "event", "created"] as const;
export const N_MAX = 3650;

export type CondField = (typeof DATE_FIELDS)[number] | "tag" | "type" | "link_in" | "status" | "favorite" | "title" | "length";
export interface Cond {
  field: string;
  op: string;
  value?: string;
  n?: number;
  unit?: string;
  from?: string;
}

/** 대상마다 비교(op) 선택지 — 이 순서가 줄의 비교 드롭다운. */
export const COND_OPS: Record<string, readonly string[]> = {
  tag: ["has", "not"],
  type: ["is", "not"],
  link_in: ["none", "atleast"],
  status: ["is", "not"],
  favorite: ["is", "not"],
  title: ["has", "not"],
  length: ["lt", "gt"],
};
export const isDateField = (f: string): boolean => (DATE_FIELDS as readonly string[]).includes(f);
/** 계약 안 대상(줄 글로 쓰고 읽을 수 있는 조건) — 밖의 모양은 글이 건드리지 않는다. */
export const isKnownField = (f: string): boolean => isDateField(f) || Object.keys(COND_OPS).includes(f);

export const fieldLabel = (f: string): string => t(`roles.cf_${f}`);

const intIn = (n: unknown, lo: number, hi: number): n is number => typeof n === "number" && Number.isInteger(n) && n >= lo && n <= hi;

/** 저장해도 되는 조건인가(관문과 같은 범위). 모르는 field 는 건드리지 않고 통과시킨다. */
export function condValid(c: Cond): boolean {
  if (isDateField(c.field)) return (DATE_OPS as readonly string[]).includes(c.op) && intIn(c.n, 1, N_MAX) && (DATE_UNITS as readonly string[]).includes(c.unit ?? "") && (!c.from || (DATE_FROMS as readonly string[]).includes(c.from));
  const ops = COND_OPS[c.field];
  if (!ops) return true;
  if (!ops.includes(c.op)) return false;
  switch (c.field) {
    case "tag":
    case "title":
    case "status":
      return !!c.value?.trim();
    case "type":
      return (COND_TYPES as readonly string[]).includes(c.value ?? "");
    case "link_in":
      return c.op === "none" || intIn(c.n, 1, 100000);
    case "length":
      return intIn(c.n, 1, 100000);
    default:
      return true;
  }
}

/** 저장 모양 — 대상에 맞는 칸만 남긴다(바꾸며 남은 칸이 서버로 가지 않게). 모르는 field 는 그대로. */
export function normCond(c: Cond): Cond {
  if (isDateField(c.field)) return { field: c.field, op: c.op, n: c.n, unit: c.unit, from: c.from || "today" };
  switch (c.field) {
    case "tag":
    case "title":
    case "status":
    case "type":
      return { field: c.field, op: c.op, value: c.value };
    case "link_in":
      return c.op === "atleast" ? { field: c.field, op: c.op, n: c.n } : { field: c.field, op: c.op };
    case "favorite":
      return { field: c.field, op: c.op };
    case "length":
      return { field: c.field, op: c.op, n: c.n };
    default:
      return c;
  }
}

// ── 낱말 값(JSON) ↔ 조건 배열 ─────────────────────────────

/** 낱말 값 → 조건 배열(깨진 값은 빈 배열). */
export function condsOf(v: string): Cond[] {
  if (!v) return [];
  try {
    const a: unknown = JSON.parse(v);
    return Array.isArray(a) ? a.filter((x): x is Cond => !!x && typeof x === "object" && typeof (x as Cond).field === "string").map((x) => ({ ...x })) : [];
  } catch {
    return [];
  }
}
/** 조건 배열 → 낱말 값("" = 조건 없음). */
export const condsValue = (cs: Cond[]): string => (cs.length ? JSON.stringify(cs.map(normCond)) : "");

/** 저장된 scope → 낱말 값. */
export function condOf(scope: unknown): string {
  const a = obj(scope).conds;
  return Array.isArray(a) ? condsValue(a.filter((x): x is Cond => !!x && typeof x === "object" && typeof (x as Cond).field === "string")) : "";
}

/** scope 에 조건을 덮는다(없으면 뺀다) — 다른 칸은 그대로, 옛 `cond` 는 걷어 낸다. */
export function withCond(scope: Record<string, unknown>, v: string): Record<string, unknown> {
  const { cond: _old, conds: _oldConds, ...rest } = scope;
  const cs = condsOf(v);
  return cs.length ? { ...rest, conds: cs } : rest;
}

// ── 문장 ─────────────────────────────────────────────────

const unitText = (n: number, unit: string): string => t(`roles.cs_unit_${unit}${n === 1 ? "_1" : ""}`, { n });
const refText = (from: string): string => t(`roles.cs_from_${from}`);

/** 조건 한 개의 문장 조각 — 문장 속 낱말(칩 글)·미리보기. `statusName` = 상태 키 → 이름. */
export function condSentence(c: Cond, statusName: (key: string) => string = (k) => k): string {
  if (isDateField(c.field)) {
    const from = c.from && c.from !== "today" ? c.from : "";
    return t(`roles.cs_date_${c.op}${from ? "_from" : ""}`, { field: fieldLabel(c.field), amount: unitText(c.n ?? 0, c.unit ?? "day"), ref: from ? refText(from) : "" });
  }
  switch (c.field) {
    case "tag":
      return t(`roles.cs_tag_${c.op}`, { value: c.value ?? "" });
    case "type":
      return t(`roles.cs_type_${c.op}`, { what: t(`roles.ct_${c.value}`) });
    case "link_in":
      return t(`roles.cs_link_${c.op}`, { n: c.n ?? 0 });
    case "status":
      return t(`roles.cs_status_${c.op}`, { status: statusName(c.value ?? "") });
    case "favorite":
      return t(`roles.cs_fav_${c.op}`);
    case "title":
      return t(`roles.cs_title_${c.op}`, { value: c.value ?? "" });
    case "length":
      return t(`roles.cs_len_${c.op}`, { n: c.n ?? 0 });
    default:
      return c.field;
  }
}

/** 칩 글 — 조건 문장들을 " · " 로 잇는다. */
export function condLabel(v: string, statusName: (key: string) => string = (k) => k): string {
  return condsOf(v)
    .map((c) => condSentence(c, statusName))
    .join(" · ");
}

// ── 줄 글 ↔ 조건 (Rust 파서 `brain_line_parse` 의 cond 칸) ─────────────


/**
 * 저장된 줄 글(`config.line`)에 조건 문장이 빠졌으면 넣어 보인다 — 조건은 있는데 글에 안 보이면 화면이 거짓말을 한다(메뉴로 단 조건 · 옛 행).
 * 넣는 자리는 파서가 읽는 자리(`roles.cnd_anchors` — ko "폴더의 " 뒤). 자리가 없으면 넣지 않는다(저장 쪽이 조건을 지킨다).
 */
export function lineWithConds(line: string, v: string, statusName: (key: string) => string = (k) => k): string {
  const missing = condsOf(v)
    .filter((c) => isKnownField(c.field) && condValid(c))
    .map((c) => condSentence(c, statusName))
    .filter((sen) => !line.includes(sen));
  if (!missing.length) return line;
  for (const anchor of t("roles.cnd_anchors").split("|").filter(Boolean)) {
    const i = line.indexOf(anchor);
    if (i >= 0) return `${line.slice(0, i + anchor.length)}${missing.join(" · ")} ${line.slice(i + anchor.length)}`;
  }
  return line;
}
