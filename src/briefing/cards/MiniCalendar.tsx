import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n/t";
import { useSettingsStore } from "../../stores/settings";
import { buildMonthCells, shiftMonth } from "../../components/leftpanel/expanded/calendarGrid";
import { useHolidayMap } from "../../lib/calendarDay";
import { MonthCalendar } from "../../components/calendar/MonthCalendar";
import { reportFallback } from "../../lib/diag";
import { weatherLabelKey } from "../../lib/weather";
import type { HabitWeek } from "../../lib/commands.gen";
import { ddayDaysFrom } from "../../lib/ddayDays";
import { useBriefingWeather, useHabitRange } from "../hooks/useBriefingData";
import { useMonthCalendar } from "../hooks/useMonthCalendar";
import { habitTintLevel } from "./habitCells";

/**
 * 작은 월 달력(PLAN-2026-10-19 §12.1 Q3 — "달력은 작게라도 있는 게 좋다"). 일정 있는 날에 점, 날짜를
 * 누르면 왼쪽 축이 그날로 간다(Q2 의 '날짜 바꾸기 쉽게'와 같은 길). 점은 **노트 일정만** — 요일 반복
 * 루틴까지 세면 평일마다 점이 찍혀 아무 말도 안 하게 된다. 보는 달은 축의 날짜를 따라간다.
 *
 * 날짜 이동 도구에 두 겹이 더 얹힌다(오너 2026-11-05 — 별도 12주 잔디 카드는 만들지 않는다):
 *  ① 습관 달성 농도 — 칸 배경 틴트(4단계). 그 달 합산 기록을 **한 번** 읽는다(useHabitRange(null) = 서버 합산 history, 칸마다 호출 없음).
 *     분모 규칙(dday 제외·목표 습관은 체크한 날만·미래 칸은 없음)은 서버/habitCells 한 곳이다. 툴팁·aria 에 "완료 n/m".
 *  ② 예보가 있는 날(오늘부터)의 모서리 날씨 아이콘 — 기존 useBriefingWeather(공유 캐시, 새 네트워크 경로 없음) 일별 값. 하루 대표 코드는
 *     fetchDailyForecast 의 규칙 그대로(그날 가장 나쁜 코드)이고 색·아이콘은 weatherCodeToVisual. 날씨를 끄면(regionEnabled) 데이터가 없어 아이콘도 없다.
 */
export function MiniCalendar({
  day,
  todayIso,
  onPick,
  habitWeek = null,
}: {
  day: string;
  todayIso: string;
  onPick: (day: string) => void;
  /** 습관 주간(체크할 때마다 새 객체) — 바뀌면 이 달 농도를 다시 읽는다. */
  habitWeek?: HabitWeek | null;
}) {
  const uiLang = useSettingsStore((s) => s.uiLang);
  const weekStart = useSettingsStore((s) => s.weekStart) === "monday" ? "monday" : "sunday";
  const axisYear = Number(day.slice(0, 4));
  const axisMonth = Number(day.slice(5, 7)) - 1;
  const [view, setView] = useState({ year: axisYear, month: axisMonth });
  useEffect(() => setView({ year: axisYear, month: axisMonth }), [axisYear, axisMonth]);

  const days = useMemo(() => buildMonthCells(view.year, view.month + 1, weekStart).flatMap((c) => (c?.iso ? [c.iso] : [])), [view, weekStart]);
  const { byDay } = useMonthCalendar(days);
  const holidays = useHolidayMap([view.year]);
  const eventDays = useMemo(() => new Set(days.filter((d) => (byDay[d] ?? []).some((e) => e.kind === "event"))), [days, byDay]);
  // 이 달 전체 합산 기록 한 번(오늘 뒤는 훅이 오늘로 자른다 — 미래 칸은 데이터가 없어 틴트도 없다).
  const habitRange = useHabitRange(null, days[0] ?? todayIso, days[days.length - 1] ?? todayIso, todayIso);
  const habitByDay = useMemo(() => new Map((habitRange.history?.days ?? []).map((d) => [d.day, d])), [habitRange.history]);
  const reloadHabits = habitRange.reload;
  const firstWeek = useRef(true);
  useEffect(() => {
    if (firstWeek.current) {
      firstWeek.current = false;
      return;
    }
    reloadHabits(); // 카드·축 표지에서 체크하면 농도가 따라온다(toggle 이 habit: 캐시를 이미 비웠다)
  }, [habitWeek, reloadHabits]);
  // 날씨 — 실패는 조용히 아이콘만 없다(기록은 남긴다).
  const weather = useBriefingWeather();
  const dailyWx = useMemo(() => new Map((weather.data?.daily?.time ?? []).map((d, i) => [d, i] as const)), [weather.data]);
  const reportedWx = useRef(false);
  useEffect(() => {
    if (weather.status === "error" && !reportedWx.current) {
      reportedWx.current = true;
      reportFallback("briefing", "minical_weather_unavailable", "icons hidden");
    }
  }, [weather.status]);
  // D-day 목표일(W12 D4) — 이미 읽어 둔 습관 주간의 목표 행에서(새 조회 없음). 칸을 누르면 그 날로 가는 건 기존 onPick 그대로다.
  const ddays = useMemo(() => ddayDaysFrom(habitWeek?.rows), [habitWeek]);
  const fullDay = new Intl.DateTimeFormat(uiLang || "en", { month: "long", day: "numeric", weekday: "long", timeZone: "UTC" });

  return (
    <div data-testid="brf-mini-cal" role="group" aria-label={t("briefing.calendar_title")} className="brf-mini-cal">
      <MonthCalendar
        year={view.year}
        month={view.month + 1}
        onNavMonth={(d) => setView((v) => shiftMonth(v.year, v.month, d))}
        selection={{ mode: "single", selected: day, onPick }}
        dotDates={eventDays}
        forecast={weather.data?.daily ?? null}
        testIds={{ cell: (c) => `brf-cal-day-${c.iso}`, weather: () => "brf-cal-wx", dot: "brf-cal-dot" }}
        decorate={(c) => {
          const iso = c.iso!;
          const has = eventDays.has(iso);
          // 오늘까지만 농도 — 미래·기록 없는 칸은 0.
          const h = iso <= todayIso ? habitByDay.get(iso) : undefined;
          const level = h ? habitTintLevel(h.done, h.scheduled) : 0;
          const habitText = h && h.scheduled > 0 ? t("briefing.cal_habit_done", { n: h.done, m: h.scheduled }) : "";
          const wi = iso >= todayIso ? dailyWx.get(iso) : undefined;
          const code = wi !== undefined ? weather.data?.daily?.weatherCode[wi] : undefined;
          const wxText = code !== undefined ? t(weatherLabelKey(code)) : "";
          const dd = ddays.get(iso);
          const ddText = dd ? t("home.cal_dday_mark", { title: dd.map((m) => m.title).join(", ") }) : "";
          const tip = [habitText, wxText, ddText].filter(Boolean).join(" · ");
          const name = holidays.get(iso);
          return {
            data: { "data-tint": level || undefined },
            title: tip || undefined,
            label: `${fullDay.format(new Date(`${iso}T00:00:00Z`))}${has ? ` · ${t("briefing.cal_has_events")}` : ""}${name ? ` · ${name}` : ""}${habitText ? ` · ${habitText}` : ""}${wxText ? ` · ${wxText}` : ""}${ddText ? ` · ${ddText}` : ""}`,
            extra: dd ? <span className="mc-ring" data-testid="brf-cal-dd" aria-hidden /> : undefined,
          };
        }}
      />
    </div>
  );
}
