import { describe, expect, it } from "vitest";
import { bidOf, parseHtmlAnchor, plantBid } from "./htmlAnchors";

import { sanitizeHtmlSection } from "../components/html/sanitizeHtml";

describe("htmlAnchors", () => {
  it("data-bid 는 sanitizer 를 지나도 살아 있다(화면에서 찾을 수 있어야 한다)", () => {
    const clean = sanitizeHtmlSection('<h1 data-bid="ab12">제목</h1><h2 data-bid="cd34">둘</h2>').html;
    expect(clean).toContain('data-bid="ab12"');
    expect(clean).toContain('data-bid="cd34"');
  });
  const page = '<h1>가</h1><p>본문</p><h2 class="x">나</h2>';
  it("제목에 data-bid 를 한 번만 심고 본문 나머지는 그대로 둔다", () => {
    const a = plantBid(page, 1)!;
    expect(a.source).toMatch(/<h2 class="x" data-bid="[\w-]+">나<\/h2>/);
    expect(a.source.startsWith("<h1>가</h1><p>본문</p>")).toBe(true);
    const again = plantBid(a.source, 1)!;
    expect(again.source).toBe(a.source); // 멱등
    expect(again.anchor).toBe(a.anchor);
    expect(plantBid(page, 5)).toBeNull();
  });
  it("앵커를 가른다", () => {
    const p = plantBid(page, 1)!;
    const bid = bidOf(p.source.slice(p.source.indexOf('class="x"') - 4))!;
    expect(parseHtmlAnchor(p.anchor)).toEqual({ bid, index: 1 });
    expect(parseHtmlAnchor("h-0")).toEqual({ bid: null, index: 0 });
    expect(parseHtmlAnchor("zzz")).toBeNull();
  });
});
