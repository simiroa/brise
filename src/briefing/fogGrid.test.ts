import { describe, expect, it } from "vitest";
import { type FogTone, blowStep, createFog, dryAndPaint, gridHeight, maskAlpha, newPuff, NW, PAD, resizeFog, rub, seeded, smooth, DRY_EPS } from "./fogGrid";

/** 잡음판을 0 으로 편 작은 격자 — 계산을 손으로 따라갈 수 있다. */
const flat = (nw: number, nh: number) => {
  const f = createFog(nw, nh, () => 0.5);
  f.big.fill(0);
  return f;
};

describe("smooth", () => {
  it("경계 0·1, 가운데 0.5, 거꾸로 된 구간도 된다", () => {
    expect([smooth(0, 1, -1), smooth(0, 1, 0.5), smooth(0, 1, 2)]).toEqual([0, 0.5, 1]);
    expect(smooth(1.2, 0.15, 1.2)).toBe(0);
    expect(smooth(1.2, 0.15, 0.15)).toBe(1);
  });
});

describe("gridHeight", () => {
  it("칸은 정사각 — 폭 760 높이 217 이면 380 칸 폭에 ≈109 칸, 아주 납작해도 60 이상", () => {
    expect(gridHeight(760, 217)).toBe(109);
    expect(gridHeight(1000, 10)).toBe(60);
  });
});

describe("newPuff — 누를 때마다 다르다", () => {
  it("난수가 다르면 크기·기울기·외곽이 다르고, 같으면 같다", () => {
    const a = newPuff(10, 10, seeded(1)), b = newPuff(10, 10, seeded(2)), a2 = newPuff(10, 10, seeded(1));
    expect(a).toEqual(a2);
    expect(a.R).not.toBe(b.R);
    expect(a.s).not.toBe(b.s);
    expect(a.lop).not.toBe(b.lop);
  });
  it("난수 0 / 1 의 양 끝값이 범위 안", () => {
    const lo = newPuff(0, 0, () => 0), hi = newPuff(0, 0, () => 0.9999999);
    expect(lo.R).toBeCloseTo(50 * 0.78);
    expect(hi.R).toBeCloseTo(50 * 1.3, 1);
    expect(lo.ox).toBe(0);
    expect(hi.ox).toBe(PAD - 1);
  });
});

describe("blowStep", () => {
  it("800ms 에 걸쳐 차오르고 가운데가 가장 짙다", () => {
    const fog = flat(400, 80);
    const p = { ...newPuff(60, 40, () => 0.5), amt: 0 };
    blowStep(fog, p, 400);
    expect(p.amt).toBe(0.5);
    blowStep(fog, p, 400);
    expect(p.amt).toBe(1);
    blowStep(fog, p, 400); // 상한
    expect(p.amt).toBe(1);
    const at = (x: number, y: number) => fog.wet[y * 400 + x];
    expect(at(60, 40)).toBeGreaterThan(0.3);
    expect(at(60, 40)).toBeGreaterThan(at(60, 5));
    expect(at(390, 40)).toBe(0); // 멀리는 닿지 않는다
  });
  it("겹쳐 불면 짙어진다(최대 1 을 넘지 않는다)", () => {
    const fog = flat(120, 80);
    for (let n = 0; n < 6; n++) {
      const p = newPuff(60, 40, () => 0.5);
      for (let i = 0; i < 20; i++) blowStep(fog, p, 50);
    }
    expect(Math.max(...fog.wet)).toBeLessThanOrEqual(1);
    expect(fog.wet[40 * 120 + 60]).toBeGreaterThan(0.9);
  });
});

describe("dryAndPaint", () => {
  it("칸 하나: 잡음 0·김 1 이면 속도는 dt/dryMs 그대로, 김이 없는 칸은 0 으로 정리된다", () => {
    const fog = flat(4, 2);
    fog.wet[0] = 1;
    fog.wet[1] = 0.003; // DRY_EPS 이하
    const rgba = new Uint8ClampedArray(4 * 2 * 4);
    const max = dryAndPaint(fog, 1000, 16000, rgba, [216, 224, 232]);
    expect(fog.wet[0]).toBeCloseTo(1 - 1000 / 16000, 6);
    expect(max).toBeCloseTo(0.9375, 6);
    expect(fog.wet[1]).toBe(0);
    expect(rgba[7]).toBe(0);
    expect([rgba[0], rgba[1], rgba[2]]).toEqual([216, 224, 232]);
    expect(rgba[3]).toBeGreaterThan(80); // 짙은 칸은 보인다
  });
  it("얇은 곳이 상대적으로 먼저 마른다(0.5(1-w) 항) — 같은 시간에 0.2 는 0.9 보다 비율로 더 줄어든다", () => {
    const fog = flat(2, 1);
    fog.wet[0] = 0.2;
    fog.wet[1] = 0.9;
    dryAndPaint(fog, 1000, 16000, null, [0, 0, 0]);
    expect(fog.wet[0] / 0.2).toBeLessThan(fog.wet[1] / 0.9);
  });
  it("짙기(색의 네 번째 값) — 밝은 하늘용 김은 같은 양에서 더 짙고, 가득 차도 255 를 넘지 않는다", () => {
    const paint = (tone: FogTone) => {
      const fog = flat(2, 1);
      fog.wet.fill(1);
      const px = new Uint8ClampedArray(8);
      dryAndPaint(fog, 0, 16000, px, tone);
      return px[3];
    };
    expect(paint([250, 252, 254, 1.75])).toBeGreaterThan(paint([216, 224, 232]) * 1.6);
    expect(paint([250, 252, 254, 1.75])).toBeLessThan(255);
  });
  it("dt 0 이면 줄지 않는다(부는 동안)", () => {
    const fog = flat(2, 1);
    fog.wet[0] = 0.7;
    dryAndPaint(fog, 0, 16000, null, [0, 0, 0]);
    expect(fog.wet[0]).toBeCloseTo(0.7, 6);
  });
  it("16초 안에 다 마르고 그 뒤 최댓값은 DRY_EPS 이하", () => {
    const fog = flat(30, 20);
    fog.wet.fill(1);
    let max = 1;
    for (let ms = 0; ms < 17000 && max > DRY_EPS; ms += 100) max = dryAndPaint(fog, 100, 16000, null, [0, 0, 0]);
    expect(max).toBeLessThanOrEqual(DRY_EPS);
  });
});

describe("rub — 손가락으로 문지르기", () => {
  it("지나간 자리는 4% 만 남고, 멀리는 그대로, 길 가장자리엔 조금 쌓인다", () => {
    const fog = flat(80, 40);
    fog.wet.fill(0.5);
    rub(fog, 20, 20, 20, 20); // 점 하나(steps=1, 중심 = 끝점)
    expect(fog.wet[20 * 80 + 20]).toBeCloseTo(0.5 * 0.04, 6);
    expect(fog.wet[20 * 80 + 60]).toBe(0.5);
    expect(fog.wet[20 * 80 + 20 + 15]).toBeCloseTo(0.512, 6); // d=15/13≈1.15 → 쌓임 +0.012
  });
  it("김이 없는 곳을 문질러도 아무 일 없다", () => {
    const fog = flat(40, 40);
    rub(fog, 0, 0, 39, 39);
    expect(Math.max(...fog.wet)).toBe(0);
  });
  it("격자 밖으로 끌어도 죽지 않는다", () => {
    const fog = flat(40, 40);
    fog.wet.fill(1);
    expect(() => rub(fog, -50, -50, 90, 90)).not.toThrow();
  });
});

describe("maskAlpha", () => {
  it("김의 양 0.42 이상은 255, 0.02 이하는 0 — 김이 하나라도 있으면 true", () => {
    const fog = flat(8, 8);
    const out = new Uint8ClampedArray(2 * 2 * 4);
    expect(maskAlpha(fog, out, 2, 2)).toBe(false);
    fog.wet[2 * 8 + 2] = 0.5; // 마스크 칸 (0,0) 이 보는 칸(y*4+2, x*4+2)
    fog.wet[2 * 8 + 6] = 0.01;
    expect(maskAlpha(fog, out, 2, 2)).toBe(true);
    expect([out[3], out[7], out[11], out[15]]).toEqual([255, 0, 0, 0]);
  });
});

describe("resizeFog — 카드 크기가 바뀔 때", () => {
  it("높이가 줄면 위쪽 줄만 남고 늘면 새 줄은 비어 있다(늘어나지 않는다)", () => {
    const fog = createFog(10, 8, seeded(7));
    fog.wet.fill(0.5);
    const lower = resizeFog(fog, 5, seeded(7));
    expect([lower.nh, lower.wet.length, lower.wet[0], lower.wet[49]]).toEqual([5, 50, 0.5, 0.5]);
    const taller = resizeFog(fog, 12, seeded(7));
    expect([taller.wet.length, taller.wet[79], taller.wet[80]]).toEqual([120, 0.5, 0]);
    expect(taller.big.length).toBe((10 + PAD) * (12 + PAD));
  });
  it("폭이 극도로 좁아져도 gridHeight 는 상한(MAX_NH) 안에서 멈춘다", () => {
    expect(gridHeight(1, 500)).toBe(600);
    expect(gridHeight(500, 10)).toBe(60);
  });
  it("같은 높이면 같은 객체, 잡음판은 같은 난수 순서로 같은 값", () => {
    const fog = createFog(10, 8, seeded(7));
    expect(resizeFog(fog, 8, seeded(7))).toBe(fog);
    expect(resizeFog(fog, 9, seeded(7)).big[3 * (10 + PAD) + 5]).toBe(fog.big[3 * (10 + PAD) + 5]);
  });
});

it("격자 폭 상수", () => expect(NW).toBe(380));
