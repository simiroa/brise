import { describe, expect, it, vi } from "vitest";

vi.mock("../../../lib/invoke", () => ({ call: vi.fn(), callSilent: vi.fn(), flushAll: vi.fn(), emitNotice: vi.fn() }));

import koTools from "../../../i18n/ko/htmlTools.json";
import enTools from "../../../i18n/en/htmlTools.json";
import frTools from "../../../i18n/fr/htmlTools.json";
import { sanitizeHtmlSection } from "../sanitizeHtml";
import { HTML_TEMPLATES, buildTemplateHtml } from "./index";
import type { Tr } from "./shared";

const dicts: Record<string, Record<string, string>> = { ko: koTools, en: enTools, fr: frTools };
const trFor = (loc: string): Tr => (key, params) =>
  (dicts[loc][key.replace("htmlTools.", "")] ?? `MISSING:${key}`).replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(params?.[k] ?? ""));

const baseline = sanitizeHtmlSection("<div>x</div>").strippedCount;

describe("HTML 시작 템플릿 6개", () => {
  it("6개이고 이름·설명 문구가 세 언어에 다 있다", () => {
    expect(HTML_TEMPLATES.map((x) => x.id)).toEqual(["compare", "report", "mockup", "intro", "timeline", "todo"]);
    for (const loc of Object.keys(dicts)) {
      for (const tpl of HTML_TEMPLATES) {
        expect(dicts[loc][tpl.nameKey.replace("htmlTools.", "")], `${loc}:${tpl.nameKey}`).toBeTruthy();
        expect(dicts[loc][tpl.descKey.replace("htmlTools.", "")], `${loc}:${tpl.descKey}`).toBeTruthy();
      }
    }
  });

  it.each(HTML_TEMPLATES.map((x) => [x.id, x] as const))("%s — 정화를 거쳐도 지워지는 것이 0개, 자리를 못 찾은 문구 없음", (_id, tpl) => {
    for (const loc of Object.keys(dicts)) {
      const html = buildTemplateHtml(tpl, trFor(loc));
      expect(html).not.toContain("MISSING:");
      expect(html).not.toMatch(/<script|<img|<a\s|url\(|@import|on\w+=|http/i);
      expect(html).not.toMatch(/font-weight:\s*(?!400|600)\d+/);
      const res = sanitizeHtmlSection(html);
      // jsdom 의 DOMPurify 는 아무것도 지울 게 없는 입력에도 1 을 센다(바탕값) — 그보다 더 지워졌으면 정화가 무언가를 벗긴 것이다.
      expect(res.strippedCount, `${loc}`).toBe(baseline);
      expect(res.html.replace(/\s+/g, "")).toBe(html.replace(/\s+/g, "").replace(/<\/?body>/g, ""));
      expect(res.truncated).toBe(false);
      expect(res.html).toContain("<style>");
      expect(res.html.length).toBeGreaterThan(200);
    }
  });
});
