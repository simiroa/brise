/**
 * 브리핑 왼쪽 열 — 오늘의 **쓰는** 세로 시간축(PLAN-2026-10-19 §4). 축은 새로 만들지 않는다: 대시보드 달력의
 * 하루 축(calendar/DayAxis.tsx 의 TimeAxis)을 그대로 마운트하고, 쓰기는 달력과 같은 길을 지난다
 * (옮기기·늘리기·키보드 = commitDateRow, Delete = removeDateRow, 반복 회차 = useAxisConfirmFlow 확인,
 * 종일 칩을 축으로 = AllDayStrip 의 planAllDayDrop). 반복 루틴은 읽기 전용 배경 띠.
 *
 * 이 창에서 새로 하는 일은 **만들기** 하나다(§4.1): 빈 시간을 끌어 놓으면(또는 `N`·"＋ 일정") 그 자리에 임시
 * 일정 + 제목칸이 뜨고, Enter(IME 조합 중 아님) 때만 briefing_block_create 한 번으로 받은편지함 노트를 만든다.
 * 제목 없이는 아무것도 쓰지 않는다 — Esc·빈 채 포커스 이탈 = 취소(쓰기 0). 프런트 createNoteForRange 를 쓰지
 * 않는 이유는 §2.4 ①②(이 창은 트리를 안 실어 받은편지함을 중복 생성하고, 두 단계라 반쪽 노트가 남는다).
 *
 * 날짜 이동(§12.1 Q2): ‹ 날짜 › · 오늘 · 가로 쓸어넘기기(트랙패드 가로 휠·터치) — `[`/`]` 는 창 전체 단축키라
 * BriefingWindowApp 이 갖는다. 쓸어넘기기는 가로 성분이 클 때만, 가로로 구르는 영역(종일 칩 줄) 밖에서만.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../i18n/t";
import { popoverRoot, useFloatingPopover } from "../lib/ui";
import { MiniCalendar } from "./cards/MiniCalendar";
import { useOpenNote } from "./openNote";
import { useSettingsStore } from "../stores/settings";
import { itemKey, planTimedDay } from "../components/home/calendarLayout";
import { TimeAxis } from "../components/home/calendar/DayAxis";
import { AllDayStrip, type AxisHandle } from "../components/home/calendar/AllDayStrip";
import { BlockDraftLive, BlockDraftRow, useBlockDraft } from "../components/home/calendar/useBlockDraft";
import { useAxisConfirmFlow, type DropPreviewState } from "../components/home/calendar/useAxisConfirmFlow";
import { AxisConfirmDialog } from "../components/home/calendar/AxisConfirmDialog";
import type { ChipChecklist } from "../components/home/calendar/TimeChip";
import { IconCalendar, IconCaret, IconPlus, IconSun } from "../components/icons";
import type { HabitWeek } from "../lib/commands.gen";
import { HabitAxisMarkers, habitAxisMarkers } from "./cards/HabitAxisMarkers";
import { dayAfter, useBriefingWeather, useDayItems } from "./hooks/useBriefingData";
import { useRegionReady } from "./hooks/useRegionReady";
import { bumpScheduleVersion } from "./scheduleVersion";
import { CardShell, CardStatus } from "./cards/CardShell";
import { createWheelSwipe, hourlyCells, touchSwipeStep } from "./dayNav";

// 칩 3행째(발췌)·체크리스트는 v1 에서 빈 맵 — 브리핑이 노트마다 note_get 을 부를 이유가 없다(§4.3). 칩은 2줄.
const NO_EXCERPTS: Record<string, string> = {};
const NO_CHECKLISTS: Record<string, ChipChecklist> = {};
const noop = () => {};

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
  onToggleHabit?: (habitId: string, day: string, done: boolean) => Promise<void>;
}) {
  const openNote = useOpenNote();
  const [calOpen, setCalOpen] = useState(false);
  const { anchorRef: calAnchorRef, popRef: calPopRef, x: calX, y: calY } = useFloatingPopover(calOpen, () => setCalOpen(false));
  const uiLang = useSettingsStore((s) => s.uiLang);
  const regionReady = useRegionReady();
  const { status, data, reload } = useDayItems(day);
  const plan = useMemo(() => planTimedDay(data?.items ?? [], day), [data, day]);
  // 시간축 익일 구간 — 설정은 달력과 같은 값(calendar_axis_tail_hours), 데이터는 useDayItems 가 이미 읽은 다음 날의 달이다.
  const tailHours = useSettingsStore((s) => s.calendarAxisTailHours);
  const tailPlan = useMemo(
    () => (tailHours > 0 && data ? planTimedDay(data.nextItems, dayAfter(day, 1)) : null),
    [data, day, tailHours],
  );
  // 시간별 날씨(오늘만, 지금부터 3시간 간격) — 축의 시 눈금 라벨 아래에 얹는다. 시(時)가 바뀔 때만 새 Map 이라 HourRuler memo 가 산다.
  const { data: weather } = useBriefingWeather();
  const nowHour = Math.floor(nowMin / 60);
  const hourWeather = useMemo(
    () =>
      regionReady && day === todayIso
        ? new Map(hourlyCells(weather?.hourly ?? null, nowHour).map((c) => [c.hour, { code: c.code, tempC: c.tempC }]))
        : undefined,
    [regionReady, day, todayIso, weather, nowHour],
  );
  const axisHandle = useRef<AxisHandle>(null);
  const rootRef = useRef<HTMLElement>(null);
  const [focusedNoteId, setFocusedNoteId] = useState<string | null>(null);

  // 종일 칩 → 축 드롭의 미리보기(DayDetailBody 와 같은 상태). 새 데이터가 오면 버린다 — 그때부터 plan 이 진실이다.
  const [dropPreview, setDropPreview] = useState<DropPreviewState | null>(null);
  useEffect(() => setDropPreview(null), [plan]);
  const confirmFlow = useAxisConfirmFlow({ selectedDay: day, plan, tailHours, tailPlan, setDropPreview });

  // ── 새 일정 초안 — 대시보드 하루 패널과 같은 훅(useBlockDraft) ─────────────────────────────
  const blockDraft = useBlockDraft({ day, plan, tailPlan, axisHandle, onFocus: setFocusedNoteId, afterWrite: bumpScheduleVersion, todayIso, nowMin });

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
  const label = new Intl.DateTimeFormat(uiLang || "en", { month: "long", day: "numeric", weekday: "short", timeZone: "UTC" }).format(
    new Date(`${day}T00:00:00Z`),
  );
  // 좁은 열용 짧은 날짜("11.9 (월)") — 길이 선택은 CSS 컨테이너 쿼리가 한다(.brf-nav-day-short).
  const shortLabel = (() => {
    const parts = new Intl.DateTimeFormat(uiLang || "en", { month: "numeric", day: "numeric", weekday: "short", timeZone: "UTC" }).formatToParts(
      new Date(`${day}T00:00:00Z`),
    );
    const g = (ty: string) => parts.find((p) => p.type === ty)?.value ?? "";
    return `${g("month")}.${g("day")} (${g("weekday")})`;
  })();
  const timedCount = plan.timed.length;
  const ghost = blockDraft.ghost ?? dropPreview;
  const allDayItems = plan.allDay.filter((it) => !(dropPreview?.saving && dropPreview.key === itemKey(it)));

  return (
    <CardShell
      testId="brf-today"
      className="brf-today"
      title={t("briefing.axis_title")}
      gear={{ target: "axis_tail", labelKey: "briefing.gear_axis" }}
      rootProps={{
        ref: rootRef,
        "aria-label": t("briefing.axis_aria", { day: label }),
        // 축의 빈 곳을 눌러도 포커스가 이 칸에 남아야 `N` 이 닿는다(그냥 section 이면 포커스가 body 로 빠진다).
        // -1 = 탭 순서에는 넣지 않는다 — 키보드 사용자는 안의 버튼·칩으로 들어온다.
        tabIndex: -1,
        onKeyDown: blockDraft.onKeyDown,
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
        <div className="brf-nav-step">
          <button type="button" className="icon-btn" data-testid="brf-day-prev" aria-label={t("briefing.day_prev")} title={t("briefing.day_prev_hint")} onClick={() => onStep(-1)}>
            <IconCaret dir="left" size={18} />
          </button>
          {/* 날짜 칸은 폭이 고정이다 — 오늘·내일 같은 상대 표기를 끼우지 않고(그건 [오늘] 버튼의 비활성·날짜 색이 말한다) 날짜만, 그래서 넘겨도 줄이 흔들리지 않는다. */}
          <div className={`brf-nav-day${day === todayIso ? " is-today" : ""}`} data-testid="brf-day-label" aria-live="polite" title={rel ?? undefined}>
            <span className="brf-nav-day-long">{label}</span>
            <span className="brf-nav-day-short">{shortLabel}</span>
          </div>
          <button type="button" className="icon-btn" data-testid="brf-day-next" aria-label={t("briefing.day_next")} title={t("briefing.day_next_hint")} onClick={() => onStep(1)}>
            <IconCaret dir="right" size={18} />
          </button>
        </div>
        {/* 오늘 버튼은 늘 자리를 지킨다(오늘이면 비활성) — 날짜를 넘겨도 줄 폭이 흔들리지 않게. 달력 버튼은 날짜 라벨과 분리. */}
        <span className="brf-nav-gap" aria-hidden />
        {/* 오른쪽 세 버튼 = 같은 크기의 아이콘 버튼, 늘 같은 자리(오늘이면 [오늘]만 비활성). 이름은 툴팁·aria. */}
        <button type="button" className="icon-btn brf-nav-btn" data-testid="brf-day-today" aria-label={t("briefing.day_today")} title={t("briefing.day_today")} disabled={day === todayIso} onClick={onToday}>
          <IconSun size={16} aria-hidden />
        </button>
        <div ref={calAnchorRef} className="brf-nav-daywrap">
          <button
            type="button"
            className="icon-btn brf-nav-btn"
            data-testid="brf-day-pick"
            aria-haspopup="dialog"
            aria-expanded={calOpen}
            title={t("briefing.day_pick_hint")}
            aria-label={t("briefing.calendar_title")}
            onClick={() => setCalOpen((v) => !v)}
          >
            <IconCalendar size={16} aria-hidden />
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
              </div>,
              popoverRoot(calAnchorRef.current),
            )}
        </div>
        <button type="button" className="icon-btn brf-nav-btn" data-testid="brf-add" aria-label={t("briefing.add")} title={t("briefing.add_hint")} onClick={blockDraft.openDefault}>
          <IconPlus size={16} aria-hidden />
        </button>
      </div>
      {blockDraft.rowProps && <BlockDraftRow {...blockDraft.rowProps} />}
      {status === "error" && <CardStatus status="error" onRetry={reload} />}
      <AllDayStrip
        items={allDayItems}
        hasAxis
        selectedDay={day}
        axisHandle={axisHandle}
        focusedNoteId={focusedNoteId}
        onFocus={setFocusedNoteId}
        onOpen={(id) => void openNote(id)}
        uiLang={uiLang}
        setDropPreview={setDropPreview}
        onRequestSpanDrop={confirmFlow.requestSpanDrop}
      />
      <TimeAxis
        handleRef={axisHandle}
        dropPreview={ghost}
        plan={plan}
        day={day}
        excerpts={NO_EXCERPTS}
        checklists={NO_CHECKLISTS}
        onToggleChecklistItem={noop}
        uiLang={uiLang}
        onCreateTimedNote={blockDraft.openAt}
        onFocus={setFocusedNoteId}
        onOpen={(id) => void openNote(id)}
        focusedNoteId={focusedNoteId}
        searchHits={null}
        onRequestConfirm={confirmFlow.setConfirm}
        tailHours={tailHours}
        tailPlan={tailPlan}
        hourWeather={hourWeather}
        routines={data?.routines ?? []}
        overlay={
          habits && onToggleHabit
            ? ({ pxPerMin }) => <HabitAxisMarkers markers={habitAxisMarkers(habits, day)} pxPerMin={pxPerMin} today={habits.today} toggle={onToggleHabit} busy={plan.timed} />
            : undefined
        }
        toolbarHint={
          <span data-testid="brf-axis-hint">
            {timedCount > 0 ? `${t("briefing.axis_count", { n: timedCount })} · ${t("briefing.axis_create_hint")}` : t("briefing.axis_empty_hint")}
          </span>
        }
      />
      <BlockDraftLive text={blockDraft.announce} testId="brf-live" />
      <AxisConfirmDialog
        confirm={confirmFlow.confirm}
        onResolveSpanDrop={confirmFlow.resolveSpanDrop}
        onResolveRepeatApply={confirmFlow.resolveRepeatApply}
        onResolveDeleteRepeat={confirmFlow.resolveDeleteRepeat}
        onResolveDeleteEvent={confirmFlow.resolveDeleteEvent}
        onCancel={confirmFlow.cancelConfirm}
      />
    </CardShell>
  );
}
