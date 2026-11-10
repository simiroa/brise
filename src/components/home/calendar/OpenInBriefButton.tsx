import { useSettingsStore } from "../../../stores/settings";
import { orderedVisibleTabs } from "../../../lib/dashboardTabs";
import { openBriefOnDay } from "../../../lib/openBriefOnDay";
import { t } from "../../../i18n/t";

/**
 * [시간표로 열기](W12 D1) — 달력 하루 상세(대시보드 우측 패널 · 사이드바 달력)에서 그 날을 브리프 탭의 시간축으로 연다.
 * 브리프 탭을 설정에서 꺼 두었으면 갈 곳이 없으니 버튼도 없다.
 */
export function OpenInBriefButton({ day }: { day: string }) {
  const dashboardTabs = useSettingsStore((s) => s.dashboardTabs);
  if (!orderedVisibleTabs(dashboardTabs).some((x) => x.id === "brief")) return null;
  return (
    <button type="button" className="brf-link-btn" data-testid="cal-open-brief" style={{ alignSelf: "flex-start", flex: "none" }} onClick={() => openBriefOnDay(day)}>
      {t("home.cal_open_brief")}
    </button>
  );
}
