import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { call } from "../../../lib/invoke";
import { t } from "../../../i18n/t";
import { habitColorCss } from "../../../lib/ui";
import { useSettingsStore } from "../../../stores/settings";
import { MonthCalendar, type CellDecor, type MonthCell } from "../../calendar/MonthCalendar";
import { monthLongLabel } from "../../home/dateFmt";
import { dayFormatter, habitCellState, habitStartDay, mdText } from "../../../briefing/cards/habitCells";
import { countAchieved, countCellState, countProgressText, isCountHabit } from "../../../briefing/cards/habitCount";
import { dayAfter, monthBounds, useHabitPeriods, useHabitRange } from "../../../briefing/hooks/useBriefingData";
import { invalidate } from "../../../briefing/requestCache";
import type { Habit, HabitPeriod } from "../../../lib/commands.gen";
import "../../../briefing/cards/habitRow.css";
import { isoLocal } from "../../../lib/dateUtils";

/**
 * 습관 편집 모달의 "기록" — 월 달력에서 지난 날(오늘 포함)을 눌러 그 날 체크를 넣고 뺀다. "전체 리셋"은 폼 푸터에 있고 refreshKey 로 이 달력을 다시 읽힌다.
 * 횟수형(하루 N회 이상/이하)은 칸에 그날 횟수를 작게 보이고 클릭 +1 · Shift+클릭/우클릭 −1(achieved 칸 채움, 이하를 넘긴 칸은 위험색).
 * 기간 표시 — 만든 날 ~ 기한(ends_on) 안의 날에는 습관 색 밑줄 띠, 기한 날에는 작은 점 표지("마감 M/D"), 달 머리 밑에 "기간 11/1 ~ 12/31"(무기한이면 "기간 11/1 ~").
 * 달 이동은 만든 달 ~ 끝 달(기한이 있으면 기한의 달, 없으면 이번 달) 안에서만.
 * 칸은 카드의 한 줄 잔디와 같은 상태·색(--habit-color). 막는 날은 서버 check_guard 와 같다 — 오늘 뒤, 만든 날 이전, 기한 뒤(이미 체크된 날은
 * 지울 수 있어야 하니 열어 둔다). 쉬는 요일은 서버가 받으므로 막지 않는다.
 * 체크는 낙관적으로 칸을 바꾸고 call() 이 실패하면(토스트는 call 이 띄운다) 되돌린다. 바뀐 뒤 habit: 캐시를 비우고 onChanged(부모 reload)를 부른다.
 */
export function HabitHistoryCalendar({ habit, onChanged, refreshKey = 0 }: { habit: Habit; onChanged: () => Promise<void> | void; refreshKey?: number }) {
  const uiLang = useSettingsStore((s) => s.uiLang) || "en";
  const weekStart = useSettingsStore((s) => s.weekStart);
  const today = isoLocal(new Date());
  const fmt = useMemo(() => dayFormatter(uiLang), [uiLang]);
  const created = habitStartDay(habit) || "0000-00-00"; // 유효 시작일(starts_on ?? 만든 날, 로컬) — 읽을 수 없으면 가드 없음
  const endsOn = habit.ends_on;
  const lastMonth = endsOn ? monthBounds(endsOn).first : monthBounds(today).first; // 달 이동의 끝 — 기한이 있으면 그 달, 없으면 이번 달
  const [month, setMonth] = useState(() => {
    const cur = monthBounds(today).first;
    return lastMonth < cur ? lastMonth : cur;
  });
  const { last } = monthBounds(month);
  const { status, history, reload, patchDay } = useHabitRange(habit.id, month, last, today);
  const byDay = useMemo(() => new Map((history?.days ?? []).map((d) => [d.day, d])), [history]);
  // 주/월 목표형이면 최근 기간별 달성 · 연속 한 줄(서버가 기간·연속을 센다 — 여기는 그린다).
  const periodsData = useHabitPeriods(habit, weekStart === "monday" ? "monday" : "sunday", today);
  const reloadPeriods = periodsData.reload;
  const counting = isCountHabit(habit);
  // 횟수형은 칸에 숫자를 쓰지 않는다 — 그날 값이 이 달의 (기록 있는 날) 최소~최대 중 어디쯤인가를 불투명도(0.3~1)로 말한다. 값은 툴팁/aria 에만.
  const [cMin, cMax] = useMemo(() => {
    const cs = (history?.days ?? []).map((d) => d.count).filter((c) => c > 0);
    return cs.length ? [Math.min(...cs), Math.max(...cs)] : [0, 0];
  }, [history]);
  const goal = habit.target_per_week != null || habit.target_per_month != null;
  const isLast = month >= lastMonth;
  const validCreated = created !== "0000-00-00";
  // 기간 글자: M/D(슬래시) — 보이는 달과 해가 다른 쪽에만 해를 붙인다(예 "2026 12/3 ~ 2027 2/4" 처럼 갈릴 때).
  const shownYear = month.slice(0, 4);
  const md = (iso: string) => (iso.slice(0, 4) === shownYear ? mdText(iso) : `${iso.slice(0, 4)} ${mdText(iso)}`);
  const periodText = validCreated
    ? endsOn
      ? t("settings.briefing_habit_period_range", { from: md(created), to: md(endsOn) })
      : t("settings.briefing_habit_period_open", { from: md(created) })
    : null;
  const isFirst = month <= monthBounds(created).first;

  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => {
    if (refreshKey > 0) {
      reloadRef.current(); // 전체 리셋 뒤
      reloadPeriods();
    }
  }, [refreshKey, reloadPeriods]);
  const changed = async () => {
    invalidate("habit:");
    reload();
    reloadPeriods();
    await onChanged();
  };
  const toggleDay = async (day: string, done: boolean) => {
    patchDay(day, done);
    try {
      await call("habit_check", { habit_id: habit.id, day, done });
    } catch {
      patchDay(day, !done); // call() 이 토스트를 띄웠다 — 칸만 되돌린다
    }
    await changed();
  };
  /** 횟수형 — 그날 횟수를 절대값으로. 낙관적 갱신 → 실패하면 이전 횟수로 되돌림. */
  const setDay = async (day: string, next: number) => {
    const prev = byDay.get(day)?.count ?? 0;
    if (next < 0 || next === prev) return;
    patchDay(day, countAchieved(habit, next), next);
    try {
      await call("habit_check", { habit_id: habit.id, day, done: next > 0, count: next });
    } catch {
      patchDay(day, countAchieved(habit, prev), prev); // call() 이 토스트를 띄웠다 — 칸만 되돌린다
    }
    await changed();
  };
  const decorate = (c: MonthCell, ctx: { today: boolean }): CellDecor => {
    const day = c.iso!;
    const d = byDay.get(day);
    const done = !!d && d.done > 0;
    const count = d?.count ?? 0;
    // 목표 습관은 안 한 날이 놓침이 아니라 free(카드와 같다) — 오늘 갚을 몫은 여기서 모르니 늘 false.
    const state = counting ? countCellState(habit, d, day, today).state : habitCellState(!!d && d.scheduled > 0, done, day, today, goal ? false : null);
    // 늘리기만 막는다(오늘 뒤·만든 날 전·기한 뒤) — 이미 기록이 있는 날은 줄이거나 비울 수 있게 연다.
    const marked = counting ? count > 0 : done;
    const blocked = day > today || (!marked && (day < created || (habit.ends_on != null && day > habit.ends_on)));
    const { date, weekday } = fmt(day);
    // 채움 하나로 통일 — 완료 = 채움(횟수형은 불투명도), 기간 밖(시작 전·종료 후)·쉬는 요일은 채움 없이 흐리게. 기간 밴드·끝 마커는 없다(기간은 머리의 "M/D ~ M/D" 글자).
    const outside = day < created || (endsOn != null && day > endsOn);
    const dim = !marked && day <= today && (outside || state === "off");
    const isEnd = endsOn === day;
    const base = blocked ? t("briefing.habit_heat_cell_off", { date, weekday }) : t("briefing.habit_check_aria", { title: habit.title, day: `${date} ${weekday}` });
    const withEnd = isEnd ? `${base} · ${t("settings.briefing_habit_period_end", { date })}` : base;
    const label = counting && count > 0 ? `${withEnd} · ${habit.count_period ? `${count}${habit.count_unit ?? ""}` : countProgressText(habit, count)}` : withEnd;
    const weight = counting && count > 0 ? (cMax === cMin ? 1 : 0.3 + (0.7 * (count - cMin)) / (cMax - cMin)) : null;
    return {
      className: `brf-hcal-cell is-${state}${ctx.today ? " is-today" : ""}${blocked ? " is-blocked" : ""}${dim ? " is-dim" : ""}`,
      data: { "data-day": day, "data-state": state, "data-weighted": weight != null ? "1" : undefined, "data-strong": weight != null && weight >= 0.6 ? "1" : undefined },
      style: weight != null ? ({ "--op": weight } as CSSProperties) : undefined,
      label,
      title: label,
      pressed: done,
      disabled: blocked,
      onActivate: (e) => (counting ? void setDay(day, count + (e.shiftKey ? -1 : 1)) : void toggleDay(day, !done)),
      onContextMenu: counting ? (e) => { e.preventDefault(); void setDay(day, count - 1); } : undefined,
    };
  };
  return (
    <section data-testid="habit-history" aria-label={t("settings.briefing_habit_history_label")} style={{ "--habit-color": habitColorCss(habit) } as CSSProperties}>
      <div className="brf-hcal" data-testid="habit-cal">
        {/* 한 줄 머리: ‹ 월 › 와 같은 줄 오른쪽에 기간. 횟수형의 +1/−1 조작 안내는 눈에 띄는 줄 대신 머리의 툴팁이다. 달력 몸통은 공용 MonthCalendar — 칸의 모양만 decorate 로 덮는다. */}
        <MonthCalendar
          year={Number(month.slice(0, 4))}
          month={Number(month.slice(5, 7))}
          label={monthLongLabel(uiLang, Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1)}
          onNavMonth={(delta) => setMonth(delta < 0 ? monthBounds(dayAfter(month, -1)).first : dayAfter(last, 1))}
          prevDisabled={isFirst}
          nextDisabled={isLast}
          headerTitle={counting ? t("settings.briefing_habit_count_hint") : undefined}
          headerAside={periodText ? <span data-testid="habit-cal-period">{periodText}</span> : undefined}
          afterHeader={periodsData.periods.length > 0 ? <PeriodsLine habit={habit} periods={periodsData.periods} streak={periodsData.streak} /> : undefined}
          selection={{ mode: "none" }}
          tone={false}
          decorate={decorate}
          gridFallback={
            history ? undefined : status === "error" ? (
              <button type="button" className="btn" onClick={reload}>
                {t("briefing.load_failed")}
              </button>
            ) : (
              <span style={{ fontSize: "var(--text-xs)", color: "var(--muted)" }}>{t("briefing.loading")}</span>
            )
          }
          testIds={{ header: "habit-cal-header", prev: "habit-cal-prev", next: "habit-cal-next", label: "habit-cal-month", cell: () => "habit-cal-cell" }}
        />
      </div>
    </section>
  );
}

/**
 * "최근 8주: ●●○● · 연속 3주" — 목표형 습관의 기간별 달성 한 줄. 점마다 title/aria 에 기간·진행·결과("11/3~11/9 3/3 달성"). 달성 = 습관 색 채움, 미달성 = 윤곽,
 * 진행 중 기간 = 점선 윤곽(채웠으면 채움 + 윤곽) — 못 채운 지난 기간도 놓침 색은 쓰지 않는다. 줄은 한 줄(nowrap).
 */
function PeriodsLine({ habit, periods, streak }: { habit: Habit; periods: HabitPeriod[]; streak: number }) {
  const cap = habit.count_period != null; // 기간 상한형 — 점 = 지킴/못 지킴, 한눈에 못 지킨 횟수
  const month = habit.target_per_month != null || habit.count_period === "month";
  const range = (p: HabitPeriod) => `${mdText(p.from)}~${mdText(p.to)}`;
  const broken = periods.filter((p) => !p.met).length;
  return (
    <div className="brf-hcal-periods" data-testid="habit-cal-periods">
      <span>{t(month ? "briefing.habit_periods_month" : "briefing.habit_periods_week", { n: periods.length })}</span>
      {cap && <span data-testid="habit-cal-summary">· {t("briefing.habit_periods_summary_max", { kept: periods.length - broken, broken })}</span>}
      <span className="brf-hcal-period-dots">
        {periods.map((p) => {
          const state = p.met ? "met" : cap ? "broken" : p.current ? "ongoing" : "miss";
          const label = cap
            ? t("briefing.habit_period_dot_max", { range: range(p), done: p.done, n: p.n, state: t(p.met ? "briefing.habit_period_kept" : "briefing.habit_period_broken") })
            : t("briefing.habit_period_dot", { range: range(p), done: p.done, n: p.n, state: t(`briefing.habit_period_${state}`) });
          return (
            <span
              key={p.from}
              role="img"
              className={`brf-hcal-period-dot is-${state}${p.current ? " is-current" : ""}`}
              data-testid="habit-cal-period-dot"
              data-state={state}
              title={label}
              aria-label={label}
            />
          );
        })}
      </span>
      {streak > 0 && (
        <span data-testid="habit-cal-streak">
          · {t(cap ? (month ? "briefing.habit_streak_kept_months" : "briefing.habit_streak_kept_weeks") : month ? "briefing.habit_streak_months" : "briefing.habit_streak_weeks", { n: streak })}
        </span>
      )}
    </div>
  );
}
