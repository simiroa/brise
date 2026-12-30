import { useRef } from "react";
import "./feedbackMotion.css";

/**
 * 체크 — 켜지는 **순간에만** 그려진다(토스트 체크와 같은 모션). 처음부터 켜져 있던 것은 그냥 보인다 —
 * 화면을 열 때마다 이미 끝난 항목이 다시 그려지면 방금 한 일처럼 읽힌다. `draw` 는 켜진 채 마운트돼도 그린다.
 */
export function CheckDraw({ on, size = 14, strokeWidth = 2.4, draw = false }: { on: boolean; size?: number; strokeWidth?: number; draw?: boolean }) {
  const still = useRef(on && !draw);
  if (!on) still.current = false;
  if (!on) return null;
  return (
    <svg
      className={still.current ? "check-draw" : "check-draw is-drawing"}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m6 12.5 4 4 8-9" pathLength={1} />
    </svg>
  );
}
