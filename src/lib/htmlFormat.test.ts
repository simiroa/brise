import { describe, expect, it } from "vitest";
import { formatHtml } from "./htmlFormat";

describe("formatHtml", () => {
  it("formats minified HTML and embedded CSS while preserving att: URLs and Korean text", async () => {
    const raw = `<style>body{color:var(--text);margin:0}.card{padding:8px}</style><div class="card"><h1>제목</h1><img src="att:att_123" alt="사진"><pre>  keep   spacing</pre></div>`;
    const formatted = await formatHtml(raw);
    expect(formatted).toContain("<style>\n  body {");
    expect(formatted).toContain("  margin: 0");
    expect(formatted).toContain(`<div class="card">\n  <h1>제목</h1>`);
    expect(formatted).toContain(`src="att:att_123"`);
    expect(formatted).toContain("<pre>  keep   spacing</pre>");
  });

  it("returns whitespace-only input unchanged", async () => {
    expect(await formatHtml("")).toBe("");
    expect(await formatHtml("   \n  ")).toBe("   \n  ");
  });
});
