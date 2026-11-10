/**
 * 공용 월 달력 — 에디터 날짜 칩(범위)·브리프 시간축 팝오버(하루 + 습관 농도)·습관 기록(칸 덧그리기)이 한 모양·한 계산을 쓴다.
 * 격자는 `calendarGrid.buildMonthCells` 하나, 요일 색은 `lib/calendarDay`, 범위 판정은 순수 상태기 `titlebar/dateRangePicker` 그대로다.
 * 이 컴포넌트는 머리(‹ 월 ›)·요일 줄·칸·포인터 배선만 한다 — 월 상태는 쓰는 쪽이 들고(year/month/onNavMonth) 칸에 덧그릴 것은 `decorate` 로 준다.
 * 하는 일이 다른 큰 달력(달력 탭·사이드바·모바일)은 이걸 쓰지 않는다.
 */
import { useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode, type SyntheticEvent } from "react";
import { t } from "../../i18n/t";
import { useSettingsStore } from "../../stores/settings";
import { IconCaret } from "../icons";
import { weekdayShortLabels } from "../home/dateFmt";
import { buildMonthCells, type MonthCell } from "../leftpanel/expanded/calendarGrid";
import { useTodayIso, useHolidayMap, dayTone, toneColor } from "../../lib/calendarDay";
import { weatherCodeToVisual, type DailyForecast } from "../../lib/weather";
import type { EventDate, EventEnd } from "../titlebar/eventDate";
import { type PickResult, type RangePhase, cellHighlight, dragRange, isSameDate, pickDay } from "../titlebar/dateRangePicker";
import "./monthCalendar.css";

export type { MonthCell };

export type MonthSelection =
  | { mode: "single"; selected?: string | null; onPick: (iso: string) => void }
  | { mode: "range"; start: EventDate; end: EventEnd; phase: RangePhase; onChange: (next: PickResult) => void }
  /** 고르기 없음 — 칸의 동작은 decorate 의 onActivate 가 맡는다(습관 기록). */
  | { mode: "none" };

/** 칸마다 쓰는 쪽이 얹는 것. 모양(className/style/data)·접근성(label/title/pressed/disabled)·덧그림(extra)·동작(onActivate). */
export interface CellDecor {
  extra?: ReactNode;
  label?: string;
  title?: string;
  className?: string;
  style?: CSSProperties;
  data?: Record<string, string | number | true | undefined>;
  pressed?: boolean;
  disabled?: boolean;
  /** 있으면 모드의 기본 고르기 대신 이걸 부른다(클릭·Enter/Space — Shift 등은 이벤트에서). */
  onActivate?: (e: SyntheticEvent & { shiftKey?: boolean }) => void;
  onContextMenu?: (e: MouseEvent) => void;
}

export interface MonthCalendarTestIds {
  root?: string;
  header?: string;
  prev?: string;
  next?: string;
  label?: string;
  cell?: (c: MonthCell) => string;
  weather?: (c: MonthCell) => string;
  dot?: string;
}

export interface MonthCalendarProps {
  year: number;
  month: number; // 1-12
  onNavMonth: (delta: number) => void;
  selection: MonthSelection;
  /** ISO 날짜들에 작은 점(관련 날짜·일정 있는 날). */
  dotDates?: ReadonlySet<string>;
  /** 일별 예보 — 예보가 덮는 날에만 모서리 아이콘(빈 자리표시 없음). */
  forecast?: DailyForecast | null;
  decorate?: (c: MonthCell, ctx: { today: boolean; highlight: string }) => CellDecor | null | undefined;
  /** 토·일·공휴일 색(기본 켬). 칸이 자기 색 체계를 쓰는 습관 기록은 끈다. */
  tone?: boolean;
  /** 머리 가운데 글자(기본 "YYYY.MM"). */
  label?: ReactNode;
  prevDisabled?: boolean;
  nextDisabled?: boolean;
  /** 머리 오른쪽 덧말(예: 습관 기간). */
  headerAside?: ReactNode;
  headerTitle?: string;
  /** 머리와 격자 사이의 한 줄(습관 기간별 달성). */
  afterHeader?: ReactNode;
  /** 있으면 요일 줄·격자 대신 이걸 그린다(불러오는 중·실패). */
  gridFallback?: ReactNode;
  testIds?: MonthCalendarTestIds;
}

type DragSession = { start: MonthCell; current: MonthCell; moved: boolean };

export function MonthCalendar({
  year, month, onNavMonth, selection, dotDates, forecast = null, decorate, tone = true, label,
  prevDisabled, nextDisabled, headerAside, headerTitle, afterHeader, gridFallback, testIds = {},
}: MonthCalendarProps) {
  const uiLang = useSettingsStore((s) => s.uiLang);
  const storedWeekStart = useSettingsStore((s) => s.weekStart);
  const weekStart = storedWeekStart === "monday" ? "monday" : "sunday";
  const dragRef = useRef<DragSession | null>(null);
  const [dragLive, setDragLive] = useState<DragSession | null>(null);

  const todayIso = useTodayIso();
  const holidays = useHolidayMap([year]);
  const weekdayLabels = useMemo(() => weekdayShortLabels(uiLang, weekStart), [uiLang, weekStart]);
  const cells = useMemo(() => buildMonthCells(year, month, weekStart), [year, month, weekStart]);
  const forecastByDay = useMemo(() => {
    if (!forecast?.time?.length) return null;
    return new Map(forecast.time.map((d, i) => [d, { code: forecast.weatherCode[i], max: forecast.tempMaxC[i] }] as const));
  }, [forecast]);

  const range = selection.mode === "range" ? selection : null;

  const onCellPointerDown = (day: MonthCell, e: React.PointerEvent) => {
    if (!range || e.button !== 0) return;
    e.preventDefault();
    const session: DragSession = { start: day, current: day, moved: false };
    dragRef.current = session;
    setDragLive(session);
    const onUp = () => {
      window.removeEventListener("pointerup", onUp);
      const cur = dragRef.current;
      dragRef.current = null;
      setDragLive(null);
      if (!cur) return;
      range.onChange(cur.moved ? dragRange(cur.start, cur.current) : pickDay(cur.start, range.start, range.phase));
    };
    window.addEventListener("pointerup", onUp);
  };
  const onCellPointerEnter = (day: MonthCell) => {
    const cur = dragRef.current;
    if (!cur) return;
    const moved = cur.moved || !isSameDate(day, cur.start);
    if (isSameDate(day, cur.current) && moved === cur.moved) return;
    const next: DragSession = { start: cur.start, current: day, moved };
    dragRef.current = next;
    setDragLive(next);
  };

  // 끌어서 시작 칸을 벗어난 동안은 확정 전 구간으로 강조한다(달력 탭의 끌어서 만들기와 같은 갈래).
  const liveRange = dragLive && dragLive.moved ? dragRange(dragLive.start, dragLive.current) : null;
  const hlStart = liveRange ? liveRange.start : range?.start ?? null;
  const hlEnd = liveRange ? liveRange.end : range?.end ?? null;

  const activate = (c: MonthCell, decor: CellDecor | null | undefined, e: SyntheticEvent & { shiftKey?: boolean }) => {
    if (decor?.onActivate) decor.onActivate(e);
    else if (range) range.onChange(pickDay(c, range.start, range.phase));
    else if (selection.mode === "single" && c.iso) selection.onPick(c.iso);
  };

  return (
    <div data-testid={testIds.root}>
      <div className="mc-head" data-testid={testIds.header} title={headerTitle}>
        <button type="button" className="icon-btn icon-btn--sm" data-testid={testIds.prev} title={t("search.calendar_prev_month")} aria-label={t("search.calendar_prev_month")} disabled={prevDisabled} onClick={() => onNavMonth(-1)}>
          <IconCaret dir="left" size={14} />
        </button>
        <span className="mc-label" data-testid={testIds.label}>
          {label ?? `${String(year).padStart(4, "0")}.${String(month).padStart(2, "0")}`}
        </span>
        <button type="button" className="icon-btn icon-btn--sm" data-testid={testIds.next} title={t("search.calendar_next_month")} aria-label={t("search.calendar_next_month")} disabled={nextDisabled} onClick={() => onNavMonth(1)}>
          <IconCaret dir="right" size={14} />
        </button>
        {headerAside && <span className="mc-aside">{headerAside}</span>}
      </div>
      {afterHeader}
      {gridFallback ?? (
        <div className="mc-grid" data-dragging={dragLive ? "true" : undefined}>
          {weekdayLabels.map((w, i) => (
            <div key={`dow-${i}`} className="mc-dow" aria-hidden>
              {w}
            </div>
          ))}
          {cells.map((c, i) => {
            if (!c) return <div key={i} />;
            const iso = c.iso;
            const isToday = iso === todayIso;
            const hl = range
              ? cellHighlight(c, hlStart!, hlEnd!)
              : selection.mode === "single" && iso != null && iso === selection.selected
                ? "start"
                : "none";
            // 요일/공휴일 색은 어떤 선택 강조에도 진다 — 평범한 날의 주변 색일 뿐이다.
            const toneC = tone && hl === "none" && !isToday && iso ? dayTone(iso, holidays) : null;
            const holidayName = iso ? holidays.get(iso) : undefined;
            const decor = decorate?.(c, { today: isToday, highlight: hl });
            const wx = hl !== "start" && hl !== "end" && iso != null ? forecastByDay?.get(iso) : undefined;
            const visual = wx ? weatherCodeToVisual(wx.code, wx.max) : null;
            const defaultLabel = `${c.year}.${String(c.month).padStart(2, "0")}.${String(c.day).padStart(2, "0")}`;
            const style = { ...(toneC ? { "--mc-tone": toneColor(toneC) } : null), ...decor?.style } as CSSProperties;
            return (
              <button
                key={i}
                type="button"
                className={`mc-cell${decor?.className ? ` ${decor.className}` : ""}`}
                data-testid={testIds.cell?.(c)}
                data-highlight={range || selection.mode === "single" ? hl : undefined}
                data-today={isToday || undefined}
                aria-current={isToday ? "date" : undefined}
                aria-pressed={decor?.pressed ?? (selection.mode === "single" ? hl === "start" : undefined)}
                aria-label={decor?.label ?? defaultLabel}
                title={decor?.title ?? holidayName}
                disabled={decor?.disabled}
                style={style}
                {...decor?.data}
                onPointerDown={range ? (e) => onCellPointerDown(c, e) : undefined}
                onPointerEnter={range ? () => onCellPointerEnter(c) : undefined}
                onKeyDown={(e) => {
                  if (range && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault(); // 범위 모드는 클릭이 아니라 포인터업에서 고른다 — 키보드는 여기서 직접
                    activate(c, decor, e);
                  }
                }}
                onClick={(e) => {
                  if (!range) activate(c, decor, e);
                }}
                onContextMenu={decor?.onContextMenu}
              >
                <span className="mc-num">{c.day}</span>
                {visual && iso && (
                  <span className="mc-wx" aria-hidden="true" data-testid={testIds.weather?.(c)}>
                    <visual.Icon size={9} strokeWidth={2} style={{ color: visual.colorVar }} />
                  </span>
                )}
                {iso != null && dotDates?.has(iso) && <span className="mc-dot" aria-hidden="true" data-testid={testIds.dot} />}
                {decor?.extra}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
