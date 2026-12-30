import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

vi.mock("../../../lib/invoke", () => ({
  call: vi.fn(async () => ({})),
  callSilent: vi.fn(async () => ({})),
  registerFlush: () => () => {},
  flushAll: async () => {},
  emitNotice: () => {},
}));

import { MonthGrid } from "./MonthGrid";
import { buildCalendarGrid } from "../../leftpanel/expanded/calendarGrid";
import { useUiStore } from "../../../stores/ui";
import { useTabsStore } from "../../../stores/tabs";
import { useSettingsStore } from "../../../stores/settings";
import { normalizeDashboardTabs } from "../../../stores/settings";

beforeEach(() => {
  useUiStore.setState({ homeInnerTab: "calendar", briefPickDay: null } as never);
  useSettingsStore.setState({ uiLang: "en", dashboardTabs: normalizeDashboardTabs(undefined) } as never);
});

describe("월 그리드 D-day 표지 (W12 D4)", () => {
  const cells = buildCalendarGrid(2026, 11); // 2026-12
  const props = {
    weekdayLabels: ["S", "M", "T", "W", "T", "F", "S"],
    cells,
    items: [],
    recordCounts: new Map<string, number>(),
    todayIso: "2026-12-01",
    selectedDay: null,
    isDragHighlighted: () => false,
    onCellPointerDown: vi.fn(),
    onCellPointerEnter: vi.fn(),
    onPick: vi.fn(),
    onQuickCreate: vi.fn(),
    onOpenNote: vi.fn(),
    forecast: null,
  };
  it("목표일 칸에 배지가 뜨고, 누르면 칸 선택 없이 그 날을 브리프로 연다", () => {
    useTabsStore.setState({ setActiveTab: vi.fn() } as never);
    const ddayDays = new Map([["2026-12-10", [{ habitId: "h", title: "시험", hue: null }]]]);
    render(<MonthGrid {...props} ddayDays={ddayDays} />);
    expect(screen.queryByTestId("home-cal-dday-2026-12-09")).toBeNull();
    const badge = screen.getByTestId("home-cal-dday-2026-12-10");
    expect(badge.getAttribute("title")).toBe("시험");
    fireEvent.click(badge);
    expect(props.onPick).not.toHaveBeenCalled();
    expect(useUiStore.getState().briefPickDay).toMatchObject({ day: "2026-12-10" });
    expect(useUiStore.getState().homeInnerTab).toBe("brief");
  });

  it("누르면 브리프 탭으로 가며 그 날을 단발 신호로 남긴다 — 연속 요청은 seq 가 오른다", () => {
    const setActive = vi.fn();
    useTabsStore.setState({ setActiveTab: setActive } as never);
    render(<MonthGrid {...props} ddayDays={new Map([["2026-12-10", [{ habitId: "h", title: "시험", hue: null }]]])} />);
    fireEvent.click(screen.getByTestId("home-cal-dday-2026-12-10"));
    const first = useUiStore.getState().briefPickDay!.seq;
    expect(setActive).toHaveBeenCalledWith("home");
    fireEvent.click(screen.getByTestId("home-cal-dday-2026-12-10"));
    expect(useUiStore.getState().briefPickDay).toEqual({ day: "2026-12-10", seq: first + 1 });
  });
});
