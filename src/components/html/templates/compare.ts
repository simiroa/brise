import { esc, type HtmlTemplate, type Tr } from "./shared";

const css =
  "<style>.c{max-width:44rem;margin:0 auto}.c h1{font-size:1.6rem;font-weight:600;margin:0 0 .25rem}.c .lead{color:var(--muted);margin:0 0 1rem}" +
  ".c table{width:100%}.c th{background:var(--hover);font-weight:600;border-bottom:1px solid var(--divider)}.c td{border-bottom:1px solid var(--divider);color:var(--text)}" +
  ".c td:first-child{color:var(--muted)}</style>";

function build(tr: Tr): string {
  const rows = [1, 2, 3]
    .map((n) => `<tr><td>${esc(tr("htmlTools.tpl_item", { n }))}</td><td>${esc(tr("htmlTools.tpl_text"))}</td><td>${esc(tr("htmlTools.tpl_text"))}</td></tr>`)
    .join("");
  return `${css}<div class="c"><h1>${esc(tr("htmlTools.tpl_title"))}</h1><p class="lead">${esc(tr("htmlTools.tpl_lead"))}</p>` +
    `<table><thead><tr><th></th><th>${esc(tr("htmlTools.tpl_option", { n: 1 }))}</th><th>${esc(tr("htmlTools.tpl_option", { n: 2 }))}</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

export const compare: HtmlTemplate = { id: "compare", nameKey: "htmlTools.tpl_compare", descKey: "htmlTools.tpl_compare_desc", build };
