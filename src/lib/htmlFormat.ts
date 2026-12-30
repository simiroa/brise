/**
 * HTML 페이지 코드 자동 정리 — 사용자가 [코드 정리] 또는 Shift+Alt+F 를 눌렀을 때만
 * 브라우저용 `js-beautify/js/lib/beautify-html` UMD 를 지연 로드해 들여쓰기·줄바꿈을 맞춘다.
 * (상위 `js-beautify` 엔트리는 Node CLI 의존성을 끌고 오므로 절대 import 하지 않는다.)
 */
export async function formatHtml(source: string): Promise<string> {
  if (!source.trim()) return source;
  const mod = await import("js-beautify/js/lib/beautify-html");
  const beautify = mod.html_beautify ?? mod.default?.html_beautify;
  if (typeof beautify !== "function") throw new Error("beautify_html_unavailable");
  return beautify(source, {
    indent_size: 2,
    indent_char: " ",
    indent_inner_html: true,
    preserve_newlines: true,
    max_preserve_newlines: 2,
    wrap_line_length: 0,
    content_unformatted: ["pre", "code", "textarea"],
  });
}
