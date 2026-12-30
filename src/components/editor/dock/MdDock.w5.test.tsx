import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, act, within } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Table, TableRow, TableHeader, TableCell } from "@tiptap/extension-table";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { t } from "../../../i18n/t";
import { MdDock } from "./MdDock";

vi.mock("../../../lib/noteSummaries", () => ({ fetchNoteSummary: vi.fn(async () => ({ id: "abc-1", title: "Target Note" })) }));
// 선택기 자체(스토어·검색)는 이 테스트의 관심이 아니다 — 고르면 onPick 을 부르는 단추로 대신한다.
vi.mock("../../attachments/InternalNotePicker", () => ({
  InternalNotePicker: ({ onPick }: { onPick: (id: string) => void }) => (
    <button type="button" data-testid="fake-picker" onClick={() => onPick("xyz-9")} />
  ),
}));

afterEach(() => cleanup());

const onOpenNote = vi.fn();
const onAskAi = vi.fn();
const sectionRef = { current: { id: "s1" } };
const dockRef = { current: null as HTMLDivElement | null };

function makeEditor(content: string) {
  return new Editor({
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, protocols: ["note"] } }),
      Table.configure({ resizable: false }), TableRow, TableHeader, TableCell, TaskList, TaskItem.configure({ nested: true }),
    ],
    content,
  });
}
function renderDock(editor: Editor) {
  return render(<MdDock editor={editor} noteId="n1" sectionRef={sectionRef} dockRef={dockRef} onOpenNote={onOpenNote} onAskAi={onAskAi} />);
}
const pathText = () => within(screen.getByTestId("editor-dock-path")).getAllByRole("button").map((b) => b.textContent);
function posOf(ed: Editor, text: string): number {
  let pos = -1;
  ed.state.doc.descendants((n, p) => {
    if (pos < 0 && n.isText && n.text?.includes(text)) pos = p;
  });
  if (pos < 0) throw new Error(`no ${text}`);
  return pos;
}
const caret = (ed: Editor, text: string, off = 1) => act(() => void ed.commands.setTextSelection(posOf(ed, text) + off));
const click = (id: string) => fireEvent.click(screen.getByTestId(id));

describe("MdDock — W5 맥락별 도구", () => {
  it("링크: 주소 칩(도메인)·열기·복사·편집·제거 — 제거는 캐럿만 있어도 링크 전체를 푼다", () => {
    const ed = makeEditor('<p>a <a href="https://www.example.com/x">link text</a> b</p>');
    renderDock(ed);
    caret(ed, "link text", 3);
    expect(pathText()).toEqual([t("editor.link")]);
    expect(screen.getByTestId("dock-link-chip").textContent).toBe("example.com");
    expect(screen.getByTestId("dock-link-chip").getAttribute("title")).toBe("https://www.example.com/x");
    expect(screen.getByTestId("dock-link-open")).toBeTruthy();
    expect(screen.getByTestId("dock-link-copy")).toBeTruthy();
    click("dock-link-unset");
    expect(ed.getHTML()).not.toContain("<a ");
    expect(ed.getText()).toContain("link text");
    ed.destroy();
  });

  it("노트 링크(note://): 칩 · 노트 열기 콜백 · 연결 해제(일반 텍스트로)", () => {
    onOpenNote.mockClear();
    const ed = makeEditor('<p>see <a href="note://abc-1">My Note</a></p>');
    renderDock(ed);
    caret(ed, "My Note", 2);
    expect(pathText()).toEqual([t("dock.seg_wiki_link")]);
    expect(screen.getByTestId("dock-wiki-chip")).toBeTruthy();
    click("dock-wiki-open");
    expect(onOpenNote).toHaveBeenCalledWith("abc-1");
    click("dock-wiki-unset");
    expect(ed.getHTML()).not.toContain("note://");
    expect(ed.getText()).toContain("My Note");
    ed.destroy();
  });

  it("노트 링크 다른 노트로: 선택기를 여는 동안 맥락이 그대로(선택기가 안 사라짐), 고르면 주소·글자가 바뀐다", async () => {
    const ed = makeEditor('<p>see <a href="note://abc-1">My Note</a> end</p>');
    renderDock(ed);
    caret(ed, "My Note", 2);
    click("dock-wiki-retarget");
    expect(ed.state.selection.empty).toBe(true);
    expect(pathText()).toEqual([t("dock.seg_wiki_link")]);
    await act(async () => {
      click("fake-picker");
    });
    expect(ed.getHTML()).toContain("note://xyz-9");
    expect(ed.getHTML()).not.toContain("note://abc-1");
    expect(ed.getText()).toContain("Target Note");
    expect(ed.getText()).not.toContain("My Note");
    ed.destroy();
  });

  it("선택: 이름표에 글자 수, 복사·AI 버튼", () => {
    const ed = makeEditor("<p>hello world</p>");
    renderDock(ed);
    act(() => void ed.commands.setTextSelection({ from: 1, to: 6 }));
    expect(pathText()).toEqual([t("dock.seg_selection_n", { n: 5 })]);
    expect(screen.getByTestId("dock-selection-copy")).toBeTruthy();
    expect(screen.getByTestId("dock-selection-ask-ai")).toBeTruthy();
    act(() => void ed.commands.setTextSelection({ from: 1, to: 8 }));
    expect(pathText()).toEqual([t("dock.seg_selection_n", { n: 7 })]);
    ed.destroy();
  });

  it("제목: H1·H2·H3 — 현재 단계가 눌려 있고, H2 를 누르면 바뀐다", () => {
    const ed = makeEditor("<h1>title</h1>");
    renderDock(ed);
    caret(ed, "title", 2);
    expect(screen.getByTestId("dock-heading-1").getAttribute("data-active")).toBe("true");
    click("dock-heading-2");
    expect(ed.getHTML()).toContain("<h2>");
    expect(screen.getByTestId("dock-heading-2").getAttribute("data-active")).toBe("true");
    ed.destroy();
  });

  it("목록: 들여쓰기와 종류 전환", () => {
    const ed = makeEditor("<ul><li><p>a</p></li><li><p>b</p></li></ul>");
    renderDock(ed);
    caret(ed, "b", 1);
    expect(screen.getByTestId("dock-list-bullet").getAttribute("data-active")).toBe("true");
    click("dock-list-indent");
    expect(ed.getHTML()).toMatch(/<ul><li><p>a<\/p><ul><li><p>b<\/p>/);
    click("dock-list-ordered");
    expect(ed.getHTML()).toContain("<ol>");
    ed.destroy();
  });

  it("체크 목록: 같은 도구(들여쓰기는 taskItem 기준)", () => {
    const ed = makeEditor('<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>a</p></li><li data-type="taskItem" data-checked="false"><p>b</p></li></ul>');
    renderDock(ed);
    caret(ed, "b", 1);
    expect(pathText()).toEqual([t("editor.task")]);
    expect(screen.getByTestId("dock-list-task").getAttribute("data-active")).toBe("true");
    click("dock-list-indent");
    expect(ed.getHTML().match(/data-type="taskList"/g)?.length).toBe(2);
    ed.destroy();
  });

  it("코드: 일반 문단으로", () => {
    const ed = makeEditor("<pre><code>let x = 1</code></pre>");
    renderDock(ed);
    caret(ed, "let x", 2);
    expect(screen.getByTestId("dock-code-copy")).toBeTruthy();
    click("dock-code-unwrap");
    expect(ed.getHTML()).toContain("<p>let x = 1</p>");
    ed.destroy();
  });

  it("인용: 일반 문단으로", () => {
    const ed = makeEditor("<blockquote><p>quoted</p></blockquote>");
    renderDock(ed);
    caret(ed, "quoted", 2);
    click("dock-quote-unwrap");
    expect(ed.getHTML()).toContain("<p>quoted</p>");
    expect(ed.getHTML()).not.toContain("blockquote");
    ed.destroy();
  });

  it("빈 줄: 삽입 버튼들, 구분선 삽입, / 더 보기는 슬래시 글자를 넣는다", () => {
    const ed = makeEditor("<p></p>");
    renderDock(ed);
    act(() => void ed.commands.setTextSelection(1));
    expect(pathText()).toEqual([t("dock.seg_empty")]);
    for (const id of ["dock-empty-table", "dock-empty-code", "dock-empty-task", "dock-empty-quote", "dock-empty-divider", "dock-empty-slash"]) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
    click("dock-empty-divider");
    expect(ed.getHTML()).toContain("<hr");
    ed.destroy();

    const ed2 = makeEditor("<p></p>");
    cleanup();
    renderDock(ed2);
    act(() => void ed2.commands.setTextSelection(1));
    click("dock-empty-slash");
    expect(ed2.getText()).toBe("/");
    ed2.destroy();
  });

  it("중첩: 표 안 링크는 `표 › 링크` — 앞 칸 `표` 를 누르면 표 도구", () => {
    const ed = makeEditor('<table><tbody><tr><td><a href="https://a.b">cell link</a></td></tr></tbody></table>');
    renderDock(ed);
    caret(ed, "cell link", 2);
    expect(pathText()).toEqual([t("editor.table"), t("editor.link")]);
    expect(screen.getByTestId("dock-link-chip")).toBeTruthy();
    fireEvent.click(screen.getByText(t("editor.table"), { selector: "button" }));
    expect(screen.getByTitle(t("editor.table_row_add_after"))).toBeTruthy();
    expect(screen.queryByTestId("dock-link-chip")).toBeNull();
    ed.destroy();
  });

  it("글자만 입력하는 동안(캐럿, 경로 그대로)에는 다시 마운트되지 않는다", () => {
    const ed = makeEditor("<p>hello</p>");
    renderDock(ed);
    const seg = within(screen.getByTestId("editor-dock-path")).getByRole("button");
    act(() => void ed.commands.insertContentAt(3, "zz"));
    expect(within(screen.getByTestId("editor-dock-path")).getByRole("button")).toBe(seg);
    ed.destroy();
  });
});
