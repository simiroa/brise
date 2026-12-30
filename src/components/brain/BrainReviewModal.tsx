/**
 * 설정 › 세컨드 브레인 [검토하기] — 브리프의 변경 검토 덱(`ProposalDeck`)을 모달로 그대로 쓴다(GRILL-2026-11-11 Q6′, 새 검토 화면 금지).
 * 덱은 브리프 CSS(.brf-*)와 활성 노트북 스토어에 기대므로 CSS 를 같이 들여온다 — 이 파일이 지연 로드라 설정 창 부팅 번들에는 안 들어간다.
 */
import { t } from "../../i18n/t";
import { ProposalDeck } from "../../briefing/cards/ProposalDeck";
import "../../briefing/briefing.css";
import { ModalShell } from "../ModalShell";

export function BrainReviewModal({ onClose }: { onClose: () => void }) {
  return (
    <ModalShell title={t("brain.review_title")} onClose={onClose} width={560}>
      <ProposalDeck />
    </ModalShell>
  );
}
