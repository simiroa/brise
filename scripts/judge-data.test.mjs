import { describe, it, expect } from 'vitest';
import { KINDS, SPECS, buildPrompt, parseLine, prepare } from './judge-data/lib.mjs';

const row = (o) => JSON.stringify({ kind: 'relevance', text: '내일 치과 예약 확인', label: 1, ...o });

describe('judge-data', () => {
  it('every kind has a prompt that lists its choices', () => {
    for (const k of KINDS) {
      const p = buildPrompt(k, 5);
      SPECS[k].choices.forEach((c, i) => expect(p).toContain(`${i}=${c}`));
    }
    expect(() => buildPrompt('nope')).toThrow();
  });

  it('parseLine rejects bad json, kind, text and label range', () => {
    expect(parseLine('{')).toEqual({ error: 'json' });
    expect(parseLine(row({ kind: 'x' }))).toEqual({ error: 'kind' });
    expect(parseLine(row({ text: '  ' }))).toEqual({ error: 'text' });
    expect(parseLine(row({ label: 2 }))).toEqual({ error: 'label' });
    expect(parseLine(row({}))).toEqual({ ok: { kind: 'relevance', text: '내일 치과 예약 확인', label: 1 } });
  });

  it('prepare dedupes and splits deterministically so eval never leaks into train', () => {
    const lines = Array.from({ length: 300 }, (_, i) => row({ text: `메모 ${i}`, label: i % 2 }));
    const text = [...lines, lines[0], '깨진줄'].join('\n');
    const a = prepare(text);
    expect(a.rejected.duplicate).toBe(1);
    expect(a.rejected.json).toBe(1);
    expect(a.train.length + a.eval.length).toBe(300);
    expect(a.eval.length).toBeGreaterThan(5);
    const b = prepare(text + '\n' + row({ text: '새 메모' }));
    const evalTexts = new Set(a.eval.map((r) => r.text));
    for (const r of b.eval) if (r.text !== '새 메모') expect(evalTexts.has(r.text)).toBe(true);
    for (const r of a.eval) expect(b.train.some((t) => t.text === r.text)).toBe(false);
  });
});
