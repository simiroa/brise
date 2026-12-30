import { describe, it, expect, afterEach } from "vitest";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Table, TableRow, TableHeader, TableCell } from "@tiptap/extension-table";
import Image from "@tiptap/extension-image";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { dockPathKey, dockRepaintKey, resolveMdDockPath } from "./dockContext";

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
});

function make(content: string): Editor {
  editor = new Editor({
    extensions: [StarterKit.configure({ link: { openOnClick: false, protocols: ["note"] } }), Table.configure({ resizable: false }), TableRow, TableHeader, TableCell, Image.configure({ inline: true }), TaskList, TaskItem],
    content,
  });
  return editor;
}
function posOf(ed: Editor, text: string): number {
  let pos = -1;
  ed.state.doc.descendants((node, p) => {
    if (pos < 0 && node.isText && node.text?.includes(text)) pos = p;
  });
  if (pos < 0) throw new Error(`no ${text}`);
  return pos;
}
const keyOf = (ed: Editor) => dockPathKey(resolveMdDockPath(ed.state));

describe("resolveMdDockPath", () => {
  const cases: Array<[string, string, (ed: Editor) => void, string]> = [
    ["plain text caret", "<p>hello</p>", (e) => e.commands.setTextSelection(posOf(e, "hello") + 2), "text"],
    ["empty top-level paragraph", "<p></p>", (e) => e.commands.setTextSelection(1), "empty"],
    ["heading", "<h2>title</h2>", (e) => e.commands.setTextSelection(posOf(e, "title") + 1), "heading2"],
    ["bullet list", "<ul><li><p>x</p></li></ul>", (e) => e.commands.setTextSelection(posOf(e, "x") + 1), "bulletList"],
    ["nested lists collapse", "<ul><li><p>a</p><ul><li><p>b</p></li></ul></li></ul>", (e) => e.commands.setTextSelection(posOf(e, "b") + 1), "bulletList"],
    ["task list", '<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>t</p></li></ul>', (e) => e.commands.setTextSelection(posOf(e, "t") + 1), "taskList"],
    ["blockquote", "<blockquote><p>q</p></blockquote>", (e) => e.commands.setTextSelection(posOf(e, "q") + 1), "blockquote"],
    ["code block", "<pre><code>code</code></pre>", (e) => e.commands.setTextSelection(posOf(e, "code") + 1), "codeBlock"],
    ["table cell", "<table><tbody><tr><td>A1</td></tr></tbody></table>", (e) => e.commands.setTextSelection(posOf(e, "A1") + 1), "table"],
    ["empty table cell stays table", "<table><tbody><tr><td></td></tr></tbody></table>", (e) => e.commands.setTextSelection(4), "table"],
    ["selection in paragraph", "<p>hello world</p>", (e) => e.commands.setTextSelection({ from: 1, to: 6 }), "selection"],
    ["selection in table", "<table><tbody><tr><td>abc</td></tr></tbody></table>", (e) => { const p = posOf(e, "abc"); e.commands.setTextSelection({ from: p, to: p + 3 }); }, "table>selection"],
    ["link caret", '<p>x <a href="https://a.b">link</a> y</p>', (e) => e.commands.setTextSelection(posOf(e, "link") + 2), "link"],
    ["link in table, selected", '<table><tbody><tr><td><a href="https://a.b">link</a></td></tr></tbody></table>', (e) => { const p = posOf(e, "link"); e.commands.setTextSelection({ from: p, to: p + 4 }); }, "table>link>selection"],
    ["note link (note:// mark) caret = wikiLink", '<p>x <a href="note://abc-1">my note</a> y</p>', (e) => e.commands.setTextSelection(posOf(e, "my note") + 2), "wikiLink"],
    ["note link, selected whole = wikiLink > selection", '<p><a href="note://abc-1">note</a></p>', (e) => { const p = posOf(e, "note"); e.commands.setTextSelection({ from: p, to: p + 4 }); }, "wikiLink>selection"],
    ["external link is not a wikiLink", '<p><a href="https://a.b">web</a></p>', (e) => e.commands.setTextSelection(posOf(e, "web") + 1), "link"],
    ["link inside list item", '<ul><li><p><a href="https://a.b">li</a></p></li></ul>', (e) => e.commands.setTextSelection(posOf(e, "li") + 1), "bulletList>link"],
    ["selection inside heading", "<h2>title here</h2>", (e) => { const p = posOf(e, "title"); e.commands.setTextSelection({ from: p, to: p + 5 }); }, "heading2>selection"],
    ["image node selection", '<p>a<img src="x.png"></p>', (e) => e.commands.setNodeSelection(2), "image"],
  ];
  it.each(cases)("%s", (_name, html, place, expected) => {
    const ed = make(html);
    place(ed);
    expect(keyOf(ed)).toBe(expected);
  });

  it("whitespace-only selection is not a selection context", () => {
    const ed = make("<p>a</p><p>b</p>");
    ed.commands.setTextSelection({ from: 2, to: 4 });
    expect(keyOf(ed)).toBe("text");
  });

  it("heading level is part of the key (H1 → H2 repaints)", () => {
    const ed = make("<h1>t</h1>");
    ed.commands.setTextSelection(2);
    const a = keyOf(ed);
    ed.commands.setHeading({ level: 2 });
    expect(keyOf(ed)).not.toBe(a);
  });
});

describe("detail — 링크 주소·선택 글자 수", () => {
  it("link detail is the href; wikiLink keeps the note:// href", () => {
    const ed = make('<p><a href="note://abc-1">n</a></p>');
    ed.commands.setTextSelection(2);
    expect(resolveMdDockPath(ed.state)).toEqual([{ kind: "wikiLink", detail: "note://abc-1" }]);
  });

  it("selection detail counts characters, and changes the repaint key but not the path key", () => {
    const ed = make("<p>hello world</p>");
    ed.commands.setTextSelection({ from: 1, to: 6 });
    const a = resolveMdDockPath(ed.state);
    expect(a).toEqual([{ kind: "selection", detail: "5" }]);
    ed.commands.setTextSelection({ from: 1, to: 8 });
    const b = resolveMdDockPath(ed.state);
    expect(dockPathKey(a)).toBe(dockPathKey(b));
    expect(dockRepaintKey(a)).not.toBe(dockRepaintKey(b));
  });

  it("a collapsed caret never has detail (typing / IME composition keeps the same repaint key)", () => {
    const ed = make("<p>hello</p>");
    ed.commands.setTextSelection(3);
    const a = dockRepaintKey(resolveMdDockPath(ed.state));
    ed.commands.insertContentAt(3, "zz");
    expect(dockRepaintKey(resolveMdDockPath(ed.state))).toBe(a);
  });
});
