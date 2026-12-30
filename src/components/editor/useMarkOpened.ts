/**
 * 열람 기록(E1) — 노트가 3초 이상 열려 있으면 `note_mark_opened` 를 한 번 부른다(액션의 `opened` 조건이 읽는다).
 * 노트 id 가 바뀌거나 닫히면 타이머를 지운다 — 잠깐 스쳐 간 노트는 기록하지 않는다.
 */
import { useEffect } from "react";
import { callSilent } from "../../lib/invoke";

export const MARK_OPENED_AFTER_MS = 3000;

export function useMarkOpened(noteId: string | undefined): void {
  useEffect(() => {
    if (!noteId) return;
    const timer = setTimeout(() => {
      callSilent("note_mark_opened", { id: noteId }).catch(() => undefined); // silent-ok: callSilent 가 진단 로그를 남겼다 — 열람 기록이 빠질 뿐이다
    }, MARK_OPENED_AFTER_MS);
    return () => clearTimeout(timer);
  }, [noteId]);
}
