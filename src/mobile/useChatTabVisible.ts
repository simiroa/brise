import { useEffect, useState } from "react";
import { useSettingsStore } from "../stores/settings";
import type { QueueStatus } from "./syncQueue";

/** PC 가 이만큼 **계속** 안 닿아야 챗 탭을 접는다 — 셸 핑이 한 번 실패하는 정도의 끊김(터널 전환·절전 복귀)엔 탭이 깜빡이지 않는다. */
export const CHAT_TAB_HIDE_AFTER_MS = 30_000;

/**
 * 하단 탭의 챗 버튼을 보일지(M1-3). 챗은 AI·PC 본체가 있어야 의미가 있다:
 *  - AI 꺼짐(`aiEnabled` — selectAiAvailability 의 "off" 와 같은 조건) → 진입점을 숨긴다. 설정이 아직 안 왔을 때(loaded=false)도 숨겨 두었다가 알게 되면 보인다(보였다 사라지지 않게).
 *  - PC 가 안 닿음(`status.reachable === false`, 다른 탭이 "offline" 으로 읽는 같은 값) → [CHAT_TAB_HIDE_AFTER_MS] 계속될 때만 숨기고, 닿으면 곧바로 다시 보인다.
 * 숨겨도 챗 화면은 언마운트하지 않는다(MobileApp 의 keep-alive) — 입력 중이던 글·진행 중이던 턴 표시가 돌아올 때 그대로다.
 * ponytail: 기기별 권한이 들어오면 이 훅의 `aiOn` 한 줄(예: 기기가 챗을 허용받았는지)에 AND 로 끼운다.
 */
export function useChatTabVisible(status: QueueStatus | null): boolean {
  const aiOn = useSettingsStore((s) => s.loaded && s.aiEnabled);
  const down = status?.reachable === false;
  const [away, setAway] = useState(false);
  useEffect(() => {
    if (!down) { setAway(false); return; }
    const id = setTimeout(() => setAway(true), CHAT_TAB_HIDE_AFTER_MS);
    return () => clearTimeout(id);
  }, [down]);
  return aiOn && !away;
}
