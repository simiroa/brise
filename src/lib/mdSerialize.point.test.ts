import { describe, expect, it } from "vitest";
import { Editor, type Extensions } from "@tiptap/core";
import { createMarkdownSchemaExtensions, findPointText, MARKDOWN_SET_CONTENT_OPTIONS, mdSerializeEditor } from "./mdSerialize";
import { PREVIEW_EXTENSIONS } from "./editorExtensions";
import { createMobileSchemaExtensions } from "../mobile/mobileEditorExtensions";

// 포인트 마크(data-point) — 각주·날짜 섬과 같은 왕복 보증(PLAN-2026-12-07-points P1). 픽스처는 합성.
function roundTrip(md: string, extensions: Extensions): string {
  const ed = new Editor({ extensions, content: "" });
  try {
    ed.commands.setContent(md, MARKDOWN_SET_CONTENT_OPTIONS);
    return mdSerializeEditor(ed);
  } finally {
    ed.destroy();
  }
}

const CASES = [
  "앞 <span data-point=\"ab12cd34\">찍은 구절</span> 뒤",
  "<span data-point=\"x1\">**굵게** 와 *기울임*</span> 이어서",
  "<span data-point=\"p1\">첫</span> 그리고 <span data-point=\"p2\">둘째</span>",
];

describe("data-point 왕복", () => {
  for (const [name, ext] of [
    ["헤드리스", () => createMarkdownSchemaExtensions()],
    ["라이브/프리뷰", () => PREVIEW_EXTENSIONS],
    ["모바일", () => createMobileSchemaExtensions()],
  ] as const) {
    it(`${name} 스키마에서 body_md 가 그대로 돌아온다(여러 번 저장해도 안 불어난다)`, () => {
      for (const md of CASES) {
        const once = roundTrip(md, ext());
        expect(once).toBe(md);
        expect(roundTrip(once, ext())).toBe(once);
      }
    });
  }

  it("마크를 입히면 span 섬으로 직렬화되고, 다시 열면 같은 id 의 마크다", () => {
    const ed = new Editor({ extensions: PREVIEW_EXTENSIONS, content: "<p>가나다라</p>" });
    try {
      ed.chain().setTextSelection({ from: 2, to: 4 }).setMark("point", { id: "zz99" }).run();
      expect(mdSerializeEditor(ed)).toBe('가<span data-point="zz99">나다</span>라');
    } finally {
      ed.destroy();
    }
  });
});

describe("findPointText", () => {
  it("span 의 글을 돌려주고(서식·엔티티 제거), 없으면 null", () => {
    const body = '앞 <span data-point="a1">**중요** &amp; 값</span> 뒤 <span data-point="a2">다른</span>';
    expect(findPointText(body, "a1")).toBe("중요 & 값");
    expect(findPointText(body, "a2")).toBe("다른");
    expect(findPointText(body, "nope")).toBeNull();
    expect(findPointText("본문만", "a1")).toBeNull();
  });
  it("안에 든 다른 span 섬(색 글자)도 닫는 태그를 맞춘다", () => {
    const body = '<span data-point="a1">가 <span style="color: red">나</span> 다</span> 끝';
    expect(findPointText(body, "a1")).toBe("가 나 다");
  });
});
