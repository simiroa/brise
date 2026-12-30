import type { Editor, NodeViewRenderer } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { LIVE_VIEW_LANG } from "../../lib/liveViewLang";
import { COPIED_MS, copyText } from "../../lib/clipboard";
import { t } from "../../i18n/t";
import "../common/feedbackMotion.css";
import "./liveView.css";

/** 살아 있는 보기(```brise-view)를 카드로 그리는 편집기가 넘기는 것 — 펜스가 든 노트(그 노트의 노트북에서 읽는다). */
export type LiveNoteId = () => string | undefined;

/** 한 편집기가 카드로 그리는 상한 — 넘친 것은 코드 블록 그대로(한 노트에 수십 개를 붙여도 멈추지 않게). */
export const MAX_LIVE_PER_EDITOR = 20;
const liveCount = new WeakMap<Editor, number>();

/**
 * 코드 블록 NodeView 한 벌 — 데스크톱(`codeBlockCopy.ts`, 구문 강조·복사 단추)과 폰(`mobileEditorExtensions.ts`, 카드만)이 같이 쓴다.
 * 노드 종류는 늘리지 않는다: `live` 를 받은 편집기에서 언어가 `brise-view` 일 때만 글(`contentDOM`) 옆에 카드를 **덧그린다**. 글은 늘 DOM 에
 * 있고 CSS 로만 숨기므로 직렬화·되돌리기·복사는 ProseMirror 가 예전 그대로 한다. 카드는 트랜잭션을 만들지 않는다.
 * `live` 가 없으면(챗·쓰기 미리보기·외부 글 프리뷰) 언제나 그냥 코드 블록이다.
 */
export function codeBlockNodeView(opts: { copy: boolean; live?: LiveNoteId | null }): NodeViewRenderer {
  return ({ node, editor, getPos }) => {
    let current = node;
    const dom = document.createElement("div");
    dom.className = "brise-code-block";
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    pre.append(code);
    dom.append(pre);
    const setLanguageClass = () => {
      code.className = current.attrs.language ? `language-${current.attrs.language}` : "";
    };
    setLanguageClass();
    const copy = opts.copy ? copyButton(() => current.textContent) : null;
    if (copy) dom.append(copy.button);
    const live = opts.live ? liveCard(dom, editor as Editor, getPos as () => number | undefined, () => current, opts.live) : null;

    return {
      dom,
      contentDOM: code,
      update(updated: ProseMirrorNode) {
        if (updated.type !== current.type) return false;
        current = updated;
        setLanguageClass();
        live?.sync();
        return true;
      },
      selectNode: () => dom.classList.add("ProseMirror-selectednode"),
      deselectNode: () => dom.classList.remove("ProseMirror-selectednode"),
      stopEvent: (event: Event) => event.target === copy?.button || !!live?.contains(event.target as Node),
      ignoreMutation: (mutation) => !code.contains(mutation.target),
      destroy() {
        copy?.destroy();
        live?.destroy();
      },
    };
  };
}

function copyButton(text: () => string) {
  let resetTimer: ReturnType<typeof setTimeout> | undefined;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "brise-code-block-copy";
  button.contentEditable = "false";
  const setLabel = (copied: boolean) => {
    const label = t(copied ? "editor.code_copied" : "editor.code_copy");
    // 글을 새 span 으로 갈아 끼워야 전환이 다시 돈다 — 처음 그릴 때는 조용하다.
    const text = document.createElement("span");
    text.textContent = label;
    if (button.hasChildNodes()) text.className = "swap-text";
    button.replaceChildren(text);
    button.title = label;
    button.setAttribute("aria-label", label);
    button.dataset.copied = String(copied);
  };
  setLabel(false);
  const preventEditorBlur = (event: MouseEvent) => event.preventDefault();
  const copy = async (event: MouseEvent) => {
    event.stopPropagation();
    if (!(await copyText(text(), "editor", "code_copy_failed"))) return;
    setLabel(true);
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => setLabel(false), COPIED_MS);
  };
  button.addEventListener("mousedown", preventEditorBlur);
  button.addEventListener("click", copy);
  return {
    button,
    destroy() {
      if (resetTimer) clearTimeout(resetTimer);
      button.removeEventListener("mousedown", preventEditorBlur);
      button.removeEventListener("click", copy);
    },
  };
}

/** 카드 한 장의 자리와 펼침 — 그리기는 지연 로드(`liveViewMount`). 커서가 글 안에 있거나 [조건 보기]를 누르면 글이 함께 보인다. */
function liveCard(dom: HTMLElement, editor: Editor, getPos: () => number | undefined, node: () => ProseMirrorNode, noteId: LiveNoteId) {
  let host: HTMLDivElement | null = null;
  let handle: { set: (p: { source: string; open: boolean }) => void; unmount: () => void } | null = null;
  let counted = false;
  let dead = false;
  /** 읽기 전용에서 [조건 보기]로 펼침. */
  let pinned = false;
  /** 이 글은 형식이 아니라고 들었다 — 코드 블록으로 보인다. 글이 바뀌고 커서가 나가면 다시 물어본다. */
  let invalid: string | null = null;

  const inside = () => {
    const pos = getPos();
    if (pos == null) return false;
    const { from, to } = editor.state.selection;
    return from > pos && to < pos + node().nodeSize;
  };
  const isOpen = () => pinned || (editor.isEditable && editor.isFocused && inside());

  const release = () => {
    if (counted) liveCount.set(editor, (liveCount.get(editor) ?? 1) - 1);
    counted = false;
    const h = handle;
    handle = null;
    // React 트리는 지금 그리는 중일 수 있다(에디터도 React 안에서 파괴된다) — 다음 틱에 걷는다.
    if (h) setTimeout(() => h.unmount(), 0);
    host?.remove();
    host = null;
    delete dom.dataset.live;
    delete dom.dataset.open;
  };

  const toggle = () => {
    if (dead || editor.isDestroyed) return;
    if (!editor.isEditable) {
      pinned = !pinned;
      sync();
      return;
    }
    const pos = getPos();
    if (pos == null) return;
    if (isOpen()) {
      editor.commands.blur();
      return;
    }
    dom.dataset.open = "true"; // 숨은 글에는 캐럿을 놓을 수 없다 — 먼저 편다.
    editor.chain().setTextSelection(pos + 1 + node().content.size).focus(undefined, { scrollIntoView: false }).run();
  };

  function mount() {
    const n = liveCount.get(editor) ?? 0;
    if (n >= MAX_LIVE_PER_EDITOR) return;
    liveCount.set(editor, n + 1);
    counted = true;
    const mine = document.createElement("div");
    mine.className = "live-view";
    mine.contentEditable = "false";
    host = mine;
    dom.prepend(mine);
    import("./liveViewMount").then(
      (m) => {
        if (dead || host !== mine) return;
        handle = m.mountLiveView(mine, {
          source: node().textContent,
          open: isOpen(),
          noteId: noteId(),
          onToggle: toggle,
          onValid: (src, ok) => {
            if (dead || src !== node().textContent) return;
            if (ok) return;
            invalid = src;
            sync();
          },
        });
      },
      () => {
        // silent-ok: 조각을 못 받으면(오프라인 폰) 조건 글이 그대로 보인다.
        if (host === mine) release();
      },
    );
  }

  function sync() {
    if (dead || editor.isDestroyed) return;
    const source = node().textContent;
    const open = isOpen();
    if (node().attrs.language !== LIVE_VIEW_LANG || (invalid !== null && (open || invalid === source))) {
      release();
      return;
    }
    invalid = null;
    if (!host) mount();
    if (!host) return; // 상한
    dom.dataset.live = "true";
    dom.dataset.open = String(open);
    handle?.set({ source, open });
  }

  editor.on("selectionUpdate", sync);
  editor.on("focus", sync);
  editor.on("blur", sync);
  // 만드는 중에는 선택을 볼 수 없다(뷰가 아직 안 붙었다) — 다음 마이크로태스크에.
  queueMicrotask(sync);
  return {
    sync,
    contains: (n: Node | null) => !!host && !!n && host.contains(n),
    destroy() {
      dead = true;
      editor.off("selectionUpdate", sync);
      editor.off("focus", sync);
      editor.off("blur", sync);
      release();
    },
  };
}

/**
 * 카드 바로 뒤(앞)의 글 첫머리(끝)에서 Backspace(Delete) — 숨은 조건 글에 문단을 이어 붙이지 않고 카드를 **고른다**. 한 번 더 누르면 지워진다.
 * 지금 화면에 카드일 때만(펼쳐 고치는 중이거나 코드 블록이면 예전 동작).
 */
export function selectAdjacentLive(editor: Editor, dir: -1 | 1): boolean {
  const { state, view } = editor;
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return false;
  const { $from } = selection;
  if ($from.depth === 0 || (dir < 0 ? $from.parentOffset > 0 : $from.parentOffset < $from.parent.content.size)) return false;
  const at = dir < 0 ? $from.before() : $from.after();
  const $at = state.doc.resolve(at);
  const next = dir < 0 ? $at.nodeBefore : $at.nodeAfter;
  if (next?.type.name !== "codeBlock" || next.attrs.language !== LIVE_VIEW_LANG) return false;
  const pos = dir < 0 ? at - next.nodeSize : at;
  const el = view.nodeDOM(pos);
  if (!(el instanceof HTMLElement) || el.dataset.live !== "true") return false;
  view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, pos)));
  return true;
}
