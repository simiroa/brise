import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import type { ComponentProps } from "react";

const callMock = vi.fn();
const silentMock = vi.fn();
vi.mock("../lib/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/invoke")>()),
  call: (...a: unknown[]) => callMock(...a),
  callSilent: (...a: unknown[]) => silentMock(...a),
}));
const undoMock = vi.fn();
vi.mock("../lib/undo", () => ({ showUndoToast: (...a: unknown[]) => undoMock(...a) }));
vi.mock("../lib/openNoteInMain", () => ({ requestOpenNoteInMain: vi.fn(() => Promise.resolve()) }));
vi.mock("../lib/diag", () => ({ reportFallback: vi.fn() }));
// jsdom 의 rect 는 전부 0 이라 진짜 끌기로는 아무것도 만들어지지 않는다 — 축은 "빈 시간을 끌어 놓았다"는
// 콜백(onCreateTimedNote)만 내는 껍데기로 바꾼다. 축 자체의 동작은 DayDetailPanel.test.tsx 가 지킨다.
vi.mock("../components/home/calendar/DayAxis", () => ({
  TimeAxis: (p: {
    day: string | null;
    dropPreview?: { title: string } | null;
    onCreateTimedNote?: (d: string, s: number, e: number) => void;
    overlay?: (ctx: { pxPerMin: number }) => import("react").ReactNode;
    rangeToggleSlot?: HTMLElement | null;
  }) => (
    <div data-testid="axis-stub" data-ghost={p.dropPreview?.title ?? ""} data-slot={p.rangeToggleSlot?.className ?? ""}>
      {p.overlay?.({ pxPerMin: 1 })}
      <button type="button" data-testid="stub-drag-create" onClick={() => p.onCreateTimedNote?.(p.day!, 600, 690)} />
    </div>
  ),
}));

import { useSettingsStore } from "../stores/settings";
import { TodayAxisPane } from "./TodayAxisPane";
import { resetScheduleVersion } from "./scheduleVersion";

const DAY = "2026-10-20";
const TODAY = "2026-10-19";

function setup(over: Partial<ComponentProps<typeof TodayAxisPane>> = {}) {
  const onStep = vi.fn();
  const onToday = vi.fn();
  const ui = (day: string) => (
    <TodayAxisPane todayIso={TODAY} nowMin={8 * 60} onStep={onStep} onToday={onToday} onPickDay={() => {}} {...over} day={day} />
  );
  const r = render(ui(over.day ?? DAY));
  return { onStep, onToday, rerender: (day: string) => r.rerender(ui(day)) };
}

const times = () => `${(screen.getByTestId("brf-draft-start") as HTMLInputElement).value}–${(screen.getByTestId("brf-draft-end") as HTMLInputElement).value}`;
const input = () => screen.getByTestId("brf-draft-input") as HTMLInputElement;

beforeEach(() => {
  callMock.mockReset();
  silentMock.mockReset();
  undoMock.mockReset();
  resetScheduleVersion();
  silentMock.mockImplementation((cmd: string) => {
    if (cmd === "dashboard_calendar") return Promise.resolve({ year: 2026, month: 10, items: [] });
    if (cmd === "timeline_routine_list") return Promise.resolve({ routines: [] });
    return Promise.resolve({});
  });
  useSettingsStore.setState({ activeWorkspaceId: "w1", regionEnabled: false, holidayRegion: "none" });
});

describe("TodayAxisPane — 습관 알림 표지(overlay 슬롯)", () => {
  const habits = {
    from: TODAY, to: TODAY, today: TODAY, done_count: 0, scheduled_count: 1, rate: 0,
    rows: [
      {
        habit: { id: "h1", workspace_id: "w", title: "약", icon: "💊", hue: null, weekday_mask: 127, position: 0, archived_at: null, created_at: "", time_of_day: "any", target_per_week: null, target_per_month: null, ends_on: null, remind_at: "20:00", kind: "habit", count_target: null, count_dir: null, count_unit: null, count_period: null, remind_days_before: null, starts_on: null },
        days: [{ day: TODAY, scheduled: true, done: false, count: 0 }], goal_days: [], due_today: true, skipped_today: false, goal_done: 0, streak: 0, done_count: 0, scheduled_count: 1, rate: 0, lifetime_done: 0, lifetime_due: 0, lifetime_rate: null,
      },
    ],
  };

  it("오늘을 볼 때 알림 시각에 표지가 뜨고, 누르면 오늘 체크 토글", () => {
    const toggle = vi.fn(() => Promise.resolve());
    setup({ day: TODAY, habits, onToggleHabit: toggle });
    const m = screen.getByTestId("brf-axis-habit");
    expect(m.style.top).toBe("1200px");
    fireEvent.click(m);
    expect(toggle).toHaveBeenCalledWith("h1", TODAY, true);
  });

  it("다른 날을 보면 표지가 없고, habits 를 안 넘기면(옛 호출) 슬롯 자체가 없다", () => {
    setup({ day: DAY, habits, onToggleHabit: vi.fn() });
    expect(screen.queryByTestId("brf-axis-habit")).toBeNull();
  });

  it("habits 없이 마운트해도 그대로", () => {
    setup({ day: TODAY });
    expect(screen.queryByTestId("brf-axis-habit")).toBeNull();
  });
});

describe("TodayAxisPane — 축에서 일정 만들기", () => {
  it("빈 시간을 끌어 놓으면 제목칸이 뜨고, Enter 한 번 = briefing_block_create 한 번", async () => {
    let resolve!: (v: unknown) => void;
    callMock.mockImplementation(() => new Promise((r) => (resolve = r)));
    setup();
    fireEvent.click(screen.getByTestId("stub-drag-create"));
    expect(input()).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(input()));
    fireEvent.change(input(), { target: { value: "  주간 계획 " } });
    expect(screen.getByTestId("axis-stub").dataset.ghost).toBe("  주간 계획 ");
    fireEvent.keyDown(input(), { key: "Enter" });
    fireEvent.keyDown(input(), { key: "Enter" }); // 저장 중 연타 — 두 번째는 막힌다
    fireEvent.blur(input());
    expect(callMock).toHaveBeenCalledTimes(1);
    expect(callMock).toHaveBeenCalledWith("briefing_block_create", {
      workspace_id: "w1",
      day: DAY,
      start_time: "10:00",
      end_time: "11:30",
      title: "주간 계획",
    });
    await act(async () => resolve({ note_id: "n9", date_id: "d9" }));
    await waitFor(() => expect(screen.queryByTestId("brf-draft")).toBeNull());
    expect(undoMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("brf-live").textContent).toContain("주간 계획");
  });

  it("되돌리기 = 만든 노트를 휴지통으로(note_delete)", async () => {
    callMock.mockResolvedValue({ note_id: "n9", date_id: "d9" });
    setup();
    fireEvent.click(screen.getByTestId("stub-drag-create"));
    fireEvent.change(input(), { target: { value: "치과" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(undoMock).toHaveBeenCalled());
    const onUndo = undoMock.mock.calls[0][1] as () => void;
    onUndo();
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("note_delete", { id: "n9" }));
  });

  it("IME 조합 중 Enter 는 글자 확정이다 — 아무것도 쓰지 않는다", () => {
    setup();
    fireEvent.click(screen.getByTestId("stub-drag-create"));
    fireEvent.change(input(), { target: { value: "회의" } });
    fireEvent.keyDown(input(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(input(), { key: "Enter", keyCode: 229 });
    expect(callMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("brf-draft")).toBeTruthy();
  });

  it("Esc 는 초안을 접는다 — 쓰기 0", () => {
    setup();
    fireEvent.click(screen.getByTestId("stub-drag-create"));
    fireEvent.change(input(), { target: { value: "회의" } });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("brf-draft")).toBeNull();
    expect(callMock).not.toHaveBeenCalled();
  });

  it("빈 제목: Enter 는 쓰지 않고, 바깥(mousedown)을 누르면 팝오버 취소", () => {
    setup();
    fireEvent.click(screen.getByTestId("stub-drag-create"));
    expect(screen.getByTestId("brf-draft-popover")).toBeTruthy();
    expect(document.querySelector(".modal-scrim")).toBeNull();
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(callMock).not.toHaveBeenCalled();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId("brf-draft-popover")).toBeNull();
    expect(screen.queryByTestId("brf-draft")).toBeNull();
    expect(callMock).not.toHaveBeenCalled();
  });

  it("저장이 실패하면 초안이 남는다(아무것도 안 쓰였다 — call() 이 토스트)", async () => {
    callMock.mockRejectedValue(new Error("VALIDATION"));
    setup();
    fireEvent.click(screen.getByTestId("stub-drag-create"));
    fireEvent.change(input(), { target: { value: "회의" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(input().disabled).toBe(false));
    expect(screen.getByTestId("brf-draft")).toBeTruthy();
    expect(undoMock).not.toHaveBeenCalled();
    // 저장 중 disabled 로 빠졌던 포커스가 돌아온다 — 바로 Enter 로 다시 시도할 수 있다.
    await waitFor(() => expect(document.activeElement).toBe(input()));
  });

  it("초안이 떠 있는 채 빈 시간을 다시 끌면 범위가 바뀌고 제목칸으로 포커스가 돌아온다", async () => {
    setup();
    fireEvent.click(screen.getByTestId("stub-drag-create"));
    fireEvent.change(input(), { target: { value: "회의" } });
    fireEvent.change(screen.getByTestId("brf-draft-start"), { target: { value: "10:15" } });
    input().blur(); // 축을 누르는 순간 칸이 포커스를 잃는다
    fireEvent.click(screen.getByTestId("stub-drag-create")); // 10:00–11:30 으로 다시
    expect(times()).toBe("10:00–11:30");
    expect(input().value).toBe("회의");
    await waitFor(() => expect(document.activeElement).toBe(input()));
  });

  it("축 칸은 포커스를 받는다(tabIndex -1) — 빈 곳을 눌러도 N 이 닿는다", () => {
    setup();
    const pane = screen.getByTestId("brf-today");
    expect(pane.tabIndex).toBe(-1);
    pane.focus();
    expect(document.activeElement).toBe(pane);
  });

  it("키보드로 만들기: N(한글 자판이어도 물리 키) → 다른 날이면 09:00–09:30, 시각 칸으로 옮긴다", () => {
    setup();
    fireEvent.keyDown(screen.getByTestId("brf-today"), { key: "ㅜ", code: "KeyN" });
    expect(times()).toBe("09:00–09:30");
    fireEvent.change(screen.getByTestId("brf-draft-start"), { target: { value: "09:15" } });
    expect(times()).toBe("09:15–09:30");
    fireEvent.change(screen.getByTestId("brf-draft-end"), { target: { value: "10:00" } });
    expect(times()).toBe("09:15–10:00");
  });

  it("끌기는 팝오버 → [자세히] 로 같은 초안을 모달로 올리고, 날짜·메모 포함 1건만 만든다 (Q9)", async () => {
    callMock.mockResolvedValue({ note_id: "n1", date_id: "d1" });
    setup();
    fireEvent.click(screen.getByTestId("stub-drag-create"));
    expect(screen.getByTestId("brf-draft-popover")).toBeTruthy();
    expect(screen.queryByTestId("modal-shell")).toBeNull();
    fireEvent.change(input(), { target: { value: "회의" } });
    fireEvent.change(screen.getByTestId("brf-draft-start"), { target: { value: "10:15" } });
    fireEvent.click(screen.getByTestId("brf-draft-more"));

    expect(screen.queryByTestId("brf-draft-popover")).toBeNull();
    expect(screen.getByTestId("modal-shell")).toBeTruthy();
    expect(input().value).toBe("회의");
    expect(times()).toBe("10:15–11:30");
    expect(callMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId("brf-draft-day"), { target: { value: "2026-10-21" } });
    fireEvent.blur(screen.getByTestId("brf-draft-day")); // DateField 는 blur/Enter 에서 확정
    fireEvent.change(screen.getByTestId("brf-draft-memo"), { target: { value: "안건" } });
    fireEvent.keyDown(screen.getByTestId("brf-draft-memo"), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(callMock).toHaveBeenCalledTimes(1));
    const args = callMock.mock.calls.find((c) => c[0] === "briefing_block_create")![1];
    expect(args).toMatchObject({ day: "2026-10-21", start_time: "10:15", end_time: "11:30", memo: "안건", title: "회의" });
    expect(args).not.toHaveProperty("folder_id");
    expect(args).not.toHaveProperty("remind_offset_min");
  });

  it("N 키는 모달로 열고, 팝오버의 폴더 Select 선택·Esc 1회는 팝오버를 닫지 않는다 (Q9)", () => {
    setup();
    fireEvent.keyDown(screen.getByTestId("brf-today"), { key: "n", code: "KeyN" });
    expect(screen.getByTestId("modal-shell")).toBeTruthy();
    expect(screen.queryByTestId("brf-draft-popover")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("modal-shell")).toBeNull();

    fireEvent.click(screen.getByTestId("stub-drag-create"));
    const pop = screen.getByTestId("brf-draft-popover");
    fireEvent.click(screen.getByTestId("brf-draft-folder"));
    const listbox = screen.getByRole("listbox");
    expect(pop.contains(listbox)).toBe(true);
    // 드롭다운 내부 항목 mouseDown/click 은 팝오버를 닫지 않는다
    fireEvent.mouseDown(listbox);
    expect(screen.getByTestId("brf-draft-popover")).toBeTruthy();
    // Esc 1회 → 드롭다운만 닫힌다
    fireEvent.keyDown(listbox, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByTestId("brf-draft-popover")).toBeTruthy();
    // Esc 2회 → 팝오버가 닫히고 쓰기는 0건
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("brf-draft-popover")).toBeNull();
    expect(callMock).not.toHaveBeenCalled();
  });

  it("자정 끝(24:00)은 23:59 로 눌러 보낸다(같은 날 start ≤ end)", async () => {
    callMock.mockResolvedValue({ note_id: "n1", date_id: "d1" });
    setup();
    fireEvent.keyDown(screen.getByTestId("brf-today"), { key: "n", code: "KeyN" });
    fireEvent.change(screen.getByTestId("brf-draft-end"), { target: { value: "23:59" } });
    fireEvent.change(input(), { target: { value: "야간" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(callMock).toHaveBeenCalled());
    expect(callMock.mock.calls[0][1]).toMatchObject({ start_time: "09:00", end_time: "23:59" });
  });
});

describe("TodayAxisPane — 날짜 이동", () => {
  it("‹ › 버튼, 그리고 날짜를 누르면 열리는 달력의 [오늘](누르면 팝오버가 닫힌다)", () => {
    const { onStep, onToday } = setup();
    fireEvent.click(screen.getByTestId("brf-day-prev"));
    fireEvent.click(screen.getByTestId("brf-day-next"));
    expect(screen.queryByTestId("brf-day-today")).toBeNull(); // 줄에는 없다 — 달력 안에만
    fireEvent.click(screen.getByTestId("brf-day-pick"));
    fireEvent.click(screen.getByTestId("brf-day-today"));
    expect(onStep.mock.calls).toEqual([[-1], [1]]);
    expect(onToday).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("brf-cal-pop")).toBeNull();
  });

  it("오늘을 보고 있으면 달력의 [오늘]은 비활성 — 제목 줄 = 제목·범위 토글·+·톱니, 날짜 줄 = ‹ 날짜 › 만(상대 표기 없음)", () => {
    setup({ day: TODAY });
    fireEvent.click(screen.getByTestId("brf-day-pick"));
    expect((screen.getByTestId("brf-day-today") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("brf-today").classList.contains("brf-card")).toBe(true); // 면은 .brf-card 한 규칙이 갖는다
    expect(screen.getByTestId("brf-today").querySelector(".brf-card-title")?.textContent).toBe("Timeline");
    expect(screen.getByTestId("brf-gear-axis_range")).toBeTruthy();
    // 날짜 칸은 날짜만(폭 고정) — "오늘"은 툴팁과 색(is-today)으로만, 글자를 끼워 폭을 바꾸지 않는다.
    const label = screen.getByTestId("brf-day-label");
    expect(label.textContent).not.toContain("Today");
    expect(label.getAttribute("title")).toBe("Today");
    expect(label.classList.contains("is-today")).toBe(true);
    const head = screen.getByTestId("brf-today").querySelector(".brf-card-head")!;
    expect(head.contains(screen.getByTestId("brf-add"))).toBe(true);
    // 범위 토글은 축이 이 제목 줄 자리로 포털한다(상태는 축에 남는다) — 자리가 축에 넘어갔는지만 본다(축은 껍데기).
    expect(head.querySelector(".brf-range-slot")).toBeTruthy();
    // 순서 = ⚙ · 보기 · + (2026-11-26 오너)
    const order = [screen.getByTestId("brf-gear-axis_range"), head.querySelector(".brf-range-slot")!, screen.getByTestId("brf-add")];
    expect(order.every((el, i) => i === 0 || (order[i - 1].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0)).toBe(true);
    expect(screen.getByTestId("axis-stub").getAttribute("data-slot")).toBe("brf-range-slot");
    const nav = screen.getByTestId("brf-today").querySelector(".brf-nav")!;
    expect(nav.contains(screen.getByTestId("brf-day-pick"))).toBe(true);
    expect(nav.contains(screen.getByTestId("brf-add"))).toBe(false);
  });

  it("가로 휠(트랙패드 쓸어넘기기)은 하루, 세로 휠은 축 스크롤 몫", () => {
    const { onStep } = setup();
    const pane = screen.getByTestId("brf-today");
    fireEvent.wheel(pane, { deltaX: 0, deltaY: 120 });
    expect(onStep).not.toHaveBeenCalled();
    fireEvent.wheel(pane, { deltaX: 120, deltaY: 4 });
    expect(onStep).toHaveBeenCalledWith(1);
  });

  it("터치 스와이프 — 오른쪽으로 밀면 이전 날", () => {
    const { onStep } = setup();
    const pane = screen.getByTestId("brf-today");
    fireEvent.touchStart(pane, { touches: [{ clientX: 100, clientY: 200 }] });
    fireEvent.touchEnd(pane, { changedTouches: [{ clientX: 220, clientY: 210 }] });
    expect(onStep).toHaveBeenCalledWith(-1);
  });

  it("다른 날로 넘어가면 초안은 버린다(쓰기 0)", () => {
    const { rerender } = setup();
    fireEvent.click(screen.getByTestId("stub-drag-create"));
    expect(screen.getByTestId("brf-draft")).toBeTruthy();
    rerender("2026-10-21");
    expect(screen.queryByTestId("brf-draft")).toBeNull();
    expect(callMock).not.toHaveBeenCalled();
  });
});
