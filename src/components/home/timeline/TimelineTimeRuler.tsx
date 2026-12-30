/**
 * Top timeline tick marks and date labels (Time Ruler) — extracted from TimelineTab / Axis.
 *
 * Renders the top axis strip with major/minor tick marks, date labels, and cursor guide.
 *
 * Performance: Wrapped in React.memo to prevent re-renders when other canvas state changes.
 */
import { memo } from "react";
import { t } from "../../../i18n/t";
import { clamp } from "../../../lib/ui";
import { formatTimelineTick } from "../dateFmt";
import {
  AXIS_HEIGHT,
  fractionalYearToDate,
  yearToX,
  type YearRange,
} from "./layout";

const TICK_EPS = 1e-6;

export interface TimelineTimeRulerProps {
  ticks: number[];
  /** Second-tier boundaries (layout.ts header #5b) — a short unlabeled notch on the axis strip,
   *  matching the fainter gridline GridLines draws for the same coordinate. */
  minorTicks: number[];
  view: YearRange;
  width: number;
  /** Active LABEL tick step (years) — drives label format. */
  step: number;
  uiLang: string;
  /** Tick the canvas cursor is nearest to, or null — highlighted alongside CSS :hover. */
  hoverTick?: number | null;
}

export const TimelineTimeRuler = memo(function TimelineTimeRuler({
  ticks,
  minorTicks,
  view,
  width,
  step,
  uiLang,
  hoverTick,
}: TimelineTimeRulerProps) {
  const subYear = step < 1 - TICK_EPS;
  return (
    <div
      data-testid="timeline-axis"
      data-tl-axis="true"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        height: AXIS_HEIGHT,
        borderBottom: "1px solid var(--line)",
        pointerEvents: "none",
      }}
    >
      {minorTicks.map((y) => (
        <span
          key={`minor-${y}`}
          aria-hidden
          data-testid="timeline-axis-minor-tick"
          data-tick-year={y}
          style={{
            position: "absolute",
            left: yearToX(y, view.from, view.to, width),
            bottom: 0,
            width: 1,
            height: 5,
            background:
              hoverTick != null && Math.abs(hoverTick - y) < TICK_EPS
                ? "var(--muted)"
                : "var(--line)",
            pointerEvents: "none",
          }}
        />
      ))}
      {ticks.map((y) => {
        const left = yearToX(y, view.from, view.to, width);
        const parts = fractionalYearToDate(y);
        const label = formatTimelineTick(y, step, uiLang, parts);
        // On a sub-year axis the year boundaries stay the anchors; on a year axis every tick is
        // already a year, so nothing needs promoting above the (now legible) base.
        const major = subYear && Math.abs(y - Math.round(y)) < TICK_EPS;
        return (
          <span
            key={`${y}:${label}`}
            className="tl-tick"
            data-testid="timeline-axis-tick"
            data-tick-year={y}
            data-major={major ? "true" : undefined}
            data-hover={hoverTick != null && Math.abs(hoverTick - y) < TICK_EPS ? "true" : undefined}
            style={{
              position: "absolute",
              left,
              top: 0,
              height: AXIS_HEIGHT,
              padding: "0 5px",
              fontSize: "var(--text-xs)",
              fontWeight: major ? 600 : 600,
              lineHeight: `${AXIS_HEIGHT}px`,
              fontVariantNumeric: "tabular-nums",
              whiteSpace: "nowrap",
              pointerEvents: "auto",
              cursor: "default",
            }}
          >
            {label}
          </span>
        );
      })}
    </div>
  );
});

export const TimelineAxis = TimelineTimeRuler;

export interface TodayLineProps {
  today: number;
  view: YearRange;
  width: number;
}

/** 오늘 선 — 상시 표시(달력 축의 지금 선과 같은 강조색 + "오늘" 배지, W8 Q12). */
export const TodayLine = memo(function TodayLine({ today, view, width }: TodayLineProps) {
  if (today < view.from || today > view.to) return null;
  const left = yearToX(today, view.from, view.to, width);
  const labelLeft = clamp(left - 18, 4, Math.max(4, width - 48));
  return (
    <>
      <div
        aria-hidden
        data-testid="timeline-today-line"
        className="tl-today-line"
        style={{
          top: AXIS_HEIGHT,
          bottom: 0,
          left: left - 1,
        }}
      />
      <span
        aria-hidden
        className="tl-today-dot"
        style={{
          top: AXIS_HEIGHT - 3,
          left: left - 3,
        }}
      />
      <span
        data-testid="timeline-today-label"
        className="tl-today-label"
        style={{ left: labelLeft }}
      >
        {t("search.calendar_today")}
      </span>
    </>
  );
});

export interface HoverGuideProps {
  tick: number;
  view: YearRange;
  width: number;
  step: number;
  uiLang: string;
}

/** 마우스 안내선 — 옅은 중립 점선 + 날짜 배지는 눈금 줄에만 표시한다(W8 Q12). */
export const HoverGuide = memo(function HoverGuide({
  tick,
  view,
  width,
  step,
  uiLang,
}: HoverGuideProps) {
  const left = yearToX(tick, view.from, view.to, width);
  const labelLeft = clamp(left, 2, Math.max(2, width - 72));
  return (
    <>
      <div
        aria-hidden
        data-testid="timeline-hover-guide"
        data-tick={tick}
        className="tl-hover-guide"
        style={{
          top: AXIS_HEIGHT,
          bottom: 0,
          left,
        }}
      />
      <span
        aria-hidden
        data-testid="timeline-hover-label"
        className="tl-hover-label"
        style={{ left: labelLeft }}
      >
        {formatTimelineTick(tick, step, uiLang, fractionalYearToDate(tick))}
      </span>
    </>
  );
});
