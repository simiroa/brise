import { describe, it, expect } from "vitest";
import { buildHeroCurve, eventsAffectedByRain, xOfHour } from "./heroCurve";
import type { HourlyForecast } from "../lib/weather";
import type { DayEntry } from "./hooks/useBriefingData";

const D = "2026-11-07";
/** 6..23시 전부, 기온은 hour 로 단순 함수, 코드는 맑음(0). 필요한 칸만 덮어쓴다. */
function hourly(
  over: { pct?: Record<number, number | null>; mm?: Record<number, number | null>; code?: Record<number, number> } = {},
): HourlyForecast {
  const hs = Array.from({ length: 18 }, (_, k) => k + 6);
  return {
    time: hs.map((h) => `${D}T${String(h).padStart(2, "0")}:00`),
    tempC: hs.map((h) => 10 + (h - 6)),
    weatherCode: hs.map((h) => over.code?.[h] ?? 0),
    precipPct: hs.map((h) => (over.pct ? (over.pct[h] ?? null) : null)),
    precipMm: hs.map((h) => (over.mm ? (over.mm[h] ?? null) : null)),
    fetchedAt: 0,
  };
}
const at = (h: number, m = 0) => new Date(2026, 10, 7, h, m, 0);

describe("buildHeroCurve", () => {
  it("예보가 없거나 점이 둘보다 적으면 null(그래프 숨김)", () => {
    expect(buildHeroCurve(null, at(9))).toBeNull();
    const one: HourlyForecast = {
      time: [`${D}T09:00`],
      tempC: [12],
      weatherCode: [0],
      precipPct: [null],
      precipMm: [null],
      fetchedAt: 0,
    };
    expect(buildHeroCurve(one, at(9))).toBeNull();
  });

  it("6~23시 밖의 시간은 곡선에서 뺀다", () => {
    const h = hourly();
    h.time.unshift(`${D}T03:00`);
    h.tempC.unshift(1);
    h.weatherCode.unshift(0);
    h.precipPct.unshift(null);
    h.precipMm.unshift(null);
    const c = buildHeroCurve(h, at(9))!;
    expect(c.hours[0]).toBe(6);
    expect(c.hours[c.hours.length - 1]).toBe(23);
    expect(c.minC).toBe(10);
    expect(c.maxC).toBe(27);
  });

  it("x 비율: 6시 0, 23시 100, 지금은 시+분으로 보간", () => {
    expect(xOfHour(6)).toBe(0);
    expect(xOfHour(23)).toBe(100);
    const c = buildHeroCurve(hourly(), at(9, 30))!;
    expect(c.nowX).toBeCloseTo(((9.5 - 6) / 17) * 100, 6);
    expect(c.nowTempC).toBeCloseTo(13.5, 6); // 9시 13°, 10시 14°
  });

  it("지금이 곡선 범위 밖(새벽 3시)이면 nowX·nowTempC 가 null", () => {
    const c = buildHeroCurve(hourly(), at(3))!;
    expect(c.nowX).toBeNull();
    expect(c.nowTempC).toBeNull();
  });

  it("D19: 확률이 있으면 확률로 막대를 만든다(원값 %·높이 0..1), 작은 값은 그리지 않는다", () => {
    const c = buildHeroCurve(hourly({ pct: { 14: 40, 15: 80, 16: 90, 17: 5 } }), at(9))!;
    expect(c.barKind).toBe("pct");
    const k = (h: number) => c.hours.indexOf(h);
    expect(c.bars[k(15)]).toBeCloseTo(0.8, 6);
    expect(c.barRaw[k(16)]).toBe(90);
    expect(c.bars[k(17)]).toBe(0); // 5% → 바닥 먼지
    expect(c.bars[k(8)]).toBe(0);
  });

  it("D19: 확률이 하나도 없고 강수량이 있으면 mm 로 — 둘을 섞지 않는다", () => {
    const c = buildHeroCurve(hourly({ mm: { 15: 2, 16: 6 } }), at(9))!;
    expect(c.barKind).toBe("mm");
    expect(c.bars[c.hours.indexOf(15)]).toBeCloseTo(0.5, 6);
    expect(c.bars[c.hours.indexOf(16)]).toBe(1); // 상한
    expect(c.barRaw[c.hours.indexOf(16)]).toBe(6);
  });

  it("D19: 확률이 있으면 mm 는 무시한다", () => {
    const c = buildHeroCurve(hourly({ pct: { 15: 60 }, mm: { 16: 5 } }), at(9))!;
    expect(c.barKind).toBe("pct");
    expect(c.bars[c.hours.indexOf(16)]).toBe(0);
  });

  it("둘 다 없으면 막대 없음", () => {
    const c = buildHeroCurve(hourly(), at(9))!;
    expect(c.barKind).toBe("none");
    expect(c.bars.every((v) => v === 0)).toBe(true);
    expect(c.wet).toBeNull();
  });

  it("비 구간: 지금 이후 첫 구간(연속한 시), 확률 임계는 50%", () => {
    const c = buildHeroCurve(hourly({ pct: { 14: 40, 15: 80, 16: 90, 17: 70, 20: 60 } }), at(9))!;
    expect(c.wet).toEqual({ from: 15, to: 17 });
  });

  it("비 구간: 날씨 코드(61=비)만으로도 비 오는 시간이다", () => {
    const c = buildHeroCurve(hourly({ code: { 12: 61, 13: 63 } }), at(9))!;
    expect(c.wet).toEqual({ from: 12, to: 13 });
  });

  it("비 구간: 이미 끝난 구간은 건너뛰고 다음 구간을 잡는다 / 진행 중이면 그 구간", () => {
    const h = hourly({ pct: { 8: 90, 9: 90, 18: 70, 19: 70 } });
    expect(buildHeroCurve(h, at(12))!.wet).toEqual({ from: 18, to: 19 });
    expect(buildHeroCurve(h, at(9, 10))!.wet).toEqual({ from: 8, to: 9 });
    expect(buildHeroCurve(h, at(21))!.wet).toBeNull();
  });
});

const ev = (start: string | null, end: string | null, kind: DayEntry["kind"] = "event"): DayEntry => ({
  key: `${kind}-${start}-${end}`,
  title: "x",
  start,
  end,
  kind,
  noteId: null,
  hue: null,
});

describe("eventsAffectedByRain", () => {
  const wet = { from: 15, to: 17 };
  it("비 구간과 겹치는 시각 일정만 센다(끝이 없으면 한 시간)", () => {
    const entries = [ev("09:00", "10:30"), ev("14:00", "15:00"), ev("14:00", "15:30"), ev("17:30", null), ev("18:00", "19:00")];
    expect(eventsAffectedByRain(entries, wet)).toEqual({ total: 5, affected: 2 }); // 14:00-15:30, 17:30
  });
  it("종일·반복 일정은 세지 않는다", () => {
    const entries = [ev(null, null), ev("15:00", "16:00", "routine"), ev("16:00", "17:00")];
    expect(eventsAffectedByRain(entries, wet)).toEqual({ total: 1, affected: 1 });
  });
  it("비 구간이 없으면 영향 0", () => {
    expect(eventsAffectedByRain([ev("15:00", "16:00")], null)).toEqual({ total: 1, affected: 0 });
  });
});
