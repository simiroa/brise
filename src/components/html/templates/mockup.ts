import { esc, type HtmlTemplate, type Tr } from "./shared";

const css =
  "<style>.m{max-width:46rem;margin:0 auto;border:1px solid var(--divider);border-radius:.6rem;overflow:hidden}" + // type-scale-exempt: 사용자 편집 HTML 페이지 템플릿 문자열 안의 독립 <style> CSS
  ".m .bar{display:flex;gap:1rem;align-items:center;padding:.6rem 1rem;background:var(--hover);border-bottom:1px solid var(--divider)}" + // type-scale-exempt: 사용자 편집 HTML 페이지 템플릿 문자열 안의 독립 <style> CSS
  ".m .bar b{font-weight:600}.m .bar span{color:var(--muted)}.m .body{display:flex;min-height:15rem}" +
  ".m .side{width:10rem;padding:.8rem;border-right:1px solid var(--divider);color:var(--muted)}.m .side div{padding:.3rem .5rem;border-radius:.3rem}" + // type-scale-exempt: 사용자 편집 HTML 페이지 템플릿 문자열 안의 독립 <style> CSS
  ".m .side .on{background:var(--sel);color:var(--text)}.m .main{flex:1;padding:1rem;display:grid;grid-template-columns:1fr 1fr;gap:.8rem;align-content:start}" +
  ".m .card{border:1px solid var(--divider);border-radius:.5rem;padding:.8rem}.m .card b{font-weight:600;display:block;margin-bottom:.2rem}.m .card span{color:var(--muted)}" +
  ".m .btn{display:inline-block;margin-top:.5rem;padding:.2rem .8rem;border-radius:999px;background:var(--accent);color:var(--surface-base,var(--bg))}</style>"; // type-scale-exempt: 사용자 편집 HTML 페이지 템플릿 문자열 안의 독립 <style> CSS

function build(tr: Tr): string {
  const nav = [1, 2, 3].map((n) => `<div${n === 1 ? ' class="on"' : ""}>${esc(tr("htmlTools.tpl_nav", { n }))}</div>`).join("");
  const cards = [1, 2, 3, 4]
    .map((n) => `<div class="card"><b>${esc(tr("htmlTools.tpl_card", { n }))}</b><span>${esc(tr("htmlTools.tpl_text"))}</span></div>`)
    .join("");
  return `${css}<div class="m"><div class="bar"><b>${esc(tr("htmlTools.tpl_title"))}</b><span>${esc(tr("htmlTools.tpl_nav", { n: 1 }))}</span><span>${esc(tr("htmlTools.tpl_nav", { n: 2 }))}</span></div>` +
    `<div class="body"><div class="side">${nav}</div><div class="main">${cards}<div><span class="btn">${esc(tr("htmlTools.tpl_cta"))}</span></div></div></div></div>`;
}

export const mockup: HtmlTemplate = { id: "mockup", nameKey: "htmlTools.tpl_mockup", descKey: "htmlTools.tpl_mockup_desc", build };
