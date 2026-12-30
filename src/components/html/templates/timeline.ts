import { esc, type HtmlTemplate, type Tr } from "./shared";

const css =
  "<style>.t{max-width:40rem;margin:0 auto}.t h1{font-size:1.6rem;font-weight:600;margin:0 0 1rem}.t .step{display:flex;gap:.9rem;padding-bottom:1.1rem;position:relative}" + // type-scale-exempt: 사용자 편집 HTML 페이지 템플릿 문자열 안의 독립 <style> CSS
  ".t .step:not(:last-child)::before{content:'';position:absolute;left:.4rem;top:1rem;bottom:0;border-left:2px solid var(--divider)}" +
  ".t .dot{flex:none;width:.9rem;height:.9rem;margin-top:.35rem;border-radius:50%;background:var(--accent)}" +
  ".t .date{color:var(--muted)}.t b{font-weight:600}</style>";

function build(tr: Tr): string {
  const steps = [1, 2, 3, 4]
    .map((n) => `<div class="step"><div class="dot"></div><div><div class="date">${esc(tr("htmlTools.tpl_date"))}</div><b>${esc(tr("htmlTools.tpl_step", { n }))}</b><div>${esc(tr("htmlTools.tpl_text"))}</div></div></div>`)
    .join("");
  return `${css}<div class="t"><h1>${esc(tr("htmlTools.tpl_title"))}</h1>${steps}</div>`;
}

export const timeline: HtmlTemplate = { id: "timeline", nameKey: "htmlTools.tpl_timeline", descKey: "htmlTools.tpl_timeline_desc", build };
