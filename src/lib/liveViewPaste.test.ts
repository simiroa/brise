import { beforeEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";

const callMock = vi.fn().mockResolvedValue({});
const notice = vi.fn();
vi.mock("./invoke", () => ({ call: (...a: unknown[]) => callMock(...a), callSilent: (...a: unknown[]) => callMock(...a), emitNotice: (...a: unknown[]) => notice(...a), flushAll: vi.fn().mockResolvedValue(undefined), registerFlush: vi.fn(), logError: vi.fn() }));
const applied = vi.fn();
vi.mock("../plugins/pet/bridge/petChatSection", () => ({ applyChatSectionDetailed: (...a: unknown[]) => applied(...a) }));

import { PREVIEW_EXTENSIONS } from "./editorExtensions";
import { MARKDOWN_SET_CONTENT_OPTIONS, mdSerializeEditor } from "./mdSerialize";
import { registerActiveEditor, registerActiveSectionGetter } from "./aiSectionBridge";
import { pasteLiveView, undoPastedView } from "./liveViewPaste";
import { useNotesStore } from "../stores/notes";

const SRC = "view: notes\ntags: 여행";
const FENCE = "```brise-view\n" + SRC + "\n```";
let ed: Editor;
function open(md: string, sectionId = "s1", editor = true) {
  ed = new Editor({ element: document.createElement("div"), extensions: PREVIEW_EXTENSIONS });
  ed.commands.setContent(md, MARKDOWN_SET_CONTENT_OPTIONS);
  useNotesStore.setState({ activeNote: { note: { id: "n1" }, sections: [] } as never });
  registerActiveEditor(() => (editor ? ed : null));
  registerActiveSectionGetter(() => (editor ? { id: sectionId, body_md: md } : null));
}
const at = (text: string) => {
  let pos = 0;
  ed.state.doc.descendants((n, p) => void (n.isText && n.text!.includes(text) && (pos = p + 1)));
  ed.commands.setTextSelection(pos);
};

beforeEach(() => {
  vi.clearAllMocks();
  applied.mockResolvedValue({ noteId: "n9", sectionId: "s9" });
});

describe("노트에 붙이기", () => {
  it.each([
    ["문단 뒤", "하나\n\n둘", "하나", `하나\n\n${FENCE}\n\n둘`],
    ["목록 안이면 목록 뒤", "- 가\n- 나\n\n끝", "가", `- 가\n- 나\n\n${FENCE}\n\n끝`],
    ["코드 안이면 코드 뒤", "```js\nx\n```\n\n끝", "x", `\`\`\`js\nx\n\`\`\`\n\n${FENCE}\n\n끝`],
    ["표 안이면 표 뒤", "| a | b |\n| --- | --- |\n| 1 | 2 |\n\n끝", "1", null],
  ])("%s", async (_n, md, where, want) => {
    open(md);
    at(where);
    expect((await pasteLiveView(SRC))?.kind).toBe("cursor");
    const out = mdSerializeEditor(ed);
    if (want) expect(out).toBe(want);
    else expect(out).toMatch(/\| 1[\s\S]*\n\n```brise-view[\s\S]*```\n\n끝$/);
  });
  it("커서를 둔 적 없는 노트는 맨 끝에", async () => {
    open("하나\n\n둘");
    ed.commands.setTextSelection(1);
    await pasteLiveView(SRC);
    expect(mdSerializeEditor(ed)).toBe(`하나\n\n둘\n\n${FENCE}`);
  });
  it("되돌리기는 그 블록만 — 바이트까지 처음 글", async () => {
    open("하나\n\n둘");
    at("하나");
    const p = await pasteLiveView(SRC);
    at("둘");
    ed.commands.insertContent("!");
    expect(await undoPastedView(p!)).toBe(true);
    expect(mdSerializeEditor(ed)).toBe("하나\n\n둘!");
  });
  it("고쳐졌거나 섹션이 바뀌었으면 손대지 않고 알린다", async () => {
    open("하나");
    at("하나");
    const p = await pasteLiveView(SRC);
    at("tags");
    ed.commands.insertContent("x");
    const now = mdSerializeEditor(ed);
    expect(await undoPastedView(p!)).toBe(false);
    registerActiveSectionGetter(() => ({ id: "other", body_md: "" }));
    expect(await undoPastedView(p!)).toBe(false);
    expect(mdSerializeEditor(ed)).toBe(now);
    expect(notice).toHaveBeenCalledTimes(2);
  });
  it("글 섹션이 아니면 넣기와 같은 길(새 섹션) — 되돌리면 그 섹션만 지운다", async () => {
    open("", "s1", false);
    const p = await pasteLiveView(`title: 여행 모음\n${SRC}`);
    expect(applied).toHaveBeenCalledWith({ title: "여행 모음", body: "```brise-view\ntitle: 여행 모음\n" + SRC + "\n```" });
    expect(await undoPastedView(p!)).toBe(true);
    expect(callMock).toHaveBeenCalledWith("section_delete", { id: "s9" });
  });
  it("내용 잠긴 노트에는 넣지 않는다", async () => {
    open("하나");
    useNotesStore.setState({ activeNote: { note: { id: "n1", content_locked: true }, sections: [] } as never });
    expect(await pasteLiveView(SRC)).toBeNull();
    expect(mdSerializeEditor(ed)).toBe("하나");
  });
});
