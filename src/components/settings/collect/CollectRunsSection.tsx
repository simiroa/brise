import { useCallback, useEffect, useState } from "react";
import { call, callSilent } from "../../../lib/invoke";
import type { BrainRun, UndoReport } from "../../../lib/commands.gen";
import { useSettingsStore } from "../../../stores/settings";
import { t } from "../../../i18n/t";
import { SectionHeader } from "../SectionHeader";
import { BrainRunHistory } from "../BrainRunHistory";
import { IconHistory } from "../../icons";

const RUN_LIMIT = 20;

/**
 * 설정 > 수집 > 수집 실행 기록(PLAN-2026-11-10-brain-roles W6, GRILL Q3·Q4). 수집 소스 = 들여오기 역할이라 실행 기록·되돌리기 저널은
 * 세컨드 브레인과 **같은 표·같은 화면 조각**(`BrainRunHistory`)이고, 목록만 이 화면의 것(`surface: "collect"`)으로 거른다.
 * "이 실행 되돌리기" = 그 실행이 만든 노트·덧붙인 줄만 빠진다(그 뒤 사람이 고친 것은 건너뛴다, 최근 실행부터).
 */
export function CollectRunsSection({ reloadKey = 0 }: { reloadKey?: number }) {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const [runs, setRuns] = useState<BrainRun[]>([]);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    // 선택적 목록 — 못 읽으면 조용히 비운 채(callSilent 가 진단에 남긴다).
    const r = await callSilent<{ runs: BrainRun[] }>("brain_runs_list", { workspace_id: workspaceId, limit: RUN_LIMIT, surface: "collect" }).catch(() => null);
    if (r) setRuns(r.runs);
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const undo = useCallback(
    async (runId: string, noteIds?: string[]): Promise<UndoReport | null> => {
      try {
        const rep = await call<UndoReport>("brain_run_undo", { run_id: runId, ...(noteIds ? { note_ids: noteIds } : {}) });
        await load();
        return rep;
      } catch {
        return null; // call() 이 토스트로 말했다
      }
    },
    [load],
  );

  if (runs.length === 0) return null;
  return (
    <div data-testid="collect-runs">
      <SectionHeader title={t("roles.collect_runs_title")} hint={t("roles.collect_runs_hint")} icon={<IconHistory size={14} strokeWidth={2} />} />
      <BrainRunHistory runs={runs} onUndo={undo} />
    </div>
  );
}
