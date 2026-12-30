import type { Editor } from "@tiptap/core";
import { IMAGE_WIDTH_DEFAULT, formatImageWidth } from "./imageResize";

/** attachment_add_file 응답 전체가 아니라 이미지 노드가 실제로 쓰는 두 필드만. */
export interface ImageAttachmentLike {
  name: string;
  rel_path?: string | null;
}

const imageContent = (attachment: ImageAttachmentLike) => ({
  type: "image",
  attrs: {
    alt: attachment.name,
    relPath: attachment.rel_path ?? null,
    width: formatImageWidth(IMAGE_WIDTH_DEFAULT),
  },
});

/** 블록 경계에 떨어진 경우 바로 옆 문단 안으로 맞춰 기존 이미지 옆에 나란히 붙인다(Q2 W3). */
export function resolveInlineImagePos(editor: Editor, pos: number): number {
  const doc = editor.state.doc;
  const clamped = Math.max(0, Math.min(pos, doc.content.size));
  if (!editor.schema?.nodes?.image?.isInline || typeof doc.resolve !== "function") {
    return clamped;
  }
  const $pos = doc.resolve(clamped);
  if ($pos.parent.inlineContent) return clamped;
  if ($pos.nodeBefore?.type.name === "paragraph") return clamped - 1;
  if ($pos.nodeAfter?.type.name === "paragraph") return clamped + 1;
  return clamped;
}

function needsParagraphWrap(editor: Editor, pos: number): boolean {
  const doc = editor.state.doc;
  if (!editor.schema?.nodes?.image?.isInline || typeof doc.resolve !== "function") return false;
  return !doc.resolve(pos).parent.inlineContent;
}

/**
 * OS 파일 드롭(useEditorFileDrop)과 첨부바 이미지 드래그(attachments/attachmentImageDrag)가
 * 공유하는 이미지 노드 삽입 모양 — 문서 크기를 넘는 pos는 클램프하고, 파괴된 인스턴스에는
 * 아무것도 하지 않는다(CLAUDE.md 함정 2).
 */
export function insertImageAtPos(editor: Editor, attachment: ImageAttachmentLike, pos: number): void {
  if (editor.isDestroyed) return;
  const targetPos = resolveInlineImagePos(editor, pos);
  const node = imageContent(attachment);
  const content = needsParagraphWrap(editor, targetPos) ? { type: "paragraph", content: [node] } : node;
  editor
    .chain()
    .focus()
    .insertContentAt(targetPos, content)
    .run();
}

/** 여러 이미지를 한 문단·한 트랜잭션으로 삽입한다(드롭·붙여넣기 공용, Q2 W3). */
export function insertImagesAtPos(
  editor: Editor,
  attachments: ImageAttachmentLike[],
  pos: number,
): void {
  if (editor.isDestroyed || attachments.length === 0) return;
  const targetPos = resolveInlineImagePos(editor, pos);
  const nodes = attachments.map(imageContent);
  const content = needsParagraphWrap(editor, targetPos) ? { type: "paragraph", content: nodes } : nodes;
  editor.chain().focus().insertContentAt(targetPos, content).run();
}

/** Clipboard image batches replace the range captured at paste time in one ordered transaction. */
export function insertImagesAtRange(
  editor: Editor,
  attachments: ImageAttachmentLike[],
  range: { from: number; to: number },
): void {
  if (editor.isDestroyed || attachments.length === 0) return;
  const docSize = editor.state.doc.content.size;
  const from = Math.max(0, Math.min(range.from, docSize));
  const to = Math.max(from, Math.min(range.to, docSize));
  const nodes = attachments.map(imageContent);
  if (from === to) {
    const target = resolveInlineImagePos(editor, from);
    const content = needsParagraphWrap(editor, target) ? { type: "paragraph", content: nodes } : nodes;
    editor.chain().focus().insertContentAt({ from: target, to: target }, content).run();
    return;
  }
  editor.chain().focus().insertContentAt({ from, to }, nodes).run();
}
