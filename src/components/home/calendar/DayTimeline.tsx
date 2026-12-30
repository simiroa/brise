/**
 * 하루 타임라인 — 브리프(TodayAxisPane) · 달력 우측 패널 · 사이드바 달력(DayDetailBody)이 같이 쓰는 **하나뿐인 조립**(PLAN-2026-11-25 E5·E9).
 *
 * - `DayTimelineView` = 데이터 주입(순수 조립): 종일 가로 줄 + 시간축 + 새 일정 초안 + 확인 다이얼로그 + 종일→축 드롭 미리보기 + 습관 표지 + 할 일 접힘.
 * - `DayTimeline` = 데이터 래퍼: 그 날 일정·루틴·익일(useDayItems), 본문 발췌·체크리스트·할 일(useDayNoteBodies), 습관 주간, 오늘의 시간별 날씨.
 *
 * 날짜는 화면마다 따로 갖고(prop), 쓰기 결과는 scheduleVersion 신호로 모든 화면이 같은 길로 다시 읽는다. 숨은 화면은 `BriefActiveContext`
 * 가 조회를 멈춘다. 스타일은 여기서 import 한다 — 달력부터 열어도 온전해야 한다(briefing.css 의 축·습관 표지·카드 상태 줄).
 *
 * 시간축의 이력(W3~W17)은 DayAxis·AllDayStrip·useBlockDraft·useAxisConfirmFlow 의 주석과 PLAN-2026-09-10-calendar-reminders 에 있다.
 */
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type Ref } from "react";
import type { CalendarItem, HabitWeek, TimelineRoutine } from "../../../lib/commands.gen";
import { t } from "../../../i18n/t";
import { isoLocal } from "../../../lib/dateUtils";
import type { InlineTaskItem } from "../../../lib/inlineSchedule";
import { bumpNoteQueryVersion } from "../../../lib/noteQuery";
import { useNotesStore } from "../../../stores/notes";
import { useSettingsStore } from "../../../stores/settings";
import { hourlyCells } from "../../../briefing/dayNav";
import { useBriefActive } from "../../../briefing/openNote";
import { useScheduleVersion } from "../../../briefing/scheduleVersion";
import { CardStatus } from "../../../briefing/cards/CardShell";
import { HabitAxisMarkers, habitAxisMarkers } from "../../../briefing/cards/HabitAxisMarkers";
import { dayAfter, useBriefingWeather, useDayItems, useHabitWeek, useNow } from "../../../briefing/hooks/useBriefingData";
import { useRegionReady } from "../../../briefing/hooks/useRegionReady";
import { IconCaret } from "../../icons";
import { collapseOccurrencesForDay, itemKey, planTimedDay } from "../calendarLayout";
import { AllDayStrip, type AxisHandle } from "./AllDayStrip";
import { AxisConfirmDialog } from "./AxisConfirmDialog";
import { TimeAxis } from "./DayAxis";
import { workRangeMin } from "./useAxisZoom";
import type { ChipChecklist } from "./TimeChip";
import { useAxisConfirmFlow, type DropPreviewState } from "./useAxisConfirmFlow";
import { BlockDraftLive, BlockDraftPopover, BlockDraftRow, useBlockDraft } from "./useBlockDraft";
import { useDayNoteBodies } from "./useDayDetailData";
import "../../../briefing/briefing.css";
import "./dayTimeline.css";

/** 머리(브리프의 [+] 버튼·카드 루트의 N 키)가 축을 조작하는 손잡이. */
export interface DayTimelineHandle {
  /** 새 일정 초안을 연다. */
  openDraft: () => void;
  /** 타임라인을 감싼 칸(브리프 카드)의 키 입력 — `N` 이 초안을 연다. */
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
}

interface DayTimelineShared {
  day: string;
  /** 더블클릭·Enter — 노트를 연다(화면마다 다르다: 본 창은 스토어, 브리프 창은 요청). */
  onOpen: (noteId: string) => void;
  /** 넘기면 호스트가 포커스를 갖는다(달력 격자와 같은 포커스). 없으면 이 축이 스스로 갖는다. */
  focusedNoteId?: string | null;
  onFocus?: (noteId: string) => void;
  /** 검색·폴더 필터 — 숨기지 않고 흐리게(MonthGrid 와 같은 규칙). 안 보이는 일정과 겹침 계산이 어긋나지 않게. */
  searchHits?: Set<string> | null;
  folderScope?: ReadonlySet<string> | null;
  /** 사이드바 변형 — 도구 줄의 "다음 HH:MM"과 축 아래 여백(TimeAxis compact). */
  compact?: boolean;
  /** 그 날을 품은 화면의 오늘·지금. 없으면 벽시계(useNow). */
  todayIso?: string;
  nowMin?: number;
  handleRef?: Ref<DayTimelineHandle>;
  /** 맞춤 보기 [전체|근무] 토글을 축 도구 줄 대신 이 요소 안에 그린다(브리프 카드 제목 줄, PLAN-2026-11-26 D5).
   *  undefined = 도구 줄에 그대로, null = 자리가 아직 안 붙었다(그리지 않는다). 상태는 축(useAxisZoom)에 그대로 남는다. */
  rangeToggleSlot?: HTMLElement | null;
}

export interface DayTimelineViewProps extends DayTimelineShared {
  /** 그 날을 품은 일정 항목(월 통째여도 된다 — planTimedDay 가 그 날 것만 고른다). */
  items: CalendarItem[];
  /** 다음 날을 품은 항목 — 축의 익일 구간. null = 아직 없음. */
  nextItems?: CalendarItem[] | null;
  routines?: TimelineRoutine[];
  excerpts?: Record<string, string>;
  checklists?: Record<string, ChipChecklist>;
  onToggleChecklistItem?: (noteId: string, sectionId: string, lineIndex: number, currentChecked: boolean) => void;
  hourWeather?: ReadonlyMap<number, { code: number; tempC: number }>;
  habits?: HabitWeek | null;
  onToggleHabit?: (habitId: string, day: string, done: boolean, count?: number) => Promise<void>;
  /** 축 아래 접힘 "할 일" — 넘기지 않으면(브리프) 없다. */
  tasks?: InlineTaskItem[];
  onToggleTask?: (task: InlineTaskItem) => void;
  /** 새 일정을 만든(되돌린) 뒤의 재조회. */
  afterWrite: () => void;
  /** 조회 실패 — 다시 시도 줄을 낸다(이미 있는 축은 그대로 둔다). */
  onRetry?: () => void;
}

const NO_EXCERPTS: Record<string, string> = {};
const NO_CHECKLISTS: Record<string, ChipChecklist> = {};
const NO_ROUTINES: TimelineRoutine[] = [];
const noop = () => {};

export function DayTimelineView({
  day,
  items,
  nextItems = null,
  routines = NO_ROUTINES,
  excerpts = NO_EXCERPTS,
  checklists = NO_CHECKLISTS,
  onToggleChecklistItem = noop,
  hourWeather,
  habits = null,
  onToggleHabit,
  tasks,
  onToggleTask,
  afterWrite,
  onRetry,
  onOpen,
  focusedNoteId,
  onFocus,
  searchHits = null,
  folderScope = null,
  compact = false,
  rangeToggleSlot,
  todayIso,
  nowMin,
  handleRef,
}: DayTimelineViewProps) {
  const uiLang = useSettingsStore((s) => s.uiLang);
  const tailHours = useSettingsStore((s) => s.calendarAxisTailHours);
  const defaultRange = useSettingsStore((s) => s.calendarAxisDefaultRange);
  const workStartHour = useSettingsStore((s) => s.calendarWorkStartHour);
  const workEndHour = useSettingsStore((s) => s.calendarWorkEndHour);
  const workRange = useMemo(() => workRangeMin(workStartHour, workEndHour), [workStartHour, workEndHour]);
  const plan = useMemo(() => planTimedDay(items, day), [items, day]);
  const tailPlan = useMemo(
    () => (tailHours > 0 && nextItems ? planTimedDay(nextItems, dayAfter(day, 1)) : null),
    [nextItems, day, tailHours],
  );
  const noteCount = useMemo(() => collapseOccurrencesForDay(items, day).length, [items, day]);

  const axisHandle = useRef<AxisHandle>(null);
  const [ownFocus, setOwnFocus] = useState<string | null>(null);
  const focused = focusedNoteId === undefined ? ownFocus : focusedNoteId;
  const focus = (noteId: string) => {
    setOwnFocus(noteId);
    onFocus?.(noteId);
  };

  // 종일 칩 → 축 드롭의 미리보기. 새 데이터가 오면 저장 중이던 자리는 버린다(그때부터 plan 이 진실). 손으로 **끌고 있는** 미리보기는 그 칩이
  // 아직 종일 줄에 있는 한 남긴다 — 다른 화면의 쓰기가 부른 재조회가 손 안의 드래그를 끊지 않게.
  const [dropPreview, setDropPreview] = useState<DropPreviewState | null>(null);
  useEffect(() => {
    setDropPreview((cur) => (cur && !cur.saving && plan.allDay.some((it) => itemKey(it) === cur.key) ? cur : null));
  }, [plan]);
  useEffect(() => setDropPreview(null), [day]);

  const confirmFlow = useAxisConfirmFlow({ selectedDay: day, plan, tailHours, tailPlan });
  const blockDraft = useBlockDraft({ day, plan, tailPlan, axisHandle, onFocus: focus, afterWrite, todayIso, nowMin });
  useImperativeHandle(handleRef, () => ({ openDraft: blockDraft.openDefault, onKeyDown: blockDraft.onKeyDown }));

  const ghost = blockDraft.ghost ?? dropPreview;
  // 저장하는 중인 항목은 종일 줄에서 빠진다 — 이미 축의 미리보기가 그 자리를 잡고 있고, 실패하면 함께 돌아온다.
  const allDayItems = plan.allDay.filter((it) => !(dropPreview?.saving && dropPreview.key === itemKey(it)));

  return (
    <div
      className="day-tl"
      data-testid="day-timeline"
      // 축의 빈 곳을 눌러도 포커스가 이 칸에 남아야 `N` 이 닿는다. -1 = 탭 순서엔 넣지 않는다.
      tabIndex={-1}
      onKeyDown={blockDraft.onKeyDown}
    >
      {blockDraft.popoverProps && <BlockDraftPopover {...blockDraft.popoverProps} />}
      {blockDraft.rowProps && <BlockDraftRow {...blockDraft.rowProps} />}
      {onRetry && <CardStatus status="error" onRetry={onRetry} />}
      <AllDayStrip
        items={allDayItems}
        hasAxis
        selectedDay={day}
        axisHandle={axisHandle}
        focusedNoteId={focused}
        onFocus={focus}
        onOpen={onOpen}
        excerpts={excerpts}
        uiLang={uiLang}
        searchHits={searchHits}
        folderScope={folderScope}
        setDropPreview={setDropPreview}
        onRequestConfirm={confirmFlow.setConfirm}
      />
      <TimeAxis
        handleRef={axisHandle}
        dropPreview={ghost}
        plan={plan}
        day={day}
        excerpts={excerpts}
        checklists={checklists}
        onToggleChecklistItem={onToggleChecklistItem}
        uiLang={uiLang}
        onCreateTimedNote={blockDraft.openAt}
        onFocus={focus}
        onOpen={onOpen}
        focusedNoteId={focused}
        searchHits={searchHits}
        folderScope={folderScope}
        onRequestConfirm={confirmFlow.setConfirm}
        routines={routines}
        compact={compact}
        tailHours={tailHours}
        defaultRange={defaultRange}
        workRange={workRange}
        rangeToggleSlot={rangeToggleSlot}
        tailPlan={tailPlan}
        hourWeather={hourWeather}
        overlay={
          habits && onToggleHabit
            ? ({ pxPerMin }) => <HabitAxisMarkers markers={habitAxisMarkers(habits, day)} pxPerMin={pxPerMin} today={habits.today} toggle={onToggleHabit} busy={plan.timed} />
            : undefined
        }
        // 좁은 사이드바(compact)는 이 줄 끝의 "다음 HH:MM"이 잘리지 않게, 일정이 있으면 만들기 안내를 뺀다(빈 날엔 안내가 곧 내용이다).
        toolbarHint={
          <>
            {noteCount > 0 && (
              <span data-testid="cal-axis-summary">
                {t("home.cal_day_events", { count: plan.timed.length })} · {t("home.cal_day_notes", { count: noteCount })}
              </span>
            )}
            {!(compact && plan.timed.length > 0) && (
              <span data-testid={plan.timed.length > 0 ? "cal-axis-create-hint" : "cal-time-axis-empty"}>
                {noteCount > 0 && " · "}
                {t(plan.timed.length > 0 ? "briefing.axis_create_hint" : "briefing.axis_empty_hint")}
              </span>
            )}
          </>
        }
      />
      {tasks && tasks.length > 0 && <DayTasks tasks={tasks} onToggle={onToggleTask ?? noop} onFocus={focus} onOpen={onOpen} />}
      <BlockDraftLive text={blockDraft.announce} testId="brf-live" />
      <AxisConfirmDialog
        confirm={confirmFlow.confirm}
        onResolveRepeatApply={confirmFlow.resolveRepeatApply}
        onResolveDeleteRepeat={confirmFlow.resolveDeleteRepeat}
        onResolveDeleteEvent={confirmFlow.resolveDeleteEvent}
        onCancel={confirmFlow.cancelConfirm}
      />
    </div>
  );
}

/** 축 아래 접힘 "할 일"(E8) — 접힌 채 개수만 말하고, 펼쳐도 자기 안에서 굴러 축을 밀어내지 않는다(dayTimeline.css). */
function DayTasks({
  tasks,
  onToggle,
  onFocus,
  onOpen,
}: {
  tasks: InlineTaskItem[];
  onToggle: (task: InlineTaskItem) => void;
  onFocus: (noteId: string) => void;
  onOpen: (noteId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="day-tasks" data-testid="cal-inline-tasks">
      <button type="button" className="day-tasks-head" data-testid="cal-inline-tasks-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <IconCaret dir={open ? "down" : "right"} size={12} aria-hidden />
        <span>{t("home.cal_inline_tasks")}</span>
        <span className="day-tasks-count" data-testid="cal-inline-tasks-count">
          {tasks.filter((x) => x.completed).length}/{tasks.length}
        </span>
      </button>
      {open && (
        <div className="day-tasks-list">
          {tasks.map((task) => (
            <div key={task.id} className="day-task" data-testid={`cal-inline-task-${task.id}`}>
              <input
                type="checkbox"
                data-testid={`cal-inline-task-checkbox-${task.id}`}
                aria-label={task.text}
                checked={task.completed}
                onChange={() => onToggle(task)}
              />
              <div className="day-task-body" onClick={() => onFocus(task.noteId)} onDoubleClick={() => onOpen(task.noteId)}>
                <span className="day-task-text" data-done={task.completed || undefined}>
                  {task.text}
                </span>
                <span className="day-task-note" title={task.noteTitle}>
                  {task.noteTitle}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 본 창의 쓰기 뒤 재조회 — 받은편지함의 새 노트가 트리에, 일정이 격자·모든 축에 보이게. 이 창이 낸 쓰기의 remote-note-write 는 이 창이 받지 않는다. */
function refreshMainWindow(): void {
  bumpNoteQueryVersion();
  void useNotesStore
    .getState()
    .loadTree()
    .catch(() => {}); // silent-ok: callSilent 가 이미 진단에 남겼다 — 축·격자는 위 신호로 이미 다시 읽는다
}

/** 숨은 화면에서는 마지막으로 본 값을 붙든다 — 보이는 순간 새 값이 되어 본문을 한 번 다시 읽는다. */
function useVisibleScheduleVersion(): number {
  const version = useScheduleVersion();
  const active = useBriefActive();
  const seen = useRef(version);
  if (active) seen.current = version; // ponytail: 렌더 중 ref 쓰기 — 같은 값이면 멱등(CalendarTab 의 seenNoteQueryVersion 과 같은 방식).
  return seen.current;
}

export interface DayTimelineProps extends DayTimelineShared {
  /** 호스트가 이미 가진 습관 주간(브리프 — 카드와 같은 상태). 넘기지 않으면(undefined) 이 축이 스스로 읽는다. */
  habits?: HabitWeek | null;
  onToggleHabit?: (habitId: string, day: string, done: boolean, count?: number) => Promise<void>;
  /** 축 아래 "할 일" 접힘 — 달력 우측 패널·사이드바. */
  showTasks?: boolean;
  /** 새 일정을 만든 뒤의 재조회. 기본 = 본 창(트리 + 일정 신호). 독립 브리핑 창은 일정 신호만 넘긴다. */
  afterWrite?: () => void;
}

export function DayTimeline({ habits, onToggleHabit, showTasks = false, afterWrite = refreshMainWindow, ...view }: DayTimelineProps) {
  const { day } = view;
  const now = useNow(60_000);
  const todayIso = view.todayIso ?? isoLocal(now);
  const nowMin = view.nowMin ?? now.getHours() * 60 + now.getMinutes();
  const { status, data, reload } = useDayItems(day);

  const regionReady = useRegionReady();
  const { data: weather } = useBriefingWeather(regionReady);
  const nowHour = Math.floor(nowMin / 60);
  // 시간별 날씨(오늘만, 지금부터 3시간 간격) — 시(時)가 바뀔 때만 새 Map 이라 HourRuler memo 가 산다.
  const hourWeather = useMemo(
    () =>
      regionReady && day === todayIso
        ? new Map(hourlyCells(weather?.hourly ?? null, nowHour).map((c) => [c.hour, { code: c.code, tempC: c.tempC }]))
        : undefined,
    [regionReady, day, todayIso, weather, nowHour],
  );

  const weekStart = useSettingsStore((s) => s.weekStart);
  const own = useHabitWeek(todayIso, weekStart, habits === undefined);

  const items = data?.items ?? NO_ITEMS;
  const dayItems = useMemo(() => collapseOccurrencesForDay(items, day), [items, day]);
  const version = useVisibleScheduleVersion();
  const bodies = useDayNoteBodies({ selectedDay: day, detailNotes: dayItems, reloadKey: version });

  return (
    <DayTimelineView
      {...view}
      todayIso={todayIso}
      nowMin={nowMin}
      items={items}
      nextItems={data?.nextItems ?? null}
      routines={data?.routines}
      excerpts={bodies.excerpts}
      checklists={bodies.checklists}
      onToggleChecklistItem={(...a) => void bodies.handleToggleChecklistItem(...a)}
      hourWeather={hourWeather}
      habits={habits === undefined ? own.week : habits}
      onToggleHabit={habits === undefined ? own.toggle : onToggleHabit}
      tasks={showTasks ? bodies.activeInlineTasks : undefined}
      onToggleTask={(task) => void bodies.handleToggleTask(task)}
      afterWrite={afterWrite}
      onRetry={status === "error" ? reload : undefined}
    />
  );
}

const NO_ITEMS: CalendarItem[] = [];
