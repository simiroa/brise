import { esc, type HtmlTemplate, type Tr } from "./shared";

const css =
  "<style>.i{max-width:44rem;margin:0 auto;text-align:center}.i h1{font-size:2.2rem;font-weight:600;margin:1.5rem 0 .5rem}.i .lead{color:var(--muted);font-size:1.1rem;margin:0 0 1.2rem}" + // type-scale-exempt: 사용자 편집 HTML 페이지 템플릿 문자열 안의 독립 <style> CSS
  ".i .btn{display:inline-block;padding:.35rem 1.2rem;border-radius:999px;background:var(--accent);color:var(--surface-base,var(--bg))}" + // type-scale-exempt: 사용자 편집 HTML 페이지 템플릿 문자열 안의 독립 <style> CSS
  ".i .row{display:grid;grid-template-columns:repeat(3,1fr);gap:.8rem;margin-top:2rem;text-align:left}" +
  ".i .card{border:1px solid var(--divider);border-radius:.5rem;padding:.9rem}.i .card b{font-weight:600;display:block;margin-bottom:.2rem}.i .card span{color:var(--muted)}</style>";

function build(tr: Tr): string {
  const cards = [1, 2, 3]
    .map((n) => `<div class="card"><b>${esc(tr("htmlTools.tpl_card", { n }))}</b><span>${esc(tr("htmlTools.tpl_text"))}</span></div>`)
    .join("");
  return `${css}<div class="i"><h1>${esc(tr("htmlTools.tpl_title"))}</h1><p class="lead">${esc(tr("htmlTools.tpl_lead"))}</p>` +
    `<span class="btn">${esc(tr("htmlTools.tpl_cta"))}</span><div class="row">${cards}</div></div>`;
}

export const intro: HtmlTemplate = { id: "intro", nameKey: "htmlTools.tpl_intro", descKey: "htmlTools.tpl_intro_desc", build };
