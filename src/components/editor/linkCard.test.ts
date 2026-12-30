import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { createMarkdownSchemaExtensions, mdSerializeEditor } from "../../lib/mdSerialize";
import { resetLinkCardCacheForTest } from "../../lib/linkCardCache";
import { useSettingsStore } from "../../stores/settings";
import { LinkCard, findSingleLinkParagraphs } from "./linkCard";

const callSilentMock = vi.fn();
const openExternalUrlMock = vi.fn(async (_url: string) => {});

vi.mock("../../lib/invoke", () => ({
  callSilent: (...args: unknown[]) => callSilentMock(...args),
}));

vi.mock("../../lib/urls", async () => {
  const actual = await vi.importActual<typeof import("../../lib/urls")>("../../lib/urls");
  return {
    ...actual,
    openExternalUrl: (...args: [string]) => openExternalUrlMock(...args),
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (p: string) => `asset://${p}`,
}));

const editors: Editor[] = [];

function createLinkCardEditor(markdown: string, onUpdate?: () => void): { editor: Editor; host: HTMLElement } {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const editor = new Editor({
    element: host,
    extensions: [...createMarkdownSchemaExtensions(), LinkCard],
    content: markdown,
    contentType: "markdown",
    onUpdate: () => onUpdate?.(),
  });
  editors.push(editor);
  return { editor, host };
}

describe("LinkCard ProseMirror extension (Q6 W4)", () => {
  beforeEach(() => {
    resetLinkCardCacheForTest();
    callSilentMock.mockReset();
    openExternalUrlMock.mockReset();
    useSettingsStore.setState({ linkOpenOnClick: false });
  });

  afterEach(() => {
    while (editors.length) editors.pop()?.destroy();
    document.body.innerHTML = "";
  });

  it("detects only single-link YouTube/GitHub paragraphs without extra text or code marks", () => {
    const md = [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "",
      "https://www.youtube.com/shorts/dQw4w9WgXcQ",
      "",
      "https://github.com/tauri-apps/tauri/issues/42",
      "",
      "see https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "",
      "`https://github.com/tauri-apps/tauri`",
      "",
      "https://example.com/article",
      "",
      "![alt](pic.png) https://youtu.be/dQw4w9WgXcQ",
    ].join("\n");

    const { editor } = createLinkCardEditor(md);
    const candidates = findSingleLinkParagraphs(editor.state.doc);
    expect(candidates.map((c) => c.target.canonicalUrl)).toEqual([
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://github.com/tauri-apps/tauri/issues/42",
    ]);
  });

  it("renders decoration cards without mutating body_md or firing onUpdate, and reveals raw link when cursor enters", async () => {
    callSilentMock.mockResolvedValueOnce({
      status: "ok",
      title: "Tauri Framework",
      site_name: "GitHub",
      thumb_path: "C:/data/link_previews/gh.png",
      reason: null,
    });

    const onUpdate = vi.fn();
    const initialMd = "intro\n\nhttps://github.com/tauri-apps/tauri\n\noutro";
    const { editor, host } = createLinkCardEditor(initialMd, onUpdate);
    const beforeMd = mdSerializeEditor(editor);

    await vi.waitFor(() => {
      expect(host.querySelector('[data-testid="editor-link-card"]')).not.toBeNull();
    });

    const card = host.querySelector('[data-testid="editor-link-card"]') as HTMLAnchorElement;
    expect(card.textContent).toContain("Tauri Framework");
    expect(card.textContent).toContain("GitHub");
    expect((card.querySelector("img") as HTMLImageElement).getAttribute("src")).toBe(
      "asset://C:/data/link_previews/gh.png",
    );
    expect(mdSerializeEditor(editor)).toBe(beforeMd);
    expect(onUpdate).not.toHaveBeenCalled();

    // 포커스 + 커서가 링크 문단 안으로 들어가면 카드가 접히고 원문 링크가 보인다
    editor.view.dom.dispatchEvent(new FocusEvent("focus"));
    const cand = findSingleLinkParagraphs(editor.state.doc)[0];
    editor.commands.setTextSelection(cand.pos + 2);
    expect(host.querySelector('[data-testid="editor-link-card"]')).toBeNull();

    // 커서가 다른 문단으로 벗어나면 카드가 다시 나타난다
    editor.commands.setTextSelection(2);
    expect(host.querySelector('[data-testid="editor-link-card"]')).not.toBeNull();
  });

  it("honors click policy: plain click reveals raw link when pref is false, Ctrl+click or linkOpenOnClick=true opens externally", async () => {
    callSilentMock.mockResolvedValue({
      status: "ok",
      title: "Sample YT",
      site_name: "YouTube",
      thumb_path: null,
      reason: null,
    });

    const { editor, host } = createLinkCardEditor("https://youtu.be/dQw4w9WgXcQ?t=42");
    await vi.waitFor(() => expect(host.querySelector('[data-testid="editor-link-card"]')).not.toBeNull());

    // Ctrl+click -> openExternalUrl(원본 URL)
    const card1 = host.querySelector('[data-testid="editor-link-card"]') as HTMLAnchorElement;
    card1.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true, button: 0 }));
    expect(openExternalUrlMock).toHaveBeenCalledWith("https://youtu.be/dQw4w9WgXcQ?t=42");

    // Plain click with linkOpenOnClick=false -> reveals raw link without opening browser
    openExternalUrlMock.mockClear();
    card1.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(openExternalUrlMock).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="editor-link-card"]')).toBeNull();

    // Plain click with linkOpenOnClick=true -> opens externally
    useSettingsStore.setState({ linkOpenOnClick: true });
    editor.view.dom.dispatchEvent(new FocusEvent("blur"));
    const card2 = host.querySelector('[data-testid="editor-link-card"]') as HTMLAnchorElement;
    expect(card2).not.toBeNull();
    card2.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(openExternalUrlMock).toHaveBeenCalledWith("https://youtu.be/dQw4w9WgXcQ?t=42");
  });

  it("defers card decoration refresh while IME composition is active until compositionend", async () => {
    let resolveIpc!: (v: unknown) => void;
    callSilentMock.mockReturnValue(new Promise((r) => (resolveIpc = r)));

    const { editor, host } = createLinkCardEditor("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    // Simulate active IME composition on ProseMirror view
    Object.defineProperty(editor.view, "composing", { configurable: true, get: () => true });

    resolveIpc({
      status: "ok",
      title: "Deferred Video",
      site_name: "YouTube",
      thumb_path: null,
      reason: null,
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(host.querySelector('[data-testid="editor-link-card"]')).toBeNull();

    Object.defineProperty(editor.view, "composing", { configurable: true, get: () => false });
    editor.view.dom.dispatchEvent(new Event("compositionend"));

    await vi.waitFor(() => {
      expect(host.querySelector('[data-testid="editor-link-card"]')).not.toBeNull();
    });
  });
});
