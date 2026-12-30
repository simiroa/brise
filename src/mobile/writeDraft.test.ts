import { describe, it, expect } from "vitest";
import { buildNote, isEmptyDraft, newSection, sectionsFromNote, starterBody, titleFromBody } from "./writeDraft";

describe("titleFromBody", () => {
  it("서식 기호를 걷은 첫 줄 — 제목·인용·목록·체크박스", () => {
    expect(titleFromBody("# 회의록\n본문")).toBe("회의록");
    expect(titleFromBody("\n\n> 인용 한 줄")).toBe("인용 한 줄");
    expect(titleFromBody("- [ ] 우유 사기\n- 빵")).toBe("우유 사기");
    expect(titleFromBody("**굵게** 시작")).toBe("굵게 시작");
    expect(titleFromBody("   \n  ")).toBe("");
  });
  it("80자로 자른다", () => expect(titleFromBody("가".repeat(200)).length).toBe(80));
});

describe("buildNote — 섹션이 하나면 단일 본문, 아니면 sections", () => {
  const d = new Date(2026, 11, 2, 9, 30);
  it("글 섹션 하나(이름 없음): bodyMd · 제목 칸이 우선, 비면 본문 첫 줄 · 노트북 id·적은 날 포함", () => {
    expect(buildNote({ workspaceId: "w", title: " ", sections: [newSection("text", "안녕\n둘째")], createdAt: d })).toEqual({
      title: "안녕", bodyMd: "안녕\n둘째", year: 2026, month: 12, day: 2, workspaceId: "w",
    });
    expect(buildNote({ title: "직접", sections: [newSection("text", "x")], createdAt: d }).title).toBe("직접");
  });
  it("섹션이 둘 이상이거나 이름이 있으면 sections(순서·kind·이름 보존), bodyMd 는 없다", () => {
    const n = buildNote({ title: "", sections: [newSection("text", "# 첫 글"), newSection("diagram", "{}", "관계"), newSection("sheet", "s")], createdAt: d, folderId: "f" });
    expect(n.bodyMd).toBeUndefined();
    expect(n.sections).toEqual([{ kind: "text", body: "# 첫 글" }, { kind: "diagram", title: "관계", body: "{}" }, { kind: "sheet", body: "s" }]);
    expect(n.title).toBe("첫 글"); // 첫 글 섹션의 첫 줄
    expect(n.folderId).toBe("f");
    expect(buildNote({ title: "", sections: [newSection("text", "a", "이름")], createdAt: d }).sections).toEqual([{ kind: "text", title: "이름", body: "a" }]);
  });
  it("셸 초안으로 다시 열면 같은 섹션이 된다", () => {
    const n = buildNote({ title: "", sections: [newSection("text", "a"), newSection("sheet", "s", "표")], createdAt: d });
    expect(sectionsFromNote(n).map((s) => [s.kind, s.title, s.body])).toEqual([["text", "", "a"], ["sheet", "표", "s"]]);
    expect(sectionsFromNote({ bodyMd: "단일" }).map((s) => s.body)).toEqual(["단일"]);
  });
});

describe("isEmptyDraft / starterBody", () => {
  it("제목·글·첨부·비글 섹션이 없으면 빈 초안", () => {
    expect(isEmptyDraft(" ", [newSection("text", "\n ")])).toBe(true);
    expect(isEmptyDraft("", [newSection()], 1)).toBe(false);
    expect(isEmptyDraft("t", [newSection()])).toBe(false);
    expect(isEmptyDraft("", [newSection(), newSection("diagram", starterBody("diagram"))])).toBe(false);
  });
  it("관계도·시트 시작 본문은 데스크톱 함수가 만든 비어 있지 않은 직렬화", () => {
    expect(starterBody("diagram").length).toBeGreaterThan(2);
    expect(starterBody("sheet").length).toBeGreaterThan(2);
  });
});
