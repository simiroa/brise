/**
 * 지난 하루 세컨드 브레인이 한 일(`brain_digest` → BrainSummary) — 변경 검토 머리·챗 상태 줄이 같이 쓴다.
 * 꺼져 있거나 워크스페이스(= 노트북)가 없으면 읽지 않는다. 조회 실패는 null(callSilent 가 진단을 남겼다 — 칩만 숨는다).
 * 정돈이 끝나면(`brain-run-finished`) 다시 읽고, `refreshKey` 가 바뀌어도 다시 읽는다.
 */
import { useCallback, useEffect, useState } from "react";
import { callSilent } from "./invoke";
import { listenMany } from "./tauriListen";
import { BRAIN_RUN_FINISHED_EVENT } from "./brain";
import type { BrainSummary } from "./commands.gen";

const DAY_MS = 24 * 60 * 60 * 1000;

export function useBrainSummary(workspaceId: string | null | undefined, enabled: boolean, refreshKey?: unknown): BrainSummary | null {
  const [summary, setSummary] = useState<BrainSummary | null>(null);
  const load = useCallback(() => {
    if (!enabled || !workspaceId) return;
    callSilent<BrainSummary>("brain_digest", { workspace_id: workspaceId, since: new Date(Date.now() - DAY_MS).toISOString() }).then(
      setSummary,
      () => setSummary(null), // silent-ok: callSilent 가 기록했다 — 칩만 숨긴다
    );
  }, [enabled, workspaceId]);
  // refreshKey 는 값이 아니라 "다시 읽어라" 신호다.
  useEffect(load, [load, refreshKey]);
  useEffect(() => listenMany([[BRAIN_RUN_FINISHED_EVENT, load]]), [load]);
  return enabled ? summary : null;
}
