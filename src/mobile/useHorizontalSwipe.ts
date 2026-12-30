import { useRef, type TouchEvent as ReactTouchEvent } from "react";
import { touchSwipeStep } from "../briefing/dayNav";

/**
 * 한 손가락 가로 스와이프 제스처 훅(`MobileDaySheet`, `MobileBriefTab`, `MobileBriefReview` 공용).
 * 멀티터치(>1 손가락)와 `touchCancel`을 정리해 핀치·스크롤 취소와 섞이지 않게 한다.
 */
export function useHorizontalSwipe(
  onStep: (step: -1 | 1) => void,
  enabled = true,
): {
  onTouchStart: (e: ReactTouchEvent<HTMLElement>) => void;
  onTouchEnd: (e: ReactTouchEvent<HTMLElement>) => void;
  onTouchCancel: () => void;
} {
  const startRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const onStepRef = useRef(onStep);
  onStepRef.current = onStep;

  return {
    onTouchStart: (e) => {
      if (!enabled) {
        startRef.current = null;
        return;
      }
      if (e.touches.length > 1) {
        startRef.current = null;
        return;
      }
      const touch = e.touches[0] ?? e.changedTouches[0];
      if (!touch) return;
      startRef.current = { x: touch.clientX, y: touch.clientY, t: Date.now() };
    },
    onTouchEnd: (e) => {
      const start = startRef.current;
      startRef.current = null;
      if (!enabled || !start) return;
      if (e.touches.length > 0) return;
      const touch = e.changedTouches[0];
      if (!touch) return;
      const step = touchSwipeStep(touch.clientX - start.x, touch.clientY - start.y, Date.now() - start.t);
      if (step !== null) onStepRef.current(step);
    },
    onTouchCancel: () => {
      startRef.current = null;
    },
  };
}
