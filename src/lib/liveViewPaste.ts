import type { Editor } from "@tiptap/core";
import { getActiveEditor, getActiveSection } from "./aiSectionBridge";
import { call, emitNotice } from "./invoke";
import { liveViewFence } from "./liveView";
import { LIVE_VIEW_LANG } from "./liveViewLang";
import { reportFallback } from "./diag";
import { isNoteContentLocked, useNotesStore } from "../stores/notes";
import { t } from "../i18n/t";

/**
 * 챗 보기 카드 → [노트에 붙이기](chat-answer-ui W10). 사용자가 누를 때만.
 * - 열린 노트의 지금 텍스트 섹션 커서 자리(커서가 든 맨 바깥 블록 뒤 — 목록·표·코드 안을 쪼개지 않는다). 사람이 쓰는 글에 사람이 넣는 것이라
 *   섹션의 `ai_origin` 을 바꾸지 않는다(W3: 바꾸면 자동화가 고칠 수 있는 섹션이 된다). 편집기 트랜잭션이라 Ctrl+Z·자동 저장이 그대로 된다.
 * - 열린 노트가 없거나 지금 섹션이 글이 아니면(시트·관계도) 만들기 카드의 넣기와 같은 길(`applyChatSectionDetailed` — 새 섹션, 없으면 받은편지함).
 * 되돌리기는 **넣은 것만**: 그 블록이 글자까지 그대로 남아 있을 때 그 블록, 새 섹션이면 그 섹션, 새 메모면 그 메모.
 */
export type PastedView = { kind: "cursor"; editor: Editor; noteId: string; sectionId: string; source: string } | { kind: "section"; noteId: string; sectionId: string; newNote: boolean };

/** 커서가 든 맨 바깥 블록의 뒤. 커서를 한 번도 두지 않은(막 연) 노트는 커서가 글 첫머리에 있다 — 맨 위가 아니라 맨 끝에. */
function insertPos(editor: Editor): number {
  const { doc, selection } = editor.state;
  const { $to } = selection;
  if (!editor.isEmpty && selection.empty && selection.from <= 1) return doc.content.size;
  return $to.depth ? $to.after(1) : $to.pos;
}

export async function pasteLiveView(source: string): Promise<PastedView | null> {
  const note = useNotesStore.getState().activeNote?.note.id;
  const editor = getActiveEditor();
  const section = getActiveSection();
  if (note && isNoteContentLocked(note)) {
    emitNotice(t("editor.content_locked_tooltip"));
    return null;
  }
  if (note && editor?.isEditable && section) {
    const node = { type: "codeBlock", attrs: { language: LIVE_VIEW_LANG }, content: [{ type: "text", text: source }] };
    if (!editor.chain().insertContentAt(insertPos(editor), node, { updateSelection: false }).run()) {
      reportFallback("live_view", "paste_failed");
      return null;
    }
    return { kind: "cursor", editor, noteId: note, sectionId: section.id, source };
  }
  const { applyChatSectionDetailed } = await import("../plugins/pet/bridge/petChatSection");
  const title = /^title: (.+)$/m.exec(source)?.[1];
  const done = await applyChatSectionDetailed({ title: title ?? t("liveView.section_title"), body: liveViewFence(source) });
  return done && { kind: "section", noteId: done.noteId, sectionId: done.sectionId, newNote: !!done.newNote };
}

export async function undoPastedView(p: PastedView): Promise<boolean> {
  if (p.kind === "section") {
    try {
      if (p.newNote) await (await import("./noteActions")).deleteNote(p.noteId);
      else await call("section_delete", { id: p.sectionId });
    } catch {
      return false; // call() 이 알렸다 — 그대로 남아 있다.
    }
    if (!p.newNote && useNotesStore.getState().activeNote?.note.id === p.noteId) await useNotesStore.getState().selectNote(p.noteId);
    return true;
  }
  const { editor } = p;
  // 다른 섹션·노트로 옮겨 갔으면 이 편집기의 글은 다른 글이다(함정 2·섹션 전환) — 손대지 않는다.
  if (editor.isDestroyed || getActiveEditor() !== editor || getActiveSection()?.id !== p.sectionId) {
    emitNotice(t("liveView.undo_moved"));
    return false;
  }
  let at: { from: number; to: number } | null = null;
  editor.state.doc.descendants((n, pos) => {
    if (n.type.name === "codeBlock" && n.attrs.language === LIVE_VIEW_LANG && n.textContent === p.source) at = { from: pos, to: pos + n.nodeSize };
    return !at;
  });
  if (!at) {
    emitNotice(t("liveView.undo_changed"));
    return false;
  }
  return editor.chain().deleteRange(at).run();
}
