import { describe, expect, it } from 'vitest';
import { SheetEngine } from './engine';
import { SheetHistory, applyStep } from './history';
import { deleteCols, deleteRows, deleteRowsAt, insertCols, insertRows, sortByCol } from './ops';
import { pointDisplay, refreshPointLasts, remapPointRows, resolveSheetPoint, shiftPointA1 } from './points';
import { emptySheet, parseSheet, serializeSheet, type SheetDoc } from './types';

function doc(cells: Record<string, string>, points: SheetDoc['points']): SheetDoc {
  const d = emptySheet();
  for (const [k, raw] of Object.entries(cells)) d.cells[k] = { raw };
  d.points = points;
  return d;
}

describe('포인트 위치 이동', () => {
  it('shiftPointA1 — 수식 참조와 같은 규칙(삽입은 밀고, 삭제는 null, 범위는 줄어든다)', () => {
    expect(shiftPointA1('B2', { axis: 'row', at: 0, delta: 1 })).toBe('B3');
    expect(shiftPointA1('B2', { axis: 'col', at: 2, delta: 1 })).toBe('B2');
    expect(shiftPointA1('B2', { axis: 'row', at: 1, delta: -1 })).toBeNull();
    expect(shiftPointA1('B2:C5', { axis: 'row', at: 2, delta: -1 })).toBe('B2:C4');
    expect(shiftPointA1('B2:C3', { axis: 'row', at: 1, delta: -2 })).toBeNull();
  });

  it('행 삽입·삭제가 포인트를 옮기고, 지운 칸이면 a1=null 이되 last 는 남는다', () => {
    const d = doc({ B2: '5' }, [{ id: 'p1', a1: 'B2', last: '5' }]);
    const ins = insertRows(d, 0, 2);
    expect(ins.doc.points).toEqual([{ id: 'p1', a1: 'B4', last: '5' }]);
    const delCol = deleteCols(ins.doc, 0, 1);
    expect(delCol.doc.points![0].a1).toBe('A4');
    const gone = deleteRows(ins.doc, 3, 1);
    expect(gone.doc.points).toEqual([{ id: 'p1', a1: null, last: '5' }]);
    expect(insertCols(d, 0, 1).doc.points![0].a1).toBe('C2');
  });

  it('구조 편집을 undo/redo 하면 포인트도 되돌아간다', () => {
    const d = doc({ B2: '5' }, [{ id: 'p1', a1: 'B2', last: '5' }]);
    const r = deleteRows(d, 1, 1);
    expect(r.doc.points![0].a1).toBeNull();
    const back = applyStep(r.doc, r.undo);
    expect(back.doc.points).toEqual(d.points);
    const again = applyStep(back.doc, back.inverse);
    expect(again.doc.points![0].a1).toBeNull();
    const h = new SheetHistory();
    h.push(r.undo);
    expect(h.undo(r.doc)!.points).toEqual(d.points);
  });

  it('포인트가 없으면 스텝에도 points 를 싣지 않는다', () => {
    const r = insertRows(emptySheet(), 0, 1);
    expect(r.undo.points).toBeUndefined();
    expect(r.doc.points).toBeUndefined();
  });

  it('여러 행 삭제(deleteRowsAt)도 포인트를 따라가고 undo 스텝이 들고 있다', () => {
    const d = doc({ A5: 'x' }, [{ id: 'p1', a1: 'A5', last: 'x' }]);
    const r = deleteRowsAt(d, [0, 1]);
    expect(r.doc.points![0].a1).toBe('A3');
    expect(r.undo.points).toEqual(d.points);
  });

  it('정렬은 단일 셀 포인트를 따라 움직인다(remapRows)', () => {
    const d = doc({ A1: 'h', A2: '3', A3: '1', A4: '2' }, [{ id: 'p1', a1: 'A2', last: '3' }]);
    const r = sortByCol(d, 0, 'asc');
    expect(r.doc.cells.A4.raw).toBe('3');
    expect(r.doc.points![0].a1).toBe('A4');
    expect(r.undo.points).toEqual(d.points);
    expect(remapPointRows('B2:B5', new Map([[1, 3]]))).toBe('B2:B5'); // 범위는 그대로
  });
});

describe('표시값·last 갱신', () => {
  it('pointDisplay — 수식은 계산값, 범위는 이어 붙인 미리보기(≤80자)', () => {
    const d = doc({ A1: '10', A2: '20', A3: '=SUM(A1:A2)' }, []);
    const e = new SheetEngine(d);
    expect(pointDisplay(d, e, 'A3')).toBe('30');
    expect(pointDisplay(d, e, 'A1:A3')).toBe('10 · 20 · 30');
    const long = doc({ A1: 'x'.repeat(200) }, []);
    expect(pointDisplay(long, new SheetEngine(long), 'A1').length).toBe(80);
  });

  it('refreshPointLasts — 풀리는 a1 만 갱신하고, null 은 그대로, 바뀐 게 없으면 같은 객체', () => {
    const d = doc({ A1: '7', A2: '=A1*2' }, [
      { id: 'p1', a1: 'A2', last: 'old' },
      { id: 'p2', a1: null, last: '마지막' },
    ]);
    const next = refreshPointLasts(d, new SheetEngine(d));
    expect(next.points).toEqual([
      { id: 'p1', a1: 'A2', last: '14' },
      { id: 'p2', a1: null, last: '마지막' },
    ]);
    expect(refreshPointLasts(next, new SheetEngine(next))).toBe(next);
  });

  it('내용만 지워 표시값이 비면 last 를 덮지 않고, resolve 는 broken + 마지막 값, 값이 돌아오면 ok·last 갱신', () => {
    const d = doc({ A1: '7' }, [{ id: 'p1', a1: 'A1', last: '7' }, { id: 'r', a1: 'B1:B2', last: '1 · 2' }]);
    d.cells.A1 = { raw: '' };
    const kept = refreshPointLasts(d, new SheetEngine(d));
    expect(kept).toBe(d); // last 유지 — 같은 객체
    expect(resolveSheetPoint(serializeSheet(d), 'p1')).toEqual({ status: 'broken', value: '7' });
    // 범위는 모든 셀이 비었을 때만 broken, 하나라도 값이 있으면 ok
    expect(resolveSheetPoint(serializeSheet(d), 'r')).toEqual({ status: 'broken', value: '1 · 2' });
    d.cells.B2 = { raw: '9' };
    expect(resolveSheetPoint(serializeSheet(d), 'r')).toEqual({ status: 'ok', value: '9' });
    expect(refreshPointLasts(d, new SheetEngine(d)).points![1].last).toBe('9');
    d.cells.A1 = { raw: '8' };
    expect(resolveSheetPoint(serializeSheet(d), 'p1')).toEqual({ status: 'ok', value: '8' });
    expect(refreshPointLasts(d, new SheetEngine(d)).points![0].last).toBe('8');
  });

  it('resolveSheetPoint — 본문만으로 ok/broken/없음', () => {
    const d = doc({ A1: '3', A2: '=A1+1' }, [
      { id: 'p1', a1: 'A2', last: '?' },
      { id: 'p2', a1: null, last: '지워짐' },
    ]);
    const body = serializeSheet(d);
    expect(resolveSheetPoint(body, 'p1')).toEqual({ status: 'ok', value: '4' });
    expect(resolveSheetPoint(body, 'p2')).toEqual({ status: 'broken', value: '지워짐' });
    expect(resolveSheetPoint(body, 'nope')).toBeNull();
    expect(resolveSheetPoint('not json', 'p1')).toBeNull();
  });
});

describe('저장 형식', () => {
  it('points 가 직렬화·파싱 왕복하고, 비면 필드를 뺀다', () => {
    const d = doc({ A1: '1' }, [{ id: 'p1', a1: 'A1', last: '1' }]);
    expect(parseSheet(serializeSheet(d))!.points).toEqual(d.points);
    expect(serializeSheet({ ...d, points: [] })).not.toContain('points');
    expect(serializeSheet(emptySheet())).not.toContain('points');
    const bad = JSON.parse(serializeSheet(d));
    bad.points = [{ id: '' }, 3, { id: 'ok' }];
    expect(parseSheet(JSON.stringify(bad))!.points).toEqual([{ id: 'ok', a1: null, last: '' }]);
  });
});
