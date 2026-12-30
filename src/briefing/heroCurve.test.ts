import { describe, it, expect } from "vitest";
import { buildHeroCurve, curveY, eventsAffectedByRain, areaFill, AREA_ALPHA, CURVE_BOTTOM, CURVE_TOP, GRAPH_H, tempColorExpr, tempGradientStops } from "./heroCurve";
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

  const atHour = (c: ReturnType<typeof buildHeroCurve>, h: number) => c!.points.slice(1).find((q) => q.hour === h);

  it("왼쪽 끝(x 0)이 지금이고 앞으로 12시간이 오른쪽 끝(x 100)까지 찬다 — 지난 시간은 없다", () => {
    const c = buildHeroCurve(hourly(), at(9, 30))!;
    expect(c.points[0]).toMatchObject({ x: 0, hour: 9 });
    expect(c.nowTempC).toBeCloseTo(13.5, 6); // 9시 13°, 10시 14°
    expect(c.points[1].hour).toBe(10);
    expect(c.points[c.points.length - 1]).toMatchObject({ x: 100, hour: 21 }); // 9:30 + 11.5h
    expect(c.minC).toBeCloseTo(13.5, 6);
    expect(c.maxC).toBe(25);
    expect(c.ticks.map((k) => k.hour)).toEqual([12, 15, 18]); // 21시는 오른쪽 끝이라 글자가 잘린다
  });

  it("자정을 넘으면 내일 시간이 이어진다 — 밤 11시에도 그래프가 찬다", () => {
    const tomorrow = (n: number) => ({
      time: Array.from({ length: n }, (_, h) => `2026-11-08T${String(h).padStart(2, "0")}:00`),
      tempC: Array.from({ length: n }, (_, h) => 5 - h / 10),
      weatherCode: Array.from({ length: n }, () => 0),
      precipPct: Array.from({ length: n }, () => null),
      precipMm: Array.from({ length: n }, () => null),
    });
    const c = buildHeroCurve({ ...hourly(), ahead: tomorrow(24) }, at(23, 0))!;
    expect(c.points[0]).toMatchObject({ x: 0, hour: 23 });
    expect(c.points[c.points.length - 1]).toMatchObject({ x: 100, hour: 11 });
    expect(c.ticks.map((k) => k.hour)).toEqual([3, 6, 9]);
    expect(buildHeroCurve(hourly(), at(23, 0))).toBeNull(); // 내일 예보가 없으면 그릴 앞날이 없다
  });

  it("지난 정시 값이 없으면 다음 값을 왼쪽 끝까지 편다(빈칸 없음)", () => {
    const h = hourly();
    const c = buildHeroCurve({ ...h, time: h.time.slice(4), tempC: h.tempC.slice(4), weatherCode: h.weatherCode.slice(4), precipPct: h.precipPct.slice(4), precipMm: h.precipMm.slice(4) }, at(9, 30))!;
    expect(c.points[0]).toMatchObject({ x: 0, tempC: 14 });
  });

  it("D19: 확률이 있으면 확률로 막대를 만든다(원값 %·높이 0..1), 작은 값은 그리지 않는다", () => {
    const c = buildHeroCurve(hourly({ pct: { 14: 40, 15: 80, 16: 90, 17: 5 } }), at(9))!;
    expect(c.barKind).toBe("pct");
    expect(atHour(c, 15)!.bar).toBeCloseTo(0.8, 6);
    expect(atHour(c, 16)!.barRaw).toBe(90);
    expect(atHour(c, 17)!.bar).toBe(0); // 5% → 바닥 먼지
  });

  it("지금 내리는 비는 왼쪽 끝 막대 — 다음 정시가 코앞이면 겹치므로 뺀다", () => {
    const h = hourly({ pct: { 9: 80, 10: 80 } });
    expect(buildHeroCurve(h, at(9, 10))!.points[0].bar).toBeCloseTo(0.8, 6);
    expect(buildHeroCurve(h, at(9, 50))!.points[0].bar).toBe(0);
  });

  it("D19: 확률이 하나도 없고 강수량이 있으면 mm 로 — 둘을 섞지 않는다", () => {
    const c = buildHeroCurve(hourly({ mm: { 15: 2, 16: 6 } }), at(9))!;
    expect(c.barKind).toBe("mm");
    expect(atHour(c, 15)!.bar).toBeCloseTo(0.5, 6);
    expect(atHour(c, 16)!.bar).toBe(1); // 상한
    expect(atHour(c, 16)!.barRaw).toBe(6);
  });

  it("D19: 확률이 있으면 mm 는 무시한다", () => {
    const c = buildHeroCurve(hourly({ pct: { 15: 60 }, mm: { 16: 5 } }), at(9))!;
    expect(c.barKind).toBe("pct");
    expect(atHour(c, 16)!.bar).toBe(0);
  });

  it("둘 다 없으면 막대 없음", () => {
    const c = buildHeroCurve(hourly(), at(9))!;
    expect(c.barKind).toBe("none");
    expect(c.points.every((q) => q.bar === 0)).toBe(true);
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

describe("tempColorExpr & tempGradientStops", () => {
  it("전부 영상(10..20°): 위아래 모두 따뜻한 색", () => {
    expect(tempGradientStops(10, 20)).toEqual([
      { offset: 0.22, color: "var(--hero-temp-warm)" },
      { offset: 0.72, color: "var(--hero-temp-warm)" },
    ]);
  });

  it("전부 영하(-8..-2°): 위아래 모두 파란 색", () => {
    expect(tempGradientStops(-8, -2)).toEqual([
      { offset: 0.22, color: "var(--hero-temp-cold)" },
      { offset: 0.72, color: "var(--hero-temp-cold)" },
    ]);
  });

  it("폭염(28..36°): 30→36° 구간에서 밝은 더운 색으로 섞인다", () => {
    expect(tempColorExpr(33)).toBe("color-mix(in srgb, var(--hero-temp-hot) 50%, var(--hero-temp-warm))");
    expect(tempColorExpr(38)).toBe("var(--hero-temp-hot)");
    const stops = tempGradientStops(28, 36);
    expect(stops).toHaveLength(3);
    expect(stops[0]).toEqual({ offset: 0.22, color: "var(--hero-temp-hot)" });
    expect(stops[1].offset).toBeCloseTo(curveY(28, 36, 30) / 100, 6);
    expect(stops[1].color).toBe("var(--hero-temp-warm)");
    expect(stops[2]).toEqual({ offset: 0.72, color: "var(--hero-temp-warm)" });
  });

  it("한파(-17..-8°): -10→-16° 구간에서 밝은 얼음색으로 섞인다", () => {
    expect(tempColorExpr(-13)).toBe("color-mix(in srgb, var(--hero-temp-ice) 50%, var(--hero-temp-cold))");
    expect(tempColorExpr(-20)).toBe("var(--hero-temp-ice)");
    const stops = tempGradientStops(-17, -8);
    expect(stops).toHaveLength(4);
    expect(stops[0]).toEqual({ offset: 0.22, color: "var(--hero-temp-cold)" });
    expect(stops[1].offset).toBeCloseTo(curveY(-17, -8, -10) / 100, 6);
    expect(stops[1].color).toBe("var(--hero-temp-cold)");
    expect(stops[2].offset).toBeCloseTo(curveY(-17, -8, -16) / 100, 6);
    expect(stops[2].color).toBe("var(--hero-temp-ice)");
    expect(stops[3]).toEqual({ offset: 0.72, color: "var(--hero-temp-ice)" });
  });

  it("0° 를 두 번 지나는 범위(-4..6°): 세로(기온) 기준 멈춤점이라 한 벌로 둘 다 맞는다", () => {
    const temps = [-4, -1, 2, 6, 3, 0, -3];
    const minC = Math.min(...temps);
    const maxC = Math.max(...temps);
    const stops = tempGradientStops(minC, maxC);
    expect(stops).toHaveLength(4);
    expect(stops[0]).toEqual({ offset: 0.22, color: "var(--hero-temp-warm)" });
    expect(stops[1].offset).toBeCloseTo(curveY(-4, 6, 1.5) / 100, 6);
    expect(stops[1].color).toBe("var(--hero-temp-warm)");
    expect(stops[2].offset).toBeCloseTo(curveY(-4, 6, -1.5) / 100, 6);
    expect(stops[2].color).toBe("var(--hero-temp-cold)");
    expect(stops[3]).toEqual({ offset: 0.72, color: "var(--hero-temp-cold)" });
  });

  it("내내 같은 기온(0° 포함): 0으로 나누지 않고 두 멈춤점 모두 같은 색", () => {
    expect(tempGradientStops(0, 0)).toEqual([
      { offset: 0, color: "color-mix(in srgb, var(--hero-temp-warm) 50%, var(--hero-temp-cold))" },
      { offset: 1, color: "color-mix(in srgb, var(--hero-temp-warm) 50%, var(--hero-temp-cold))" },
    ]);
    expect(tempGradientStops(12, 12)).toEqual([
      { offset: 0, color: "var(--hero-temp-warm)" },
      { offset: 1, color: "var(--hero-temp-warm)" },
    ]);
    expect(tempGradientStops(-5, -5)).toEqual([
      { offset: 0, color: "var(--hero-temp-cold)" },
      { offset: 1, color: "var(--hero-temp-cold)" },
    ]);
    expect(tempGradientStops(36, 36)).toEqual([
      { offset: 0, color: "var(--hero-temp-hot)" },
      { offset: 1, color: "var(--hero-temp-hot)" },
    ]);
    expect(tempGradientStops(-16, -16)).toEqual([
      { offset: 0, color: "var(--hero-temp-ice)" },
      { offset: 1, color: "var(--hero-temp-ice)" },
    ]);
  });

  it("최고 1° / 최저 -1°: ±1.5° 안쪽 비율을 정확히 보간한다", () => {
    expect(tempGradientStops(-1, 1)).toEqual([
      { offset: 0.22, color: "color-mix(in srgb, var(--hero-temp-warm) 83%, var(--hero-temp-cold))" },
      { offset: 0.72, color: "color-mix(in srgb, var(--hero-temp-warm) 17%, var(--hero-temp-cold))" },
    ]);
  });
});

describe("areaFill — 기온 면은 0° 선까지", () => {
  it("내내 영상이면 면이 바닥까지 — 가림막은 곡선 쪽이 짙고 0° 선(그래프 아래)에서 0", () => {
    const f = areaFill(12, 18);
    expect(f.baseY).toBe(GRAPH_H);
    expect(f.stops[f.stops.length - 1]).toEqual({ y: GRAPH_H, alpha: 0 });
    expect(f.stops.find((s) => s.y === CURVE_TOP)?.alpha).toBe(AREA_ALPHA);
  });
  it("내내 영하면 면이 곡선 위로 걸린다 — 닫는 선이 곡선 위, 곡선 쪽이 짙다", () => {
    const f = areaFill(-14, -11);
    expect(f.baseY).toBeLessThan(CURVE_TOP);
    expect(f.stops[0].alpha).toBe(0);
    expect(f.stops.find((s) => s.y === CURVE_BOTTOM)?.alpha).toBe(AREA_ALPHA);
  });
  it("0° 를 오가면 0° 선 y 에서 두 쪽이 모두 0 으로 옅어진다", () => {
    const f = areaFill(-5, 1);
    expect(f.baseY).toBe(curveY(-5, 1, 0));
    expect(f.stops.filter((s) => s.alpha === 0).map((s) => s.y)).toEqual([f.baseY]);
    expect(f.stops.map((s) => s.y)).toEqual([...f.stops.map((s) => s.y)].sort((a, b) => a - b));
  });
  it("하루 내내 같은 기온(평평) — 영상은 옛 모양, 영하는 위로", () => {
    expect(areaFill(10, 10)).toEqual({ baseY: GRAPH_H, stops: [{ y: CURVE_BOTTOM, alpha: AREA_ALPHA }, { y: GRAPH_H, alpha: 0 }] });
    expect(areaFill(-3, -3).baseY).toBe(0);
  });
});
