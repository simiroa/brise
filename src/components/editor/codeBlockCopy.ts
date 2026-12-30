import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { createLowlight, common } from "lowlight";
import { LIVE_VIEW_LANG } from "../../lib/liveViewLang";
import { codeBlockNodeView, selectAdjacentLive, type LiveNoteId } from "./codeBlockView";

const base = createLowlight(common);
/** 살아 있는 보기의 조건 글은 칠하지 않는다 — 모르는 언어는 lowlight 가 짐작한 언어로 칠한다. */
const lowlight = {
  ...base,
  registered: (name: string) => name === LIVE_VIEW_LANG || base.registered(name),
  highlight: (lang: string, text: string) => (lang === LIVE_VIEW_LANG ? base.highlight("plaintext", text) : base.highlight(lang, text)),
};

/**
 * Native DOM node view: keeps code editable while adding one accessible copy control.
 * `live`(노트 id 를 돌려주는 함수)를 configure 한 편집기에서만 ```brise-view 가 카드로 그려진다 — 노트 본문(EditorPanel)과 섹션 미리보기뿐.
 */
export const CodeBlockWithCopy = CodeBlockLowlight.extend<{ live: LiveNoteId | null }>({
  addOptions() {
    return { ...this.parent?.(), live: null } as { live: LiveNoteId | null };
  },
  addNodeView() {
    return codeBlockNodeView({ copy: true, live: this.options.live });
  },
  addKeyboardShortcuts() {
    const parent = this.parent?.() ?? {};
    if (!this.options.live) return parent;
    return {
      ...parent,
      Backspace: (p) => selectAdjacentLive(this.editor, -1) || (parent.Backspace?.(p) ?? false),
      Delete: () => selectAdjacentLive(this.editor, 1),
    };
  },
}).configure({ lowlight } as never);
