import DOMPurify from "dompurify";
import { reportFallback } from "../../lib/diag";
import { CANVAS_BASE, THEME_COLOR, type Theme } from "../../lib/appearance";
import type { HtmlFamilyKind } from "../../lib/sectionKind";

/** 본문 바이트 상한(PLAN-2026-12-04-html-section §5.1 — DoS·렌더 지연 방지). */
export const HTML_SECTION_MAX_BYTES = 512 * 1024;

/**
 * 안 B 확정(2026-12-04 오너 결정): `sandbox="allow-same-origin"` 만 허용하고 `allow-scripts` 는
 * **절대 포함하지 않는다**(단위 테스트 고정). 둘이 합쳐지면 iframe 이 자기 sandbox 속성을 지우고
 * 탈출할 수 있으므로 이 상수를 절대 넓히지 않는다.
 *
 * 참고: 첨부 `.html` 파일 미리보기(`DocPreview.tsx`)는 sanitizer/메타 CSP 를 거치지 않는 `src=`
 * 로드이므로 기존 `sandbox=""` 를 유지한다. 이 상수는 sanitizer + 메타 CSP 를 통과한 `srcdoc` 전용이다.
 */
export const HTML_SANDBOX_ATTR = "allow-same-origin" as const;

/**
 * 데스크톱·모바일 공통 주입 메타 CSP(P0 실측 반영):
 * - `default-src 'none'`: 외부/동일출처 스크립트·fetch·미디어·폰트·프레임 전면 차단
 * - `img-src data: blob:`: 부모가 치환한 `blob:` 및 허용된 `data:image/` 만 허용
 * - `style-src 'unsafe-inline'`: 문서 내 `<style>` 및 인라인 스타일 허용(외부 `@import`/`url()` 은 sanitizer 가 제거)
 * - `font-src data:`: 외부 웹폰트 차단
 * - `form-action 'none'; base-uri 'none'`: `default-src` 가 덮지 않는 폼·`<base>` 방어 심화(P0 F1/F2 실측)
 */
export const HTML_META_CSP =
  "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'";

const FORBID_TAGS = [
  "script",
  "iframe",
  "object",
  "embed",
  "form",
  "link",
  "meta",
  "base",
  "applet",
  "frame",
  "frameset",
  "noscript",
];

// att:<id> 또는 안전한 래스터 data:image/ 만 허용(외부 http/https/javascript/svg data URI 차단).
const ALLOWED_URI_RE = /^(?:att:[A-Za-z0-9_-]+|data:image\/(?:png|jpe?g|gif|webp|avif);base64,[A-Za-z0-9+/=]+)$/i;

const CSS_COMMENTS = /\/\*[\s\S]*?\*\//g;
const CSS_AT_IMPORT = /@import\b[^;]*(?:;|$)/gi;
const CSS_AT_CHARSET = /@charset\b[^;]*(?:;|$)/gi;
const CSS_DANGEROUS_EXPR = /(?:expression\s*\(|-moz-binding\s*:|behavior\s*:)/gi;
const CSS_URL_RE = /url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi;
const SAFE_DATA_IMG_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/i;

/** `<style>`·`[style]` 내부의 외부 요청(`@import`, 외부 `url()`)과 레거시 표현식을 제거한다. */
export function sanitizeCss(css: string): { css: string; stripped: number } {
  let stripped = 0;
  let out = css.replace(CSS_COMMENTS, "");
  out = out.replace(CSS_AT_IMPORT, () => {
    stripped += 1;
    return "";
  });
  out = out.replace(CSS_AT_CHARSET, () => {
    stripped += 1;
    return "";
  });
  out = out.replace(CSS_DANGEROUS_EXPR, () => {
    stripped += 1;
    return "/*blocked*/";
  });
  out = out.replace(CSS_URL_RE, (_m, a: string | undefined, b: string | undefined, c: string | undefined) => {
    const raw = (a ?? b ?? c ?? "").trim();
    if (SAFE_DATA_IMG_RE.test(raw)) return `url("${raw}")`;
    stripped += 1;
    return "none";
  });
  return { css: out, stripped };
}

export interface SanitizeHtmlResult {
  html: string;
  strippedCount: number;
  truncated: boolean;
}

/**
 * HTML 섹션 본문을 렌더용으로 정화한다(저장 원문은 건드리지 않는다).
 * - P0 실측 반영: DOMPurify 기본값은 `<style>`·`att:` 를 지우고, `<style>` 허용 시 `@import`·`url()` 을 통과시키며,
 *   `a[href]` 를 남긴다(모바일 `/app` 은 부모 `frame-src` 가 없어 `href` 제거가 유일한 방어선).
 *   따라서 `FORCE_BODY: true`, `ADD_TAGS: ['style']`, `ALLOWED_URI_REGEXP`, CSS 필터·`a[href]` 제거 훅을 모두 건다.
 */
export function sanitizeHtmlSection(raw: string): SanitizeHtmlResult {
  const byteLen = new TextEncoder().encode(raw).byteLength;
  if (byteLen > HTML_SECTION_MAX_BYTES) {
    reportFallback("html-section", "body_too_large", `${byteLen}`);
    return { html: "", strippedCount: 0, truncated: true };
  }

  let stripped = 0;
  DOMPurify.addHook("uponSanitizeElement", (node, data) => {
    const tag = (data.tagName || "").toLowerCase();
    if (FORBID_TAGS.includes(tag)) {
      stripped += 1;
      return;
    }
    if (tag === "style" && node.textContent) {
      const res = sanitizeCss(node.textContent);
      node.textContent = res.css;
      stripped += res.stripped;
    }
  });
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    const el = node as Element;
    if (el.tagName === "A" || el.tagName === "a") {
      if (el.hasAttribute("href")) {
        el.removeAttribute("href");
        stripped += 1;
      }
      el.removeAttribute("target");
      el.removeAttribute("rel");
      el.removeAttribute("download");
    }
    if (typeof el.hasAttribute === "function" && el.hasAttribute("style")) {
      const res = sanitizeCss(el.getAttribute("style") ?? "");
      if (res.stripped > 0) {
        el.setAttribute("style", res.css);
        stripped += res.stripped;
      }
    }
    if (typeof el.hasAttribute === "function" && el.hasAttribute("xlink:href")) {
      el.removeAttribute("xlink:href");
      stripped += 1;
    }
  });

  try {
    const html = DOMPurify.sanitize(raw, {
      WHOLE_DOCUMENT: false,
      FORCE_BODY: true,
      ADD_TAGS: ["style"],
      // 값이 URI 가 아닌 표현 속성 — 커스텀 ALLOWED_URI_REGEXP(att:/data:image 만)가 모든 속성 값에 걸려 colspan="3" 같은 평범한 값이 조용히 지워졌다
      // (양식의 칸 합치기·열 너비·정렬이 풀림). URI_SAFE 로 올리면 값 검사를 건너뛰되 이벤트 속성(on*)은 여전히 별도로 막힌다.
      ADD_URI_SAFE_ATTR: ["colspan", "rowspan", "width", "height", "align", "valign", "start", "viewBox", "viewbox", "preserveAspectRatio", "d", "fill", "stroke", "stroke-width", "vector-effect"],
      FORBID_TAGS,
      ALLOWED_URI_REGEXP: ALLOWED_URI_RE,
    });
    const removedByPurify = DOMPurify.removed?.length ?? 0;
    const totalStripped = stripped + removedByPurify;
    if (totalStripped > 0) {
      reportFallback("html-section", "sanitized_items", String(totalStripped));
    }
    return { html, strippedCount: totalStripped, truncated: false };
  } catch {
    reportFallback("html-section", "sanitize_failed");
    return { html: "", strippedCount: 0, truncated: false };
  } finally {
    DOMPurify.removeAllHooks();
  }
}

const ATT_PREFIX = "att:";
const ATT_ID_RE = /^[A-Za-z0-9_-]+$/;

/** 정화된 HTML 안의 고유 `att:<id>` 첨부 ID 목록을 문서 순서로 추출한다(inert `<template>` 사용). */
export function collectAttIds(sanitizedHtml: string): string[] {
  if (!sanitizedHtml.includes(ATT_PREFIX)) return [];
  const tpl = document.createElement("template");
  tpl.innerHTML = sanitizedHtml;
  const seen = new Set<string>();
  const out: string[] = [];
  tpl.content.querySelectorAll("img[src]").forEach((img) => {
    const src = (img.getAttribute("src") ?? "").trim();
    if (!src.startsWith(ATT_PREFIX)) return;
    const id = src.slice(ATT_PREFIX.length);
    if (ATT_ID_RE.test(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  });
  return out;
}

/**
 * `att:<id>` 참조를 부모가 준비한 `blob:` URL 로 치환한다(inert `<template>` 위에서 가공 —
 * 이 단계에서 네트워크/이미지 로드가 일어나지 않는다). 없거나 실패한 첨부는 상태 문구 자리표시로 바꾼다.
 */
export function substituteAttRefs(
  sanitizedHtml: string,
  resolved: ReadonlyMap<string, string>,
  fallbackLabel: string,
): string {
  if (!sanitizedHtml.includes(ATT_PREFIX)) return sanitizedHtml;
  const tpl = document.createElement("template");
  tpl.innerHTML = sanitizedHtml;
  tpl.content.querySelectorAll("img[src]").forEach((img) => {
    const src = (img.getAttribute("src") ?? "").trim();
    if (!src.startsWith(ATT_PREFIX)) return;
    const id = src.slice(ATT_PREFIX.length);
    const blobUrl = resolved.get(id);
    if (blobUrl && blobUrl.startsWith("blob:")) {
      img.setAttribute("src", blobUrl);
      img.setAttribute("loading", "lazy");
      img.setAttribute("decoding", "async");
      return;
    }
    const ph = document.createElement("span");
    ph.className = "brise-att-ph";
    ph.textContent = `[${img.getAttribute("alt") || fallbackLabel}]`;
    img.replaceWith(ph);
  });
  return tpl.innerHTML;
}

const THEME_TOKEN_NAMES = [
  "--app-canvas",
  "--surface-base",
  "--surface",
  "--text",
  "--ink",
  "--muted",
  "--faint",
  "--accent",
  "--theme",
  "--divider",
  "--line",
  "--hover",
  "--sel",
  "--font-body",
  "--font-mono",
] as const;

/**
 * 부모 문서의 현재 계산된 CSS 토큰을 읽어 iframe `:root` 주입용 스타일시트를 만든다.
 * iframe 경계 너머로 CSS 변수가 상속되지 않으므로(P0-3 실측) 명시적으로 주입한다.
 */
export function buildThemeStyleCss(theme: Theme): string {
  const vars: string[] = [`color-scheme:${theme}`];
  const cs = typeof document !== "undefined" && typeof getComputedStyle === "function"
    ? getComputedStyle(document.documentElement)
    : null;
  let canvasVal = CANVAS_BASE[theme];
  for (const name of THEME_TOKEN_NAMES) {
    const val = cs?.getPropertyValue(name).trim();
    if (val) {
      vars.push(`${name}:${val}`);
      if (name === "--app-canvas") canvasVal = val;
    }
  }
  vars.push(`--bg:${canvasVal}`);
  if (!cs?.getPropertyValue("--theme").trim()) {
    vars.push(`--theme:${THEME_COLOR[theme]}`);
  }
  return `:root{${vars.join(";")}}`;
}

/** 공통 — 박스 모델·미디어 상한·첨부 자리표시. 여기엔 "모양"이 없다. */
const COMMON_CSS = [
  "*{box-sizing:border-box}",
  "img,svg,video{max-width:100%;height:auto}",
  ".brise-att-ph{display:inline-block;border:1px dashed currentColor;border-radius:0.25rem;opacity:.7;font-size:0.875em;padding:0.15em 0.5em}",
].join("");

/**
 * 종류별 기본 프로필 — 전부 `:where()` 라 명시도 0 이다: 작성자(AI·사람) CSS 는 어떤 선택자로든 이기고, 쓰지 않은 곳에만 기본이 남는다.
 * - page: 앱 테마를 따르는 읽기 화면(글자색·글꼴·여백). 표 테두리 같은 "장식"은 기본에 없다.
 */
const PROFILE_CSS: Record<HtmlFamilyKind, string> = {
  page: [
    ":where(html,body){margin:0;padding:1rem;background:transparent;color:var(--text,inherit);font-family:var(--font-body,system-ui,-apple-system,sans-serif);line-height:1.6;word-break:break-word}",
    ":where(table){border-collapse:collapse;max-width:100%}",
    ":where(th,td){padding:0.3em 0.6em;text-align:left}",
    ":where(pre,code){font-family:var(--font-mono,ui-monospace,monospace)}",
    ":where(a){color:inherit;text-decoration:underline;cursor:default}",
  ].join(""),
};

/** 메타 CSP + 테마 토큰 + 기본 리셋으로 감싼 완전한 srcdoc 문서를 조립한다. */
export function buildSrcdocDocument(bodyHtml: string, themeCss: string, kind: HtmlFamilyKind = "page"): string {
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta http-equiv="Content-Security-Policy" content="${HTML_META_CSP}">` +
    `<style id="__brise_theme">${themeCss}</style>` +
    `<style>${COMMON_CSS}${PROFILE_CSS[kind]}</style>` +
    `</head><body>${bodyHtml}</body></html>`
  );
}
