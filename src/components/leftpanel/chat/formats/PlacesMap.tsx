import { useMemo } from "react";
import { WorldMapAuto, type MapLocation, type MapMarker } from "../../../map/WorldMapAuto";
import { useSettingsStore } from "../../../../stores/settings";
import { SINGLE_NOTE_FOCUS_ZOOM } from "../../../map/mapZoomScale";

/**
 * 장소 양식의 작은 지도(PLAN-2026-10-30 W8) — 핀만. 지연 로드(`lazySurfaces.LazyChatPlacesMap`)라 지도 엔진은
 * 장소 블록이 처음 그려질 때만 받는다. 읽기 전용: 클릭·끌기 콜백을 달지 않는다(쓰기는 칩으로만).
 */
export default function PlacesMap({ points }: { points: { id: string; lat: number; lng: number }[] }) {
  const uiLang = useSettingsStore((s) => s.uiLang);
  const markers: MapMarker[] = useMemo(
    () => points.map((p) => ({ id: p.id, lat: p.lat, lng: p.lng, pinSize: "waypoint" as const, interactive: false })),
    [points],
  );
  const at: MapLocation = useMemo(() => {
    const lat = points.reduce((a, p) => a + p.lat, 0) / Math.max(points.length, 1);
    const lng = points.reduce((a, p) => a + p.lng, 0) / Math.max(points.length, 1);
    return { lat, lng, zoom: SINGLE_NOTE_FOCUS_ZOOM };
  }, [points]);
  return (
    <div className="chat-fmt__map" data-testid="chat-places-map">
      <WorldMapAuto markers={markers} defaultLocation={at} homeLocation={at} uiLang={uiLang} frameless regionFocusPoints={points.length > 1 ? points : null} />
    </div>
  );
}
