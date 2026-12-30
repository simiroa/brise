import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  dayItems: [
    {
      note_id: "n1",
      date_id: "d1",
      title: "오전 회의",
      kind: "event" as const,
      year: 2026,
      month: 12,
      day: 6,
      end_year: 2026,
      end_month: 12,
      end_day: 6,
      start_time: "09:00",
      end_time: "10:00",
      span_start: "2026-12-06",
      span_end: "2026-12-06",
      is_occurrence: false,
      remind: false,
    },
  ],
  routines: [],
  call: vi.fn(async () => ({ note_id: "n-new" })),
  commitDateRow: vi.fn(async () => true),
  removeDateRow: vi.fn(async () => true),
  bumpScheduleVersion: vi.fn(),
  showUndoToast: vi.fn(),
}));

vi.mock("../stores/settings", () => {
  const state = { uiLang: "ko", activeWorkspaceId: "ws-1" };
  const hook = <T,>(sel: (s: typeof state) => T): T => sel(state);
  hook.getState = () => state;
  return { useSettingsStore: hook };
});

vi.mock("../briefing/hooks/useBriefingData", async (orig) => ({
  ...(await orig<typeof import("../briefing/hooks/useBriefingData")>()),
  useDayItems: () => ({
    status: "ready",
    data: { day: "2026-12-06", items: mocks.dayItems, nextItems: [], routines: mocks.routines, holidayName: null },
    reload: vi.fn(),
  }),
  useNow: () => new Date(2026, 11, 6, 8, 30, 0),
}));

vi.mock("../briefing/scheduleVersion", () => ({
  bumpScheduleVersion: mocks.bumpScheduleVersion,
}));

vi.mock("../components/home/calendar/dateWrite", () => ({
  commitDateRow: mocks.commitDateRow,
  removeDateRow: mocks.removeDateRow,
}));

vi.mock("../lib/invoke", () => ({
  call: mocks.call,
  callSilent: (..._args: unknown[]) => mocks.call(),
}));

vi.mock("../lib/undo", () => ({
  showUndoToast: mocks.showUndoToast,
}));

vi.mock("./useBackClosable", () => ({
  useBackClosable: vi.fn(),
}));

import {
  clampMobileHourH,
  DEFAULT_MOBILE_HOUR_H,
  MobileDaySheet,
  pinchScaleHourH,
} from "./MobileDaySheet";

describe("MobileDaySheet (full-page touch timeline)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders as full-page route with back/day navigation and zoom controls", () => {
    const onClose = vi.fn();
    const onChangeDay = vi.fn();
    render(
      <MobileDaySheet
        day="2026-12-06"
        onChangeDay={onChangeDay}
        onOpenNote={vi.fn()}
        onClose={onClose}
      />,
    );

    const page = screen.getByTestId("mobile-day-sheet");
    expect(page.tagName).toBe("SECTION");
    expect(page.className).toContain("mobile-day-page");

    fireEvent.click(screen.getByTestId("mobile-day-back"));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("mobile-day-next"));
    expect(onChangeDay).toHaveBeenCalledWith("2026-12-07");

    fireEvent.click(screen.getByTestId("mobile-day-zoom-in"));
    expect(screen.getByTestId("mobile-day-zoom-fit").textContent).not.toContain("100%");

    expect(pinchScaleHourH(DEFAULT_MOBILE_HOUR_H, 100, 200)).toBe(DEFAULT_MOBILE_HOUR_H * 2);
    expect(clampMobileHourH(999)).toBe(180);
    expect(clampMobileHourH(5)).toBe(24);
  });

  it("tapping an event navigates to the note, and adding via + calls briefing_block_create", async () => {
    const onClose = vi.fn();
    const onOpenNote = vi.fn();
    const onAfterWrite = vi.fn();
    render(
      <MobileDaySheet
        day="2026-12-06"
        onChangeDay={vi.fn()}
        onOpenNote={onOpenNote}
        onClose={onClose}
        onAfterWrite={onAfterWrite}
      />,
    );

    fireEvent.click(screen.getByTestId("mobile-day-event-n1"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenNote).toHaveBeenCalledWith("n1");

    fireEvent.click(screen.getByTestId("mobile-day-add"));
    fireEvent.change(screen.getByTestId("mobile-timeline-draft-title"), { target: { value: "저녁 약속" } });
    fireEvent.click(screen.getByTestId("mobile-timeline-draft-save"));

    await waitFor(() => {
      expect(mocks.call).toHaveBeenCalledWith(
        "briefing_block_create",
        expect.objectContaining({ day: "2026-12-06", title: "저녁 약속" }),
      );
    });
    expect(mocks.bumpScheduleVersion).toHaveBeenCalled();
    expect(onAfterWrite).toHaveBeenCalled();
  });

  it("long-pressing an event without dragging opens edit modal for time change or delete", async () => {
    vi.useFakeTimers();
    try {
      render(
        <MobileDaySheet
          day="2026-12-06"
          onChangeDay={vi.fn()}
          onOpenNote={vi.fn()}
          onClose={vi.fn()}
        />,
      );

      const evEl = screen.getByTestId("mobile-day-event-n1");
      fireEvent.pointerDown(evEl, { clientX: 120, clientY: 500, pointerId: 1 });
      act(() => {
        vi.advanceTimersByTime(380);
      });
      fireEvent.pointerUp(evEl);

      expect(screen.getByTestId("mobile-timeline-edit-save")).toBeTruthy();
      fireEvent.click(screen.getByTestId("mobile-timeline-edit-delete"));
      await act(async () => {
        await Promise.resolve();
      });
      expect(mocks.removeDateRow).toHaveBeenCalledWith("n1", "d1");
    } finally {
      vi.useRealTimers();
    }
  });

  it("supports top and bottom snap resize handles and long-press move", async () => {
    vi.useFakeTimers();
    try {
      const { container } = render(
        <MobileDaySheet
          day="2026-12-06"
          onChangeDay={vi.fn()}
          onOpenNote={vi.fn()}
          onClose={vi.fn()}
        />,
      );
      const canvas = container.querySelector(".mobile-day-canvas") as HTMLElement;
      vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
        top: 0,
        bottom: 1248,
        left: 0,
        right: 390,
        width: 390,
        height: 1248,
        x: 0,
        y: 0,
        toJSON: () => {},
      });

      // Top resize handle: 09:00 -> 08:30 (510min * (52/60) = 442px)
      const topHandle = screen.getByTestId("mobile-timeline-resize-top-n1");
      fireEvent.pointerDown(topHandle, { clientX: 120, clientY: 468, pointerId: 2 });
      fireEvent.pointerMove(window, { clientX: 120, clientY: 442, pointerId: 2 });
      await act(async () => {
        fireEvent.pointerUp(window, { clientX: 120, clientY: 442, pointerId: 2 });
        await Promise.resolve();
      });
      expect(mocks.commitDateRow).toHaveBeenCalledTimes(1);

      // Long-press drag move
      const evEl = screen.getByTestId("mobile-day-event-n1");
      fireEvent.pointerDown(evEl, { clientX: 120, clientY: 480, pointerId: 3 });
      act(() => {
        vi.advanceTimersByTime(380);
      });
      fireEvent.pointerMove(window, { clientX: 120, clientY: 532, pointerId: 3 });
      await act(async () => {
        fireEvent.pointerUp(window, { clientX: 120, clientY: 532, pointerId: 3 });
        await Promise.resolve();
      });
      expect(mocks.commitDateRow).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("long-pressing an all-day chip and dragging onto canvas places it on the timeline", async () => {
    vi.useFakeTimers();
    mocks.dayItems.push({
      note_id: "n-allday",
      date_id: "d-allday",
      title: "종일 메모",
      kind: "event",
      year: 2026,
      month: 12,
      day: 6,
      end_year: 2026,
      end_month: 12,
      end_day: 6,
      start_time: null,
      end_time: null,
      span_start: "2026-12-06",
      span_end: "2026-12-06",
      is_occurrence: false,
      remind: false,
    } as never);
    try {
      const { container } = render(
        <MobileDaySheet
          day="2026-12-06"
          onChangeDay={vi.fn()}
          onOpenNote={vi.fn()}
          onClose={vi.fn()}
        />,
      );
      const scroll = screen.getByTestId("mobile-day-scroll");
      const canvas = container.querySelector(".mobile-day-canvas") as HTMLElement;
      vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue({
        top: 100,
        bottom: 700,
        left: 0,
        right: 390,
        width: 390,
        height: 600,
        x: 0,
        y: 100,
        toJSON: () => {},
      });
      vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
        top: 100,
        bottom: 1348,
        left: 0,
        right: 390,
        width: 390,
        height: 1248,
        x: 0,
        y: 100,
        toJSON: () => {},
      });

      const chip = screen.getByTestId("mobile-day-allday-n-allday");
      fireEvent.pointerDown(chip, { clientX: 80, clientY: 60, pointerId: 4 });
      act(() => {
        vi.advanceTimersByTime(380);
      });
      fireEvent.pointerMove(window, { clientX: 80, clientY: 100 + 520, pointerId: 4 });
      await act(async () => {
        fireEvent.pointerUp(window, { clientX: 80, clientY: 100 + 520, pointerId: 4 });
        await Promise.resolve();
      });

      expect(mocks.commitDateRow).toHaveBeenCalledWith("n-allday", "d-allday", expect.any(Function), expect.any(String));
    } finally {
      mocks.dayItems.pop();
      vi.useRealTimers();
    }
  });

  it("disables save when end time <= start time and resets click suppression after drag", async () => {
    vi.useFakeTimers();
    const onOpenNote = vi.fn();
    try {
      render(
        <MobileDaySheet
          day="2026-12-06"
          onChangeDay={vi.fn()}
          onOpenNote={onOpenNote}
          onClose={vi.fn()}
        />,
      );

      // Drag move without click still allows subsequent click after 60ms timer
      const evEl = screen.getByTestId("mobile-day-event-n1");
      fireEvent.pointerDown(evEl, { clientX: 120, clientY: 480, pointerId: 5 });
      act(() => {
        vi.advanceTimersByTime(380);
      });
      await act(async () => {
        fireEvent.pointerUp(window, { clientX: 120, clientY: 480, pointerId: 5 });
        await Promise.resolve();
      });
      // Unmoved long-press opened edit modal; validate end <= start disables save
      const inputs = document.querySelectorAll<HTMLInputElement>(".mobile-day-time-input");
      fireEvent.change(inputs[1], { target: { value: "08:00" } });
      fireEvent.blur(inputs[1]);
      expect((screen.getByTestId("mobile-timeline-edit-save") as HTMLButtonElement).disabled).toBe(true);

      // Close edit modal by clicking backdrop, advance >60ms so suppressClickRef resets, then tap event
      fireEvent.click(document.querySelector(".mobile-modal-backdrop")!);
      act(() => {
        vi.advanceTimersByTime(100);
      });
      fireEvent.click(screen.getByTestId("mobile-day-event-n1"));
      expect(onOpenNote).toHaveBeenCalledWith("n1");
    } finally {
      vi.useRealTimers();
    }
  });
});
