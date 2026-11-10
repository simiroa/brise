import { useSettingsStore } from "../../../stores/settings";
import { t } from "../../../i18n/t";
import { SettingsRow } from "../SettingsRow";
import { SettingsCard } from "../SettingsCard";
import { Toggle } from "../Toggle";
import { IconClock } from "../../icons";

/**
 * 브리핑 오른쪽 열의 선택 카드 가감 — "다가오는 일정"·"검토할 수집분"(기본 켬). 키는 앱 단위
 * (briefing_show_upcoming / briefing_show_collect_review). 브리핑 창은 이 값을 읽어 카드를 그리거나 아예 마운트하지 않는다.
 */
export function BriefingCardsSection() {
  const upcoming = useSettingsStore((s) => s.briefingShowUpcoming);
  const setUpcoming = useSettingsStore((s) => s.setBriefingShowUpcoming);
  const review = useSettingsStore((s) => s.briefingShowCollectReview);
  const setReview = useSettingsStore((s) => s.setBriefingShowCollectReview);
  return (
    <SettingsCard title={t("settings.briefing_cards_section")} icon={<IconClock size={14} strokeWidth={2} />} anchor="briefing_cards" testId="briefing-cards-card">
      <SettingsRow
        anchor="briefing_show_upcoming"
        label={t("settings.briefing_show_upcoming")}
        hint={t("settings.briefing_show_upcoming_hint")}
        control={<Toggle checked={upcoming} onChange={(next) => void setUpcoming(next)} aria-label={t("settings.briefing_show_upcoming")} data-testid="briefing-show-upcoming-toggle" />}
      />
      <SettingsRow
        anchor="briefing_show_collect_review"
        label={t("settings.briefing_show_collect_review")}
        hint={t("settings.briefing_show_collect_review_hint")}
        control={<Toggle checked={review} onChange={(next) => void setReview(next)} aria-label={t("settings.briefing_show_collect_review")} data-testid="briefing-show-collect-review-toggle" />}
      />
    </SettingsCard>
  );
}
