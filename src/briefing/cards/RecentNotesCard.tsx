import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { t } from "../../i18n/t";
import { call } from "../../lib/invoke";
import { IconCheckMark, IconPlus } from "../../components/icons";
import { useBriefReadOnly } from "../openNote";
import { requestNewNoteInMain } from "../../lib/openNoteInMain";
import type { PetNoteCreateOutput, RecentWorkNote } from "../../lib/commands.gen";
import type { LoadStatus } from "../hooks/useBriefingData";
import { CardShell, CardStatus } from "./CardShell";
import { NoteRow } from "./NoteRow";

/**
 * 최근 작업 노트 — 최근 7일(활동 기록 보관 기간) 안에 만들거나 고친 노트 몇 개. 행 = 본 창에서 노트 열기.
 * 행은 NoteRow(상대 시각은 분 단위 공유 타이머로 다시 그린다).
 */
export function RecentNotesCard({ status, items, reload }: { status: LoadStatus; items: RecentWorkNote[]; reload: () => void }) {
  const readOnly = useBriefReadOnly();
  const [draft, setDraft] = useState("");
  const busy = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [saved, setSaved] = useState(false);
  const savedTimer = useRef<number>(0);
  useEffect(() => () => window.clearTimeout(savedTimer.current), []);

  // 빠른 노트 — 노트를 열지 않고 인박스에 만든다. pet_note_create 가 인박스 해석+본문 기록을 서버에서 한 번에 한다
  // (브리핑 창은 트리를 안 싣어 스토어 inboxId 가 비어 있다). 본문 = 입력 전체(메모 저장 규약), 제목 = 첫 줄.
  const submit = async () => {
    const text = draft.trim();
    if (!text || busy.current) return;
    busy.current = true;
    try {
      await call<PetNoteCreateOutput>("pet_note_create", { text, title: text.split("\n", 1)[0].trim() });
      setDraft("");
      setSaved(true); // 짧은 확인 — CSS 가 서서히 나타났다 사라지고, 이 타이머가 DOM 에서 거둔다
      window.clearTimeout(savedTimer.current);
      savedTimer.current = window.setTimeout(() => setSaved(false), 1600);
      reload();
    } catch {
      // call() 이 토스트를 띄웠다 — 입력은 그대로 둔다.
    } finally {
      busy.current = false;
      inputRef.current?.focus();
    }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void submit();
  };

  return (
    <CardShell testId="brf-recent-notes" className="brf-recent-notes" title={t("briefing.recent_notes_title")} scroll status={status}>
      {!readOnly && (
        <div className="brf-quick-wrap">
        <textarea
          ref={inputRef}
          className="field brf-quick-note"
          data-testid="brf-quick-note"
          rows={1}
          value={draft}
          placeholder={t("briefing.quick_note_placeholder")}
          aria-label={t("briefing.quick_note_placeholder")}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <span className="brf-quick-saved" aria-live="polite">
          {saved && (
            <>
              <IconCheckMark size={12} aria-hidden />
              {t("briefing.quick_note_saved")}
            </>
          )}
        </span>
        </div>
      )}
      {items.length > 0 ? (
        <ul className="brf-overdue-list">
          {items.map((n) => (
            <NoteRow key={n.note_id} noteId={n.note_id} title={n.title} sub={n.folder_name} at={n.last_at} testId="brf-recent-note-row" />
          ))}
        </ul>
      ) : status === "ready" ? (
        <div className="brf-state">
          {t("briefing.recent_notes_empty")}
          {!readOnly && (
            <button type="button" className="btn" data-testid="brf-recent-new" onClick={() => void requestNewNoteInMain()}>
              <IconPlus size={14} aria-hidden />
              {t("briefing.recent_notes_new")}
            </button>
          )}
        </div>
      ) : (
        <CardStatus status={status} onRetry={reload} />
      )}
    </CardShell>
  );
}
