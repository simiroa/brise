import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MonthCalendar } from "./MonthCalendar";
import { buildMonthCells } from "../leftpanel/expanded/calendarGrid";

describe("buildMonthCells — 월 격자 한 곳", () => {
  it("주 단위 null 패딩, 기원전은 iso 가 null", () => {
    const c = buildMonthCells(2026, 11, "sunday"); // 2026-11-01 = 일요일
    expect(c.length % 7).toBe(0);
    expect(c[0]?.iso).toBe("2026-11-01");
    expect(buildMonthCells(2026, 11, "monday")[0]).toBeNull();
    expect(buildMonthCells(-350, 3, "sunday").every((x) => x === null || x.iso === null)).toBe(true);
  });
});

describe("MonthCalendar", () => {
  it("single: 칸을 누르면 iso 로 onPick, 선택일은 data-highlight=start", () => {
    const onPick = vi.fn();
    render(<MonthCalendar year={2026} month={11} onNavMonth={() => {}} selection={{ mode: "single", selected: "2026-11-09", onPick }} testIds={{ cell: (c) => `d-${c.iso}` }} />);
    expect(screen.getByTestId("d-2026-11-09").getAttribute("data-highlight")).toBe("start");
    fireEvent.click(screen.getByTestId("d-2026-11-10"));
    expect(onPick).toHaveBeenCalledWith("2026-11-10");
  });

  it("decorate 의 onActivate 가 기본 고르기를 대신하고 disabled 가 막는다", () => {
    const act = vi.fn();
    render(
      <MonthCalendar
        year={2026}
        month={11}
        onNavMonth={() => {}}
        selection={{ mode: "none" }}
        testIds={{ cell: (c) => `d-${c.day}` }}
        decorate={(c) => ({ onActivate: act, disabled: c.day === 2, data: { "data-x": "1" } })}
      />,
    );
    fireEvent.click(screen.getByTestId("d-1"));
    expect(act).toHaveBeenCalledTimes(1);
    expect((screen.getByTestId("d-2") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("d-1").getAttribute("data-x")).toBe("1");
  });
});
