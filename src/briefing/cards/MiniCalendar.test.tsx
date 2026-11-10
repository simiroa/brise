import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

vi.mock("../../lib/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/invoke")>()),
  call: vi.fn(),
  callSilent: vi.fn(),
}));

import { callSilent } from "../../lib/invoke";
import { useSettingsStore } from "../../stores/settings";
import { invalidate } from "../requestCache";
import { habitTintLevel } from "./habitCells";
import { MiniCalendar } from "./MiniCalendar";

const TODAY = "2026-10-19";
const callMock = vi.mocked(callSilent);

beforeEach(() => {
  callMock.mockReset();
  invalidate("");
  useSettingsStore.setState({ uiLang: "ko", weekStart: "monday", activeWorkspaceId: "w1", loaded: true, regionEnabled: false } as never);
});

describe("habitTintLevel", () => {
  it("예정 없음·하나도 안 함 = 0, 비율에 따라 1~3, 전부 = 4", () => {
    expect([habitTintLevel(0, 0), habitTintLevel(0, 3), habitTintLevel(1, 4), habitTintLevel(2, 4), habitTintLevel(3, 4), habitTintLevel(4, 4)]).toEqual([0, 0, 1, 2, 3, 4]);
  });
});

describe("MiniCalendar — 습관 농도", () => {
  it("그 달 합산 기록을 한 번만 읽고(습관 지정 없음) 오늘까지만 틴트·툴팁 '완료 n/m'", async () => {
    callMock.mockImplementation((async (cmd: string, args: { from?: string; to?: string }) => {
      if (cmd === "habit_history") {
        // 서버는 오늘 뒤를 안 준다 — 요청 범위만 돌려준다.
        return {
          from: args.from,
          to: args.to,
          days: [
            { day: "2026-10-18", scheduled: 3, done: 3, count: 0 },
            { day: TODAY, scheduled: 4, done: 1, count: 0 },
          ],
        };
      }
      if (cmd === "dashboard_calendar") return { year: 2026, month: 10, items: [] };
      if (cmd === "timeline_routine_list") return { routines: [] };
      return {};
    }) as never);
    render(<MiniCalendar day={TODAY} todayIso={TODAY} onPick={() => {}} />);
    const full = await screen.findByTestId("brf-cal-day-2026-10-18");
    await waitFor(() => expect(full.getAttribute("data-tint")).toBe("4"));
    expect(full.getAttribute("title")).toBe("완료 3/3");
    expect(full.getAttribute("aria-label")).toContain("완료 3/3");
    expect(screen.getByTestId(`brf-cal-day-${TODAY}`).getAttribute("data-tint")).toBe("1");
    expect(screen.getByTestId("brf-cal-day-2026-10-25").getAttribute("data-tint")).toBeNull(); // 미래
    expect(screen.getByTestId("brf-cal-day-2026-10-05").getAttribute("data-tint")).toBeNull(); // 기록 없는 날
    const hist = callMock.mock.calls.filter((c) => c[0] === "habit_history");
    expect(hist).toHaveLength(1);
    expect(hist[0][1]).toMatchObject({ from: "2026-10-01", to: TODAY });
    expect(hist[0][1]).not.toHaveProperty("habit_id");
  });
});

describe("MiniCalendar — D-day 목표일 표지 (W12 D4)", () => {
  it("습관 주간의 D-day 목표일 칸에 고리가 뜨고 툴팁·aria 에 목표 이름이 붙는다(칸을 누르면 그 날로 — 기존 onPick)", async () => {
    callMock.mockImplementation((async (cmd: string) => (cmd === "dashboard_calendar" ? { year: 2026, month: 10, items: [] } : cmd === "timeline_routine_list" ? { routines: [] } : cmd === "habit_history" ? { days: [] } : {})) as never);
    const week = { from: "2026-10-13", to: TODAY, today: TODAY, rows: [{ habit: { id: "g", kind: "dday", ends_on: "2026-10-28", title: "시험", hue: 1 } }], done_count: 0, scheduled_count: 0, rate: null } as never;
    const onPick = vi.fn();
    render(<MiniCalendar day={TODAY} todayIso={TODAY} onPick={onPick} habitWeek={week} />);
    const cell = await screen.findByTestId("brf-cal-day-2026-10-28");
    expect(cell.querySelector('[data-testid="brf-cal-dd"]')).not.toBeNull();
    expect(cell.getAttribute("aria-label")).toContain("시험");
    expect(screen.getByTestId("brf-cal-day-2026-10-27").querySelector('[data-testid="brf-cal-dd"]')).toBeNull();
    cell.click();
    expect(onPick).toHaveBeenCalledWith("2026-10-28");
  });
});

