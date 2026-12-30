import { useCallback, useEffect, useState } from "react";
import { call, callSilent, emitNotice } from "../../lib/invoke";
import type { AutomationRunChangesOutput, NoteChange, UndoReport } from "../../lib/commands.gen";
import { NoteChangeList } from "../brain/NoteChangeList";
import { IconSparkles } from "../icons";
import { t } from "../../i18n/t";

const RECENT_DAYS = 7;

/**
 * 에디터 머리 띠 "AI가 바꿈 · 보기" — 최근 7일 안에 자동화(세컨드 브레인)가 이 노트를 바꿨을 때만(W2, 감사 F5).
 * 보기는 띠 아래에 노트별 변경 요약과 [되돌리기]를 펼친다(설정 정돈 기록의 펼침과 같은 목록).
 * 조회는 저널 한 번(`automation_run_changes`, note_id+since) — 실패하면 띠만 숨는다.
 */
export function AiChangedBand({ noteId }: { noteId: string }) {
  const [changes, setChanges] = useState<NoteChange[]>([]);
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    const since = new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString();
    try {
      const r = await callSilent<AutomationRunChangesOutput>("automation_run_changes", { note_id: noteId, since });
      return r?.changes ?? [];
    } catch {
      // silent-ok: callSilent 가 진단을 남겼다 — 띠만 숨는다.
      return [];
    }
  }, [noteId]);

  useEffect(() => {
    let alive = true;
    setChanges([]);
    setOpen(false);
    void load().then((c) => alive && setChanges(c));
    return () => {
      alive = false;
    };
  }, [load]);

  const undo = async (c: NoteChange) => {
    try {
      const rep = await call<UndoReport>("brain_run_undo", { run_id: c.run_id, note_ids: [c.note_id] });
      emitNotice(t("brain.run_undo_done", { n: rep.undone }));
      if (rep.skipped.length > 0) emitNotice(t("brain.run_undo_skipped", { n: rep.skipped.length })); // 충돌·복원 불가·되돌릴 수 없음 전부(레드팀 U1)
    } catch {
      // call() 이 토스트를 띄웠다 — 목록은 그대로 두어 다시 누를 수 있다.
      return;
    }
    const next = await load();
    setChanges(next);
    if (next.length === 0) setOpen(false);
  };

  if (changes.length === 0) return null;
  return (
    <div data-testid="ai-changed-band" style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)", marginBottom: "var(--space-2xs)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2xs)", fontSize: "var(--text-xs)", color: "var(--muted)" }}>
        <IconSparkles size={11} strokeWidth={1.8} /> {t("brain.band_ai_changed")}
        <button
          type="button"
          data-testid="ai-changed-view"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          style={{ padding: 0, border: "none", background: "none", cursor: "pointer", color: "var(--accent)", font: "inherit" }}
        >
          · {t("brain.band_view")}
        </button>
      </div>
      {open && <NoteChangeList changes={changes} onUndo={(c) => void undo(c)} />}
    </div>
  );
}
