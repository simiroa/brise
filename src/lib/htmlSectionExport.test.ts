import { describe, expect, it } from "vitest";
import type { Attachment } from "./commands.gen";
import { standaloneHtml } from "./htmlSectionExport";

const att = { id: "a1", name: "x.png", kind: "image", rel_path: "n/x.png", url: null, position: 0, size_bytes: 1 } as unknown as Attachment;

describe("standaloneHtml", () => {
  it("그림은 data-rel-path 로, 파일 없는 참조는 뺀다, 스크립트는 없다", () => {
    const out = standaloneHtml({ html: '<h1>제목</h1><img src="att:a1"><img src="att:gone"><script>alert(1)</script>', title: 'a"b', attachments: [att] });
    expect(out).toContain('data-rel-path="n/x.png"');
    expect(out).not.toContain("att:");
    expect(out).not.toContain("<script");
    expect(out).toContain("<title>a&quot;b</title>");
    expect(out.startsWith("<!doctype html>")).toBe(true);
  });
});
