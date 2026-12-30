/**
 * 하루 타임라인의 공용성·갱신 다리(PLAN-2026-11-25 W4) — 브리프 · 달력 우측 패널 · 사이드바가 같은 DayTimeline 을 쓰고,
 * 한 화면의 쓰기가 다른 화면에 즉시 보이며, 브리프를 한 번도 안 열어도 달력 축이 스스로 갱신된다.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CalendarItem, HabitWeek, NoteDate, TimelineRoutine } from "../../../lib/commands.gen";

const callMock = vi.fn();
vi.mock("../../../lib/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/invoke")>()),
  call: (...a: unknown[]) => callMock(...a),
  callSilent: (...a: unknown[]) => callMock(...a),
}));
vi.mock("../../../lib/undo", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/undo")>()),
  showUndoToast: () => {},
}));
vi.mock("../../../lib/diag", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/diag")>()),
  reportFallback: vi.fn(),
}));

import { bumpTimelineRoutineVersion } from "../../../lib/timelineRoutines";
import { bumpNoteQueryVersion } from "../../../lib/noteQuery";
import { resetScheduleCache, scheduleMonth } from "../../../briefing/scheduleCache";
import { resetScheduleVersion } from "../../../briefing/scheduleVersion";
import { BriefActiveContext } from "../../../briefing/openNote";
import { TodayAxisPane } from "../../../briefing/TodayAxisPane";
import { useNotesStore } from "../../../stores/notes";
import { useSettingsStore } from "../../../stores/settings";
import { HOUR_ROW_H } from "../calendarLayout";
import { DayDetailBody, DayDetailPanel } from "./DayDetailPanel";

const DAY = "2026-08-09";
const topOf = (min: number) => `${(min * HOUR_ROW_H) / 60}px`;

/** 서버의 날짜 행 하나 — note_date_update 가 고치고 dashboard_calendar 가 그대로 돌려준다. */
let row: NoteDate;
let routines: TimelineRoutine[] = [];
let done = false;
const count = (cmd: string) => callMock.mock.calls.filter((c) => c[0] === cmd).length;

const calendarItem = (): CalendarItem => ({
  note_id: "m",
  kind: "event",
  folder_id: "f",
  title: "회의",
  span_start: DAY,
  span_end: DAY,
  year: 2026,
  month: 8,
  day: 9,
  end_year: null,
  end_month: null,
  end_day: null,
  start_time: row.start_time,
  end_time: row.end_time,
  is_occurrence: null,
  remind: false,
  date_id: "d-m",
  position: 0,
  remind_offset_min: null,
  rrule: null,
});

const week = (): HabitWeek =>
  ({
    from: DAY, to: DAY, today: DAY, done_count: 0, scheduled_count: 1, rate: 0,
    rows: [
      {
        habit: { id: "h1", workspace_id: "w", title: "약", icon: null, hue: null, weekday_mask: 127, position: 0, archived_at: null, created_at: "", time_of_day: "any", target_per_week: null, target_per_month: null, ends_on: null, remind_at: "20:00", kind: "habit", count_target: null, count_dir: null, count_unit: null, count_period: null, remind_days_before: null, starts_on: null },
        days: [{ day: DAY, scheduled: true, done, count: done ? 1 : 0 }], goal_days: [], due_today: true, goal_done: 0, streak: 0, done_count: 0, scheduled_count: 1, rate: 0, lifetime_done: 0, lifetime_due: 0, lifetime_rate: null,
      },
    ],
  }) as unknown as HabitWeek;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 7, 9, 8, 0, 0));
  row = { id: "d-m", note_id: "m", position: 0, year: 2026, month: 8, day: 9, end_year: null, end_month: null, end_day: null, remind: false, created_at: "", start_time: "09:00", end_time: "10:00", remind_offset_min: null, rrule: null, label: null } as NoteDate;
  routines = [];
  done = false;
  callMock.mockReset();
  callMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    switch (cmd) {
      case "dashboard_calendar":
        return { year: 2026, month: 8, items: [calendarItem()] };
      case "timeline_routine_list":
        return { routines };
      case "note_dates_list":
        return { dates: [row] };
      case "note_date_update":
        row = { ...row, ...args } as NoteDate;
        return row;
      case "note_get_many":
        return { notes: [] };
      case "habit_week":
        return week();
      case "habit_check":
        done = args?.done === true;
        return {};
      case "briefing_block_create":
        return { note_id: "new", date_id: "d-new" };
      default:
        return {};
    }
  });
  resetScheduleCache();
  resetScheduleVersion();
  useSettingsStore.setState({ activeWorkspaceId: "ws1", calendarAxisTailHours: 0, regionEnabled: false, holidayRegion: "none", uiLang: "en", weekStart: "monday" } as never);
});
afterEach(() => vi.useRealTimers());

const brief = () => <TodayAxisPane day={DAY} todayIso={DAY} nowMin={480} onStep={() => {}} onToday={() => {}} onPickDay={() => {}} habits={week()} onToggleHabit={async () => {}} />;
const panel = () => <DayDetailPanel selectedDay={DAY} onOpen={() => {}} />;
const sidebar = () => <DayDetailBody selectedDay={DAY} onOpen={() => {}} compact />;
const chipIn = (testId: string) => within(screen.getByTestId(testId)).getByTestId("cal-time-event-m");

describe("세 화면이 같은 하루 타임라인을 쓴다", () => {
  it("브리프 · 달력 우측 패널 · 사이드바가 같은 하루 타임라인이다 — 축 · 칩 · 습관 표지 · 새 일정(N)", async () => {
    for (const ui of [brief, panel, sidebar]) {
      callMock.mockClear();
      resetScheduleCache();
      const view = render(ui());
      expect(screen.getAllByTestId("day-timeline")).toHaveLength(1);
      expect((await screen.findByTestId("cal-time-event-m")).style.top).toBe(topOf(540));
      expect(await screen.findByTestId("brf-axis-habit")).toBeTruthy();
      fireEvent.keyDown(screen.getByTestId("day-timeline"), { key: "n", code: "KeyN" });
      expect(screen.getByTestId("brf-draft")).toBeTruthy();
      expect(count("note_get_many")).toBe(1); // 본문(발췌·체크리스트)은 배치 한 번
      view.unmount();
    }
  });
});

describe("갱신 다리", () => {
  it("달력에서 고친 시각이 브리프 축에 즉시 보인다(노트 변경 신호 하나)", async () => {
    render(
      <>
        <div data-testid="b">{brief()}</div>
        <div data-testid="p">{panel()}</div>
      </>,
    );
    await waitFor(() => expect(chipIn("b")).toBeTruthy());
    await waitFor(() => expect(chipIn("p")).toBeTruthy());
    fireEvent.keyDown(chipIn("p"), { key: "ArrowDown" }); // +15분
    await waitFor(() => expect(row.start_time).toBe("09:15"));
    await waitFor(() => expect(chipIn("b").style.top).toBe(topOf(555)), { timeout: 2000 });
    expect(chipIn("p").style.top).toBe(topOf(555));
  });

  it("브리프를 한 번도 안 열어도 달력 축이 갱신된다 — 마운트된 축이 없을 때의 캐시도 낡지 않는다", async () => {
    await scheduleMonth("ws1", 2026, 8); // 어느 카드가 먼저 읽어 둔 캐시
    expect(count("dashboard_calendar")).toBe(1);
    row = { ...row, start_time: "13:00", end_time: "14:00" };
    bumpNoteQueryVersion();
    await act(async () => void (await new Promise((r) => setTimeout(r, 300))));
    render(panel());
    expect((await screen.findByTestId("cal-time-event-m")).style.top).toBe(topOf(780));
    row = { ...row, start_time: "15:00", end_time: "16:00" };
    bumpNoteQueryVersion();
    await waitFor(() => expect(screen.getByTestId("cal-time-event-m").style.top).toBe(topOf(900)), { timeout: 2000 });
  });

  it("숨은 화면은 다시 읽지 않고, 보이는 순간 한 번 맞춘다", async () => {
    const ui = (active: boolean) => <BriefActiveContext.Provider value={active}>{panel()}</BriefActiveContext.Provider>;
    const { rerender } = render(ui(true));
    await screen.findByTestId("cal-time-event-m");
    rerender(ui(false));
    const before = [count("dashboard_calendar"), count("note_get_many")];
    row = { ...row, start_time: "13:00", end_time: "14:00" };
    bumpNoteQueryVersion();
    await act(async () => void (await new Promise((r) => setTimeout(r, 300))));
    expect([count("dashboard_calendar"), count("note_get_many")]).toEqual(before);
    rerender(ui(true));
    await waitFor(() => expect(screen.getByTestId("cal-time-event-m").style.top).toBe(topOf(780)));
    expect(count("dashboard_calendar")).toBe(before[0] + 1);
  });

  it("한 화면에서 끄는 동안 재조회가 와도 드래그는 이어지고, 놓은 자리가 저장된다", async () => {
    render(panel());
    const chip = await screen.findByTestId("cal-time-event-m");
    fireEvent.pointerDown(chip, { button: 0, pointerId: 1, clientY: 100 });
    fireEvent.pointerMove(chip, { pointerId: 1, clientY: 100 + HOUR_ROW_H });
    expect(chip.style.top).toBe(topOf(600));
    const before = count("dashboard_calendar");
    bumpNoteQueryVersion(); // 다른 화면의 쓰기
    await waitFor(() => expect(count("dashboard_calendar")).toBeGreaterThan(before), { timeout: 2000 });
    await act(async () => {});
    expect(screen.getByTestId("cal-time-event-m")).toBe(chip);
    expect(chip.style.top).toBe(topOf(600));
    fireEvent.pointerMove(chip, { pointerId: 1, clientY: 100 + 2 * HOUR_ROW_H });
    fireEvent.pointerUp(chip, { pointerId: 1, clientY: 100 + 2 * HOUR_ROW_H });
    await waitFor(() => expect(row.start_time).toBe("11:00"));
  });

  it("반복 루틴을 고치면(같은 창 신호) 배경 띠가 바로 바뀐다 — rt: 캐시를 버린다", async () => {
    render(panel());
    await screen.findByTestId("cal-time-event-m");
    expect(screen.queryByTestId("cal-timeline-routine-r1")).toBeNull();
    routines = [{ id: "r1", workspace_id: "w", title: "출근", weekday_mask: 127, start_time: "09:00", end_time: "18:00", color_hue: null, skip_holidays: false, position: 0, created_at: "", updated_at: "" } as TimelineRoutine];
    act(() => bumpTimelineRoutineVersion());
    expect(await screen.findByTestId("cal-timeline-routine-r1")).toBeTruthy();
  });

  it("습관 표지 체크는 다른 화면의 표지에도 바로 반영된다", async () => {
    render(
      <>
        <div data-testid="p">{panel()}</div>
        <div data-testid="s">{sidebar()}</div>
      </>,
    );
    const mark = (id: string) => within(screen.getByTestId(id)).getByTestId("brf-axis-habit");
    await waitFor(() => expect(mark("p")).toBeTruthy());
    await waitFor(() => expect(mark("s")).toBeTruthy());
    fireEvent.click(mark("p"));
    await waitFor(() => expect(mark("s").getAttribute("aria-pressed")).toBe("true"));
  });

  it("본 창에서 만들면 트리도 다시 읽는다 — 독립 창(afterWrite 주입)은 읽지 않는다", async () => {
    const loadTree = vi.fn(async () => {});
    useNotesStore.setState({ loadTree } as never);
    const create = async () => {
      fireEvent.keyDown(screen.getByTestId("day-timeline"), { key: "n", code: "KeyN" });
      fireEvent.change(screen.getByTestId("brf-draft-input"), { target: { value: "새 일정" } });
      fireEvent.click(screen.getByTestId("brf-draft-create"));
      await waitFor(() => expect(screen.queryByTestId("brf-draft")).toBeNull());
    };
    const main = render(brief());
    await create();
    expect(loadTree).toHaveBeenCalledTimes(1);
    main.unmount();
    const afterWrite = vi.fn();
    render(<TodayAxisPane day={DAY} todayIso={DAY} nowMin={480} onStep={() => {}} onToday={() => {}} onPickDay={() => {}} afterWrite={afterWrite} />);
    await create();
    expect(afterWrite).toHaveBeenCalledTimes(1);
    expect(loadTree).toHaveBeenCalledTimes(1);
  });

  it("종일 필·월 카드에서 포커스 후 Delete 를 누르면 삭제 확인 모달이 뜬다 (Q10)", async () => {
    row = { ...row, start_time: null, end_time: null, position: 1 };
    const timeline = render(panel());
    const card = await screen.findByTestId("cal-detail-card-m");
    const noteBtn = within(card).getByTestId("cal-detail-note-m");
    fireEvent.click(card);
    expect(document.activeElement).toBe(noteBtn);
    fireEvent.keyDown(noteBtn, { key: "Delete" });
    expect(screen.getByTestId("modal-shell")).toBeDefined();
    timeline.unmount();

    const monthItems: CalendarItem[] = [calendarItem()];
    const month = render(<DayDetailBody selectedDay={null} monthLabel="2026-08" monthNotes={monthItems} onOpen={() => {}} />);
    const monthBtn = screen.getByTestId("cal-detail-note-m");
    fireEvent.keyDown(monthBtn, { key: "Backspace" });
    expect(screen.getByTestId("modal-shell")).toBeDefined();
    month.unmount();
  });
});
