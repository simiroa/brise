// 섹션 본문을 통째로 쓴다 — AI 결과 적용과 같은 길(section_update → reloadActive). updateSectionBody 는 타이핑용이라 스토어 사본·보기가 이 쓰기를 모른다.
// 실패는 던진다(call() 이 이미 토스트) — 호출자가 되돌릴 것이 있으면 여기서 잡는다.
import { call } from "./invoke";
import { useNotesStore } from "../stores/notes";
import { keepNextRepaintUndoable } from "./repaintUndo";

export async function replaceSectionBody(sectionId: string, body: string): Promise<void> {
  await call("section_update", { id: sectionId, body_md: body });
  keepNextRepaintUndoable(sectionId);
  await useNotesStore.getState().reloadActive({ rewritten: [sectionId] });
}
