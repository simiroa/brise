import { describe, expect, it } from "vitest";
import { mergeInto } from "./htmlMerge";

describe("mergeInto", () => {
  it("페이지 HTML 은 </body> 앞(없으면 끝)에 잇는다", () => {
    expect(mergeInto("page", "<p>a</p>", "page", "<p>b</p>")).toBe("<p>a</p>\n<p>b</p>");
    expect(mergeInto("page", "<html><body><p>a</p></body></html>", "page", "<p>b</p>")).toBe("<html><body><p>a</p>\n<p>b</p>\n</body></html>");
  });
  it("맞지 않는 조합은 null", () => {
    expect(mergeInto("slide", "<p>a</p>", "page", "<p>b</p>")).toBe("<p>a</p>\n<p>b</p>"); // 옛 slide 행은 page 처럼 이어진다
    expect(mergeInto("page", "<p/>", "text", "글")).toBeNull();
  });
});
