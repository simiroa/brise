import type { Habit } from "../../../lib/commands.gen";
import { pad2 } from "../../../lib/dateUtils";
import { addDaysIso } from "../../home/dateFmt";

/**
 * 습관 추가·수정 폼의 순수 모델 — PC(`HabitForm`)와 모바일(`MobileHabitSheet`)이 같은 판정·검증·저장 페이로드 조립을 공유한다
 * (원칙: 유사 기능은 같은 관문, 두 번째 구현 금지).
 */

/** weekday_mask: 비트0=월..비트6=일 고정(사용자 weekStart 와 무관). 기본 = 매일. */
export const ALL_DAYS = 0b1111111;

/** 체크 주기 — daily 일간 · week 주간 · month 월간. */
export type Cycle = "daily" | "week" | "month";
/** 완료 조건 방향 — min 이상 · max 이하(상한). */
export type Dir = "min" | "max";
/** 목표 유형 — 체크 | D-day 두 개뿐. */
export type KindSel = "check" | "dday";
export type PeriodSel = "none" | "set";

export const TIMES_OF_DAY = ["any", "morning", "evening"] as const;
export type TimeOfDay = (typeof TIMES_OF_DAY)[number];
export const asTimeOfDay = (v: string | null | undefined): TimeOfDay =>
  v && (TIMES_OF_DAY as readonly string[]).includes(v) ? (v as TimeOfDay) : "any";

export const TOD_LABEL: Record<TimeOfDay, string> = {
  any: "settings.briefing_habit_time_any",
  morning: "settings.briefing_habit_time_morning",
  evening: "settings.briefing_habit_time_evening",
};

export interface FormState {
  id?: string;
  title: string;
  /** 요일 반복 마스크 — 일반 일간 체크만 편집한다(그 밖은 저장된 값을 그대로 지니거나 전체). */
  weekdayMask: number;
  icon: string | null;
  hue: number | null;
  timeOfDay: TimeOfDay;
  kind: KindSel;
  /** 체크의 주기·방향·N·단위 — 저장 모델로의 대응은 toPayload(아래) 한 곳. */
  cycle: Cycle;
  dir: Dir;
  n: number;
  unit: string;
  /** 저장된 습관이 횟수형(count_target)이었나 — 일간·이상·N=1 이어도 횟수형이면 체크 칩으로 바꾸지 않는다(기존 값 그대로 열리고 저장된다). */
  wasCount: boolean;
  /** 기한 "YYYY-MM-DD"(그날 포함) — "" = 없음. D-day 에서는 목표일. */
  endsOn: string;
  /** "기간 설정"을 골라 시작·종료 입력이 펼쳐졌나. */
  endsOpen: boolean;
  /** 시작일 "YYYY-MM-DD" 확정값(""=기본: 새 습관은 오늘, 기존 습관은 지금의 시작=만든 날) · 입력 중 글자 · 확정 실패 이유. */
  startsOn: string;
  startsDraft: string;
  startsError: "invalid" | "range" | null;
  /** 기한 입력 칸의 글자(확정 전) — 블러/Enter 에서 endsOn 으로 확정한다. */
  endsDraft: string;
  /** 확정 실패 이유 — 날짜가 아님 / 오늘보다 앞. 입력은 그대로 두고 고치게 한다. */
  endsError: "invalid" | "past" | null;
  /** 알림 시각 로컬 "HH:MM" — "" = 알림 없음. */
  remindAt: string;
  /** D-day 알림을 목표일 며칠 전에 보낼지(0 = 당일, 1 = 전날, 2 = 2일 전) — 복수 선택. */
  remindDays: number[];
}

export const DEFAULT_REMIND = "21:00";

// 폼 상태에서 갈라지는 다섯 모양 — 저장 모델과의 대응(toPayload)·미리보기·컨트롤 노출이 모두 이 판정 하나를 쓴다.
export const isDday = (f: FormState): boolean => f.kind === "dday";
/** 일반 일간 체크 = 매일(또는 요일 반복) 체크 칩 — N=1 이상. */
export const isPlain = (f: FormState): boolean =>
  f.kind === "check" && f.cycle === "daily" && f.dir === "min" && f.n === 1 && !f.wasCount;
/** 일간 횟수형(하루 N회 이상/이하). */
export const isDailyCount = (f: FormState): boolean => f.kind === "check" && f.cycle === "daily" && !isPlain(f);
/** 주/월 N회 이상 — 기존 target_per_week/month(체크한 날 수). */
export const isPeriodMin = (f: FormState): boolean => f.kind === "check" && f.cycle !== "daily" && f.dir === "min";
/** 주/월 N회 이하(상한) — count_target + count_period(발생마다 기록, 기간 합계 <= N 이면 지킴). */
export const isPeriodMaxF = (f: FormState): boolean => f.kind === "check" && f.cycle !== "daily" && f.dir === "max";
export const isCounted = (f: FormState): boolean => isDailyCount(f) || isPeriodMaxF(f);
/** 단위 입력 — N>1 인 횟수성(일간, 주/월 이하)에서만. */
export const showUnit = (f: FormState): boolean => isCounted(f) && f.n > 1;
/** 아이콘을 고르지 않았을 때 쓰는 종류별 기본 글리프 — 버튼에 보이고, 저장하면 그대로 보낸다(새 항목이 아이콘 없이 저장되지 않게). */
export const DEFAULT_ICON = { check: "✅", count: "🔢", dday: "📅" } as const;
export const iconKind = (f: FormState): keyof typeof DEFAULT_ICON => (isDday(f) ? "dday" : isCounted(f) ? "count" : "check");

export const NEW_FORM: FormState = {
  title: "",
  weekdayMask: ALL_DAYS,
  icon: null,
  hue: null,
  timeOfDay: "any",
  kind: "check",
  cycle: "daily",
  dir: "min",
  n: 1,
  unit: "",
  wasCount: false,
  endsOn: "",
  endsOpen: false,
  startsOn: "",
  startsDraft: "",
  startsError: null,
  endsDraft: "",
  endsError: null,
  remindAt: "",
  remindDays: [0],
};

/**
 * 기한 글자 → "YYYY-MM-DD". 네이티브 date 입력은 OS 달력을 따로 띄워서 금지(오너 2026-09-07/08, NoteDatesList·DateBadge 주석) —
 * 글자로 받고 YYYY-MM-DD · YYYY.MM.DD · YYYYMMDD 를 다 받는다. 실제 달력에 있는 날인지(2월 30일 등 거부)와 오늘 이후인지를 본다.
 * `keep` = 이미 저장된 기한과 같은 값이면 과거여도 통과(종료된 습관을 안 건드리고 저장할 수 있게).
 */
export function parseDeadline(text: string, todayIso: string, keep: string): { iso: string } | { error: "invalid" | "past" } {
  const m = text.trim().match(/^(\d{4})[-.](\d{1,2})[-.](\d{1,2})$/) ?? text.trim().match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return { error: "invalid" };
  const iso = `${m[1]}-${pad2(Number(m[2]))}-${pad2(Number(m[3]))}`;
  if (addDaysIso(iso, 0) !== iso) return { error: "invalid" }; // Date.UTC 가 넘치는 날(2월 30일)은 되돌아오지 않는다
  if (iso < todayIso && iso !== keep) return { error: "past" };
  return { iso };
}

/** 시작일 글자 → "YYYY-MM-DD"(과거도 허용 — 지난 날부터 시작해 기록을 채울 수 있다). 같은 글자 형식(YYYY-MM-DD · YYYY.MM.DD · YYYYMMDD). */
export function parseStartDay(text: string): { iso: string } | { error: "invalid" } {
  const m = text.trim().match(/^(\d{4})[-.](\d{1,2})[-.](\d{1,2})$/) ?? text.trim().match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return { error: "invalid" };
  const iso = `${m[1]}-${pad2(Number(m[2]))}-${pad2(Number(m[3]))}`;
  return addDaysIso(iso, 0) === iso ? { iso } : { error: "invalid" };
}

/** n 개월 뒤(말일로 자른다 — 1월 31일 + 1개월 = 2월 말일). */
export function addMonthsIso(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${pad2(nm)}-${pad2(Math.min(d, last))}`;
}

export const popcount = (mask: number): number => [0, 1, 2, 3, 4, 5, 6].filter((b) => (mask & (1 << b)) !== 0).length;

/** N 의 상한 — 주 N회 이상은 고른 요일 수, 월 N회 이상은 min(31, 요일 수 × 4)(한 달엔 각 요일이 최소 4번 있다. 서버도 같은 규칙으로 거부한다). 횟수성(일간·이하)은 99. */
export const maxN = (f: FormState): number =>
  isPeriodMin(f) ? (f.cycle === "week" ? popcount(f.weekdayMask) : Math.min(31, popcount(f.weekdayMask) * 4)) : 99;

/** 주기·방향이 바뀌어 N 이 상한을 넘으면 낮춘다. */
export const clampN = (f: FormState): number => (Number.isFinite(f.n) ? Math.max(1, Math.min(f.n, maxN(f))) : f.n);

export interface HabitPayload {
  weekday_mask: number;
  target_per_week?: number;
  target_per_month?: number;
  count_target?: number;
  count_dir?: string;
  count_unit?: string;
  count_period?: string;
  remind_days_before?: string;
}

/** 폼 → 저장 모델 한 곳 — 일간 N=1 이상 = 체크 칩, 일간 N>1(또는 이하) = 횟수형, 주간/월간 이상 = target_per_week/month, 주간/월간 이하 = count_target + count_period. */
export function toPayload(f: FormState): HabitPayload {
  if (isDday(f)) {
    const days = [...new Set(f.remindDays.length ? f.remindDays : [0])].sort((a, b) => b - a);
    return { weekday_mask: ALL_DAYS, remind_days_before: f.remindAt ? days.join(",") : undefined };
  }
  const counted = isCounted(f);
  return {
    // 횟수형·주기 상한형은 요일 마스크가 전체(서버 규약), 일반 일간·주/월 이상은 고른(또는 저장돼 있던) 요일.
    weekday_mask: counted ? ALL_DAYS : f.weekdayMask,
    target_per_week: isPeriodMin(f) && f.cycle === "week" ? f.n : undefined,
    target_per_month: isPeriodMin(f) && f.cycle === "month" ? f.n : undefined,
    count_target: counted ? f.n : undefined,
    count_dir: counted ? f.dir : undefined,
    count_unit: counted ? f.unit.trim() || undefined : undefined,
    count_period: isPeriodMaxF(f) ? f.cycle : undefined,
  };
}

/** 저장된 습관 → 폼 값 — toPayload 의 거울(왕복해도 같은 값으로 열린다). */
export function formFromHabit(h: Habit): FormState {
  const counted = h.count_target != null;
  const cycle: Cycle =
    h.count_period === "week" || h.count_period === "month"
      ? h.count_period
      : counted
        ? "daily"
        : h.target_per_week != null
          ? "week"
          : h.target_per_month != null
            ? "month"
            : "daily";
  const remindDays = (h.remind_days_before ?? "")
    .split(",")
    .map((v) => Number(v.trim()))
    .filter((v) => Number.isInteger(v) && v >= 0 && v <= 30);
  return {
    id: h.id,
    title: h.title,
    weekdayMask: h.weekday_mask,
    icon: h.icon,
    hue: h.hue,
    timeOfDay: asTimeOfDay(h.time_of_day),
    kind: h.kind === "dday" ? "dday" : "check",
    cycle,
    dir: counted ? (h.count_dir === "max" ? "max" : "min") : "min",
    n: h.count_target ?? h.target_per_week ?? h.target_per_month ?? 1,
    unit: h.count_unit ?? "",
    wasCount: counted && h.count_period == null,
    endsOn: h.ends_on ?? "",
    endsOpen: !!h.ends_on || !!h.starts_on,
    startsOn: h.starts_on ?? "",
    startsDraft: h.starts_on ?? "",
    startsError: null,
    endsDraft: h.ends_on ?? "",
    endsError: null,
    remindAt: h.remind_at ?? "",
    remindDays: remindDays.length ? remindDays : [0],
  };
}

export interface HabitSaveFields extends HabitPayload {
  title: string;
  icon: string;
  hue: number | undefined;
  time_of_day: TimeOfDay;
  ends_on: string | undefined;
  remind_at: string | undefined;
  kind: "dday" | "habit" | undefined;
  starts_on: string | undefined;
}

/**
 * PC(`HabitForm`)와 모바일(`MobileHabitSheet`)이 같은 입력으로 동일한 `habit_create`/`habit_update` 필드를 조립하는 단일 관문.
 * - 아이콘 미선택 시 종류별 기본 글리프(`DEFAULT_ICON`)를 채운다.
 * - 종류(`kind`)는 D-day 이거나 기존 D-day 를 체크로 바꿀 때만 보낸다(습관 호출은 옛 모양 그대로).
 */
export function buildHabitSaveFields(
  form: FormState,
  initial: FormState,
  resolved: { title: string; endsOn?: string; startsOn?: string },
): HabitSaveFields {
  const payload = toPayload(form);
  const dday = isDday(form);
  return {
    title: resolved.title,
    weekday_mask: payload.weekday_mask,
    icon: form.icon?.trim() || DEFAULT_ICON[iconKind(form)],
    hue: form.hue ?? undefined,
    time_of_day: form.timeOfDay,
    target_per_week: payload.target_per_week,
    target_per_month: payload.target_per_month,
    ends_on: resolved.endsOn || undefined,
    remind_at: form.remindAt || undefined,
    kind: dday ? "dday" : isDday(initial) ? "habit" : undefined,
    count_target: payload.count_target,
    count_dir: payload.count_dir,
    count_unit: payload.count_unit,
    count_period: payload.count_period,
    remind_days_before: payload.remind_days_before,
    starts_on: resolved.startsOn,
  };
}
