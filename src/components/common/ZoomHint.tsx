import type { CSSProperties } from "react";
import { useZoomHint } from "../../lib/viewZoom";
import "./zoomHint.css";

/** 배율을 바꿀 때 우상단에 1초 떠서 "120%" 를 알린다. 부모가 position:relative 여야 한다. */
export function ZoomHint({ zoom, style }: { zoom: number; style?: CSSProperties }) {
  const shown = useZoomHint(zoom);
  if (shown == null) return null;
  return (
    <span className="zoom-hint float-tool" role="status" data-testid="zoom-hint" style={style}>
      {Math.round(shown * 100)}%
    </span>
  );
}
