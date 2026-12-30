import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import { undoDepth } from "@tiptap/pm/history";

const callMock = vi.fn();
vi.mock("../../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(...a),
  callSilent: (...a: unknown[]) => callMock(...a),
  emitNotice: vi.fn(),
  flushAll: vi.fn().mockResolvedValue(undefined),
  registerFlush: vi.fn(),
  logError: vi.fn(),
}));

import { PREVIEW_EXTENSIONS } from "../../lib/editorExtensions";
import { MARKDOWN_SET_CONTENT_OPTIONS, mdSerializeEditor } from "../../lib/mdSerialize";
import { createMobileSchemaExtensions } from "../../mobile/mobileEditorExtensions";
import { MAX_PARALLEL, refreshLiveViews } from "../../lib/liveViewStore";
import { MAX_LIVE_PER_EDITOR } from "./codeBlockView";
import { useSettingsStore } from "../../stores/settings";
import { useNotesStore } from "../../stores/notes";
import fixtures from "../../lib/liveView.fixtures.json";

const FENCE = "```brise-view\nview: notes\ntags: 여행\n```";
const ok = (source: string, over: object = {}) => ({ valid: true, title: `제목 ${source.split("\n").pop()}`, tool: "note_query", data: { notes: [{ note_id: "n1", title: "부산 여행", folder: "업무", status: null }], query: {} }, missing: [], capped: false, ...over });
const reads = () => callMock.mock.calls.filter((c) => c[0] === "live_view_read");
const editors: Editor[] = [];

function desktop(md: string, live = true, editable = true) {
  const el = document.createElement("div");
  document.body.append(el);
  const ed = new Editor({
    element: el,
    editable,
    extensions: live ? PREVIEW_EXTENSIONS.map((x) => (x.name === "codeBlock" ? x.configure({ live: () => "note-1" }) : x)) : PREVIEW_EXTENSIONS,
  });
  ed.commands.setContent(md, MARKDOWN_SET_CONTENT_OPTIONS);
  editors.push(ed);
  return ed;
}
const card = (ed: Editor) => ed.view.dom.querySelector<HTMLElement>("[data-testid=live-view]");
const blocks = (ed: Editor) => [...ed.view.dom.querySelectorAll<HTMLElement>(".brise-code-block")];

// 카드 조각(지연 로드)을 미리 — 부하에서 첫 로드가 waitFor 1초를 넘겨 흔들렸다.
beforeAll(async () => void (await import("./liveViewMount")), 30_000);
beforeEach(() => {
  callMock.mockReset();
  callMock.mockImplementation(async (cmd: string, a: { source: string }) => (cmd === "live_view_read" ? (fixtures.invalid.includes(a.source) ? { valid: false, title: "", tool: "", data: null, missing: [], capped: false } : ok(a.source)) : {}));
});
afterEach(async () => {
  await act(async () => {
    while (editors.length) {
      const e = editors.pop()!;
      const el = e.options.element as HTMLElement;
      e.destroy();
      el.remove();
    }
    await new Promise((r) => setTimeout(r, 5));
  });
});

describe("저장 왕복 — 카드가 있어도 본문 바이트는 그대로", () => {
  const bodies = [...fixtures.valid.map((f) => f.replace(/\r/g, "").trim()), "view: nope", "그냥 글"].filter(Boolean).map((s) => `앞 글\n\n\`\`\`brise-view\n${s}\n\`\`\`\n\n뒤 글`);
  it.each(bodies)("데스크톱·폰 %#", async (md) => {
    const ed = desktop(md);
    expect(mdSerializeEditor(ed)).toBe(md);
    await act(async () => void (await new Promise((r) => setTimeout(r, 20)))); // 카드가 뜬 뒤에도
    expect(mdSerializeEditor(ed)).toBe(md);
    expect(undoDepth(ed.state)).toBe(undoDepth(desktop(md, false).state)); // 카드는 되돌리기 기록을 만들지 않는다
    const phone = new Editor({ extensions: createMobileSchemaExtensions(() => "note-1") });
    phone.commands.setContent(md, MARKDOWN_SET_CONTENT_OPTIONS);
    expect(phone.getMarkdown()).toBe(md);
    phone.commands.insertContentAt(phone.state.doc.content.size, "폰에서 한 줄");
    expect(phone.getMarkdown().startsWith(md)).toBe(true); // 폰에서 고쳐 저장해도 펜스는 그대로
    phone.destroy();
  });
});

describe("카드", () => {
  it("그 노트의 노트북에서 읽어 챗 보기와 같은 패널로 — 이어 묻기·붙이기는 없다", async () => {
    const ed = desktop(`앞\n\n${FENCE}`);
    await waitFor(() => expect(card(ed)?.textContent).toContain("부산 여행"));
    expect(reads()[0][1]).toEqual({ source: "view: notes\ntags: 여행", note_id: "note-1" });
    expect(blocks(ed)[0].dataset.live).toBe("true");
    expect(card(ed)!.querySelector("[data-testid=chat-ask]")).toBeNull();
    expect(card(ed)!.querySelector("[data-testid=chat-view-paste]")).toBeNull();
  });

  it("형식이 아니면 코드 블록 — 고쳐서 나가면 카드, 언어를 바꾸면 바로 코드 블록", async () => {
    const ed = desktop("```brise-view\nview: schedule\n```\n\n뒤");
    await waitFor(() => expect(reads()).toHaveLength(1));
    await waitFor(() => expect(blocks(ed)[0].dataset.live).toBeUndefined());
    expect(blocks(ed)[0].querySelector("pre")!.textContent).toBe("view: schedule");
    act(() => void ed.commands.insertContentAt(1 + "view: schedule".length, "\nrange: today"));
    await waitFor(() => expect(card(ed)?.textContent).toContain("부산 여행"));
    act(() => void ed.chain().setNodeSelection(0).updateAttributes("codeBlock", { language: "js" }).run());
    expect(blocks(ed)[0].dataset.live).toBeUndefined();
    expect(card(ed)).toBeNull();
  });

  it("live 를 안 준 편집기(챗·외부 글 프리뷰)에서는 읽지도 그리지도 않는다", async () => {
    const ed = desktop(FENCE, false);
    await act(async () => void (await new Promise((r) => setTimeout(r, 30))));
    expect(card(ed)).toBeNull();
    expect(reads()).toHaveLength(0);
    expect(ed.view.dom.querySelector("pre")!.textContent).toContain("view: notes");
  });

  it("챗 답 안의 펜스는 실행하지 않는다 — 원문 코드 블록", async () => {
    const { ChatMarkdown } = await import("../leftpanel/chat/ChatMarkdown");
    const { container } = render(<ChatMarkdown text={`답\n\n${FENCE}`} />);
    await waitFor(() => expect(container.querySelector("pre")?.textContent).toContain("tags: 여행"));
    expect(reads()).toHaveLength(0);
  });

  it("[조건 보기] — 글이 펼쳐지고 커서가 그 안에, 고치는 동안 앞선 카드 그대로, 나가면 새 조건", async () => {
    const ed = desktop(`${FENCE}\n\n뒤`);
    await waitFor(() => expect(card(ed)?.textContent).toContain("부산 여행"));
    const before = undoDepth(ed.state);
    act(() => void fireEvent.click(card(ed)!.querySelector("[data-testid=live-view-source]")!));
    await waitFor(() => expect(blocks(ed)[0].dataset.open).toBe("true"));
    expect(ed.state.selection.$from.parent.type.name).toBe("codeBlock");
    expect(undoDepth(ed.state)).toBe(before);
    act(() => void ed.commands.insertContent("지"));
    expect(reads()).toHaveLength(1);
    act(() => void ed.commands.blur());
    await waitFor(() => expect(reads()).toHaveLength(2));
    expect(reads()[1][1].source).toBe("view: notes\ntags: 여행지");
    await waitFor(() => expect(blocks(ed)[0].dataset.open).toBe("false"));
  });

  it("읽기 전용에서도 조건을 볼 수 있다", async () => {
    const ed = desktop(FENCE, true, false);
    await waitFor(() => expect(card(ed)?.textContent).toContain("부산 여행"));
    act(() => void fireEvent.click(card(ed)!.querySelector("[data-testid=live-view-source]")!));
    expect(blocks(ed)[0].dataset.open).toBe("true");
    act(() => void fireEvent.click(card(ed)!.querySelector("[data-testid=live-view-source]")!));
    expect(blocks(ed)[0].dataset.open).toBe("false");
  });

  it("카드 안을 눌러도 선택·문서가 그대로, 노트 줄은 본문 링크와 같은 길로 열린다", async () => {
    const ed = desktop(`앞 글\n\n${FENCE}`);
    await waitFor(() => expect(card(ed)?.textContent).toContain("부산 여행"));
    ed.commands.setTextSelection(2);
    const sel = ed.state.selection.toJSON();
    let seen = "";
    const on = (e: Event) => {
      const a = (e.target as HTMLElement).closest?.("a[href^='note://']");
      if (!a) return;
      e.preventDefault();
      seen = a.getAttribute("href")!;
    };
    document.body.addEventListener("click", on);
    const select = vi.spyOn(useNotesStore.getState(), "selectNote");
    const row = card(ed)!.querySelector("[data-testid=chat-view-row]")!;
    fireEvent.mouseDown(row);
    fireEvent.click(row);
    document.body.removeEventListener("click", on);
    expect(seen).toBe("note://n1");
    expect(select).not.toHaveBeenCalled();
    expect(ed.state.selection.toJSON()).toEqual(sel);
    expect(ed.view.dom.querySelector("a[href^='note://']")).toBeNull();
  });

  it("카드 바로 뒤에서 Backspace — 조건 글에 이어 붙이지 않고 카드를 고른다(한 번 더 = 삭제)", async () => {
    const ed = desktop(`${FENCE}\n\n뒤`);
    await waitFor(() => expect(card(ed)?.textContent).toContain("부산 여행"));
    ed.commands.setTextSelection(ed.state.doc.firstChild!.nodeSize + 1);
    const press = () => ed.view.someProp("handleKeyDown", (f) => f(ed.view, new KeyboardEvent("keydown", { key: "Backspace" })));
    act(() => void press());
    expect(ed.state.selection.toJSON()).toMatchObject({ type: "node", anchor: 0 });
    expect(mdSerializeEditor(ed)).toBe(`${FENCE}\n\n뒤`);
    act(() => void press());
    expect(mdSerializeEditor(ed)).toBe("뒤");
  });
});

describe("빈 결과·실패·AI 꺼짐", () => {
  it.each([
    ["빈 목록", { data: { notes: [], query: {} } }, /표시할 항목|Nothing|No /],
    ["없는 폴더", { data: { notes: [] }, missing: [{ kind: "folder", name: "옛 폴더" }] }, /옛 폴더/],
    ["상한", { capped: true }, /50/],
  ])("%s", async (_n, over, want) => {
    callMock.mockImplementation(async (_c: string, a: { source: string }) => ok(a.source, over));
    useSettingsStore.setState({ aiEnabled: false });
    const ed = desktop(FENCE);
    await waitFor(() => expect(card(ed)?.textContent).toMatch(want));
    expect(mdSerializeEditor(ed)).toBe(FENCE);
  });
  it("못 읽어도 카드가 서고 본문은 그대로, 다시 읽으면 낫는다", async () => {
    callMock.mockRejectedValue(new Error("down"));
    const ed = desktop(FENCE);
    await waitFor(() => expect(card(ed)?.textContent).toMatch(/읽지 못|Couldn/));
    expect(blocks(ed)[0].dataset.live).toBe("true");
    callMock.mockImplementation(async (_c: string, a: { source: string }) => ok(a.source));
    act(() => refreshLiveViews());
    await waitFor(() => expect(card(ed)?.textContent).toContain("부산 여행"));
  });
});

describe("한 노트에 여러 개", () => {
  it("같은 조건은 요청 하나, 동시에 10개도 한 번에 넷까지", async () => {
    let now = 0;
    let max = 0;
    callMock.mockImplementation(async (_c: string, a: { source: string }) => {
      max = Math.max(max, ++now);
      await new Promise((r) => setTimeout(r, 15));
      now--;
      return ok(a.source);
    });
    const ten = Array.from({ length: 10 }, (_, i) => "```brise-view\nview: notes\ntags: t" + i + "\n```").join("\n\n");
    const ed = desktop(`${ten}\n\n${FENCE}\n\n${FENCE}`);
    await waitFor(() => expect(ed.view.dom.querySelectorAll("[data-testid=chat-view-row]")).toHaveLength(12), { timeout: 5000 }); // 카드 12장 — 부하에서 1초를 넘긴다
    expect(reads()).toHaveLength(11);
    expect(max).toBe(MAX_PARALLEL);
    act(() => refreshLiveViews());
    await waitFor(() => expect(reads()).toHaveLength(22)); // 다시 읽기도 같은 조건은 한 번
  });
  it("한 편집기 상한을 넘은 것은 코드 블록으로 남는다", async () => {
    const ed = desktop(Array.from({ length: MAX_LIVE_PER_EDITOR + 2 }, () => FENCE).join("\n\n"));
    await waitFor(() => expect(ed.view.dom.querySelectorAll("[data-testid=live-view]")).toHaveLength(MAX_LIVE_PER_EDITOR));
    expect(blocks(ed).filter((b) => b.dataset.live === "true")).toHaveLength(MAX_LIVE_PER_EDITOR);
  });
  it("노트북을 바꾸면 다시 읽는다", async () => {
    const ed = desktop(FENCE);
    await waitFor(() => expect(card(ed)?.textContent).toContain("부산 여행"));
    act(() => useSettingsStore.setState({ activeWorkspaceId: "ws-2" }));
    await waitFor(() => expect(reads()).toHaveLength(2));
  });
});
