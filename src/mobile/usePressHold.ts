import { useEffect, useMemo, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { beginLongPress, cancelLongPress, moveLongPress } from "../lib/longPress";

/**
 * 길게 누르기(long-press) 포인터 핸들러 훅(W9 4단계) — 본체 `lib/longPress.ts`(HOLD_MS=400 · 10px 떨림 허용 ·
 * Android WebView 네이티브 선택 억제)를 그대로 감싸 행 컴포넌트들의 중복 타이머를 한 곳으로 합친다.
 */
export function usePressHold(onLong: () => void, enabled = true) {
  const cbRef = useRef(onLong);
  cbRef.current = onLong;

  useEffect(() => () => cancelLongPress(), []);

  return useMemo(
    () => ({
      onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
        if (!enabled) return;
        beginLongPress(() => cbRef.current(), undefined, e);
      },
      onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
        if (!enabled) return;
        moveLongPress(e);
      },
      onPointerUp: cancelLongPress,
      onPointerCancel: cancelLongPress,
      onPointerLeave: cancelLongPress,
    }),
    [enabled],
  );
}
