import { describe, expect, it } from "vitest";
import { cleanPageResult, pageResultWarnings , pageBlockCatalog } from "./pageAiResult";
import { buildPageAiPrompt } from "../../stores/aiPrompts";

describe("pageAiResult", () => {
  it("코드 펜스를 벗긴다", () => {
    expect(cleanPageResult("```html\n<p>hi</p>\n```")).toBe("<p>hi</p>");
    expect(cleanPageResult("<p>hi</p>")).toBe("<p>hi</p>");
  });
  it("스크립트·이벤트 속성·외부 주소는 안내 대상", () => {
    expect(pageResultWarnings("<script>x()</script>")).toContain("ai.page_result_stripped");
    expect(pageResultWarnings('<p onclick="x()">a</p>')).toContain("ai.page_result_stripped");
    expect(pageResultWarnings('<img src="https://e.com/a.png">')).toContain("ai.page_result_stripped");
    expect(pageResultWarnings("<div style=\"background:url(https://e.com/a.png)\">a</div>")).toContain("ai.page_result_stripped");
  });
  it("깨끗한 결과와 att: 이미지는 안내 없음", () => {
    expect(pageResultWarnings('<p>hi</p><img src="att:abc">')).toEqual([]);
  });
  it("512KB 초과는 크기 안내", () => {
    expect(pageResultWarnings("a".repeat(512 * 1024 + 1))).toContain("ai.page_result_too_large");
  });
});

describe("K6 데이터 블록 — AI 에게 주는 참조 목록·규칙", () => {
  it("이 노트의 시트(차트 포함)와 글 섹션만 나열하고, 다른 kind 는 뺀다", () => {
    const cat = pageBlockCatalog([
      { id: "s1", name: "매출표", kind: "sheet", body_md: JSON.stringify({ charts: [{ id: "c1", title: "월별" }, { id: "c2" }] }) },
      { id: "s2", name: "깨진표", kind: "sheet", body_md: "깨짐" },
      { id: "t1", name: "요약", kind: "text", body_md: "x" },
      { id: "d1", name: "관계도", kind: "diagram", body_md: "{}" },
      { id: "p1", name: "페이지", kind: "page", body_md: "<p/>" },
    ]);
    expect(cat).toContain('- 시트 매출표 (s1) — 차트: c1 "월별", c2');
    expect(cat).toContain("- 시트 깨진표 (s2)");
    expect(cat).toContain("- 글 섹션 요약 (t1)");
    expect(cat).not.toContain("관계도");
    expect(cat).not.toContain("페이지");
    expect(pageBlockCatalog([])).toBe("");
  });
  it("출처 한 줄은 머리줄에 한 번만 붙고, 없으면 머리줄 그대로", () => {
    const secs = [{ id: "t1", name: "요약", kind: "text", body_md: "x" }];
    const prov = "출처: 외부 수집 · 미확인 · 3개월 전 기준";
    const cat = pageBlockCatalog(secs, prov);
    expect(cat.split("\n")[0]).toBe(`[이 노트에서 참조할 수 있는 데이터] ${prov}`);
    expect(cat.split(prov).length).toBe(2);
    expect(pageBlockCatalog(secs, null).split("\n")[0]).toBe("[이 노트에서 참조할 수 있는 데이터]");
    expect(pageBlockCatalog([], prov)).toBe("");
  });
  it("포인트는 id 와 함께 나열되고(페이지 앵커·남의 종류는 제외) 한 줄 요약이 뒤에 붙는다", () => {
    const secs = [{ id: "t1", name: "요약", kind: "text", body_md: "x" }];
    const attachments = [
      { kind: "bookmark", name: "매출", url: "s1#pt-a1b2c3d4" },
      { kind: "bookmark", name: "페이지", url: "p1#h-2" },
      { kind: "link", name: "링크", url: "https://x.com/#pt-zzzz" },
    ];
    const cat = pageBlockCatalog(secs, null, { attachments, line: "포인트: 매출(시트)=1,200" });
    expect(cat).toContain("- 포인트 매출 (a1b2c3d4)");
    expect(cat).not.toContain("페이지 (");
    expect(cat).not.toContain("zzzz");
    expect(cat.endsWith("포인트: 매출(시트)=1,200")).toBe(true);
    expect(pageBlockCatalog(secs, null, { attachments: [], line: "포인트: x" })).not.toContain("포인트:");
    expect(buildPageAiPrompt("", "요청")).toContain("view: point");
  });
  it("목록은 입력 상한에 여유를 남기도록 잘린다", () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ id: `s${i}`, name: "시트".repeat(10), kind: "sheet", body_md: "{}" }));
    expect(pageBlockCatalog(many).length).toBeLessThanOrEqual(1500);
  });
  it("모든 페이지 프롬프트(만들기·수정)에 블록 규칙이 들어간다", () => {
    for (const html of ["", "<p>x</p>"]) {
      const p = buildPageAiPrompt(html, "요청");
      expect(p).toContain("data-b=");
      expect(p).toContain("view: sheet");
      expect(p).toContain("show: chart");
      expect(p).toContain("숫자를 직접 쓰지 말고");
    }
  });
});
