/**
 * 별똥별(이스터에그, 2026-11-25 오너) — 별이 보이는 밤하늘(구름 조금까지)을 누르면 1~3개. 첫째는 누른 자리에서, 나머지는 조금 뒤 다른 자리에서.
 * 막대가 미끄러지는 게 아니라 **머리가 지나간 길이 자국으로 남았다가 꼬리부터 지워진다**(briefing.css .brf-sky-shoot — 요소는 길 전체, 움직이는 건
 * 머리 위치 --shot-head 와 꼬리 위치 --shot-tail 뿐). 같은 때 떨어지는 것들은 방향이 거의 나란하고, 밝기·길이는 제각각이다.
 */
import type { CSSProperties } from "react";
import { useBursts, type SkyTap } from "./skyBursts";

const MAX = 6;

export interface Shot {
  x: number;
  y: number;
  /** 기울기(도) — 오른쪽 위에서 왼쪽 아래로. */
  angle: number;
  delayMs: number;
  durMs: number;
  /** 지나가는 길이 배율. */
  size: number;
  /** 밝기 0..1. */
  bright: number;
  lifeMs: number;
}

export function shotsFor(tap: SkyTap, rand: () => number = Math.random): Shot[] {
  const count = 1 + Math.min(2, Math.floor(rand() * 3));
  const range = (a: number, b: number) => a + (b - a) * rand();
  const heading = range(26, 40);
  return Array.from({ length: count }, (_, i) => {
    const bright = 0.5 + 0.5 * rand() ** 2; // 희미한 것이 많고 밝은 것은 드물다
    const size = range(i === 0 ? 0.75 : 0.45, 0.85) + (bright - 0.5) * 0.8;
    const delayMs = i === 0 ? 0 : Math.round(i === 1 ? range(250, 900) : range(700, 1700));
    const durMs = Math.round(340 + 420 * size * range(0.8, 1.15));
    return {
      x: i === 0 ? tap.x : range(35, 96),
      y: i === 0 ? tap.y : range(2, 42),
      angle: -(heading + range(-3, 3)),
      delayMs,
      durMs,
      size,
      bright: i === 0 ? Math.max(0.8, bright) : bright,
      lifeMs: delayMs + durMs + 100,
    };
  });
}

export function ShootingStars({ tap }: { tap: SkyTap }) {
  const shots = useBursts<Shot>(tap, MAX, (t) => shotsFor(t));
  return (
    <>
      {shots.map((s) => (
        <i
          key={s.id}
          className="brf-sky-shoot"
          data-testid="brf-sky-shoot"
          style={{ left: `${s.x}%`, top: `${s.y}%`, "--a": `${s.angle}deg`, "--z": s.size, "--b": s.bright, "--dl": `${s.delayMs}ms`, "--du": `${s.durMs}ms` } as CSSProperties}
        />
      ))}
    </>
  );
}
