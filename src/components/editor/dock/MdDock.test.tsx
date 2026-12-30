import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, act, within } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Table, TableRow, TableHeader, TableCell } from "@tiptap/extension-table";
import { useUiStore } from "../../../stores/ui";
import { t } from "../../../i18n/t";
import { MdDock } from "./MdDock";
import { useDockScrollHide, syncChromeCollapse, DOCK_IDLE_MS } from "./useDockScrollHide";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function makeEditor(content: string) {
  return new Editor({
    extensions: [StarterKit.configure({ link: { openOnClick: false, protocols: ["note"] } }), Table.configure({ resizable: false }), TableRow, TableHeader, TableCell],
    content,
  });
}
const sectionRef = { current: { id: "s1" } };
const onOpenNote = vi.fn();
const dockRef = { current: null as HTMLDivElement | null };

function renderDock(editor: Editor) {
  return render(<MdDock editor={editor} noteId="n1" sectionRef={sectionRef} dockRef={dockRef} onOpenNote={onOpenNote} />);
}
const pathText = () => within(screen.getByTestId("editor-dock-path")).getAllByRole("button").map((b) => b.textContent);

describe("MdDock", () => {
  it("is a toolbar with fixed zone, path label and a more menu", () => {
    const editor = makeEditor("<p>hello</p>");
    renderDock(editor);
    const dock = screen.getByTestId("editor-dock");
    expect(dock.getAttribute("role")).toBe("toolbar");
    expect(screen.getByTestId("editor-undo")).toBeTruthy();
    expect(screen.getByTestId("paragraph-format-menu")).toBeTruthy();
    expect(pathText()).toEqual([t("dock.seg_text")]);
    expect(screen.getByTestId("editor-dock-more")).toBeTruthy();
    editor.destroy();
  });

  it("repaints the path when the caret moves into a table, and parent segments switch context", () => {
    const editor = makeEditor("<p>x</p><table><tbody><tr><td>A1</td></tr></tbody></table>");
    renderDock(editor);
    let pos = -1;
    editor.state.doc.descendants((n, p) => {
      if (pos < 0 && n.isText && n.text === "A1") pos = p;
    });
    act(() => {
      editor.commands.setTextSelection(pos + 1);
    });
    expect(pathText()).toEqual([t("editor.table")]);
    // 표 맥락 도구가 나온다(행 +)
    expect(screen.getByTitle(t("editor.table_row_add_after"))).toBeTruthy();
    // 현재 칸을 누르면 기본(글) 도구로
    fireEvent.click(screen.getByText(t("editor.table"), { selector: "button" }));
    expect(pathText()).toEqual([t("dock.seg_text")]);
    expect(screen.queryByTitle(t("editor.table_row_add_after"))).toBeNull();
    editor.destroy();
  });

  it("selection inside a table shows 표 › 선택, and the 표 segment brings the table tools back", () => {
    const editor = makeEditor("<table><tbody><tr><td>abc</td></tr></tbody></table>");
    renderDock(editor);
    let pos = -1;
    editor.state.doc.descendants((n, p) => {
      if (pos < 0 && n.isText && n.text === "abc") pos = p;
    });
    act(() => {
      editor.commands.setTextSelection({ from: pos, to: pos + 3 });
    });
    expect(pathText()).toEqual([t("editor.table"), t("dock.seg_selection_n", { n: 3 })]);
    expect(screen.queryByTitle(t("editor.table_row_add_after"))).toBeNull();
    fireEvent.click(screen.getByText(t("editor.table"), { selector: "button" }));
    expect(screen.getByTitle(t("editor.table_row_add_after"))).toBeTruthy();
    editor.destroy();
  });

  it("does not repaint while the path key is unchanged (typing, IME composition)", () => {
    const editor = makeEditor("<p>hello</p>");
    renderDock(editor);
    const seg = within(screen.getByTestId("editor-dock-path")).getByRole("button");
    act(() => {
      editor.commands.insertContentAt(3, "zz");
    });
    // 같은 노드가 그대로 살아 있다 — 다시 마운트되지 않았다.
    expect(within(screen.getByTestId("editor-dock-path")).getByRole("button")).toBe(seg);
    editor.destroy();
  });
});

describe("useDockScrollHide", () => {
  function Host({ scrollEl }: { scrollEl: HTMLElement }) {
    const ref = useDockScrollHide(scrollEl);
    return <div ref={ref} data-testid="dock" />;
  }

  it("hides the dock while scrolling, restores it after idle, and signals the header collapse", () => {
    vi.useFakeTimers();
    useUiStore.getState().setEditorChromeCollapsed(false);
    const scrollEl = document.createElement("div");
    Object.defineProperties(scrollEl, {
      scrollHeight: { value: 1000, configurable: true },
      clientHeight: { value: 400, configurable: true },
    });
    render(<Host scrollEl={scrollEl} />);
    const dock = screen.getByTestId("dock");

    scrollEl.scrollTop = 100;
    act(() => {
      scrollEl.dispatchEvent(new Event("scroll"));
    });
    expect(dock.classList.contains("is-hidden")).toBe(true);
    expect(useUiStore.getState().editorChromeCollapsed).toBe(true);

    act(() => {
      vi.advanceTimersByTime(DOCK_IDLE_MS - 10);
    });
    expect(dock.classList.contains("is-hidden")).toBe(true);
    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(dock.classList.contains("is-hidden")).toBe(false);

    // 히스테리시스: 접힌 뒤 24px 밑으로 밀려도(짧은 글에서 헤더가 줄며 생기는 일) 맨 위 근처가 아니면 그대로 접혀 있다.
    scrollEl.scrollTop = 12;
    act(() => {
      scrollEl.dispatchEvent(new Event("scroll"));
    });
    expect(useUiStore.getState().editorChromeCollapsed).toBe(true);

    scrollEl.scrollTop = 0;
    act(() => {
      scrollEl.dispatchEvent(new Event("scroll"));
    });
    expect(useUiStore.getState().editorChromeCollapsed).toBe(false);
  });

  it.each([
    { label: "1줄 제목 · 넘침 30px", titleH: 33, overflow: 30, expectTransitions: 0, expectCollapsed: false },
    { label: "1줄 제목 · 넘침 45px", titleH: 33, overflow: 45, expectTransitions: 0, expectCollapsed: false },
    { label: "1줄 제목 · 넘침 200px", titleH: 33, overflow: 200, expectTransitions: 1, expectCollapsed: true },
    { label: "3줄 제목 · 넘침 30px", titleH: 90, overflow: 30, expectTransitions: 0, expectCollapsed: false },
    { label: "3줄 제목 · 넘침 45px", titleH: 90, overflow: 45, expectTransitions: 0, expectCollapsed: false },
    { label: "3줄 제목 · 넘침 110px", titleH: 90, overflow: 110, expectTransitions: 0, expectCollapsed: false },
    { label: "3줄 제목 · 넘침 200px", titleH: 90, overflow: 200, expectTransitions: 1, expectCollapsed: true },
  ])("syncChromeCollapse ($label): 연속 휠 스크롤에도 떨리지 않는다", ({ titleH, overflow, expectTransitions, expectCollapsed }) => {
    useUiStore.setState({ focusMode: false, editorChromeCollapsed: false });
    const canvas = document.createElement("div");
    canvas.className = "content-canvas";
    canvas.innerHTML = `
      <div class="tb-root">
        <div class="tb-meta-wrap" style="margin-bottom:2px"></div>
        <div class="tb-title-row"></div>
      </div>
      <div class="editor-desktop"></div>
    `;
    document.body.appendChild(canvas);
    const meta = canvas.querySelector(".tb-meta-wrap") as HTMLElement;
    const titleRow = canvas.querySelector(".tb-title-row") as HTMLElement;
    const scrollEl = canvas.querySelector(".editor-desktop") as HTMLElement;

    meta.getBoundingClientRect = () => ({ height: 36 } as DOMRect);
    titleRow.getBoundingClientRect = () => ({ height: titleH } as DOMRect);
    const baseClientH = 500;
    const totalScrollH = baseClientH + overflow;
    const measuredShrink = 38 + Math.max(0, titleH - (15 * 1.3 + 4));

    let curClientH = baseClientH;
    let curScrollTop = 0;
    Object.defineProperties(scrollEl, {
      scrollHeight: { get: () => totalScrollH, configurable: true },
      clientHeight: { get: () => curClientH, configurable: true },
      scrollTop: {
        get: () => curScrollTop,
        set: (v: number) => {
          const maxTop = Math.max(0, totalScrollH - curClientH);
          curScrollTop = Math.max(0, Math.min(v, maxTop));
        },
        configurable: true,
      },
    });

    let transitions = 0;
    let prev = useUiStore.getState().editorChromeCollapsed;

    // 휠을 아래로 계속 굴릴 때의 레이아웃 변화(접히면 clientHeight 증가 → scrollTop 재클램핑 → 브라우저 scroll 재발화) 시뮬레이션
    for (let tick = 0; tick < 12; tick++) {
      scrollEl.scrollTop = curScrollTop + 28;
      syncChromeCollapse(scrollEl);
      const next = useUiStore.getState().editorChromeCollapsed;
      if (next !== prev) {
        transitions++;
        prev = next;
        curClientH = next ? baseClientH + measuredShrink : baseClientH;
        const maxTop = Math.max(0, totalScrollH - curClientH);
        if (curScrollTop > maxTop) {
          curScrollTop = maxTop;
          syncChromeCollapse(scrollEl);
          const afterShift = useUiStore.getState().editorChromeCollapsed;
          if (afterShift !== prev) {
            transitions++;
            prev = afterShift;
          }
        }
      }
    }

    expect(transitions).toBe(expectTransitions);
    expect(useUiStore.getState().editorChromeCollapsed).toBe(expectCollapsed);
    canvas.remove();
  });
});
