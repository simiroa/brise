import { useEffect, useState } from "react";
import { call, callSilent } from "../../lib/invoke";
import type { NoteKnowledge } from "../../lib/commands.gen";

/**
 * 노트의 지식 봉투(PLAN-2026-11-02-knowledge-envelope K1) — `note_knowledge_get` 한 번.
 * 신뢰·수명은 칩으로 띄우지 않는다(R7): 더보기 메뉴의 [확인]·수명 바꾸기와, 대체된 노트 머리의 새 판 링크 줄만 이걸 읽는다.
 */
export function useNoteKnowledge(noteId: string | null) {
  const [k, setK] = useState<NoteKnowledge | null>(null);

  useEffect(() => {
    setK(null);
    if (!noteId) return;
    let alive = true;
    void callSilent<NoteKnowledge>("note_knowledge_get", { note_id: noteId })
      .then((r) => alive && setK(r))
      .catch(() => {
        // silent-ok: callSilent 가 진단을 남겼다 — 메뉴 항목·링크 줄만 숨는다.
      });
    return () => {
      alive = false;
    };
  }, [noteId]);

  /** 사람 검토됨 찍기/지우기. 실패는 call() 이 토스트, 화면은 그대로(낙관적 갱신 없음). */
  const setVerified = async (verified: boolean) => {
    if (!noteId) return;
    try {
      setK(await call<NoteKnowledge>("note_verify", { note_id: noteId, verified }));
    } catch {
      // call() 이 토스트를 띄웠다.
    }
  };

  /** 수명 바꾸기 — "past" 일 때만 대체한 노트를 함께 줄 수 있다. */
  const setLifecycle = async (lifecycle: "draft" | "current" | "past", supersededBy?: string): Promise<boolean> => {
    if (!noteId) return false;
    try {
      setK(await call<NoteKnowledge>("note_lifecycle_set", { note_id: noteId, lifecycle, superseded_by: supersededBy }));
      return true;
    } catch {
      return false; // call() 이 토스트를 띄웠다 — 호출자는 성공했을 때만 다음 단계(대체 노트 고르기)로 간다.
    }
  };

  return { knowledge: k, setVerified, setLifecycle };
}
