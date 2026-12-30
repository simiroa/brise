import { describe, expect, it } from "vitest";
import { countRemoteImages } from "./htmlRemoteImages";

describe("countRemoteImages", () => {
  it("counts http, https, and protocol-relative img src values", () => {
    const html = [
      `<img src="https://a.test/1.png">`,
      `<IMG alt='x' SRC='HTTP://b.test/2.jpg'>`,
      `<img src=//cdn.test/3.webp width=10>`,
      `<img src="att:local_1">`,
      `<img src="data:image/png;base64,AAA">`,
      `<img src="images/local.png">`,
    ].join("\n");
    expect(countRemoteImages(html)).toBe(3);
  });

  it("ignores comments, scripts, and styles", () => {
    const html = [
      `<!-- <img src="https://ignored.test/1.png"> -->`,
      `<script>const s = '<img src="https://ignored.test/2.png">';</script>`,
      `<style>.bg { content: "<img src='https://ignored.test/3.png'>"; }</style>`,
      `<img src="https://real.test/ok.png">`,
    ].join("\n");
    expect(countRemoteImages(html)).toBe(1);
  });

  it("returns 0 for empty or local-only html", () => {
    expect(countRemoteImages("")).toBe(0);
    expect(countRemoteImages("<p>글만</p>")).toBe(0);
    expect(countRemoteImages(`<img src="att:abc">`)).toBe(0);
  });
});
