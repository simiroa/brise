import { t } from "../../i18n/t";
import type { Habit, HabitHistoryDay } from "../../lib/commands.gen";
import { habitCellState, type HabitCellState } from "./habitCells";

/**
 * 횟수형 습관(하루 N회 이상/이하) 화면 규칙 — 판정의 진실은 서버(repo::habits::day_achieved)다. 여기 countAchieved 는 낙관적 갱신이 서버를
 * 기다리는 동안 쓰는 거울일 뿐이고, 체크 뒤 재조회가 서버 값으로 덮는다.
 */
export const isCountHabit = (h: Pick<Habit, "count_target">): boolean => h.count_target != null;
/** 기간 상한형(주 N회 이하·월 N회 이하) — count_target 이 그 기간 합계의 상한. 판정(합계 <= N)은 서버 한 곳, 여기는 글자·표시용. */
export const isPeriodMax = (h: Pick<Habit, "count_target" | "count_period">): boolean => h.count_target != null && h.count_period != null;
export const isMaxHabit = (h: Pick<Habit, "count_target" | "count_dir">): boolean => h.count_target != null && h.count_dir === "max";

/** 이상 = count >= 목표, 이하 = count <= 목표(기록 없는 날 = 0 → 이하는 달성). */
export function countAchieved(h: Pick<Habit, "count_target" | "count_dir" | "count_period">, count: number): boolean {
  if (h.count_target == null || h.count_period != null) return count > 0; // 기간 상한형은 하루 판정이 없다 — 그날 발생이 있었나
  return h.count_dir === "max" ? count <= h.count_target : count >= h.count_target;
}

const unitOf = (h: Pick<Habit, "count_unit">) => h.count_unit ?? "";

/** "하루 8잔 이상" / "하루 3잔 이하". */
export function countGoalText(h: Pick<Habit, "count_target" | "count_dir" | "count_unit" | "count_period">): string {
  if (h.count_period) return t(h.count_period === "month" ? "briefing.habit_count_goal_max_month" : "briefing.habit_count_goal_max_week", { n: h.count_target ?? 0, unit: unitOf(h) });
  return t(h.count_dir === "max" ? "briefing.habit_count_goal_max" : "briefing.habit_count_goal_min", { n: h.count_target ?? 0, unit: unitOf(h) });
}

/** 스테퍼 글자 "5/8잔". */
export const countProgressText = (h: Pick<Habit, "count_target" | "count_unit">, count: number): string => `${count}/${h.count_target ?? 0}${unitOf(h)}`;

export type CountCellState = HabitCellState | "partial" | "over" | "weighted" | "weighted_over";

/**
 * 횟수형의 잔디·달력 칸 상태 — 달성이면 done(채움), 이하를 넘기면 over(위험색), 이상인데 일부만 했으면 partial(fill 25~99%, 습관 색이 비율만큼),
 * 그 밖에는 체크형과 같은 habitCellState(off·open·missed·upcoming). 서버가 준 done(=달성)·count 만 읽는다.
 */
export function countCellState(h: Habit, d: HabitHistoryDay | undefined, day: string, today: string): { state: CountCellState; fill?: number } {
  const base = habitCellState(!!d && d.scheduled > 0, !!d && d.done > 0, day, today, null);
  if (h.count_period) return { state: base }; // 기간 상한형 — 하루 칸은 발생 여부뿐(기간 판정은 서버)
  const count = d?.count ?? 0;
  const target = h.count_target ?? 1;
  if (h.count_dir === "max") return base !== "done" && count > target ? { state: "over" } : { state: base };
  if (base === "missed" || base === "open") {
    if (count > 0) return { state: "partial", fill: Math.round(25 + (75 * count) / target) };
  }
  return { state: base };
}

/** 칸 툴팁 둘째 줄 — "5잔 / 목표 8잔 이상" · "초과 · 5잔 / 목표 3잔 이하". 아직 안 온 날·해당 없음은 null(체크형 글자를 쓴다). */
export function countTip(h: Habit, d: HabitHistoryDay | undefined, state: CountCellState): string | null {
  if (state === "upcoming" || state === "off") return null;
  const p = { count: d?.count ?? 0, n: h.count_target ?? 0, unit: unitOf(h) };
  if (state === "over") return t("briefing.habit_count_tip_over", p);
  return t(h.count_dir === "max" ? "briefing.habit_count_tip_max" : "briefing.habit_count_tip_min", p);
}
