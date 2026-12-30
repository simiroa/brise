import { call, flushAll } from "./invoke";
import type { TodoToggleResult } from "./commands.gen";
import { useNotesStore } from "../stores/notes";

/**
 * 편집기 밖(칸반·하루 상세·챗 보기·살아 있는 보기)의 할 일 체크 — 전부 여기를 지난다. 순서가 곧 규칙이다:
 * ① 저장 대기분을 먼저 비운다 — 뒤늦은 자동 저장이 방금 체크를 옛 글로 덮지 않게.
 * ② 열린 노트면 `reloadActive` — `selectNote` 는 편집기의 옛 본문 캐시를 남긴 채 토큰만 새로 심어, 다음 타이핑이 체크를 되돌려 썼다.
 * 실패하면 던진다(call 이 토스트를 띄운 뒤) — 낙관적 갱신을 했으면 호출자가 되돌린다.
 */
export async function toggleTodo(noteId: string, sectionId: string, lineIndex: number, expectedChecked: boolean): Promise<TodoToggleResult> {
  await flushAll();
  const r = await call<TodoToggleResult>("todo_toggle", { note_id: noteId, section_id: sectionId, line_index: lineIndex, expected_checked: expectedChecked });
  // 이 창이 낸 쓰기의 이벤트는 이 창이 받지 않는다 — 직접 다시 읽는다(reloadActive 는 실패를 스스로 삼킨다).
  const s = useNotesStore.getState();
  if (s.activeNote?.note.id === noteId) void s.reloadActive();
  return r;
}
