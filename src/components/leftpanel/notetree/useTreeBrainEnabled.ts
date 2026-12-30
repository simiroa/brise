import { useEffect, useState } from "react";
import type { BrainStatus } from "../../../lib/commands.gen";
import { BRAIN_RUN_FINISHED_EVENT } from "../../../lib/brain";
import { callSilent } from "../../../lib/invoke";
import { listenMany } from "../../../lib/tauriListen";

/**
 * 빠른 보기 "위키" 줄 노출 여부(B3) — AI 켜짐 · 위키 폴더 존재 · 기기 설정 `brain_enabled` · 노트북 `brain_status.enabled` 가 모두 참일 때만 true.
 * 셋 중 하나라도 거짓이면 IPC 를 부르지 않고 바로 false 를 돌려준다.
 */
export function useTreeBrainEnabled(workspaceId: string | null, aiEnabled: boolean, hasWikiFolder: boolean): boolean {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    if (!workspaceId || !aiEnabled || !hasWikiFolder) {
      setEnabled(false);
      return;
    }
    let alive = true;
    const check = async () => {
      try {
        const [all, status] = await Promise.all([
          callSilent<{ settings: Record<string, unknown> }>("settings_get_all", {}),
          callSilent<BrainStatus>("brain_status", { workspace_id: workspaceId }),
        ]);
        if (alive) setEnabled(all?.settings?.brain_enabled === true && status?.enabled === true);
      } catch {
        // silent-ok: 위키 줄은 선택적 빠른 보기라 실패 시 조용히 숨기고 진단 로그는 callSilent 가 남겼다
        if (alive) setEnabled(false);
      }
    };
    void check();
    const unlisten = listenMany([
      [BRAIN_RUN_FINISHED_EVENT, () => void check()],
      ["settings-changed", () => void check()],
    ]);
    return () => {
      alive = false;
      unlisten();
    };
  }, [workspaceId, aiEnabled, hasWikiFolder]);

  return enabled;
}
