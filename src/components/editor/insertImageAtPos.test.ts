import { describe, it, expect, vi } from "vitest";
import type { Editor } from "@tiptap/core";
import { insertImageAtPos, insertImagesAtPos, insertImagesAtRange } from "./insertImageAtPos";
import { createMarkdownEditor } from "../../lib/mdSerialize";

// 실제 Editor 없이도 검증되는 두 분기만: docSize 클램프, isDestroyed 가드. 노드 삽입의 실제
// 렌더/저장 왕복은 imageExtension.test.ts / EditorPanel 통합 경로가 이미 덮는다.
function makeFakeEditor(docSize: number, isDestroyed = false) {
  const insertContentAt = vi.fn();
  const run = vi.fn();
  const chainObj = {
    focus: () => chainObj,
    insertContentAt: (pos: number, content: unknown) => {
      insertContentAt(pos, content);
      return chainObj;
    },
    run,
  };
  const editor = {
    isDestroyed,
    state: { doc: { content: { size: docSize } } },
    chain: () => chainObj,
  } as unknown as Editor;
  return { editor, insertContentAt };
}

describe("insertImageAtPos", () => {
  it("inserts an image node with alt/relPath/default width at the given pos", () => {
    const { editor, insertContentAt } = makeFakeEditor(100);
    insertImageAtPos(editor, { name: "photo.png", rel_path: "attachments/ab/photo.png" }, 10);
    expect(insertContentAt).toHaveBeenCalledWith(10, {
      type: "image",
      attrs: { alt: "photo.png", relPath: "attachments/ab/photo.png", width: "40%" },
    });
  });

  it("clamps a pos past the document end to docSize", () => {
    const { editor, insertContentAt } = makeFakeEditor(5);
    insertImageAtPos(editor, { name: "x.png", rel_path: null }, 999);
    expect(insertContentAt).toHaveBeenCalledWith(5, expect.anything());
  });

  it("does nothing on a destroyed editor", () => {
    const { editor, insertContentAt } = makeFakeEditor(100, true);
    insertImageAtPos(editor, { name: "x.png" }, 3);
    expect(insertContentAt).not.toHaveBeenCalled();
  });
});

describe("insertImagesAtRange", () => {
  it("replaces the paste-time range once and preserves clipboard order", () => {
    const insertContentAt = vi.fn();
    const run = vi.fn();
    const chainObj = {
      focus: () => chainObj,
      insertContentAt: (range: unknown, content: unknown) => {
        insertContentAt(range, content);
        return chainObj;
      },
      run,
    };
    const editor = {
      isDestroyed: false,
      state: { doc: { content: { size: 100 } } },
      chain: () => chainObj,
    } as unknown as Editor;

    insertImagesAtRange(
      editor,
      [
        { name: "first.png", rel_path: "attachments/first.png" },
        { name: "second.png", rel_path: "attachments/second.png" },
      ],
      { from: 7, to: 12 },
    );

    expect(insertContentAt).toHaveBeenCalledTimes(1);
    expect(insertContentAt).toHaveBeenCalledWith(
      { from: 7, to: 12 },
      [
        { type: "image", attrs: { alt: "first.png", relPath: "attachments/first.png", width: "40%" } },
        { type: "image", attrs: { alt: "second.png", relPath: "attachments/second.png", width: "40%" } },
      ],
    );
  });
});

function paragraphsWithImages(ed: Editor) {
  const json = ed.getJSON();
  return (json.content ?? []).map((blk) => ({
    type: blk.type,
    images: ((blk.content ?? []) as { type?: string; attrs?: { alt?: string } }[])
      .filter((n) => n.type === "image")
      .map((n) => n.attrs?.alt),
  }));
}

describe("multi-image batch & adjacent-paragraph insertion (real TipTap, W3 Q2)", () => {
  it("insertImagesAtPos puts all dropped images in a SINGLE paragraph in order", () => {
    const ed = createMarkdownEditor("", true);
    try {
      insertImagesAtPos(
        ed,
        [
          { name: "a.png", rel_path: "a.png" },
          { name: "b.png", rel_path: "b.png" },
          { name: "c.png", rel_path: "c.png" },
        ],
        1,
      );
      expect(paragraphsWithImages(ed)).toEqual([
        { type: "paragraph", images: ["a.png", "b.png", "c.png"] },
      ]);
    } finally {
      ed.destroy();
    }
  });

  it("insertImageAtPos at the doc/block boundary beside an existing image snaps into that paragraph", () => {
    const ed = createMarkdownEditor("![one](one.png){width=40%}", true);
    try {
      insertImageAtPos(ed, { name: "two.png", rel_path: "two.png" }, ed.state.doc.content.size);
      expect(paragraphsWithImages(ed)).toEqual([
        { type: "paragraph", images: ["one", "two.png"] },
      ]);
    } finally {
      ed.destroy();
    }
  });

  it("insertImagesAtPos wraps multi-image drops into ONE new paragraph even after a non-paragraph block (<hr>)", () => {
    const ed = createMarkdownEditor("intro\n\n---", true);
    try {
      insertImagesAtPos(
        ed,
        [
          { name: "a.png", rel_path: "a.png" },
          { name: "b.png", rel_path: "b.png" },
        ],
        ed.state.doc.content.size,
      );
      expect(paragraphsWithImages(ed).pop()).toEqual({
        type: "paragraph",
        images: ["a.png", "b.png"],
      });
    } finally {
      ed.destroy();
    }
  });

  it("insertImagesAtRange at a collapsed caret after an existing image keeps all 3 in ONE paragraph", () => {
    const ed = createMarkdownEditor("![one](one.png){width=40%}", true);
    try {
      const end = ed.state.doc.content.size;
      insertImagesAtRange(
        ed,
        [
          { name: "two.png", rel_path: "two.png" },
          { name: "three.png", rel_path: "three.png" },
        ],
        { from: end, to: end },
      );
      expect(paragraphsWithImages(ed)).toEqual([
        { type: "paragraph", images: ["one", "two.png", "three.png"] },
      ]);
    } finally {
      ed.destroy();
    }
  });
});
