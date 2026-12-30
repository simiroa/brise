import { t } from "../../i18n/t";
import { IconHelp } from "../icons";

/**
 * 제목 옆 ? — 작동 안내(stores/featureBrief.ts `openGuide`)를 여는 손잡이 하나(DESIGN.md §안내 "여는 손잡이").
 * 옛 첫 진입 오버레이(FeatureIntroOverlay·featureIntros.ts)는 2026-11-20 작동 안내로 흡수되며 삭제됐다 —
 * 자동 표시는 데이터 지도에 새 화살표가 생길 때만(lib/useFeatureBrief.ts).
 */
export function FeatureIntroHelpButton({ onClick, className = "icon-btn" }: { onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      className={className}
      aria-label={t("guide.help")}
      title={t("guide.help")}
      onClick={onClick}
      data-testid="feature-intro-help"
    >
      <IconHelp size={14} strokeWidth={2} />
    </button>
  );
}
