/** 배지 문구 — 세 자리까지, 넘으면 999+. 벨과 브리프 알림 칸이 같이 쓴다. */
export function badgeLabel(n: number): string {
  return n > 999 ? "999+" : String(n);
}
