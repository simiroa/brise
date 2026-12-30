import type { CellValue } from "./eval";

export interface RangeStats {
  /** 숫자 칸의 합 · 개수 (수식 칸은 **계산된 값**으로 센다). */
  sum: number;
  count: number;
  /** 범위의 전체 칸 수. */
  cells: number;
  /** 칸 수가 상한을 넘어 세지 않았다 — sum/count 는 0 이다. */
  skipped: boolean;
}

/**
 * 범위 안 숫자 칸의 합계·개수(평균 = sum/count). 시트 도크의 범위 이름표용 순수 함수.
 * 숫자만 센다: 빈 칸·글자·논리값·날짜·오류는 무시한다(엔진이 이미 계산한 값을 받으므로 수식 칸도 결과로 센다).
 * ponytail: 상한(기본 5만 칸)을 넘는 범위는 세지 않고 칸 수만 돌려준다 — 전체 선택 때 편집마다 26k 번 읽지 않으려는 것.
 * 더 큰 시트에서 통계가 필요하면 엔진이 열별 합을 증분으로 들고 있게 한다.
 */
export function rangeStats(
  range: { r1: number; c1: number; r2: number; c2: number },
  valueAt: (col: number, row: number) => CellValue,
  maxCells = 50_000,
): RangeStats {
  const cells = (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1);
  if (cells > maxCells) return { sum: 0, count: 0, cells, skipped: true };
  let sum = 0;
  let count = 0;
  for (let r = range.r1; r <= range.r2; r++) {
    for (let c = range.c1; c <= range.c2; c++) {
      const v = valueAt(c, r);
      if (typeof v === "number" && Number.isFinite(v)) {
        sum += v;
        count++;
      }
    }
  }
  return { sum, count, cells, skipped: false };
}
