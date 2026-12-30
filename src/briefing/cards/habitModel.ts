// 습관 줄의 순수 계산 — 본체 브리프 카드(HabitsCard)와 폰(MobileHabitsTab·브리프 오늘 습관)이 같은 값을 쓴다(한 곳).
// 화면(마크업·제스처)은 각자 두고 "무엇이 목표인가·오늘 상태는 무엇인가·무엇이 남았나" 만 여기서 정한다.
import type { HabitWeek } from "../../lib/commands.gen";
import { habitCellState, type HabitCellState } from "./habitCells";

export type HabitRow = HabitWeek["rows"][number];

/** 주 N회·월 N회 목표 습관인가 — 서버 계약상 둘은 배타라 한쪽만 값이 있다. */
export const goalOf = (r: HabitRow): { n: number; unit: "week" | "month" } | null =>
  r.habit.target_per_week != null ? { n: r.habit.target_per_week, unit: "week" } : r.habit.target_per_month != null ? { n: r.habit.target_per_month, unit: "month" } : null;

/** 목표 습관이면 "오늘 갚아야 하는가"(due_today), 아니면 null — habitCellState 의 goalDue. */
export const goalDueOf = (r: HabitRow): boolean | null => (goalOf(r) ? r.due_today : null);

/** 오늘 칸의 상태 — 체크 버튼의 모양(완료/쉬는 날/열림)을 정한다. */
export function todayStateOf(row: HabitRow, today: string): HabitCellState {
  const d = row.days.find((x) => x.day === today);
  return d ? habitCellState(d.scheduled, d.done, d.day, today, goalDueOf(row)) : "off";
}

/** 오늘 기준 정렬 순위 — 0 할 것(열림·놓침) · 1 해도 되는 날(덤·여유·예정) · 2 쉬는 날 · 3 오늘 끝냄. */
const TODAY_RANK: Record<HabitCellState, number> = { open: 0, missed: 0, free: 1, spare: 1, upcoming: 1, off: 2, done: 3 };
export function sortByToday(rows: HabitRow[], today: string): HabitRow[] {
  return rows
    .map((row, i) => ({ row, i, rank: TODAY_RANK[todayStateOf(row, today)] }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.row);
}

/** 오늘 아직 할 것(열림·놓침) — 일반 습관만(D-day 제외). 브리프의 "오늘 남은 습관"이 쓴다. */
export const remainingToday = (rows: HabitRow[], today: string): HabitRow[] =>
  sortByToday(rows.filter((r) => r.habit.kind !== "dday"), today).filter((r) => TODAY_RANK[todayStateOf(r, today)] === 0);

/** 평생 달성률 퍼센트 — 해야 하는 날이 아직 없으면 null. */
export const lifetimePct = (r: HabitRow): number | null => (r.lifetime_rate == null ? null : Math.round(r.lifetime_rate * 100));
