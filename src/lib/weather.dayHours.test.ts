import { describe, expect, it, vi, afterEach } from "vitest";
import { rememberTodayHours, type HourlyForecast } from "./weather";
import { buildHeroCurve } from "../briefing/heroCurve";

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}
const hourly = (hours: number[], day = "2026-11-09"): HourlyForecast => ({
  time: hours.map((h) => `${day}T${String(h).padStart(2, "0")}:00`),
  tempC: hours.map((h) => h),
  weatherCode: hours.map(() => 0),
  precipPct: hours.map(() => null),
  precipMm: hours.map(() => null),
  fetchedAt: 0,
});

afterEach(() => vi.useRealTimers());

describe("rememberTodayHours — 지나간 오늘 시간은 앞서 받아 둔 예보로만", () => {
  it("처음 받은 날엔 지나간 시간이 없고, 나중 응답에서 빠진 앞 시간을 돌려준다", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 9, 8, 0));
    const store = memStore();
    expect(rememberTodayHours("37.5,127.0", hourly([8, 9, 10, 11]), store)).toBeUndefined();
    vi.setSystemTime(new Date(2026, 10, 9, 10, 30));
    const past = rememberTodayHours("37.5,127.0", hourly([10, 11, 12]), store);
    expect(past?.time).toEqual(["2026-11-09T08:00", "2026-11-09T09:00"]);
    expect(past?.tempC).toEqual([8, 9]);
  });

  it("위치나 날이 바뀌면 새로 시작한다(다른 곳의 기온을 섞지 않는다)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 9, 8, 0));
    const store = memStore();
    rememberTodayHours("37.5,127.0", hourly([8, 9]), store);
    expect(rememberTodayHours("35.1,129.0", hourly([10, 11]), store)).toBeUndefined();
  });

  it("곡선은 지나간 시간까지 이어 그리고, 지금 x 왼쪽을 흑백 구간(pastX)으로 표시한다", () => {
    const now = new Date(2026, 10, 9, 12, 0);
    const curve = buildHeroCurve({ ...hourly([12, 13, 14]), earlier: hourly([9, 10, 11]) }, now)!;
    expect(curve.hours).toEqual([9, 10, 11, 12, 13, 14]);
    expect(curve.pastX).toBeCloseTo(((12 - 6) / 17) * 100, 5);
  });
});
