import { Brief } from "../briefing/Brief";

interface MobileBriefViewProps {
  onOpenNote: (id: string) => void;
}

/**
 * 폰 "브리프" 보기 — 데스크톱 브리프(`briefing/Brief`)를 `host="mobile"` 로 재사용한다(PLAN-2026-11-08-brief-tab W8).
 * 보기·습관 체크만(D22): 시간축이 없고, 습관 추가/수정·설정 톱니·날씨 설정 링크는 숨는다(BriefReadOnlyContext). 변경 검토 덱은 http 로 열린
 * [확인]만 남는다(ProposalDeck). 노트 열기는 라우팅(`onOpenNote`). 지연 로드 화면이다(lazySurfaces.MobileBriefView) — 브리프 카드 묶음이 폰 부팅 번들에 안 들어간다.
 */
export function MobileBriefView({ onOpenNote }: MobileBriefViewProps) {
  return (
    <div className="mobile-list scroll" data-testid="mobile-brief-view">
      <Brief host="mobile" isActiveKeyGate={false} onOpenNote={onOpenNote} />
    </div>
  );
}
