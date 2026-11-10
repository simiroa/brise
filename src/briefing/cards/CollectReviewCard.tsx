import { t } from "../../i18n/t";

import type { LoadStatus, RecentCollect } from "../hooks/useBriefingData";
import { CardShell } from "./CardShell";
import { NoteRow } from "./NoteRow";

/**
 * 검토할 수집분 — 이 창이 열린 시점의 briefing_last_seen 이후 새로 수집된 노트(useRecentCollect: 바닥 줄 "새로 수집 N건 →" 과 같은 데이터·
 * 같은 훅 인스턴스, 창 루트에서 하나를 받는다). COLLECT.md 에 따로 "검토/안 봄" 상태는 없다 — 기준은 지금처럼 "마지막으로 본 시각 이후".
 * 행 = 본 창에서 노트 열기(제목 · 출처 이름 · 상대 시각). 새 항목이 없거나(소스 없음·전부 숨김 포함) 로딩 중이면 칸 자체가 없다.
 * (바닥 줄 CollectFooter 는 사라졌다 — 브리프 탭 개편 때 이 카드로 흡수.)
 */
export function CollectReviewCard({ status, data }: { status: LoadStatus; data: RecentCollect | null }) {
  if (status !== "ready" || !data || data.newCount <= 0 || data.items.length === 0) return null;
  return (
    <CardShell testId="brf-collect-review" className="brf-overdue" title={t("briefing.collect_review_title")} aside={t("briefing.collect_review_n", { n: data.newCount })}>
      <ul className="brf-overdue-list">
        {data.items.map((n) => (
          <NoteRow key={n.note_id} noteId={n.note_id} title={n.title} sub={n.source_name} at={n.collected_at} testId="brf-collect-review-row" />
        ))}
      </ul>
    </CardShell>
  );
}
