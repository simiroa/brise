import { isBrowser } from "../../lib/env";
import { DashboardTabsSection } from "./DashboardTabsSection";
import { BriefingCardsSection } from "./briefing/BriefingCardsSection";
import { ScheduleWhenSection } from "./briefing/ScheduleWhenSection";
import { HabitsEditor } from "./briefing/HabitsEditor";
import { PhrasePacksSection } from "./PhrasePacksSection";

/**
 * 설정 > 대시보드 — 서브탭 없는 한 페이지(2026-11-09): 상단 탭 구성 → 탭별 옵션 카드 → 브리프 카드들("브리프 · …") → 목표 및 습관.
 * PLAN-2026-11-08-brief-window-design-feedback.md §4·§8.6: 플러그인 그룹의 "브리핑" 페이지를 없애고 이리로 합쳤다.
 *
 * 딥링크·검색 앵커는 그냥 스크롤 대상이다(서브탭 전환 없음 — 모든 블록이 늘 그려진다).
 * 브라우저(태블릿) 모드는 브리프·습관 커맨드가 데스크톱 전용이라 "탭" 구성만 둔다.
 */
export function DashboardSection() {
  const browser = isBrowser();
  return (
    <>
      <DashboardTabsSection />
      {!browser && (
        <>
          <BriefingCardsSection />
          <PhrasePacksSection />
          <ScheduleWhenSection />
          <HabitsEditor />
        </>
      )}
    </>
  );
}
