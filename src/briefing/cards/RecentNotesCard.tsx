import { folderDisplayName } from "../../lib/folderScope";
import type { ReactNode } from "react";
import { t } from "../../i18n/t";
import { IconPlus } from "../../components/icons";
import { requestNewNoteInMain } from "../../lib/openNoteInMain";
import type { RecentWorkNote } from "../../lib/commands.gen";
import type { LoadStatus } from "../hooks/useBriefingData";
import { CardShell, CardStatus } from "./CardShell";
import { NoteRow } from "./NoteRow";

/**
 * 최근 작업 노트 — 최근 7일(활동 기록 보관 기간) 안에 만들거나 고친 노트 몇 개. 행 = 본 창에서 노트 열기.
 * 행은 NoteRow(상대 시각은 분 단위 공유 타이머로 다시 그린다).
 */
export function RecentNotesCard({ status, items, reload, children }: { status: LoadStatus; items: RecentWorkNote[]; reload: () => void; children?: ReactNode }) {
  // 빠른 노트 입력은 독립 카드(QuickNoteCard, PLAN-2026-11-26 W3)로 나갔다 — 여기는 목록만.
  return (
    <CardShell testId="brf-recent-notes" className="brf-recent-notes" title={t("briefing.recent_notes_title")} scroll status={status}>
      {children}
      {items.length > 0 ? (
        <ul className="brf-overdue-list">
          {items.map((n) => (
            <NoteRow key={n.note_id} noteId={n.note_id} title={n.title} sub={n.folder_name === null ? null : folderDisplayName({ name: n.folder_name })} at={n.last_at} testId="brf-recent-note-row" />
          ))}
        </ul>
      ) : status === "ready" ? (
        <div className="brf-state">
          {t("briefing.recent_notes_empty")}
          <button type="button" className="btn" data-testid="brf-recent-new" onClick={() => void requestNewNoteInMain()}>
            <IconPlus size={14} aria-hidden />
            {t("briefing.recent_notes_new")}
          </button>
        </div>
      ) : (
        <CardStatus status={status} onRetry={reload} />
      )}
    </CardShell>
  );
}
