import { esc, type HtmlTemplate, type Tr } from "./shared";

const css =
  "<style>.d{max-width:44rem;margin:0 auto}.d h1{font-size:1.6rem;font-weight:600;margin:0 0 1rem}.d .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(12rem,1fr));gap:.8rem}" +
  ".d .card{border:1px solid var(--divider);border-radius:.5rem;padding:.8rem;background:var(--hover)}.d .card b{font-weight:600;display:flex;gap:.5rem;align-items:center}" +
  ".d .box{flex:none;width:.9rem;height:.9rem;border:2px solid var(--accent);border-radius:.2rem}.d .card span{display:block;color:var(--muted);margin-top:.3rem}</style>";

function build(tr: Tr): string {
  const cards = [1, 2, 3, 4, 5, 6]
    .map((n) => `<div class="card"><b><i class="box"></i>${esc(tr("htmlTools.tpl_todo", { n }))}</b><span>${esc(tr("htmlTools.tpl_date"))}</span></div>`)
    .join("");
  return `${css}<div class="d"><h1>${esc(tr("htmlTools.tpl_title"))}</h1><div class="grid">${cards}</div></div>`;
}

export const todo: HtmlTemplate = { id: "todo", nameKey: "htmlTools.tpl_todo_card", descKey: "htmlTools.tpl_todo_desc", build };
