import { useEffect, useState } from "react";
import { callSilent } from "../../../lib/invoke";
import { useSettingsStore } from "../../../stores/settings";
import type { BrainStatus } from "../../../lib/commands.gen";

/**
 * 지금 노트북의 세컨드 브레인 상태 — 챗의 결정 진입점(W5)이 이것으로 숨거나 보인다.
 * `enabled` = 이 노트북에 역할 폴더가 준비됨(기록 폴더가 있어야 결정 노트를 만들 수 있다).
 */
export function useChatBrainStatus(): BrainStatus | null {
  const ws = useSettingsStore((s) => s.activeWorkspaceId);
  const [status, setStatus] = useState<BrainStatus | null>(null);
  useEffect(() => {
    if (!ws) {
      setStatus(null);
      return;
    }
    let alive = true;
    void callSilent<BrainStatus>("brain_status", { workspace_id: ws })
      .then((r) => {
        if (alive) setStatus(r);
      })
      .catch(() => {
        if (alive) setStatus(null);
      });
    return () => {
      alive = false;
    };
  }, [ws]);
  return status;
}
