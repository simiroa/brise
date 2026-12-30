// 스케치 시험판 상태(E1·E3) — 획 목록 · 켜짐 · 바꾸기. 바꾸기는 doc.apply 한 번 = 되돌리기 한 단계,
// 되돌리면 지웠던 획이 그림으로 돌아온다(노드가 사라지고 redo 가능해진 때만 — 직접 지운 건 복원하지 않는다).
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../../i18n/t";
import { usePrefersReducedMotion } from "../../lib/ui";
import type { DiagramDoc } from "./useDiagramDoc";
import type { MapCanvasApi } from "./MapCanvas";
import { inkToDiagram, recognize, type InkStroke, type Pt } from "./ink";

export interface InkSketch {
  active: boolean;
  setActive: (on: boolean) => void;
  strokes: InkStroke[];
  addStroke: (pts: Pt[]) => void;
  clear: () => void;
  convert: () => void;
  /** 변환 중 사라지는(0.3초) 획 id. */
  fading: Set<string>;
  note: string | null;
}

const FADE_MS = 300;

export function useInkSketch(doc: DiagramDoc, apiRef: { current: MapCanvasApi | null }): InkSketch {
  const [active, setActive] = useState(false);
  const [strokes, setStrokes] = useState<InkStroke[]>([]);
  const [fading, setFading] = useState<Set<string>>(new Set());
  const [note, setNote] = useState<string | null>(null);
  const reduced = usePrefersReducedMotion();
  const seq = useRef(0);
  const strokesRef = useRef(strokes);
  strokesRef.current = strokes;
  const pending = useRef<{ ids: string[]; strokes: InkStroke[]; shown: boolean } | null>(null);
  const fadeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearFade = useCallback(() => {
    if (fadeTimer.current !== null) {
      clearTimeout(fadeTimer.current);
      fadeTimer.current = null;
    }
  }, []);

  useEffect(() => clearFade, [clearFade]);

  const addStroke = useCallback((pts: Pt[]) => {
    setStrokes((s) => [...s, { id: `ink${++seq.current}`, pts }]);
    setNote(null);
  }, []);
  const clear = useCallback(() => {
    clearFade();
    setFading(new Set());
    setStrokes([]);
    setNote(null);
  }, [clearFade]);

  const convert = useCallback(() => {
    const all = strokesRef.current;
    const rec = recognize(all);
    if (!rec.nodes.length) {
      setNote(t("diagram.sketch_none"));
      return;
    }
    clearFade();
    const { d: next, ids } = inkToDiagram(doc.d, rec);
    doc.apply(next);
    // 변환 뒤 바로 첫 빈 노드를 누르거나 입력할 수 있게 스케치 층 입력 차단을 푼다.
    setActive(false);
    const left = new Set(rec.leftover);
    const consumed = all.filter((s) => !left.has(s.id));
    pending.current = { ids, strokes: consumed, shown: false };
    setNote(rec.leftover.length ? t("diagram.sketch_left", { n: rec.leftover.length }) : null);
    const drop = () => {
      fadeTimer.current = null;
      setFading(new Set());
      setStrokes((s) => s.filter((x) => left.has(x.id) || !consumed.some((c) => c.id === x.id)));
    };
    if (reduced) drop();
    else {
      setFading(new Set(consumed.map((s) => s.id)));
      fadeTimer.current = setTimeout(drop, FADE_MS);
    }
    requestAnimationFrame(() => (apiRef.current?.startEdit ? apiRef.current.startEdit(ids[0]) : apiRef.current?.select(ids[0])));
  }, [doc, apiRef, reduced, clearFade]);

  // 되돌리기·다시 하기에 맞춰 그림을 돌려놓거나 다시 거둔다.
  const { d, canRedo } = doc;
  useEffect(() => {
    const p = pending.current;
    if (!p) return;
    const present = p.ids.every((id) => d.nodes.some((n) => n.id === id));
    if (!present && canRedo && !p.shown) {
      clearFade();
      setFading(new Set());
      p.shown = true;
      setStrokes((s) => {
        const have = new Set(s.map((x) => x.id));
        const restore = p.strokes.filter((x) => !have.has(x.id));
        return restore.length ? [...s, ...restore] : s;
      });
    } else if (present && p.shown) {
      p.shown = false;
      setStrokes((s) => s.filter((x) => !p.strokes.some((c) => c.id === x.id)));
    } else if (!present && !canRedo && !p.shown) {
      pending.current = null; // 직접 지웠다 — 복원 대상 아님
    }
  }, [d, canRedo, clearFade]);

  return { active, setActive, strokes, addStroke, clear, convert, fading, note };
}
