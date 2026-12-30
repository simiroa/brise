import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { PREVIEW_EXTENSIONS } from "../../lib/editorExtensions";
import { MARKDOWN_SET_CONTENT_OPTIONS, mdSerializeEditor } from "../../lib/mdSerialize";
import { collectHighlights } from "../../lib/mdHighlights";
import { paintSectionBody } from "./useSectionEditor";
import { keepNextRepaintUndoable } from "../../lib/repaintUndo";

const createPoint = vi.fn(async (_n: string, _s: string, _l: string, write: (id: string) => unknown) => !!(await write("tid12345")));
vi.mock("../../lib/bookmarks", () => ({ createPoint: (...a: Parameters<typeof createPoint>) => createPoint(...a) }));

import { applyPointMark, createTextPoint, findHighlightRange, findPointRanges, gotoMdAnchor, pointSelection } from "./pointMark";

let editor: Editor | null = null;
const make = () => (editor = new Editor({ extensions: PREVIEW_EXTENSIONS, content: "<h1>제목</h1><p>본문에 중요한 단어가 있다</p><p>둘째 문단</p>" }));
afterEach(() => {
  editor?.destroy();
  createPoint.mockClear();
});

function select(e: Editor, text: string): void {
  let from = 0;
  e.state.doc.descendants((n, pos) => {
    const i = n.isText ? (n.text ?? "").indexOf(text) : -1;
    if (i >= 0) from = pos + i;
  });
  e.commands.setTextSelection({ from, to: from + text.length });
}

describe("pointMark", () => {
  it("선택이 없으면 포인트 대상이 없고, 여러 블록이면 첫 블록 끝까지만", () => {
    const e = make();
    expect(pointSelection(e)).toBeNull();
    e.commands.setTextSelection({ from: 8, to: e.state.doc.content.size - 2 });
    const s = pointSelection(e)!;
    expect(s.label.length).toBeGreaterThan(0);
    expect(e.state.doc.textBetween(s.from, s.to, " ")).not.toContain("둘째");
  });

  it("createTextPoint — 선택에 마크를 입히고 라벨로 createPoint 를 부른다", async () => {
    const e = make();
    select(e, "중요한 단어");
    await expect(createTextPoint(e, "n1", "s1")).resolves.toBe(true);
    expect(createPoint).toHaveBeenCalledWith("n1", "s1", "중요한 단어", expect.any(Function));
    expect(mdSerializeEditor(e)).toContain('<span data-point="tid12345">중요한 단어</span>');
    expect(findPointRanges(e.state.doc, "tid12345")).toHaveLength(1);
  });

  it("선택이 없으면 아무것도 안 만든다", async () => {
    const e = make();
    await expect(createTextPoint(e, "n1", "s1")).resolves.toBe(false);
    expect(createPoint).not.toHaveBeenCalled();
  });

  it("gotoMdAnchor — pt- 앵커로 가서 선택하고, 지워졌거나 옛 앵커면 false", () => {
    const e = make();
    select(e, "중요한 단어");
    applyPointMark(e, { from: e.state.selection.from, to: e.state.selection.to }, "aa11");
    e.commands.setTextSelection(1);
    expect(gotoMdAnchor(e, "pt-aa11")).toBe(true);
    expect(e.state.doc.textBetween(e.state.selection.from, e.state.selection.to)).toBe("중요한 단어");
    expect(gotoMdAnchor(e, "pt-none")).toBe(false);
    expect(gotoMdAnchor(e, "q:중요한 단어")).toBe(false);
    expect(gotoMdAnchor(e, "h-0")).toBe(false);
  });

  it("gotoMdAnchor — hl-N 은 N번째 형광펜으로 가고, 없으면 false", () => {
    const e = make();
    for (const w of ["중요한 단어", "둘째"]) {
      select(e, w);
      e.commands.setMark("highlight");
    }
    e.commands.setTextSelection(1);
    expect(gotoMdAnchor(e, "hl-1")).toBe(true);
    expect(e.state.doc.textBetween(e.state.selection.from, e.state.selection.to)).toBe("둘째");
    expect(gotoMdAnchor(e, "hl-0")).toBe(true);
    expect(e.state.doc.textBetween(e.state.selection.from, e.state.selection.to)).toBe("중요한 단어");
    expect(gotoMdAnchor(e, "hl-2")).toBe(false);
  });

  it("형광펜 위의 포인트 span 은 왕복해도 그대로(고정된 형광펜)", () => {
    const e = make();
    const md = '앞 <span data-point="pp11">==핵심==</span> 뒤';
    e.commands.setContent(md, MARKDOWN_SET_CONTENT_OPTIONS);
    expect(findPointRanges(e.state.doc, "pp11")).toHaveLength(1);
    expect(mdSerializeEditor(e).trim()).toBe(md);
    expect(gotoMdAnchor(e, "hl-0")).toBe(true); // 같은 글이 형광펜이기도 하다
  });

  // 형광펜 hl-N — 목록(마크다운 정규식 collectHighlights)과 에디터(findHighlightRange)가 같은 N번째를 가리켜야 한다.
  it.each([
    "a==b and c==d",
    "==a== ==b== c",
    "==a====b==",
    "x ==a=b== y",
    "```\n==c==\n```\n==d==",
    "`==c==` ==d==",
    "==**bold** plain== z ==q==",
    "== a == ==b==",
    "a ==b\nc== ==d==",
    "==a== and ==b== and a==c and d==e",
    "==a==\n\n==b==",
    "앞 ==한글 형광펜== 뒤 ==둘째==",
  ])("hl-N 대조 — %j", (md) => {
    const e = (editor = new Editor({ extensions: PREVIEW_EXTENSIONS, content: md, ...MARKDOWN_SET_CONTENT_OPTIONS } as never));
    const ed: string[] = [];
    for (let i = 0; ; i++) {
      const r = findHighlightRange(e.state.doc, i);
      if (!r) break;
      ed.push(e.state.doc.textBetween(r.from, r.to, " ").replace(/\s+/g, " ").trim());
    }
    const list = collectHighlights(md);
    expect(list.map((h) => h.text)).toEqual(ed);
    list.forEach((h, i) => expect(h.index).toBe(i));
  });
});

describe("포인트 id 무결성 — 붙여넣기·덮어쓰기·undo", () => {
  const marked = () => {
    const e = make();
    select(e, "중요한 단어");
    applyPointMark(e, { from: e.state.selection.from, to: e.state.selection.to }, "aa11");
    select(e, "중요한 단어");
    return e;
  };
  const clip = (e: Editor) => e.view.serializeForClipboard(e.state.selection.content()).dom.innerHTML;
  const paste = (e: Editor, html: string) => {
    e.commands.setTextSelection(e.state.doc.content.size - 1);
    e.view.pasteHTML(html, new Event("paste") as ClipboardEvent);
  };
  const count = (e: Editor) => mdSerializeEditor(e).split('data-point="aa11"').length - 1;
  const cut = (e: Editor) => e.view.dispatch(e.state.tr.deleteSelection().setMeta("uiEvent", "cut"));

  it("복사해 붙여넣으면 data-point 는 원본 하나 — 글은 들어간다", () => {
    const e = marked();
    paste(e, clip(e));
    expect(count(e)).toBe(1);
    expect(e.state.doc.textContent.split("중요한 단어")).toHaveLength(3);
  });

  it("같은 섹션에서 잘라 붙이면 id 가 따라간다(두 번째 붙여넣기는 벗긴다)", () => {
    const e = marked();
    const html = clip(e);
    cut(e);
    expect(count(e)).toBe(0);
    paste(e, html);
    paste(e, html);
    expect(count(e)).toBe(1);
  });

  it("잘라낸 뒤 본문이 새로 칠해지면(다른 섹션·노트) 벗긴다", () => {
    const e = marked();
    const html = clip(e);
    cut(e);
    paintSectionBody(e, null, "다른 섹션");
    paste(e, html);
    expect(count(e)).toBe(0);
  });

  it("이미 포인트인 글에 다시 찍으면 거절한다", async () => {
    const e = marked();
    await expect(createTextPoint(e, "n1", "s1")).resolves.toBe(false);
    expect(createPoint).not.toHaveBeenCalled();
    expect(count(e)).toBe(1);
  });

  it("만든 직후 undo 해도 위치 기록이 남고, 본문 불러오기는 되돌려지지 않는다", () => {
    const e = marked();
    e.commands.undo();
    expect(count(e)).toBe(1);
    paintSectionBody(e, null, "새로 불러온 본문");
    e.commands.undo();
    expect(e.state.doc.textContent).toBe("새로 불러온 본문");
  });

  it("섹션 A 에서 친 글은 B 를 불러온 뒤 undo 해도 B 에 섞이지 않는다", () => {
    const e = make();
    paintSectionBody(e, null, "A 본문");
    e.commands.insertContentAt(e.state.doc.content.size - 1, " 추가 타이핑");
    paintSectionBody(e, null, "B 본문");
    e.commands.undo();
    expect(e.state.doc.textContent).toBe("B 본문");
  });

  it("AI·가져오기 교체 직후의 칠하기 한 번은 undo 로 되돌린다 — 표시는 다음 칠하기에 남지 않는다", () => {
    const e = make();
    const sec = { id: "s1", body: "", kind: "text" };
    paintSectionBody(e, sec, "원래 글");
    keepNextRepaintUndoable("s1");
    paintSectionBody(e, sec, "교체한 글");
    e.commands.undo();
    expect(e.state.doc.textContent).toBe("원래 글");

    keepNextRepaintUndoable("s1");
    paintSectionBody(e, { id: "s2", body: "", kind: "text" }, "다른 섹션");
    paintSectionBody(e, sec, "돌아온 글");
    e.commands.undo();
    expect(e.state.doc.textContent).toBe("돌아온 글");
  });
});
