import { describe, it, expect } from "vitest";
import { rangeStats } from "./rangeStats";
import type { CellValue } from "./eval";

const grid: CellValue[][] = [
  [1, 2, "a"],
  [3.5, null, true],
  [new Date(0), { error: "#DIV/0!" } as unknown as CellValue, ""],
];
const at = (c: number, r: number) => grid[r][c];

describe("rangeStats", () => {
  it("숫자 칸만 합·개수에 든다 (글자·논리값·날짜·오류·빈 칸 무시)", () => {
    expect(rangeStats({ r1: 0, c1: 0, r2: 2, c2: 2 }, at)).toEqual({ sum: 6.5, count: 3, cells: 9, skipped: false });
  });
  it("숫자가 없으면 count 0 — 호출자가 칸 수를 보여 준다", () => {
    expect(rangeStats({ r1: 2, c1: 0, r2: 2, c2: 2 }, at)).toMatchObject({ count: 0, cells: 3 });
  });
  it("NaN·Infinity 는 세지 않는다", () => {
    const r = rangeStats({ r1: 0, c1: 0, r2: 0, c2: 1 }, (c) => (c === 0 ? NaN : Infinity));
    expect(r.count).toBe(0);
  });
  it("상한을 넘으면 세지 않고 skipped", () => {
    expect(rangeStats({ r1: 0, c1: 0, r2: 9, c2: 9 }, () => 1, 50)).toEqual({ sum: 0, count: 0, cells: 100, skipped: true });
  });
});
