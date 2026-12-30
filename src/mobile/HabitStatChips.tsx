import { isPeriodMax } from "../briefing/cards/habitCount";
import { goalOf, lifetimePct } from "../briefing/cards/habitModel";
import { t } from "../i18n/t";
import type { HabitWeekRow } from "../lib/commands.gen";

/** 통계 칩 — 지금 있는 지표만(연속·이번 주/달·평생). 모양 = `--pill`(알약, 목업 A). 타일(B)은 CSS 에 `--tile` 규칙을 더하고 이 클래스만 바꾸면 된다. */

export function HabitStatChips({ row }: { row: HabitWeekRow }) {
  const h = row.habit;
  const month = h.target_per_month != null || h.count_period === "month";
  const week = h.target_per_week != null || h.count_period === "week";
  const streakVal = month ? t("briefing.habit_streak_months_short", { n: row.streak }) : week ? t("briefing.habit_streak_weeks_short", { n: row.streak }) : t("mobileHabit.stat_days", { n: row.streak });
  const chips: { key: string; label: string; value: string }[] = [{ key: "streak", label: t("mobileHabit.stat_streak"), value: streakVal }];
  const goal = goalOf(row);
  if (goal) chips.push({ key: goal.unit, label: t(goal.unit === "month" ? "mobileHabit.stat_month" : "mobileHabit.stat_week"), value: `${row.goal_done}/${goal.n}` });
  else if (!isPeriodMax(h)) chips.push({ key: "week", label: t("mobileHabit.stat_week"), value: `${row.done_count}/${row.scheduled_count}` });
  const life = lifetimePct(row);
  if (life != null) chips.push({ key: "life", label: t("mobileHabit.stat_lifetime"), value: `${life}%` });
  return (
    <div className="mobile-habit-chips mobile-habit-chips--pill" data-testid={`habit-chips-${h.id}`}>
      {chips.map((c) => (
        <span key={c.key} data-chip={c.key}>{c.label} <b>{c.value}</b></span>
      ))}
    </div>
  );
}
