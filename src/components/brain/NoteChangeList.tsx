import type { NoteChange } from "../../lib/commands.gen";
import { changeParts } from "../../lib/brainChanges";
import { t } from "../../i18n/t";

/** 노트별 "바뀐 것" 한 줄씩 + [되돌리기] — 설정 정돈 기록의 펼침과 에디터 띠의 "보기"가 같이 쓴다(W2). */
export function NoteChangeList({ changes, onUndo, busy }: { changes: NoteChange[]; onUndo: (c: NoteChange) => void; busy?: boolean }) {
  if (changes.length === 0) {
    return (
      <p data-testid="note-changes-empty" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)" }}>
        {t("brain.change_empty")}
      </p>
    );
  }
  return (
    <ul data-testid="note-changes" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
      {changes.map((c) => (
        <li key={`${c.run_id}:${c.note_id}`} data-testid="note-change" data-note-id={c.note_id} style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", minHeight: 24 }}>
          <span style={{ fontSize: "var(--text-sm)", minWidth: 0, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            <span style={{ fontWeight: 600 }}>{c.title || t("note.untitled_note")}</span>
            <span style={{ color: "var(--muted)" }}> {changeParts(c).join(" · ")}</span>
          </span>
          <button type="button" className="btn btn--sm" data-testid="note-change-undo" disabled={busy} onClick={() => onUndo(c)}>
            {t("brain.change_undo")}
          </button>
        </li>
      ))}
    </ul>
  );
}
