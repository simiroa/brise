/**
 * 브리핑 왼쪽 열 — 오늘의 **쓰는** 세로 시간축(PLAN-2026-10-19 §4). 축 자체는 공용 `DayTimeline`(PLAN-2026-11-25 E5 — 달력 우측 패널·사이드바
 * 달력과 같은 조립)이고, 여기 남는 것은 카드 껍데기 + 날짜 이동 머리 + 쓸어넘기기다.
 *
 * 날짜 이동(§12.1 Q2): ‹ 날짜 › · 가로 쓸어넘기기(트랙패드 가로 휠·터치) — `[`/`]` 는 창 전체 단축키라
 * Brief 가 갖는다. 쓸어넘기기는 가로 성분이 클 때만, 가로로 구르는 영역(종일 칩 줄) 밖에서만.
 * 머리(PLAN-2026-11-26 W2): 날짜를 누르면 달력 팝오버(안에 [오늘]), 제목 줄 = [전체|근무] 토글 · + · ⚙ — 날짜 줄이 줄 전체 폭을 쓴다.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../i18n/t";
import { popoverRoot, useFloatingPopover } from "../lib/ui";
import { MiniCalendar } from "./cards/MiniCalendar";
import { useOpenNote } from "./openNote";
import { useSettingsStore } from "../stores/settings";
import { DayTimeline, type DayTimelineHandle } from "../components/home/calendar/DayTimeline";
import { IconCaret, IconPlus } from "../components/icons";
import type { HabitWeek } from "../lib/commands.gen";
import { dayAfter } from "./hooks/useBriefingData";
import { CardShell } from "./cards/CardShell";
import { CardGear } from "./cards/CardAction";
import { createWheelSwipe, touchSwipeStep } from "./dayNav";
import { dayLabel, dayParts } from "../components/home/dateFmt";

/** 이 요소에서 루트까지 가로로 구르는 조상이 있나 — 있으면 가로 휠·스와이프는 그 스크롤의 몫이다. */
function insideHorizontalScroller(target: EventTarget | null, root: HTMLElement): boolean {
  let el = target instanceof HTMLElement ? target : null;
  while (el && el !== root) {
    const ox = getComputedStyle(el).overflowX;
    if ((ox === "auto" || ox === "scroll") && el.scrollWidth > el.clientWidth) return true;
    el = el.parentElement;
  }
  return false;
}

export function TodayAxisPane({
  day,
  todayIso,
  nowMin,
  onStep,
  onToday,
  onPickDay,
  habits = null,
  onToggleHabit,
  afterWrite,
}: {
  day: string;
  todayIso: string;
  nowMin: number;
  onStep: (dir: 1 | -1) => void;
  onToday: () => void;
  /** 날짜 라벨의 달력 팝오버에서 날을 골랐을 때(D11 — 별도 미니 달력 카드는 없다). */
  onPickDay: (day: string) => void;
  /** 습관 주간 — 알림 시각(remind_at)이 있는 습관을 축에 표지로 얹는다(오늘을 볼 때만). */
  habits?: HabitWeek | null;
  /** 표지를 눌러 오늘 체크 토글 — 카드와 같은 길(BriefingWindowApp.toggleHabit). */
  onToggleHabit?: (habitId: string, day: string, done: boolean, count?: number) => Promise<void>;
  /** 새 일정을 만든 뒤의 재조회 — 독립 창만 넘긴다(본 창은 DayTimeline 기본 = 트리 + 일정 신호). */
  afterWrite?: () => void;
}) {
  const openNote = useOpenNote();
  const [calOpen, setCalOpen] = useState(false);
  const { anchorRef: calAnchorRef, popRef: calPopRef, x: calX, y: calY } = useFloatingPopover(calOpen, () => setCalOpen(false));
  const uiLang = useSettingsStore((s) => s.uiLang);
  const rootRef = useRef<HTMLElement>(null);
  const timeline = useRef<DayTimelineHandle>(null);
  /** 축의 [전체|근무] 토글이 포털로 들어올 제목 줄 자리(상태는 축에 남는다). */
  const [rangeSlot, setRangeSlot] = useState<HTMLSpanElement | null>(null);

  // ── 가로 쓸어넘기기 ──────────────────────────────────────────────────────────
  const onStepRef = useRef(onStep);
  onStepRef.current = onStep;
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const handle = createWheelSwipe((dir) => onStepRef.current(dir));
    // 네이티브 리스너 — React 합성 onWheel 은 passive 라 preventDefault 가 안 먹는다(DayAxis 의 확대와 같은 이유).
    const onWheel = (e: WheelEvent) => {
      if (insideHorizontalScroller(e.target, el)) return;
      if (handle(e)) e.preventDefault();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  const touch = useRef<{ x: number; y: number; at: number } | null>(null);

  const tomorrow = dayAfter(todayIso, 1);
  const rel =
    day === todayIso ? t("briefing.day_today") : day === tomorrow ? t("briefing.day_tomorrow") : day === dayAfter(todayIso, -1) ? t("briefing.day_yesterday") : null;
  const label = dayLabel(day, uiLang, { month: "long", day: "numeric", weekday: "short" });
  // 좁은 열용 짧은 날짜("11.9 (월)") — 길이 선택은 CSS 컨테이너 쿼리가 한다(.brf-nav-day-short).
  const shortLabel = (() => {
    const parts = dayParts(day, uiLang, { month: "numeric", day: "numeric", weekday: "short" });
    const g = (ty: string) => parts.find((p) => p.type === ty)?.value ?? "";
    return `${g("month")}.${g("day")} (${g("weekday")})`;
  })();

  return (
    <CardShell
      testId="brf-today"
      className="brf-today"
      title={t("briefing.axis_title")}
      // 순서 = ⚙ · 보기 · +(2026-11-26 오너: 톱니가 맨 오른쪽이면 평소 다른 것이 떠 보인다) — CardShell 의 gear(맨 끝) 대신 직접 앞에 둔다.
      aside={
        <>
          <CardGear target="axis_range" labelKey="briefing.gear_axis" />
          <span ref={setRangeSlot} className="brf-range-slot" />
          <button type="button" className="icon-btn icon-btn--sm brf-nav-btn" data-testid="brf-add" aria-label={t("briefing.add")} title={t("briefing.add_hint")} onClick={() => timeline.current?.openDraft()}>
            <IconPlus size={16} aria-hidden />
          </button>
        </>
      }
      rootProps={{
        ref: rootRef,
        "aria-label": t("briefing.axis_aria", { day: label }),
        // 축의 빈 곳을 눌러도 포커스가 이 칸에 남아야 `N` 이 닿는다(그냥 section 이면 포커스가 body 로 빠진다).
        // -1 = 탭 순서에는 넣지 않는다 — 키보드 사용자는 안의 버튼·칩으로 들어온다.
        tabIndex: -1,
        onKeyDown: (e) => timeline.current?.onKeyDown(e),
        onTouchStart: (e) => {
          const p = e.touches[0];
          touch.current =
            p && e.touches.length === 1 && rootRef.current && !insideHorizontalScroller(e.target, rootRef.current)
              ? { x: p.clientX, y: p.clientY, at: Date.now() }
              : null;
        },
        onTouchEnd: (e) => {
          const start = touch.current;
          touch.current = null;
          const p = e.changedTouches[0];
          if (!start || !p) return;
          const dir = touchSwipeStep(p.clientX - start.x, p.clientY - start.y, Date.now() - start.at);
          if (dir) onStep(dir);
        },
      }}
    >
      <div className="brf-nav">
        <button type="button" className="icon-btn" data-testid="brf-day-prev" aria-label={t("briefing.day_prev")} title={t("briefing.day_prev_hint")} onClick={() => onStep(-1)}>
          <IconCaret dir="left" size={18} />
        </button>
        {/* 날짜 = 달력 팝오버를 여는 버튼. 오늘·내일 같은 상대 표기는 끼우지 않는다(툴팁과 색 is-today 가 말한다) — 넘겨도 폭이 흔들리지 않게. */}
        <div ref={calAnchorRef} className="brf-nav-daywrap">
          <button
            type="button"
            className="brf-nav-daybtn"
            data-testid="brf-day-pick"
            aria-haspopup="dialog"
            aria-expanded={calOpen}
            title={t("briefing.day_pick_hint")}
            onClick={() => setCalOpen((v) => !v)}
          >
            <span className={`brf-nav-day${day === todayIso ? " is-today" : ""}`} data-testid="brf-day-label" aria-live="polite" title={rel ?? undefined}>
              <span className="brf-nav-day-long">{label}</span>
              <span className="brf-nav-day-short">{shortLabel}</span>
            </span>
          </button>
          {calOpen &&
            createPortal(
              <div
                ref={calPopRef}
                role="dialog"
                aria-label={t("briefing.calendar_title")}
                className="overlay brf-cal-pop"
                data-testid="brf-cal-pop"
                style={{ position: "fixed", left: calX, top: calY, zIndex: "var(--z-dropdown)" }}
              >
                <MiniCalendar
                  day={day}
                  todayIso={todayIso}
                  habitWeek={habits}
                  onPick={(d) => {
                    setCalOpen(false);
                    onPickDay(d);
                  }}
                />
                {/* 오늘로 — 옛 ☀ 버튼의 자리. 오늘을 보고 있으면 비활성. */}
                <div className="brf-cal-pop-foot">
                  <button
                    type="button"
                    className="btn"
                    data-testid="brf-day-today"
                    disabled={day === todayIso}
                    onClick={() => {
                      setCalOpen(false);
                      onToday();
                    }}
                  >
                    {t("briefing.day_today")}
                  </button>
                </div>
              </div>,
              popoverRoot(calAnchorRef.current),
            )}
        </div>
        <button type="button" className="icon-btn" data-testid="brf-day-next" aria-label={t("briefing.day_next")} title={t("briefing.day_next_hint")} onClick={() => onStep(1)}>
          <IconCaret dir="right" size={18} />
        </button>
      </div>
      <DayTimeline
        day={day}
        handleRef={timeline}
        onOpen={(id) => void openNote(id)}
        todayIso={todayIso}
        nowMin={nowMin}
        habits={habits}
        onToggleHabit={onToggleHabit}
        afterWrite={afterWrite}
        rangeToggleSlot={rangeSlot}
      />
    </CardShell>
  );
}
