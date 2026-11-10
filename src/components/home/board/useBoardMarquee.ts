/**
 * 칸반 열의 빈 여백을 끌어 카드 여러 장 고르기(2026-11-10 오너). 한 열 안에서만 — 상자는 그 열의
 * 카드 목록 컨테이너에서 시작하고 그 안의 카드만 센다.
 *
 * 카드 위에서 누르면 시작하지 않는다(카드는 자기 드래그 = 상태 이동). 버튼·입력칸도 제외.
 * Ctrl/Cmd/Shift 를 누른 채 시작하면 시작 시점의 선택에 더한다.
 * 끌기가 실제로 일어났으면 뒤따르는 click 한 번을 삼킨다 — 안 그러면 BoardPane 의 "빈 곳 클릭 =
 * 선택 해제"가 방금 고른 것을 바로 지운다.
 *
 * 끌다가 열 위아래 끝에 닿으면 그 열 목록만 자동으로 흐른다(lib/edgeAutoScroll — 노트 드래그와 같은 규칙).
 * 상자의 시작점은 내용에 붙어 있다 — 목록이 흐른 만큼 화면상 시작점도 같이 옮긴다.
 */
import { useCallback, useState } from "react";
import { DRAG_THRESHOLD_PX } from "../../../lib/pointerContract";
import { createEdgeAutoScroll } from "../../../lib/edgeAutoScroll";

export interface MarqueeBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function boxHits(a: MarqueeBox, b: { left: number; top: number; right: number; bottom: number }): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/** 시작을 막는 대상 — 카드(자기 드래그), 컨트롤. */
const NO_START = ".board-card, button, input, textarea, a, [contenteditable]";

function swallowNextClick() {
  const stop = (ev: MouseEvent) => {
    ev.stopPropagation();
    ev.preventDefault();
  };
  window.addEventListener("click", stop, { capture: true, once: true });
  // pointerup 과 같은 작업 안에서 click 이 오지 않으면(열 밖에서 놓음) 다음 진짜 클릭을 먹지 않게 푼다.
  setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 0);
}

export function useBoardMarquee(
  /** 시작 시점의 선택(이 열 것만) — 수식키를 누른 채 시작하면 여기에 더한다. */
  getSelected: () => readonly string[],
  onSelect: (ids: string[]) => void,
) {
  const [box, setBox] = useState<MarqueeBox | null>(null);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      // 터치는 스크롤 제스처와 겹친다 — 마우스·펜만.
      if (e.button !== 0 || e.pointerType === "touch") return;
      if ((e.target as HTMLElement).closest(NO_START)) return;
      const container = e.currentTarget;
      const sx = e.clientX;
      const sy = e.clientY;
      const base = e.ctrlKey || e.metaKey || e.shiftKey ? [...getSelected()] : [];
      let started = false;
      // pointerdown 은 취소하지 않는다(취소하면 mousedown·포커스 이동까지 죽는다). 글자 긁힘은 noteDrag 와
      // 같은 방식 — 끌기가 시작되면 body user-select 를 끄고 이미 잡힌 선택을 비운다.
      const prevUserSelect = document.body.style.userSelect;

      const scrollTop0 = container.scrollTop;
      let px = sx;
      let py = sy;
      const update = () => {
        const top0 = sy - (container.scrollTop - scrollTop0);
        const r: MarqueeBox = {
          left: Math.min(sx, px),
          top: Math.min(top0, py),
          right: Math.max(sx, px),
          bottom: Math.max(top0, py),
        };
        // 판정은 스크롤로 가려진 카드까지 덮는 r 그대로, 그리는 상자만 목록 안으로 자른다(헤더 위로 삐져나오지 않게).
        const c = container.getBoundingClientRect();
        setBox({
          left: Math.max(r.left, c.left),
          top: Math.max(r.top, c.top),
          right: Math.min(r.right, c.right),
          bottom: Math.min(r.bottom, c.bottom),
        });
        const hits: string[] = [];
        for (const el of container.querySelectorAll<HTMLElement>(".board-card[data-note-id]")) {
          if (boxHits(r, el.getBoundingClientRect())) hits.push(el.dataset.noteId!);
        }
        onSelect(base.length ? [...new Set([...base, ...hits])] : hits);
      };
      const autoScroll = createEdgeAutoScroll(update, container);

      const move = (ev: PointerEvent) => {
        if (!started && Math.abs(ev.clientX - sx) < DRAG_THRESHOLD_PX && Math.abs(ev.clientY - sy) < DRAG_THRESHOLD_PX) return;
        if (!started) {
          started = true;
          document.body.style.userSelect = "none";
        }
        window.getSelection()?.removeAllRanges();
        px = ev.clientX;
        py = ev.clientY;
        update();
        autoScroll.track(px, py);
      };
      const end = () => {
        autoScroll.stop();
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
        setBox(null);
        if (started) {
          document.body.style.userSelect = prevUserSelect;
          swallowNextClick();
        }
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
    },
    [getSelected, onSelect],
  );

  return { box, onPointerDown };
}
