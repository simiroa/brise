import { useCallback, useState } from "react";
import type { MetaResolution } from "../lib/brainProposalActions";
import type { BrainProposal } from "../lib/commands.gen";

/** 재조회가 늦거나 실패해도 이미 반영된 필드를 다시 보내지 않는다. 제안 ID는 전역 고유하다. */
export function useMetaProgress(reload: () => void) {
  const [done, setDone] = useState<Set<string>>(() => new Set());
  const pending = useCallback((p: BrainProposal): BrainProposal =>
    done.size && p.meta_overwrite?.length
      ? { ...p, meta_overwrite: p.meta_overwrite.filter(m => !done.has(m.suggestion_id)) }
      : p, [done]);
  const settled = useCallback((result: boolean | MetaResolution) => {
    if (typeof result === "boolean") return result;
    if (!result.reviewDone) {
      if (result.completed.length) setDone(prev => new Set([...prev, ...result.completed]));
      reload();
    }
    return result.reviewDone;
  }, [reload]);
  return { pending, settled };
}
