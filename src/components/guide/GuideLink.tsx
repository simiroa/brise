import { t } from "../../i18n/t";
import { openGuide } from "../../stores/featureBrief";
import type { ConceptId } from "../../lib/featureBriefs";

/** 빈 상태 문구 끝의 링크 한 줄 — 작동 안내(`openGuide`)를 연다(DESIGN.md §안내 "여는 손잡이"). */
export function GuideLink({ id, testId }: { id: ConceptId; testId: string }) {
  return (
    <button type="button" className="btn-link" data-testid={testId} onClick={() => openGuide(id)}>
      {t("guide.empty_how")}
    </button>
  );
}
