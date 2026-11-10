import { describe, it, expect } from "vitest";
import { ddayStripCells, DDAY_STRIP_MAX } from "./habitCells";

describe("ddayStripCells (D-day 카드 진행 띠)", () => {
  it("기간이 30일 이하면 하루 한 칸 — 시작일부터 목표일까지(양끝 포함)", () => {
    const cells = ddayStripCells("2026-11-01", "2026-11-04", "2026-11-10")!;
    expect(cells).toHaveLength(10);
    expect(cells[0].day).toBe("2026-11-01");
    expect(cells[9].day).toBe("2026-11-10");
  });

  it("오늘(포함)까지는 지난 날, 그 뒤는 남은 날", () => {
    const cells = ddayStripCells("2026-11-01", "2026-11-04", "2026-11-10")!;
    expect(cells.map((c) => c.state)).toEqual(["done", "done", "done", "done", "upcoming", "upcoming", "upcoming", "upcoming", "upcoming", "upcoming"]);
  });

  it("오늘이 시작일 전이면 전부 남은 날, 목표일을 지났으면 전부 지난 날", () => {
    expect(ddayStripCells("2026-11-10", "2026-11-01", "2026-11-15")!.every((c) => c.state === "upcoming")).toBe(true);
    expect(ddayStripCells("2026-11-01", "2026-12-01", "2026-11-15")!.every((c) => c.state === "done")).toBe(true);
  });

  it("기간이 30일보다 길면 30칸에 고르게 나누고, 첫 칸 = 시작일 · 마지막 칸 = 목표일", () => {
    const cells = ddayStripCells("2026-01-01", "2026-03-01", "2026-12-31")!;
    expect(cells).toHaveLength(DDAY_STRIP_MAX);
    expect(cells[0].day).toBe("2026-01-01");
    expect(cells[cells.length - 1].day).toBe("2026-12-31");
    // 날짜가 오름차순이고 겹치지 않는다
    const days = cells.map((c) => c.day);
    expect([...days].sort()).toEqual(days);
    expect(new Set(days).size).toBe(days.length);
    // 오늘(3/1)까지 지난 칸 = 그 날짜 이하인 칸 수
    expect(cells.filter((c) => c.state === "done").length).toBe(days.filter((d) => d <= "2026-03-01").length);
  });

  it("기간이 하루도 안 되면(시작 ≥ 목표일) 띠를 그리지 않는다", () => {
    expect(ddayStripCells("2026-11-10", "2026-11-10", "2026-11-10")).toBeNull();
    expect(ddayStripCells("2026-11-11", "2026-11-10", "2026-11-10")).toBeNull();
  });

  it("입력이 비었거나 형식이 깨졌으면 null", () => {
    expect(ddayStripCells("", "2026-11-10", "2026-11-20")).toBeNull();
    expect(ddayStripCells("2026-11-01", "2026-11-10", "")).toBeNull();
    expect(ddayStripCells("nope", "2026-11-10", "2026-11-20")).toBeNull();
  });

  it("하루 차이(시작=어제, 목표=오늘)는 두 칸", () => {
    expect(ddayStripCells("2026-11-09", "2026-11-10", "2026-11-10")!.map((c) => c.day)).toEqual(["2026-11-09", "2026-11-10"]);
  });
});
