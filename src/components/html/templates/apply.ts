// 템플릿을 빈 섹션에 넣는다 — 시작 화면과 어시스트 시작 목록이 같은 길. AI 를 부르지 않는다.
// 쓰던 글이 있으면 덮지 않는다(저장소 사본은 타이핑 중 본문을 따라가지 않으므로 DB 에서 읽는다 — CLAUDE.md 함정 4).
// 되돌리기: 방금 넣은 그대로일 때만 비운다(그 사이 고쳤으면 되돌리지 않는다 — 토스트가 "되돌렸어요"로 바뀌지 않게 false).
import { call, flushAll } from "../../../lib/invoke";
import { replaceSectionBody } from "../../../lib/sectionWrite";
import { showUndoToast } from "../../../lib/undo";
import { useNotesStore } from "../../../stores/notes";
import type { NoteDetail } from "../../../lib/commands.gen";
import { t } from "../../../i18n/t";
import { buildTemplateHtml, type HtmlTemplate } from "./index";

async function bodyOf(noteId: string, sectionId: string): Promise<string | null> {
  const detail = await call<NoteDetail>("note_get", { id: noteId });
  return detail.sections.find((s) => s.id === sectionId)?.body_md ?? null;
}

/** 들어갔으면 true. 글이 이미 있거나 섹션을 못 찾으면 false(아무것도 바꾸지 않는다). */
export async function applyHtmlTemplate(sectionId: string, tpl: HtmlTemplate): Promise<boolean> {
  const noteId = useNotesStore.getState().activeNote?.note.id;
  if (!noteId) return false;
  try {
    await flushAll();
    const current = await bodyOf(noteId, sectionId);
    if (current === null || current.trim() !== "") return false;
    const html = buildTemplateHtml(tpl);
    await replaceSectionBody(sectionId, html);
    showUndoToast(t("htmlTools.start_applied"), async () => {
      await flushAll();
      if ((await bodyOf(noteId, sectionId)) !== html) return false;
      await replaceSectionBody(sectionId, "");
      return true;
    });
    return true;
  } catch {
    // silent-ok: call() 이 실패 토스트를 이미 띄웠고 DB 는 그대로라 되돌릴 것이 없다.
    return false;
  }
}
