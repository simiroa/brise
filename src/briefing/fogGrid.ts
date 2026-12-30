/**
 * 창 입김(2026-12-19 오너 QA, 지시서 H) — 추운 날 히어로 유리에 김이 서리는 효과의 **계산만**. 그리기·포인터·타이머는 WindowBreath.tsx.
 *
 * 김의 양(wet, 0..1)을 작은 격자(폭 NW 칸)에 칸마다 따로 들고 있다 → 겹쳐 불기·손가락으로 닦기·얼룩지게 마르기가 모두 이 값 하나에서 나온다.
 * 시제품(.eval/qa2-mockups/glass.js)을 그대로 옮겼다. 무작위는 전부 `rnd` 로 받는다(테스트가 고정값을 넣는다). 점무늬 잡음은 쓰지 않는다 —
 * 마르는 속도의 얼룩(`big`)은 부드러운 값 잡음이다.
 *
 * 칸은 정사각이다: 카드 폭 = NW 칸, 높이 = NW·h/w 칸. 카드 크기가 바뀌면 칸의 화면 크기만 폭을 따라 바뀌고, 김은 위쪽 기준으로 그대로 남는다(늘어나지 않는다).
 */

/** 김이 서리는 기온 상한(°C) — 이하일 때만 나온다. 오너가 정할 값(2026-12-19 추천 5°). */
export const BREATH_MAX_C = 5;
/** 격자 폭(칸). */
export const NW = 380;
/** 격자 높이 상한(칸) — 창·플렉스 축소 순간 clientWidth 가 극도로 좁아져도 ImageData 과다 할당을 막는다. */
export const MAX_NH = 600;
/** 마르기 얼룩 잡음판이 격자보다 큰 만큼 — 불 때마다 다른 자리를 잘라 써서 모양이 달라진다. */
export const PAD = 200;
/** 마르는 데 걸리는 시간(ms) — 오너 "더 천천히". */
export const DRY_MS = 16_000;
/** 이 값 이하면 마른 것으로 본다. */
export const DRY_EPS = 0.004;

export const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface Fog {
  nw: number;
  nh: number;
  wet: Float32Array;
  /** (nw+PAD) × (nh+PAD) 부드러운 잡음(-0.5..0.5) — 마르는 속도·가장자리 모양의 얼룩. */
  big: Float32Array;
}

/** 부드러운 값 잡음판. `rnd` 에서 32×32 격자 값만 뽑는다(판 크기가 바뀌어도 같은 `rnd` 순서면 같은 무늬). */
export function makeNoise(mw: number, mh: number, rnd: () => number): Float32Array {
  const n = 32;
  const g = Float32Array.from({ length: n * n }, rnd);
  const f = (t: number) => t * t * (3 - 2 * t);
  const at = (p: number, r: number) => g[(r & 31) * n + (p & 31)];
  const A = (u: number, v: number) => {
    const i = Math.floor(u), j = Math.floor(v), a = f(u - i), b = f(v - j);
    return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
  };
  const out = new Float32Array(mw * mh);
  for (let y = 0, k = 0; y < mh; y++) for (let x = 0; x < mw; x++, k++) out[k] = A(x / 44, y / 44) * 0.5 + A(x / 17 + 9, y / 17) * 0.3 + A(x / 7, y / 7 + 5) * 0.2 - 0.5;
  return out;
}

export const gridHeight = (widthPx: number, heightPx: number, nw = NW): number => Math.min(MAX_NH, Math.max(60, Math.round((nw * heightPx) / widthPx)));

export function createFog(nw: number, nh: number, rnd: () => number): Fog {
  return { nw, nh, wet: new Float32Array(nw * nh), big: makeNoise(nw + PAD, nh + PAD, rnd) };
}

/** 높이가 바뀌었을 때 — 김은 위쪽 기준 그대로 옮기고(겹치는 줄만), 잡음판은 같은 `rnd` 순서로 다시 만든다. */
export function resizeFog(fog: Fog, nh: number, rnd: () => number): Fog {
  if (nh === fog.nh) return fog;
  const next = createFog(fog.nw, nh, rnd);
  next.wet.set(fog.wet.subarray(0, Math.min(fog.nh, nh) * fog.nw));
  return next;
}

/** 불고 있는 입김 하나 — 누를 때마다 크기·기울기·찌그러짐·테두리 얼룩이 다르다. */
export interface Puff {
  x: number;
  y: number;
  /** 0..1 — 불고 있는 동안 800ms 에 걸쳐 차오른다. */
  amt: number;
  R: number;
  asp: number;
  c: number;
  s: number;
  rag: number;
  ox: number;
  oy: number;
  lop: number;
  lk: number;
}

export function newPuff(x: number, y: number, rnd: () => number): Puff {
  const r = (a: number, b: number) => a + rnd() * (b - a);
  const size = r(0.78, 1.3);
  const tilt = r(-0.5, 0.5);
  return { x, y, amt: 0, R: 50 * size, asp: r(1.1, 1.65), c: Math.cos(tilt), s: Math.sin(tilt), rag: r(0.16, 0.42), ox: Math.floor(rnd() * PAD), oy: Math.floor(rnd() * PAD), lop: r(0, 6.28), lk: r(0.06, 0.2) };
}

/** 한 프레임 분량 불기. 입김이 자라는 동안(amt<1) 반지름도 같이 커진다. */
export function blowStep(fog: Fog, p: Puff, dtMs: number): void {
  const { nw, nh, wet, big } = fog;
  const mw = nw + PAD;
  p.amt = Math.min(1, p.amt + dtMs / 800);
  const R = p.R * (0.62 + 0.5 * Math.sqrt(p.amt));
  const lim = Math.ceil(R * p.asp * 1.5);
  const x0 = Math.max(0, (p.x - lim) | 0), x1 = Math.min(nw, (p.x + lim) | 0), y0 = Math.max(0, (p.y - lim) | 0), y1 = Math.min(nh, (p.y + lim) | 0);
  const k = Math.min(1, dtMs / 130);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const px = x - p.x, py = y - p.y;
      const dx = (px * p.c + py * p.s) / (R * p.asp), dy = (py * p.c - px * p.s) / R;
      const d = Math.sqrt(dx * dx + dy * dy) + p.lk * Math.cos(Math.atan2(dy, dx) - p.lop) + big[(y + p.oy) * mw + x + p.ox] * p.rag;
      const v = smooth(1.2, 0.15, d) * p.amt;
      const i = y * nw + x;
      if (v > wet[i]) wet[i] += (v - wet[i]) * k;
    }
  }
}

/** 김의 색 [r, g, b, 짙기(생략 1)]. */
export type FogTone = readonly [number, number, number, number?];

/**
 * 마르기 — 얇은 곳(가장자리·닦은 자국 옆)이 먼저, 얼룩마다 속도가 다르다. 칸의 RGBA 도 같이 갱신한다(`rgba` 는 nw·nh·4).
 * 반환 = 남은 김의 최댓값(DRY_EPS 이하면 다 마른 것).
 */
export function dryAndPaint(fog: Fog, dtMs: number, dryMs: number, rgba: Uint8ClampedArray | null, tone: FogTone): number {
  const { nw, nh, wet, big } = fog;
  const mw = nw + PAD;
  const rate = dtMs / dryMs;
  const thick = tone[3] ?? 1;
  let max = 0;
  for (let y = 0, k = 0; y < nh; y++) {
    const r = y * mw;
    for (let x = 0; x < nw; x++, k++) {
      let w = wet[k];
      const i = k * 4;
      if (w <= DRY_EPS) {
        wet[k] = 0;
        if (rgba) rgba[i + 3] = 0;
        continue;
      }
      const n = big[r + x];
      wet[k] = w = w - rate * Math.max(0.8, 1 + n * 1.5 + 0.5 * (1 - w));
      if (w > max) max = w;
      if (rgba) {
        rgba[i] = tone[0];
        rgba[i + 1] = tone[1];
        rgba[i + 2] = tone[2];
        rgba[i + 3] = smooth(0, 0.5, w) * (0.74 + 0.26 * w) * (112 + n * 34) * thick;
      }
    }
  }
  return max;
}

/** 손가락 자국 — 지나간 길은 거의 다 닦이고, 밀린 물기가 길 가장자리에 조금 쌓인다. */
export function rub(fog: Fog, x0: number, y0: number, x1: number, y1: number): void {
  const { nw, nh, wet, big } = fog;
  const mw = nw + PAD;
  const R = 13;
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 4));
  for (let i = 1; i <= steps; i++) {
    const cx = x0 + ((x1 - x0) * i) / steps, cy = y0 + ((y1 - y0) * i) / steps;
    for (let y = Math.max(0, (cy - R * 1.5) | 0); y < Math.min(nh, cy + R * 1.5); y++) {
      for (let x = Math.max(0, (cx - R * 1.5) | 0); x < Math.min(nw, cx + R * 1.5); x++) {
        const k = y * nw + x, w = wet[k];
        if (!w) continue;
        const d = Math.hypot(x - cx, y - cy) / R + big[y * mw + x] * 0.22;
        if (d < 1) wet[k] = w * (0.04 + 0.96 * smooth(0.25, 1.1, d));
        else if (d < 1.4 && w > 0.2) wet[k] = Math.min(1, w + 0.012);
      }
    }
  }
}

/**
 * 흐림 가면 — 김의 양을 1/4 로 줄여 알파로 쓴다(닦은 자리는 또렷하게 돌아온다). `out` 은 mw·mh·4(알파만 쓴다).
 * 반환 = 김이 조금이라도 있나(없으면 흐림 층을 숨긴다).
 */
export function maskAlpha(fog: Fog, out: Uint8ClampedArray, mw: number, mh: number): boolean {
  const { nw, nh, wet } = fog;
  let any = false;
  for (let y = 0, k = 0; y < mh; y++) {
    for (let x = 0; x < mw; x++, k++) {
      const w = wet[Math.min(nh - 1, y * 4 + 2) * nw + Math.min(nw - 1, x * 4 + 2)];
      out[k * 4 + 3] = smooth(0.02, 0.42, w) * 255;
      if (w > 0.02) any = true;
    }
  }
  return any;
}

/** 시드 고정 난수(테스트·잡음판용, Park–Miller). */
export function seeded(seed: number): () => number {
  let x = seed;
  return () => (x = (x * 16807) % 2147483647) / 2147483647;
}
