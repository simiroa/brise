import { useEffect, useState } from "react";
import { call, callSilent } from "../../lib/invoke";
import type { BrainNoteRoleOutput, BrainSummaryResumeOutput } from "../../lib/commands.gen";

const NONE: BrainNoteRoleOutput = { index: false, stalled: false };

/**
 * 세컨드 브레인 위키에서 이 노트의 자리(장기 유지 L2 ⓒⓓ, PLAN-2026-11-02-brain-longevity) — `brain_note_role` 한 번.
 * - `isIndex`: 목차 노트 — 코드가 다시 쓰므로 에디터 머리에 띠, 내용 잠금 토글 비활성.
 * - `stalled`: 사람이 고쳐 요약 갱신이 멈춘 주제 — 더보기에 [AI에게 다시 맡기기].
 * 두 커맨드 모두 http:true — 폰 노트 화면(MobileNote)도 이 훅으로 같은 띠를 보인다.
 */
export function useWikiNoteRole(noteId: string | null) {
  const [role, setRole] = useState<BrainNoteRoleOutput>(NONE);

  useEffect(() => {
    setRole(NONE);
    if (!noteId) return;
    let alive = true;
    void callSilent<BrainNoteRoleOutput>("brain_note_role", { note_id: noteId })
      .then((r) => alive && setRole({ index: !!r?.index, stalled: !!r?.stalled }))
      .catch(() => {
        // silent-ok: callSilent 가 진단을 남겼다 — 띠·메뉴 항목만 숨는다(잠금 토글은 평소대로).
      });
    return () => {
      alive = false;
    };
  }, [noteId]);

  /** [AI에게 다시 맡기기] — 성공하면 항목을 숨긴다. 실패는 call() 이 토스트, 화면은 그대로(낙관적 갱신 없음). */
  const resume = async () => {
    if (!noteId) return;
    try {
      await call<BrainSummaryResumeOutput>("brain_summary_resume", { note_id: noteId });
      setRole((r) => ({ ...r, stalled: false }));
    } catch {
      // call() 이 토스트를 띄웠다 — 항목이 남아 다시 누를 수 있다.
    }
  };

  return { isIndex: role.index, stalled: role.stalled, resume };
}
