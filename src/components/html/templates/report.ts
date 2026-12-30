import { esc, type HtmlTemplate, type Tr } from "./shared";

const css =
  "<style>.r{max-width:42rem;margin:0 auto}.r h1{font-size:1.6rem;font-weight:600;margin:0 0 .25rem}.r h2{font-size:1.15rem;font-weight:600;margin:1.5rem 0 .4rem}" + // type-scale-exempt: 사용자 편집 HTML 페이지 템플릿 문자열 안의 독립 <style> CSS
  ".r .lead{color:var(--muted);margin:0 0 1rem}.r .sum{border-left:3px solid var(--accent);background:var(--hover);padding:.6rem .9rem;margin:1rem 0}" +
  ".r .sum b{font-weight:600}.r ul{margin:.4rem 0;padding-left:1.2rem}</style>"; // type-scale-exempt: 사용자 편집 HTML 페이지 템플릿 문자열 안의 독립 <style> CSS

function build(tr: Tr): string {
  const items = [1, 2, 3].map((n) => `<li>${esc(tr("htmlTools.tpl_item", { n }))}</li>`).join("");
  return `${css}<div class="r"><h1>${esc(tr("htmlTools.tpl_title"))}</h1><p class="lead">${esc(tr("htmlTools.tpl_lead"))}</p>` +
    `<div class="sum"><b>${esc(tr("htmlTools.tpl_summary"))}</b><br>${esc(tr("htmlTools.tpl_text"))}</div>` +
    `<h2>${esc(tr("htmlTools.tpl_section"))}</h2><p>${esc(tr("htmlTools.tpl_text"))}</p><ul>${items}</ul>` +
    `<h2>${esc(tr("htmlTools.tpl_section"))}</h2><p>${esc(tr("htmlTools.tpl_text"))}</p></div>`;
}

export const report: HtmlTemplate = { id: "report", nameKey: "htmlTools.tpl_report", descKey: "htmlTools.tpl_report_desc", build };
