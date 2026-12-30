// HTML 계열 섹션(페이지·슬라이드·문서) → 단일 .html 파일. 앱 밖에서도 열리게 sanitizer 를 한 번 더 지나고, 첨부 그림(att:<id>)은
// Rust export_html 이 data: URI 로 채우는 data-rel-path 로 바꿔 넘긴다(saveHtmlDoc 이 그 길).
import type { Attachment } from "./commands.gen";
import { sanitizeHtmlSection } from "../components/html/sanitizeHtml";

const ATT = "att:";
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

export function standaloneHtml(args: { html: string; title: string; attachments: readonly Attachment[]; lang?: string }): string {
  const clean = sanitizeHtmlSection(args.html).html;
  const tpl = document.createElement("template");
  tpl.innerHTML = clean;
  const byId = new Map(args.attachments.map((a) => [a.id, a]));
  tpl.content.querySelectorAll("img[src^='att:']").forEach((img) => {
    const rel = byId.get((img.getAttribute("src") ?? "").slice(ATT.length))?.rel_path;
    img.removeAttribute("src");
    if (rel) img.setAttribute("data-rel-path", rel);
    else img.remove(); // 파일이 없는 참조(참조 첨부·지워진 첨부)는 깨진 아이콘 대신 뺀다
  });
  return (
    `<!doctype html>\n<html${args.lang ? ` lang="${esc(args.lang)}"` : ""}>\n<head>\n<meta charset="utf-8">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${esc(args.title)}</title>\n` +
    /* type-scale-exempt: 앱 밖으로 나가는 단일 HTML 파일의 자체 스타일(앱 토큰이 없다) */
    `<style>body{margin:0}</style>\n</head>\n` +
    `<body>\n${tpl.innerHTML}\n</body>\n</html>\n`
  );
}
