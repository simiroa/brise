// 포인트(PLAN-2026-12-07-points P1·P3) — 시트 안에서의 위치 기록. SheetDoc.points = [{id, a1, last}].
// a1 은 수식 참조처럼 구조 편집(행·열 삽입/삭제)과 정렬을 따라 움직인다(rewrite.shiftFormula · remapRows 재사용).
// 지워진 셀·범위면 a1 = null(끊어짐) — last(마지막으로 본 표시값)는 남긴다. 내용만 비워 표시값이 빈 것도 끊어짐으로 풀고 last 는 덮지 않는다. 저장 때 last 를 다시 채운다(refreshPointLasts).

import type { PointResolution } from '../pointResolve';
import { expandRange, parseRange, parseRef } from './a1';
import { SheetEngine } from './engine';
import { formatCell } from './format';
import { LAST_MAX } from './pointPos';
import { parseSheet, serializeSheet, type SheetDoc, type SheetPoint } from './types';

export type { SheetPoint };
export { mapPoints, remapPointRows, shiftPointA1 } from './pointPos';

const RANGE_CELLS_MAX = 24;

/** 한 포인트가 가리키는 값의 표시 문자열(수식이면 계산값). 열 서식은 그리드와 같게 적용한다. */
export function pointDisplay(doc: SheetDoc, engine: SheetEngine, a1: string): string {
  const one = (key: string): string => {
    const ref = parseRef(key);
    const col = ref ? doc.cols[ref.col] : undefined;
    return formatCell(engine.getValue(key), col?.fmt, { dp: col?.dp, cur: col?.cur });
  };
  const range = a1.includes(':') ? parseRange(a1) : null;
  if (!range) return one(a1).slice(0, LAST_MAX);
  const parts: string[] = [];
  for (const key of expandRange(range).slice(0, RANGE_CELLS_MAX)) {
    const v = one(key);
    if (v !== '') parts.push(v);
  }
  return parts.join(' · ').slice(0, LAST_MAX);
}

/** 저장 때 호출 — 풀리는 a1 의 last 를 현재 표시값으로. 바뀐 게 없으면 **같은 객체**(호출부 === 비교). */
export function refreshPointLasts(doc: SheetDoc, engine: SheetEngine): SheetDoc {
  if (!doc.points?.length) return doc;
  let changed = false;
  const points = doc.points.map((p) => {
    if (p.a1 === null) return p;
    const last = pointDisplay(doc, engine, p.a1);
    if (last === '' || last === p.last) return p; // 셀 내용만 지워져 표시값이 비면 마지막 값을 덮지 않는다(범위는 전부 빌 때만 '')
    changed = true;
    return { ...p, last };
  });
  return changed ? { ...doc, points } : doc;
}

/** 포인트 위치 기록을 지운다(포인트 삭제의 본문 정리). 없으면 null. 비면 필드째 생략(저장 모양 규칙). */
export function dropSheetPoint(body: string, id: string): string | null {
  const doc = parseSheet(body);
  if (!doc?.points?.some((x) => x.id === id)) return null;
  const { points, ...rest } = doc;
  const left = points.filter((x) => x.id !== id);
  return serializeSheet(left.length ? { ...rest, points: left } : (rest as SheetDoc));
}

// 같은 본문이면 파싱·엔진을 다시 만들지 않는다 — 포인트 목록의 줄마다·렌더마다 불린다.
// ponytail: 본문 문자열 키 8개짜리 FIFO 캐시. 시트가 아주 많은 노트에서 부족하면 키를 섹션 id+수정 시각으로 바꾼다.
const PARSED_MAX = 8;
const parsedCache = new Map<string, { doc: SheetDoc | null; engine?: SheetEngine }>();
function parsed(body: string) {
  let c = parsedCache.get(body);
  if (!c) {
    if (parsedCache.size >= PARSED_MAX) parsedCache.delete(parsedCache.keys().next().value as string);
    c = { doc: parseSheet(body) };
    parsedCache.set(body, c);
  }
  return c;
}

/** 본문(body_md JSON)만으로 풀기 — 열려 있지 않은 섹션도(페이지 데이터 블록·AI 맥락). 포인트가 없으면 null. */
export function resolveSheetPoint(body: string, id: string): Omit<PointResolution, 'label'> | null {
  const c = parsed(body);
  const doc = c.doc;
  const p = doc?.points?.find((x) => x.id === id);
  if (!doc || !p) return null;
  if (p.a1 === null) return { status: 'broken', value: p.last };
  const value = pointDisplay(doc, (c.engine ??= new SheetEngine(doc)), p.a1);
  // 칸은 있는데 비었다 = 끊어짐 + 마지막 값. 값이 다시 생기면 ok 로 돌아온다(그때 refreshPointLasts 가 last 도 갱신).
  return value === '' && p.last !== '' ? { status: 'broken', value: p.last } : { status: 'ok', value };
}
