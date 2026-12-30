/**
 * 달 위상 0~7 — 0 삭 · 1 초승 · 2 상현 · 3 상현망 · 4 보름 · 5 하현망 · 6 하현 · 7 그믐.
 * 평균 삭망월 29.530588일, 기준 삭 = 2000-01-06 18:14 UTC (JD 2451550.1). 실제와 ±수 시간 어긋나지만 8단계 그림에는 충분하다.
 */
const SYNODIC = 29.530588;
const REF_NEW_MOON_JD = 2_451_550.1;

export function moonAge(date: Date): number {
  const jd = date.getTime() / 86_400_000 + 2_440_587.5;
  return (((jd - REF_NEW_MOON_JD) % SYNODIC) + SYNODIC) % SYNODIC;
}

export function moonPhase(date: Date): number {
  return Math.floor((moonAge(date) / SYNODIC) * 8 + 0.5) % 8;
}

/** 위상별 밝은 면 비율(0~1) — 하늘 달빛 번짐 크기·세기. */
export const MOON_LIT = [0.04, 0.2, 0.5, 0.8, 1, 0.8, 0.5, 0.2] as const;
