import { useSettingsStore } from "../../../stores/settings";

/**
 * 수집 스위치 — 수집은 AI 없이 돈다(PLAN-2026-12-19 G2). **`aiEnabled` 를 보지 않는다**: 세컨드 브레인 스위치만 AI 에 묶이고 이 스위치는
 * AI 가 꺼져도 켜고 끌 수 있어야 한다. 끄기 = 먼 미래까지 멈춤(백엔드 `collect_paused_until` 계약 — `find_due` 가 지금보다 뒤면 멈춤으로 본다, 별도 불리언 없음).
 * 수집 페이지(CollectSection)와 "자동으로 쌓기" 첫 장(StackCollectLane)이 같은 것을 쓴다.
 */
export function useCollectEnabled() {
  const pausedUntil = useSettingsStore((s) => s.collectPausedUntil);
  const setPausedUntil = useSettingsStore((s) => s.setCollectPausedUntil);
  const paused = pausedUntil.trim().length > 0;
  const setEnabled = (enabled: boolean) => {
    void setPausedUntil(enabled ? "" : "2099-12-31T23:59:59+00:00");
  };
  return { paused, setEnabled };
}
