import { describe, expect, it } from "vitest";
import { pageHeadings } from "./htmlOutline";

describe("pageHeadings", () => {
  it("h1~h3 를 순서대로, 스크립트 안의 글자는 제외", () => {
    const r = pageHeadings("<h1>개요</h1><p>x</p><h2>세부</h2><script>var a='<h1>가짜</h1>'</script><h4>무시</h4>");
    expect(r).toEqual([{ level: 1, text: "개요" }, { level: 2, text: "세부" }]);
  });
});
