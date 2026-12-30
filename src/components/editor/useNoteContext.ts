import { useCallback, useEffect, useState } from "react";
import { callSilent } from "../../lib/invoke";
import type { NoteContext } from "../../lib/commands.gen";

/**
 * 노트 맥락 패널(PLAN-2026-12-06-note-context 웨이브 2)의 읽기 전용 조립 — `note_context_get` 한 번.
 * 확인·수명 변경·되돌리기 뒤에는 `reload` 로 다시 읽는다(낙관적 갱신 없음 — 서버가 계산한 지표를 그대로 보인다).
 */
export function useNoteContext(noteId: string | null) {
  const [ctx, setCtx] = useState<NoteContext | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!noteId) {
      setCtx(null);
      return;
    }
    let alive = true;
    void callSilent<NoteContext>("note_context_get", { note_id: noteId })
      .then((r) => alive && setCtx(r))
      .catch(() => {
        // silent-ok: callSilent 가 진단을 남겼다 — 패널은 불러오는 중 상태로 남는다.
      });
    return () => {
      alive = false;
    };
  }, [noteId, tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { ctx, reload };
}
