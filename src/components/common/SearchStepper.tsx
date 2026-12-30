// 검색 결과 이동줄 — "n/m" 과 ◀ ▶. 작은 표시 컴포넌트일 뿐이고, 일치 판정·이동은 호출자가 한다
// (대시보드 HomeTab 검색 로직과는 합치지 않는다).
import { t } from "../../i18n/t";
import "./searchStepper.css";

export function SearchStepper({
  index, count, onPrev, onNext, testId = "search-stepper",
}: {
  /** 1부터. 아직 이동 전이면 0. */
  index: number;
  count: number;
  onPrev: () => void;
  onNext: () => void;
  testId?: string;
}) {
  return (
    <span className="search-stepper" data-testid={testId}>
      <span className="search-stepper__count" data-testid={`${testId}-count`} aria-live="polite">
        {t("common.search_count", { n: index, m: count })}
      </span>
      <button type="button" className="search-stepper__btn" data-testid={`${testId}-prev`} disabled={!count} title={t("common.search_prev")} aria-label={t("common.search_prev")} onClick={onPrev}>
        <span aria-hidden>◀</span>
      </button>
      <button type="button" className="search-stepper__btn" data-testid={`${testId}-next`} disabled={!count} title={t("common.search_next")} aria-label={t("common.search_next")} onClick={onNext}>
        <span aria-hidden>▶</span>
      </button>
    </span>
  );
}
