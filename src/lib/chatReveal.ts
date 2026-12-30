import { useNotesStore } from "../stores/notes";
import { AI_GLOW_KEYS, useAiStore } from "../stores/ai";
import { reportFallback } from "./diag";

/** 바뀐 곳 하나 — 섹션이 없으면 노트만 연다. */
export type ChatTarget = { note_id: string; section_id?: string | null }; // = commands.gen ChatTarget (+ null 허용)

/** 강조 지속 — 섹션 탭 빛(AI_GLOW_KEYS.section)이 이만큼 켜졌다가 꺼진다. */
export const REVEAL_MS = 2400;

/**
 * 챗이 쓴 뒤 "바뀐 곳" 보이기(chat-answer-ui W3·W4) — 첫 대상 노트를 열고(이미 열려 있으면 그대로), 그 노트에서 바뀐 섹션 탭을
 * 잠깐 빛낸다. 섹션 탭 바가 이미 그 빛을 그린다 — 편집기 패널은 건드리지 않는다(함정 1). 실패는 쓰기를 무르지 않는다(이미 저장됐다).
 */
export async function revealChatTargets(targets: ChatTarget[]): Promise<void> {
  const first = targets[0];
  if (!first?.note_id) return;
  try {
    const notes = useNotesStore.getState();
    if (notes.activeNote?.note.id !== first.note_id) await notes.selectNote(first.note_id);
  } catch (e) {
    reportFallback("chat", "reveal_open_failed", String((e as { message?: string })?.message ?? e).slice(0, 80));
    return;
  }
  const ai = useAiStore.getState();
  const keys = [...new Set(targets.filter((t) => t.note_id === first.note_id && t.section_id).map((t) => AI_GLOW_KEYS.section(t.section_id as string)))];
  for (const k of keys) ai.addGlow(k);
  setTimeout(() => {
    for (const k of keys) useAiStore.getState().removeGlow(k);
  }, REVEAL_MS);
}
