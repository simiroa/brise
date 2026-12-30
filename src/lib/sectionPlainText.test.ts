import { describe, expect, it } from "vitest";
import { joinSectionsText, sectionPlainText } from "./sectionPlainText";

describe("sectionPlainText", () => {
  it("HTML 계열은 style·script 를 빼고 글만, text 는 그대로", () => {
    const html = "<style>.a{color:red}</style><h1>제목</h1><script>x()</script><p>본문  <b>굵게</b></p>";
    expect(sectionPlainText({ kind: "page", body_md: html })).toBe("제목본문 굵게");
    expect(sectionPlainText({ kind: "text", body_md: "<b>그대로</b>" })).toBe("<b>그대로</b>");
  });
  it("여러 섹션을 이어 붙인다", () => {
    expect(joinSectionsText([{ kind: "text", body_md: "a" }, { kind: "slide", body_md: "<p>b</p>" }])).toBe("a\n\nb");
  });
});
