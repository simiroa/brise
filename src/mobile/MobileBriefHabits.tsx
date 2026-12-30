import { remainingToday } from "../briefing/cards/habitModel";
import { countAchieved, isCountHabit } from "../briefing/cards/habitCount";
import { todayHabitStats, useHabitWeek } from "../briefing/hooks/useBriefingData";
import { t } from "../i18n/t";
import { habitColorCss } from "../lib/ui";

const MAX_ROWS = 5;

/**
 * 브리프 계획 구간 맨 위 "오늘 남은 습관" — 습관 탭과 같은 데이터(useHabitWeek)·같은 낙관적 체크(toggle, 실패 롤백은 훅이 가진다)·같은 계산(habitModel).
 * 남은 것이 없으면(전부 끝냈거나 습관이 없으면) 카드를 그리지 않는다 — 상세·편집은 습관 탭.
 */
export function MobileBriefHabits({ today, weekStart, offline }: { today: string; weekStart: "monday" | "sunday"; offline: boolean }) {
  const { week, toggle } = useHabitWeek(today, weekStart, !offline);
  if (offline || !week) return null;
  const left = remainingToday(week.rows, today);
  if (left.length === 0) return null;
  const stats = todayHabitStats(week);
  return (
    <section className="mobile-card" aria-label={t("briefing.habits_title")} data-testid="brief-habits-card">
      <h2 className="mobile-card-sub">
        {t("briefing.habits_title")} <b>{stats.done}</b>/{stats.total}
      </h2>
      {left.slice(0, MAX_ROWS).map((row) => {
        const d = row.days.find((x) => x.day === today);
        return (
          <div key={row.habit.id} className="mobile-line">
            <span className="mobile-row mobile-row--card mobile-habit-brief-title" style={{ borderInlineStartColor: habitColorCss(row.habit) }}>
              <span className="mobile-row-title">
                <span>{row.habit.title}</span>
              </span>
            </span>
            <button
              type="button"
              className="mobile-iconbtn"
              data-testid={`brief-habit-check-${row.habit.id}`}
              aria-pressed={!!d?.done}
              aria-label={t("briefing.habit_check_today_aria", { title: row.habit.title })}
              disabled={!d}
              onClick={() =>
                d && (isCountHabit(row.habit) ? void toggle(row.habit.id, d.day, countAchieved(row.habit, d.count + 1), d.count + 1) : void toggle(row.habit.id, d.day, !d.done))
              }
            >
              <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 12.5l4.2 4.2L19 7" />
              </svg>
            </button>
          </div>
        );
      })}
    </section>
  );
}
