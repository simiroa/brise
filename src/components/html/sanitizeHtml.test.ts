import { describe, expect, it, vi } from "vitest";
import {
  HTML_META_CSP,
  HTML_SANDBOX_ATTR,
  HTML_SECTION_MAX_BYTES,
  buildSrcdocDocument,
  collectAttIds,
  sanitizeCss,
  sanitizeHtmlSection,
  substituteAttRefs,
} from "./sanitizeHtml";
import { HTML_FAMILY_KINDS } from "../../lib/sectionKind";

vi.mock("../../lib/diag", () => ({
  reportFallback: vi.fn(),
}));

describe("HTML section security invariants (안 B)", () => {
  it("pins sandbox to allow-same-origin ONLY and strictly forbids allow-scripts", () => {
    const tokens = HTML_SANDBOX_ATTR.split(/\s+/).filter(Boolean);
    expect(tokens).toEqual(["allow-same-origin"]);
    expect(tokens).not.toContain("allow-scripts");
    expect(tokens).not.toContain("allow-forms");
    expect(tokens).not.toContain("allow-popups");
    expect(tokens).not.toContain("allow-top-navigation");
    expect(tokens).not.toContain("allow-modals");
  });

  it("pins strengthened meta CSP directives", () => {
    expect(HTML_META_CSP).toContain("default-src 'none'");
    expect(HTML_META_CSP).toContain("img-src data: blob:");
    expect(HTML_META_CSP).toContain("style-src 'unsafe-inline'");
    expect(HTML_META_CSP).toContain("font-src data:");
    expect(HTML_META_CSP).toContain("form-action 'none'");
    expect(HTML_META_CSP).toContain("base-uri 'none'");
  });

  it("strips scripts, event handlers, dangerous tags, a[href], external URLs, and CSS @import/url()", () => {
    const raw = [
      `<style>@import url("https://evil.test/a.css"); body { background: url("https://evil.test/b.png"); color: var(--text); }</style>`,
      `<link rel="stylesheet" href="https://evil.test/c.css">`,
      `<meta http-equiv="refresh" content="0;url=https://evil.test">`,
      `<script>alert(1)</script>`,
      `<iframe src="https://evil.test"></iframe>`,
      `<form action="https://evil.test"><button>Go</button></form>`,
      `<a href="https://evil.test/phish" target="_blank">Link Text</a>`,
      `<img src="https://evil.test/track.png" onerror="alert(2)">`,
      `<img src="att:att_01" alt="차트">`,
      `<div style="background-image:url(https://evil.test/s.png); padding: 8px">Box</div>`,
      `<svg><script>alert(3)</script><rect width="10" height="10"></rect></svg>`,
    ].join("\n");

    const res = sanitizeHtmlSection(raw);
    expect(res.truncated).toBe(false);
    expect(res.strippedCount).toBeGreaterThan(0);

    // Dangerous elements & exfiltration vectors removed
    expect(res.html).not.toContain("<script");
    expect(res.html).not.toContain("onerror");
    expect(res.html).not.toContain("<iframe");
    expect(res.html).not.toContain("<form");
    expect(res.html).not.toContain("<link");
    expect(res.html).not.toContain("<meta");
    expect(res.html).not.toContain("@import");
    expect(res.html).not.toContain("evil.test");
    expect(res.html).not.toContain("href=");
    expect(res.html).not.toContain("target=");

    // Safe presentation, att: ref, and link text preserved
    expect(res.html).toContain("<style>");
    expect(res.html).toContain("color: var(--text)");
    expect(res.html).toContain('src="att:att_01"');
    expect(res.html).toContain("Link Text");
    expect(res.html).toContain("padding: 8px");
    expect(res.html).toContain("<rect");
  });

  it("blocks SVG data URIs while allowing safe raster data:image/ URIs in CSS", () => {
    const safePng = "data:image/png;base64,AAAA";
    const svgXss = "data:image/svg+xml;base64,PHN2Zz4=";
    const out = sanitizeCss(`a{background:url("${safePng}")} b{background:url("${svgXss}")}`);
    expect(out.css).toContain(safePng);
    expect(out.css).not.toContain("svg+xml");
    expect(out.stripped).toBe(1);
  });

  it("enforces 512KB max body cap and signals truncated fallback", () => {
    const oversized = "a".repeat(HTML_SECTION_MAX_BYTES + 1);
    const res = sanitizeHtmlSection(oversized);
    expect(res.truncated).toBe(true);
    expect(res.html).toBe("");
  });

  it("extracts unique valid att:<id> refs and substitutes blob: URLs or fallback placeholders", () => {
    const html = `<img src="att:id_1" alt="첫 그림"><img src="att:id_1"><img src="att:missing" alt="없음"><img src="att:../bad">`;
    expect(collectAttIds(html)).toEqual(["id_1", "missing"]);

    const map = new Map<string, string>([["id_1", "blob:http://localhost/uuid-1"]]);
    const out = substituteAttRefs(html, map, "이미지 없음");
    expect(out).toContain('src="blob:http://localhost/uuid-1"');
    expect(out).toContain('loading="lazy"');
    expect(out).toContain('class="brise-att-ph">[없음]</span>');
    expect(out).not.toContain("att:missing");
  });

  it("wraps srcdoc with meta CSP and in-place theme style tag", () => {
    const doc = buildSrcdocDocument("<p>hello</p>", ":root{color-scheme:dark}");
    // 작성자 스타일이 앱 기본값을 이기는 구조(W-A): 테마 변수 → 기본 리셋 → 작성자(body) 순서, 기본 리셋에 !important 없음.
    expect(doc.indexOf('id="__brise_theme"')).toBeLessThan(doc.indexOf("box-sizing"));
    expect(doc.indexOf("box-sizing")).toBeLessThan(doc.indexOf("<p>hello</p>"));
    expect(doc.slice(doc.indexOf("<style>"), doc.indexOf("</head>"))).not.toContain("!important");
    expect(doc).toContain(`http-equiv="Content-Security-Policy" content="${HTML_META_CSP}"`);
    expect(doc).toContain('<style id="__brise_theme">:root{color-scheme:dark}</style>');
    expect(doc).toContain("<body><p>hello</p></body>");
  });

  it("표 병합(colspan·rowspan)은 살린다", () => {
    const out = sanitizeHtmlSection('<table><tr><td colspan="3" rowspan="2" width="40" align="right" onclick="x()">a</td></tr></table>').html;
    expect(out).toContain('colspan="3"');
    expect(out).toContain('rowspan="2"');
    expect(out).toContain('align="right"');
    expect(out).not.toContain("onclick");
  });

  it("종류별 기본 프로필: 페이지=명시도 0 기본", () => {
    const base = (k: "page") => buildSrcdocDocument("<p>x</p>", "", k);
    expect(base("page")).toContain(":where(html,body)");
    expect(base("page")).not.toMatch(/th,td\{[^}]*border/);
    expect(base("page")).not.toContain("@page");
  });

  it.each(HTML_FAMILY_KINDS)("applies sanitizeHtmlSection safely for kind=%s", () => {
    const raw = `<section><style>@import url("https://evil.test/x.css");</style><script>alert(1)</script><a href="https://evil.test">go</a><img src="https://evil.test/a.png"><img src="att:a1"></section>`;
    const res = sanitizeHtmlSection(raw);
    expect(res.html).not.toContain("<script");
    expect(res.html).not.toContain("@import");
    expect(res.html).not.toContain("href=");
    expect(res.html).not.toContain("evil.test");
    expect(res.html).toContain('src="att:a1"');
  });
});
