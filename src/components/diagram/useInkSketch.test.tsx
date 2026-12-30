import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useState } from "react";
import { emptyDiagram, type DiagramV2 } from "./model";
import type { DiagramDoc } from "./useDiagramDoc";
import type { MapCanvasApi } from "./MapCanvas";
import { useInkSketch } from "./useInkSketch";
import { InkLayer } from "./InkLayer";

vi.mock("@xyflow/react", () => ({
  useReactFlow: () => ({
    screenToFlowPosition: (p: { x: number; y: number }) => p,
    getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
    setViewport: vi.fn(),
  }),
  useViewport: () => ({ x: 0, y: 0, zoom: 1 }),
}));

function boxPts(x: number, y: number, w = 120, h = 60) {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
    { x: x + 2, y: y + 2 },
  ];
}

function useFakeDoc(): DiagramDoc & { undo: () => void; redo: () => void } {
  const [past, setPast] = useState<DiagramV2[]>([]);
  const [d, setD] = useState<DiagramV2>(() => emptyDiagram());
  const [future, setFuture] = useState<DiagramV2[]>([]);
  const apply = (next: DiagramV2) => {
    setPast((p) => [...p, d]);
    setD(next);
    setFuture([]);
  };
  const undo = () => {
    if (!past.length) return;
    const prev = past[past.length - 1];
    setPast((p) => p.slice(0, -1));
    setFuture((f) => [d, ...f]);
    setD(prev);
  };
  const redo = () => {
    if (!future.length) return;
    const next = future[0];
    setFuture((f) => f.slice(1));
    setPast((p) => [...p, d]);
    setD(next);
  };
  return {
    d,
    apply,
    drop: () => undefined,
    undo,
    redo,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    dirty: false,
    flush: async () => undefined,
  } as unknown as DiagramDoc & { undo: () => void; redo: () => void };
}

function firePointer(el: Element, type: string, init: { pointerId: number; pointerType: string; clientX: number; clientY: number; button?: number }) {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: init.clientX, clientY: init.clientY, button: init.button ?? 0 });
  Object.defineProperty(ev, "pointerId", { value: init.pointerId });
  Object.defineProperty(ev, "pointerType", { value: init.pointerType });
  fireEvent(el, ev);
}

describe("useInkSketch & InkLayer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("convert: 스케치 모드를 끄고 첫 노드에 바로 입력을 열며, 300ms 페이드 중 undo 시 획이 복원되고 지워지지 않는다", () => {
    const startEdit = vi.fn();
    const select = vi.fn();
    const apiRef = { current: { startEdit, select } as unknown as MapCanvasApi };
    const { result } = renderHook(() => {
      const doc = useFakeDoc();
      const sketch = useInkSketch(doc, apiRef);
      return { doc, sketch };
    });

    act(() => {
      result.current.sketch.setActive(true);
      result.current.sketch.addStroke(boxPts(0, 0));
      result.current.sketch.addStroke(boxPts(260, 0));
    });

    act(() => {
      result.current.sketch.convert();
      vi.advanceTimersByTime(16);
    });

    expect(result.current.sketch.active).toBe(false);
    expect(result.current.doc.d.nodes).toHaveLength(2);
    expect(startEdit).toHaveBeenCalledTimes(1);
    expect(startEdit).toHaveBeenCalledWith(result.current.doc.d.nodes[0].id);

    // 300ms 페이드 도중 Ctrl+Z (undo) — 복원된 획이 이후 타이머에 의해 사라지지 않아야 한다.
    act(() => {
      vi.advanceTimersByTime(100);
      result.current.doc.undo();
    });
    expect(result.current.sketch.strokes).toHaveLength(2);
    expect(result.current.sketch.fading.size).toBe(0);

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(result.current.sketch.strokes).toHaveLength(2);

    // redo 시 다시 숨겨진다.
    act(() => {
      result.current.doc.redo();
    });
    expect(result.current.sketch.strokes).toHaveLength(0);
  });

  it("penAuto: 비활성 상태에서 펜을 대면 스케치가 켜지고, 직후 2초 내 손바닥 터치는 무시된다", () => {
    const setActive = vi.fn();
    const addStroke = vi.fn();
    const sketch = {
      active: false,
      setActive,
      strokes: [],
      addStroke,
      clear: vi.fn(),
      convert: vi.fn(),
      fading: new Set<string>(),
      note: null,
    };

    const { container } = render(
      <div data-testid="canvas-host">
        <InkLayer sketch={sketch} penAuto />
      </div>,
    );
    const host = container.firstElementChild!;

    firePointer(host, "pointerdown", { pointerId: 1, pointerType: "pen", clientX: 10, clientY: 10 });
    expect(setActive).toHaveBeenCalledWith(true);

    const layer = screen.getByTestId("ink-layer");
    firePointer(layer, "pointermove", { pointerId: 1, pointerType: "pen", clientX: 80, clientY: 10 });
    firePointer(layer, "pointerup", { pointerId: 1, pointerType: "pen", clientX: 80, clientY: 10 });
    expect(addStroke).toHaveBeenCalledTimes(1);

    // 펜 직후 2초 이내 터치는 손바닥으로 간주해 획을 시작하지 않는다.
    vi.advanceTimersByTime(500);
    firePointer(layer, "pointerdown", { pointerId: 2, pointerType: "touch", clientX: 20, clientY: 20 });
    firePointer(layer, "pointermove", { pointerId: 2, pointerType: "touch", clientX: 90, clientY: 20 });
    firePointer(layer, "pointerup", { pointerId: 2, pointerType: "touch", clientX: 90, clientY: 20 });
    expect(addStroke).toHaveBeenCalledTimes(1);
  });
});
