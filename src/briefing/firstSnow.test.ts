import { describe, it, expect } from "vitest";
import { firstSnowToday, snowSeasonOf } from "./firstSnow";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const d = (y: number, mo: number, day: number) => new Date(y, mo - 1, day, 12);

describe("firstSnowToday", () => {
  it("9월 1일부터 한 겨울", () => {
    expect([snowSeasonOf(d(2026, 8, 31)), snowSeasonOf(d(2026, 9, 1)), snowSeasonOf(d(2027, 2, 1))]).toEqual([2025, 2026, 2026]);
  });
  it("눈 오는 첫날만 true, 같은 날 내내 유지, 다음 눈 오는 날은 false", () => {
    const st = mem();
    expect(firstSnowToday(false, d(2026, 11, 20), st)).toBe(false);
    expect(firstSnowToday(true, d(2026, 11, 21), st)).toBe(true);
    expect(firstSnowToday(true, d(2026, 11, 21), st)).toBe(true);
    expect(firstSnowToday(false, d(2026, 11, 21), st)).toBe(true); // 그날 안 — 눈이 잠깐 멎어도 연출 유지
    expect(firstSnowToday(true, d(2026, 11, 22), st)).toBe(false);
    expect(firstSnowToday(true, d(2027, 12, 1), st)).toBe(true); // 다음 겨울
  });
  it("저장소가 없으면 false", () => expect(firstSnowToday(true, d(2026, 11, 21), null)).toBe(false));
  it("저장 실패면 false", () => expect(firstSnowToday(true, d(2026, 11, 21), { getItem: () => null, setItem: () => { throw new Error("quota"); } })).toBe(false));
});
