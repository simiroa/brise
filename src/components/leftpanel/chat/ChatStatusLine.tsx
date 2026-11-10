import { BrainSummaryChips, hasBrainSummary } from "../../brain/BrainSummaryChips";
import { useBrainSummary } from "../../../lib/useBrainSummary";
import type { BrainStatus } from "../../../lib/commands.gen";

/**
 * 입력창 위 작업 상태 한 줄(PLAN-2026-10-30 W6, GRILL Q2 "작업 상태") — 지난 하루 세컨드 브레인이 한 일의 숫자만.
 * 변경 검토 머리·챗 보고 카드와 **같은 칩(`BrainSummaryChips`)의 축약형**이다. 꺼져 있거나 그릴 숫자가 없으면 줄 자체가 없다.
 * 새 정돈·보고서가 끝나면 `refreshKey` 로 다시 읽는다.
 */
export function ChatStatusLine({
  status,
  workspaceId,
  refreshKey,
}: {
  status: BrainStatus | null;
  workspaceId: string | null;
  refreshKey?: unknown;
}) {
  const summary = useBrainSummary(workspaceId, status?.enabled === true, refreshKey);
  if (!summary) return null;
  // 대기는 상태 쪽 값이 더 새로울 수 있어 큰 쪽을 쓴다.
  const merged = { ...summary, pending: Math.max(summary.pending, status?.pending ?? 0) };
  if (!hasBrainSummary(merged)) return null;
  return (
    <div className="chat-status-line" data-testid="chat-status-line">
      <BrainSummaryChips summary={merged} compact />
    </div>
  );
}
