import { describe, expect, it } from "vitest";
import { movePage, pageCount, pageModeOf, removePage, splitPages } from "./pageOps";

const imgs = '<div class="doc-pages"><img src="att:a"><img src="att:b"><img src="att:c"></div>';
const srcs = (b: string) => [...new DOMParser().parseFromString(b, "text/html").querySelectorAll("img")].map((i) => i.getAttribute("src"));

describe("pageOps", () => {
  it("종류 판별", () => {
    expect(pageModeOf("slide", imgs)).toBe("image"); // 옛 slide 행도 page 와 같다
    expect(pageModeOf("page", imgs)).toBe("image");
    expect(pageModeOf("page", "<p>x</p>")).toBeNull();
  });
  it("쪽 그림 이동·삭제·분리", () => {
    expect(pageCount(imgs, "image")).toBe(3);
    expect(srcs(movePage(imgs, "image", 2, 0))).toEqual(["att:c", "att:a", "att:b"]);
    expect(srcs(removePage(imgs, "image", 0))).toEqual(["att:b", "att:c"]);
    const r = splitPages(imgs, "image", 2)!;
    expect(srcs(r.head)).toEqual(["att:a", "att:b"]);
    expect(srcs(r.tail)).toEqual(["att:c"]);
  });
});
