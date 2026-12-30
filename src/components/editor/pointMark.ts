/**
 * 글 섹션의 포인트(PLAN-2026-12-07-points P1) — 라이브 에디터 마크.
 *
 * body_md wire format SSOT 는 mdSerialize.ts 의 `BrisePoint`: `<span data-point="<id>">찍은 글</span>`.
 * PointMark 는 그 얇은 .extend(옅은 바탕만 더한다 — DOM 전용, 디스크에 안 간다). 위치가 본문 안에 있어 undo·동기화·가져오기를 따라 움직인다.
 */
import { mergeAttributes, type Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import { BrisePoint } from "../../lib/mdSerialize";
import { createPoint } from "../../lib/bookmarks";
import { emitNotice } from "../../lib/invoke";
import { t } from "../../i18n/t";

export { BrisePoint };

const LABEL_MAX = 80;

export const PointMark = BrisePoint.extend({
  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        class: "brise-point",
        style: "background-color:color-mix(in srgb, var(--accent) 14%, transparent);border-radius:3px;",
      }),
      0,
    ];
  },
});

/** 문서 안에서 attrs.id === id 인 point 마크가 붙은 텍스트 노드 범위들(쪼개진 노드가 있어 배열). 빈 배열 = 끊어짐. */
export function findPointRanges(doc: PMNode, id: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return true;
    if (node.marks.some((m) => m.type.name === "point" && m.attrs.id === id)) out.push({ from: pos, to: pos + node.nodeSize });
    return true;
  });
  return out;
}

/** 지금 선택(비어 있지 않을 때)을 포인트로 찍을 구간과 라벨. 한 블록 안으로만 — 여러 블록이면 첫 블록 끝까지. 없으면 null. */
export function pointSelection(editor: Editor): { from: number; to: number; label: string } | null {
  const { from, $from, to, empty } = editor.state.selection;
  if (empty) return null;
  const end = Math.min(to, $from.end());
  const label = editor.state.doc.textBetween(from, end, " ").replace(/\s+/g, " ").trim().slice(0, LABEL_MAX);
  return label ? { from, to: end, label } : null;
}

/** 지금 선택(또는 커서)에 걸친 point 마크의 id — 이미 포인트인 글이면 도크 버튼이 만들기 대신 지우기로 토글한다. 없으면 null. */
export function pointIdInSelection(editor: Editor, range?: { from: number; to: number }): string | null {
  const { from, to } = range ?? editor.state.selection;
  let id: string | null = null;
  editor.state.doc.nodesBetween(from, to, (node) => {
    if (id || !node.isText) return;
    const m = node.marks.find((x) => x.type.name === "point");
    if (m) id = String(m.attrs.id);
  });
  return id;
}

/** 구간에 포인트 마크를 입힌다. 파괴된 에디터면 false. */
export function applyPointMark(editor: Editor, range: { from: number; to: number }, id: string): boolean {
  if (editor.isDestroyed) return false;
  // 이력 밖 — Ctrl+Z 가 마크만 걷으면 첨부 행이 남아 "끊어짐"이 된다. 지우기는 포인트 삭제(removeBookmark)로.
  return editor.chain().focus().setTextSelection(range).setMark("point", { id }).setMeta("addToHistory", false).run();
}

/** 선택한 글을 포인트로 — 글 진입점(선택 메뉴·도크) 공용 관문. 못 만들면 이유를 여기서 알리고 false(호출자는 더 알리지 않는다). call() 실패는 던진다(호출자가 잡는다). */
export async function createTextPoint(editor: Editor, noteId: string, sectionId: string): Promise<boolean> {
  const sel = pointSelection(editor);
  if (!sel) {
    emitNotice(t("points.needs_selection"));
    return false;
  }
  if (pointIdInSelection(editor, sel)) {
    emitNotice(t("points.already")); // 덮어 찍으면 먼저 것의 첨부 행이 끊어진다
    return false;
  }
  return createPoint(noteId, sectionId, sel.label, (id) => (applyPointMark(editor, sel, id) ? id : false));
}

/** index 번째 형광펜(연속한 highlight 마크 글 덩어리)의 범위 — 포인트 목록이 본문에서 모은 순서(lib/mdHighlights collectHighlights)와 같은 문서 순서. 없으면 null. */
export function findHighlightRange(doc: PMNode, index: number): { from: number; to: number } | null {
  const runs: { from: number; to: number }[] = [];
  let last = -1;
  doc.descendants((node, pos) => {
    if (!node.isText) return true;
    if (!node.marks.some((m) => m.type.name === "highlight")) return true;
    if (pos === last && runs.length) runs[runs.length - 1].to = pos + node.nodeSize;
    else runs.push({ from: pos, to: pos + node.nodeSize });
    last = pos + node.nodeSize;
    return true;
  });
  return runs[index] ?? null;
}

/** "pt-<id>" 앵커로 가서 선택한다 — 본문이 아직 안 올라왔을 수 있어 호출자가 몇 번 다시 부른다. 찾았으면 true. */
export function gotoMdAnchor(editor: Editor, anchor: string): boolean {
  if (editor.isDestroyed) return false;
  const doc = editor.state.doc;
  let from: number, to: number;
  if (anchor.startsWith("hl-")) {
    const h = findHighlightRange(doc, Number(anchor.slice(3)));
    if (!h) return false;
    ({ from, to } = h);
  } else if (anchor.startsWith("pt-")) {
    const r = findPointRanges(doc, anchor.slice(3));
    if (!r.length) return false;
    from = r[0].from;
    to = r[r.length - 1].to;
  } else return false;
  const sel = TextSelection.create(doc, from, to);
  editor.view.dispatch(editor.state.tr.setSelection(sel).scrollIntoView());
  return true;
}
