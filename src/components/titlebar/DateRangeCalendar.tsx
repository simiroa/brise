/**
 * 날짜 칩 팝오버의 달력 — 공용 MonthCalendar(range 모드)에 이 팝오버만의 덧그림(관련 날짜 점·예보)을 꽂는 얇은 어댑터.
 * 끌기/클릭 판정은 순수 상태기 dateRangePicker.ts, 격자·요일 색·오늘 표시는 MonthCalendar 한 곳이다
 * (docs/DASHBOARD.md §2 redesign 2026-08-01, 격자 합치기 2026-11-09). 보는 달·초안은 DateBadge 가 들고 있는 제어 컴포넌트.
 */
import { useMemo } from "react";
import { MonthCalendar } from "../calendar/MonthCalendar";
import type { EventDate, EventEnd } from "./eventDate";
import type { PickResult, RangePhase } from "./dateRangePicker";
import type { DailyForecast } from "../../lib/weather";

export function DateRangeCalendar({
  viewYear,
  viewMonth,
  onNavMonth,
  start,
  end,
  phase,
  onChange,
  relatedDates,
  forecast = null,
}: {
  viewYear: number;
  viewMonth: number; // 1-12
  onNavMonth: (delta: number) => void;
  start: EventDate;
  end: EventEnd;
  phase: RangePhase;
  onChange: (next: PickResult) => void;
  /** ISO "YYYY-MM-DD" dates to mark with a small dot (related dates, distinct from the start/end accent circle). */
  relatedDates?: string[];
  /** Per-day weather icon, same DailyForecast as the home calendar; null when weather is off or unavailable. */
  forecast?: DailyForecast | null;
}) {
  const relatedSet = useMemo(() => new Set(relatedDates ?? []), [relatedDates]);
  return (
    <MonthCalendar
      year={viewYear}
      month={viewMonth}
      onNavMonth={onNavMonth}
      selection={{ mode: "range", start, end, phase, onChange }}
      dotDates={relatedSet}
      forecast={forecast}
      decorate={(c) => (c.iso && relatedSet.has(c.iso) ? { data: { "data-related": true } } : null)}
      testIds={{
        root: "date-range-calendar",
        prev: "range-cal-prev",
        next: "range-cal-next",
        label: "range-cal-month-label",
        cell: (c) => `range-day-${c.year}-${c.month}-${c.day}`,
        weather: (c) => `range-day-weather-${c.year}-${c.month}-${c.day}`,
      }}
    />
  );
}
