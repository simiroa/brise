// 스케치 시험판 — 관계도 위에 깔리는 잉크 층(E1). 획은 흐름 좌표로 모아 두므로 확대·이동과 좌표가 맞는다.
// 펜·마우스·터치를 포인터 이벤트로 받고, 펜을 쓰는 동안 손바닥 터치는 무시, 두 손가락은 화면 이동·확대.
// MapCanvas 의 children 으로 들어가 ReactFlowProvider 안에서 돈다.
import { useEffect, useRef, useState } from "react";
import { useReactFlow, useViewport } from "@xyflow/react";
import { t } from "../../i18n/t";
import { safeSetPointerCapture } from "../../lib/ui";
import type { InkStroke, Pt } from "./ink";
import type { InkSketch } from "./useInkSketch";

const PEN_PALM_MS = 2000;

const pathD = (pts: Pt[]) => {
  if (pts.length === 1) return `M${pts[0].x} ${pts[0].y}l0.01 0`;
  return "M" + pts.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("L");
};

export function InkLayer({ sketch, penAuto = false }: { sketch: InkSketch; penAuto?: boolean }) {
  const { active, setActive, strokes, addStroke, fading, note } = sketch;
  const { screenToFlowPosition, getViewport, setViewport } = useReactFlow();
  const { x: vx, y: vy, zoom } = useViewport();
  const rootRef = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState<Pt[] | null>(null);
  const cur = useRef<{ id: number; pts: Pt[]; type: string } | null>(null);
  const penSeen = useRef(0);
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ cx: number; cy: number; dist: number } | null>(null);
  const raf = useRef(0);

  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const flush = () => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => setLive(cur.current ? cur.current.pts.slice() : null));
  };
  const push = (clientX: number, clientY: number) => {
    const c = cur.current;
    if (!c) return;
    const p = screenToFlowPosition({ x: clientX, y: clientY });
    const last = c.pts[c.pts.length - 1];
    if (last && Math.hypot(p.x - last.x, p.y - last.y) < 1.2 / getViewport().zoom) return;
    c.pts.push(p);
  };
  const finish = () => {
    const c = cur.current;
    cur.current = null;
    setLive(null);
    if (!c || c.pts.length < 2) return;
    addStroke(c.pts);
  };

  const begin = (e: PointerEvent | React.PointerEvent) => {
    const el = rootRef.current;
    if (!el) return;
    if (e.pointerType === "pen") penSeen.current = performance.now();
    if (e.pointerType === "touch") {
      if (performance.now() - penSeen.current < PEN_PALM_MS) return; // 손바닥
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.current.size >= 2) {
        // 두 손가락 = 이동·확대. 그리던 획은 취소.
        cur.current = null;
        setLive(null);
        const [a, b] = [...touches.current.values()];
        gesture.current = { cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, dist: Math.hypot(a.x - b.x, a.y - b.y) };
        safeSetPointerCapture(el, e.pointerId);
        return;
      }
    } else if (e.pointerType === "mouse" && (e as PointerEvent).button !== 0) return;
    safeSetPointerCapture(el, e.pointerId);
    cur.current = { id: e.pointerId, pts: [], type: e.pointerType };
    push(e.clientX, e.clientY);
    flush();
  };

  const onMove = (e: React.PointerEvent) => {
    if (e.pointerType === "touch" && touches.current.has(e.pointerId)) {
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.current.size >= 2 && gesture.current) {
        const [a, b] = [...touches.current.values()];
        const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2, dist = Math.hypot(a.x - b.x, a.y - b.y);
        const g = gesture.current;
        const vp = getViewport();
        const z = Math.min(2, Math.max(0.2, vp.zoom * (g.dist > 0 ? dist / g.dist : 1)));
        const k = z / vp.zoom;
        const rect = rootRef.current!.getBoundingClientRect();
        // 손가락 중심이 가리키던 흐름 좌표가 새 중심에 오게
        const ox = g.cx - rect.left, oy = g.cy - rect.top;
        void setViewport({ zoom: z, x: cx - rect.left - (ox - vp.x) * k, y: cy - rect.top - (oy - vp.y) * k });
        gesture.current = { cx, cy, dist };
        return;
      }
    }
    const c = cur.current;
    if (!c || c.id !== e.pointerId) return;
    const evs = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? [];
    for (const ce of evs.length ? evs : [e.nativeEvent]) push(ce.clientX, ce.clientY);
    flush();
  };
  const onUp = (e: React.PointerEvent) => {
    if (e.pointerType === "touch") {
      touches.current.delete(e.pointerId);
      if (touches.current.size < 2) gesture.current = null;
    }
    if (cur.current && cur.current.id === e.pointerId) {
      push(e.clientX, e.clientY);
      finish();
    }
  };

  // 펜은 스케치를 켜지 않아도 바로 그린다(penAuto) — 켜진 채로 둔다.
  useEffect(() => {
    if (!penAuto || active) return;
    const host = rootRef.current?.parentElement;
    if (!host) return;
    const h = (ev: PointerEvent) => {
      if (ev.pointerType !== "pen" || (ev.target as HTMLElement).closest?.("input, textarea, button, .editor-dock, .ink-bar")) return;
      ev.stopPropagation();
      ev.preventDefault();
      setActive(true);
      begin(ev);
    };
    host.addEventListener("pointerdown", h, true);
    return () => host.removeEventListener("pointerdown", h, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [penAuto, active]);

  const hasInk = strokes.length > 0 || !!live;
  return (
    <div
      ref={rootRef}
      className="ink-layer"
      data-active={active || undefined}
      data-testid="ink-layer"
      onPointerDown={(e) => active && begin(e)}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      <svg className="ink-layer__svg" aria-hidden>
        <g transform={`translate(${vx} ${vy}) scale(${zoom})`}>
          {strokes.map((s: InkStroke) => (
            <path key={s.id} d={pathD(s.pts)} className="ink-stroke" data-fading={fading.has(s.id) || undefined} />
          ))}
          {live && <path d={pathD(live)} className="ink-stroke" data-live />}
        </g>
      </svg>
      {(active || hasInk || note) && (
        <div className="ink-bar" data-testid="ink-bar" onPointerDown={(e) => e.stopPropagation()}>
          {note && <span className="ink-bar__note" role="status">{note}</span>}
          <button type="button" className="btn btn--sm" data-testid="ink-convert" disabled={!strokes.length} onClick={sketch.convert}>
            {t("diagram.sketch_convert")}
          </button>
          <button type="button" className="btn btn--sm" data-testid="ink-clear" disabled={!strokes.length} onClick={sketch.clear}>
            {t("diagram.sketch_clear")}
          </button>
          {active && (
            <button type="button" className="btn btn--sm" data-testid="ink-off" onClick={() => setActive(false)}>
              {t("diagram.sketch_off")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
