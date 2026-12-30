import { describe, expect, it } from "vitest";
import { onePageReport, sheetFacts } from "./blockTemplates";

const body = JSON.stringify({ v: 1, cells: { A1: { raw: "월" }, C4: { raw: "9" }, B2: { raw: "" } }, charts: [{ id: "c1" }, { id: "c2" }, { id: "c3" }] });

describe("한 장 보고서 템플릿", () => {
  it("사용 범위·차트(최대 2)를 읽는다", () => {
    expect(sheetFacts(body)).toEqual({ range: "A1:C4", charts: ["c1", "c2"] });
    expect(sheetFacts("깨짐")).toBeNull();
    expect(sheetFacts(JSON.stringify({ cells: {} }))).toBeNull();
  });
  it("범위가 블록 상한(26열·50행)을 넘으면 자른다", () => {
    const big = JSON.stringify({ cells: { AZ99: { raw: "1" } } });
    expect(sheetFacts(big)?.range).toBe("A1:Z50");
  });
  it("차트·표 블록과 제목을 만들고, 이름의 위험 글자는 걷어낸다", () => {
    const html = onePageReport({ id: "s-1", name: "매출 <표> (1)" }, { range: "A1:C4", charts: ["c1"] });
    expect(html).toContain("show: chart\nchart: c1");
    expect(html).toContain("range: A1:C4");
    expect(html).toContain("sheet: 매출 &lt;표&gt;  1 (s-1)");
    expect(html).toContain("<h1>매출 &lt;표&gt; (1)</h1>");
    // 되돌린 글이 Rust 파서가 받는 형식인지는 resolve 경로 테스트가 본다 — 여기서는 요소로 갈라지지 않음만.
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    expect(tpl.content.querySelector("[data-b] 표")).toBeNull();
    expect(tpl.content.querySelector("[data-b]")?.textContent).toContain("sheet: 매출 <표>  1 (s-1)");
  });
});
