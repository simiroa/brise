/**
 * 역할 정의 → 한 문장(GRILL-2026-11-11 Q3′·Q6′). 설정 › 세컨드 브레인의 역할 표 줄과 (W4) 시작·추가 제안 모달이 같은 함수로 그린다 —
 * 문장은 **정의에서 기계적으로 만든다**(AI 는 정의 JSON 만 낸다). 순수 함수: 폴더·프리셋 이름은 호출자가 `ctx` 로 풀어 준다.
 * 키는 리터럴로 쓴다(i18n 미사용 키 검사가 동적 키를 못 본다).
 */
import { t } from "../../i18n/t";
import { roleLabel } from "../../lib/brain";
import type { ProposedRole, RoleRow } from "../../lib/commands.gen";

/** 사용자 역할(옮기기·메타·질문 답변) 정의 — `RoleRow` 의 문장에 쓰는 칸만(W4 의 AI 제안 정의도 같은 모양). */
export type UserRoleDef = Pick<RoleRow, "name" | "condition" | "trigger" | "scope" | "result" | "config"> & { kind: string; trigger_kind: string };

export type RoleDef =
  /** 정돈 — 원천 폴더(받은편지함)의 노트를 주기에 맞춰 정리. */
  | { kind: "tidy"; period: string; at: string; sourceName?: string }
  /** 보고서 — period: twice_daily | daily | weekly | monthly, day: 0=월요일. */
  | { kind: "report"; period: string; day: number }
  /** 폴더 용도 — role: source | material | record | wiki. */
  | { kind: "folder"; role: string; name: string }
  | { kind: "role"; role: UserRoleDef };

/** 내장 줄(정돈·보고서)의 제안 목록 줄 — 열쇠만(목록에 있음 = 켬). */
export function builtinDef(key: string): ProposedRole {
  return { builtin: key, kind: "", name: "", instruction: "", condition: "", trigger_kind: "", trigger: {}, scope: {}, result: {}, config: {}, grade_overrides: {} };
}

/** 시작 제안 모달의 첫 목록 = 기본 세트(Rust `automation::proposal::default_set` 과 같은 내장 줄). */
export const DEFAULT_SET: ProposedRole[] = [builtinDef("tidy"), builtinDef("report")];

export interface SentenceCtx {
  /** 폴더 id → 이름(없으면 undefined). */
  folderName?: (id: string) => string | undefined;
  /** AI 프리셋 id → 이름(없으면 undefined). */
  presetName?: (id: string) => string | undefined;
  /** 다른 역할 id → 이름("다른 역할 뒤"). */
  roleName?: (id: string) => string | undefined;
}

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

function periodWord(p: string): string {
  switch (p) {
    case "weekly":
      return t("brain.rs_every_week");
    case "monthly":
      return t("brain.rs_every_month");
    default:
      return t("brain.rs_every_day");
  }
}

function dayName(day: number): string {
  switch (day) {
    case 1:
      return t("brain.day_1");
    case 2:
      return t("brain.day_2");
    case 3:
      return t("brain.day_3");
    case 4:
      return t("brain.day_4");
    case 5:
      return t("brain.day_5");
    case 6:
      return t("brain.day_6");
    default:
      return t("brain.day_0");
  }
}

function fieldName(f: string): string {
  switch (f) {
    case "tags":
      return t("roles.field_tags");
    case "status":
      return t("roles.field_status");
    case "date":
      return t("roles.field_date");
    case "region":
      return t("roles.field_region");
    default:
      return f;
  }
}

function scopeText(scope: unknown, ctx: SentenceCtx): string {
  const s = obj(scope);
  const names = [
    ...strs(s.folders).map((id) => ctx.folderName?.(id) ?? "?"),
    ...strs(s.roles).map((r) => (r === "source" ? t("brain.rs_inbox") : (roleLabel(r) ?? r))),
  ];
  const tags = strs(s.tags);
  const parts = [...(names.length ? [names.join("·")] : []), ...(tags.length ? [t("brain.rs_tags", { tags: tags.join("·") })] : [])];
  return parts.length ? parts.join(" ") : t("brain.rs_scope_any");
}

/** "언제" 머리말 — 들어오면(기본)은 말하지 않는다(문장이 "들어오는 노트"로 말한다). */
function whenPrefix(r: UserRoleDef, ctx: SentenceCtx): string {
  const trig = obj(r.trigger);
  switch (r.trigger_kind) {
    case "repeat": {
      const weekly = str(trig.rrule).includes("WEEKLY");
      return t("brain.rs_when_repeat", { period: weekly ? t("brain.rs_every_week") : t("brain.rs_every_day"), at: str(trig.time) });
    }
    case "after":
      return t("brain.rs_when_after", { name: ctx.roleName?.(str(trig.after_id)) ?? "?" });
    case "manual":
      return t("brain.rs_when_manual");
    default:
      return "";
  }
}

function roleBody(r: UserRoleDef, ctx: SentenceCtx): string {
  if (r.kind === "answer") {
    const preset = ctx.presetName?.(str(obj(r.config).preset_id)) ?? t("roles.answer_preset_missing");
    return t("brain.rs_answer", { preset });
  }
  const scope = scopeText(r.scope, ctx);
  if (r.kind === "meta") {
    const fields = strs(obj(r.config).fields).map(fieldName).join("·");
    return t("brain.rs_meta", { scope, fields: fields || "?" });
  }
  // 목적지는 폴더 id 또는 역할 이름(`{roles:["record"]}` — 시작 모달의 제안은 폴더가 생기기 전이라 역할로 가리킨다).
  const moveTo = obj(obj(r.result).move_to);
  const dest = [...strs(moveTo.folders).map((id) => ctx.folderName?.(id) ?? "?"), ...strs(moveTo.roles).map((role) => roleLabel(role) ?? role)].join("·") || "?";
  const cond = r.condition.trim();
  return cond ? t("brain.rs_move_cond", { scope, dest, cond }) : t("brain.rs_move", { scope, dest });
}

/** 역할 정의 하나를 말로. 이름이 있는 사용자 역할도 문장은 정의에서만 만든다(이름은 표 줄 모달 제목에 쓴다). */
export function roleSentence(def: RoleDef, ctx: SentenceCtx = {}): string {
  switch (def.kind) {
    case "tidy":
      return t("brain.rs_tidy", { source: def.sourceName || t("brain.rs_inbox"), period: periodWord(def.period), at: def.at });
    case "report":
      if (def.period === "twice_daily") return t("brain.rs_report_twice_daily");
      if (def.period === "weekly") return t("brain.rs_report_weekly", { day: dayName(def.day) });
      if (def.period === "monthly") return t("brain.rs_report_monthly", { day: dayName(def.day) });
      return t("brain.rs_report_daily");
    case "folder":
      switch (def.role) {
        case "source":
          return t("brain.rs_folder_source", { name: def.name });
        case "material":
          return t("brain.rs_folder_material", { name: def.name });
        case "record":
          return t("brain.rs_folder_record", { name: def.name });
        case "wiki":
          return t("brain.rs_folder_wiki", { name: def.name });
        default:
          return def.name;
      }
    case "role": {
      const prefix = whenPrefix(def.role, ctx);
      return `${prefix}${prefix ? " " : ""}${roleBody(def.role, ctx)}`;
    }
  }
}
