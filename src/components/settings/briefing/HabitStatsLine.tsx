import { t } from "../../../i18n/t";
import type { Habit, HabitHistory, HabitWeekRow } from "../../../lib/commands.gen";
import { addDaysIso } from "../../home/dateFmt";
import { useHabitRange, useHabitWeek } from "../../../briefing/hooks/useBriefingData";
import { useSettingsStore } from "../../../stores/settings";

/**
 * 습관 고치기 모달의 통계 한 줄 — "n일 연속 · 지난 30일 n% · 평생 n%"(PLAN-2026-12-02-body-first-for-mobile B2, 목업 §32).
 * 연속·평생은 habit_week 행 그대로(카드 툴팁과 같은 값), 30일은 habit_history(이 습관, 오늘-29..오늘)를 여기서 센다 — 백엔드 변경 없음.
 * 주/월 N회·기간 상한형은 날마다 할 필요가 없어 30일 비율이 뜻이 없다 → 연속(주·개월)과 평생만.
 */
const isPeriodGoal = (h: Habit) => h.target_per_week != null || h.target_per_month != null || h.count_period != null;

/** 30일 달성률 — 체크할 수 있던 날 중 한 날. 오늘을 아직 안 했으면 분모에서 뺀다(평생 달성률과 같은 규칙 — 아침에 비율이 떨어져 보이지 않게). */
export function rate30(history: HabitHistory | null, today: string): number | null {
  let done = 0;
  let due = 0;
  for (const d of history?.days ?? []) {
    if (d.scheduled === 0 || (d.day === today && d.done === 0)) continue;
    due++;
    if (d.done > 0) done++;
  }
  return due === 0 ? null : done / due;
}

export function statsParts(habit: Habit, row: HabitWeekRow | undefined, r30: number | null): string[] {
  const pct = (r: number) => `${Math.round(r * 100)}%`;
  const parts: string[] = [];
  if (row && row.streak > 0) {
    const key = habit.target_per_month != null || habit.count_period === "month" ? "briefing.habit_streak_months" : isPeriodGoal(habit) ? "briefing.habit_streak_weeks" : "briefing.habit_streak";
    parts.push(t(key, { n: row.streak }));
  }
  if (!isPeriodGoal(habit) && r30 != null) parts.push(t("settings.briefing_habit_rate30", { p: pct(r30) }));
  if (row?.lifetime_rate != null) parts.push(t("settings.briefing_habit_rate_life", { p: pct(row.lifetime_rate) }));
  return parts;
}

export function HabitStatsLine({ habit, today }: { habit: Habit; today: string }) {
  const weekStart = useSettingsStore((s) => s.weekStart);
  const { week } = useHabitWeek(today, weekStart);
  const from = addDaysIso(today, -29) ?? today;
  const { history } = useHabitRange(habit.id, from, today, today, !isPeriodGoal(habit));
  const parts = statsParts(habit, week?.rows?.find((r) => r.habit.id === habit.id), rate30(history, today));
  if (parts.length === 0) return null;
  return (
    <div className="hf-note" data-testid="habit-stats-line">
      {parts.join(" · ")}
    </div>
  );
}
