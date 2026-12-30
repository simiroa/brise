// 포인트 위치 이동(순수) — 구조 편집·정렬이 부르는 쪽. engine·format 을 끌어오지 않는다(points.ts 는 표시값 계산용으로 엔진을 쓴다 —
// ops.ts 가 부팅 번들에 들어가 있어 여기서 엔진을 import 하면 formulajs ~150KB 가 부팅에 따라 들어온다, check:bundle).
import { reportFallback } from '../diag';
import { remapRows, shiftFormula, type ShiftOp } from './rewrite';
import type { SheetDoc } from './types';

export const LAST_MAX = 80;

/** 수식 참조와 같은 규칙으로 옮긴 a1. 삭제로 사라지면 null. */
export function shiftPointA1(a1: string, op: ShiftOp): string | null {
  try {
    const out = shiftFormula('=' + a1, op).slice(1);
    return out.includes('#') ? null : out;
  } catch {
    reportFallback("points", "shift_failed", "kept a1");
    return a1;
  }
}

/** 정렬(행 재배치)을 따른 a1 — 단일 셀만 따라간다(범위는 수식 SUM 과 같은 이유로 그대로, remapRows 주석). */
export function remapPointRows(a1: string, rowMap: Map<number, number>): string {
  try {
    return remapRows('=' + a1, rowMap).slice(1);
  } catch {
    reportFallback("points", "remap_failed", "kept a1");
    return a1;
  }
}

export function mapPoints(doc: SheetDoc, fn: (a1: string) => string | null): SheetDoc {
  if (!doc.points?.length) return doc;
  return { ...doc, points: doc.points.map((p) => (p.a1 === null ? p : { ...p, a1: fn(p.a1) })) };
}
