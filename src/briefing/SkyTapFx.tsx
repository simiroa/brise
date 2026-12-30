/**
 * 하늘을 누르면 그 날씨가 한 번 대답한다(이스터에그, 2026-11-25 오너) — 눈: 눈송이가 흩어졌다 다시 내린다 · 봄가을 마른 낮: 위에서 꽃잎/낙엽이
 * 몇 장 떨어지고, 이어 누르면 그만큼 많아진다. 별밤의 별똥별은 별 층에 있어 ShootingStars 가 따로 그린다. 그 밖(비·뇌우·맑음·노을 등)은
 * 구름 모양 변화뿐이다 — 새·물결·번쩍임·햇빛 번짐·달무리는 넣었다가 오너가 뺐다.
 * 움직임은 briefing.css `.brf-tap[data-fx]`, 여기서는 무엇을·어디에·조각 값만 정한다. 모션 줄이기면 그리지 않는다(CSS).
 */
import type { CSSProperties } from "react";
import { useBursts, type SkyTap } from "./skyBursts";
import { isOpenNight, type Scene } from "./weatherScene";

export type TapFx = "puff" | "leaves";

const LIFE: Record<TapFx, number> = { puff: 3200, leaves: 8000 };
/** 겹칠 수 있는 수 — 넘으면 새로 만들지 않는다(떨어지던 것을 중간에 지우지 않는다). */
const MAX: Record<TapFx, number> = { puff: 4, leaves: 12 };

export function tapFxFor(s: Scene): TapFx | null {
  if (s.precip === "snow") return "puff";
  return s.season ? "leaves" : null; // season 은 봄가을의 마른 낮(강풍 아님)에만 있다
}

/** 한 번 누르면 하나만(2026-11-25 오너) — 구름 변화와 하늘 반응(별똥별·눈송이·잎)이 다 되는 장면이면 그때그때 무작위로 하나. 추운 날은 입김도 한 가지로 낀다. */
export function pickTap(s: Scene, rand: () => number = Math.random, breath = false): "clouds" | "sky" | "breath" | null {
  const can: ("clouds" | "sky" | "breath")[] = [];
  if (s.cloud > 0) can.push("clouds");
  if (isOpenNight(s) || tapFxFor(s)) can.push("sky");
  if (breath) can.push("breath"); // 추운 날(breathPress.ts) — 짧게 누르기도 입김이 될 수 있다. 누르고 있기는 늘 입김이다
  return can[Math.floor(rand() * can.length)] ?? null;
}

interface Burst {
  fx: TapFx;
  x: number;
  y: number;
  /** 조각마다의 값(만들 때 한 번 정해 다시 그려도 같다). */
  parts: CSSProperties[];
  lifeMs: number;
}

function partsFor(fx: TapFx): CSSProperties[] {
  const r = (a: number, b: number) => a + (b - a) * Math.random();
  const rem = (v: number) => `${v.toFixed(2)}rem`;
  const ms = (v: number) => `${Math.round(v)}ms`;
  const many = (n: number, f: () => Record<string, string | number>) => Array.from({ length: n }, () => f() as CSSProperties);
  if (fx === "puff") {
    return many(14, () => {
      const a = r(0, Math.PI * 2);
      const d = r(0.4, 2.8);
      return { "--dx": rem(Math.cos(a) * d), "--dy": rem(Math.sin(a) * d * 0.7), "--fx": rem(r(-0.8, 0.8)), "--fy": rem(r(2.5, 5)), "--m": r(0.6, 1.5).toFixed(2), "--du": ms(r(2200, 3000)) };
    });
  }
  const side = () => (Math.random() < 0.5 ? -1 : 1);
  return many(3 + Math.floor(Math.random() * 3), () => ({ left: `${r(2, 98).toFixed(1)}%`, "--sway": rem(side() * r(0.7, 1.8)), "--drift": rem(r(-2.2, 2.2)), "--turn": `${Math.round(side() * r(220, 520))}deg`, "--tilt": `${Math.round(r(15, 60))}deg`, "--m": r(0.7, 1.2).toFixed(2), "--dl": ms(r(0, 900)), "--du": ms(r(4200, 7000)) }));
}

export function SkyTapFx({ scene, tap }: { scene: Scene; tap: SkyTap }) {
  const bursts = useBursts<Burst>(tap, MAX.leaves + MAX.puff, (t, live) => {
    const fx = tapFxFor(scene);
    if (!fx || live.length >= MAX[fx]) return [];
    return [{ fx, x: t.x, y: t.y, parts: partsFor(fx), lifeMs: LIFE[fx] }];
  });
  return (
    <div className="brf-sky-tap">
      {bursts.map((b) => (
        <div
          key={b.id}
          className={b.fx === "leaves" ? "brf-season" : "brf-tap"}
          data-fx={b.fx}
          data-testid="brf-sky-tap"
          data-season={b.fx === "leaves" ? scene.season ?? undefined : undefined}
          style={{ "--x": `${b.x}%`, "--y": `${b.y}%` } as CSSProperties}
        >
          {b.parts.map((p, k) => <i key={k} className={b.fx === "puff" ? "brf-tap-flake" : "brf-leaf brf-tap-leaf"} style={p} />)}
        </div>
      ))}
    </div>
  );
}
