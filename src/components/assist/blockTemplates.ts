import { colToLetters, parseRef } from "../../lib/sheet/a1";
import { t } from "../../i18n/t";

/** 시트 본문에서 값이 있는 칸의 사용 범위("A1:C5")와 차트 목록. 읽을 수 없거나 비었으면 null. 표는 블록 상한(26열·50행)에 맞춰 자른다. */
export function sheetFacts(body: string): { range: string; charts: string[] } | null {
  let doc: { cells?: Record<string, { raw?: string }>; charts?: { id?: string }[] };
  try {
    doc = JSON.parse(body);
  } catch {
    return null; // silent-ok: 깨진 시트는 프리셋을 내지 않는다.
  }
  let maxC = -1;
  let maxR = -1;
  for (const [k, c] of Object.entries(doc.cells ?? {})) {
    const p = parseRef(k);
    if (p && typeof c?.raw === "string" && c.raw !== "") {
      maxC = Math.max(maxC, p.col);
      maxR = Math.max(maxR, p.row);
    }
  }
  if (maxC < 0) return null;
  const end = `${colToLetters(Math.min(maxC, 25))}${Math.min(maxR, 49) + 1}`;
  return { range: `A1:${end}`, charts: (doc.charts ?? []).map((c) => c.id).filter((x): x is string => !!x).slice(0, 2) };
}

/**
 * AI 없이 만드는 "한 장 보고서" — 제목 + 시트 차트(있으면) + 표. 값은 전부 데이터 블록이라 시트가 바뀌면 열 때마다 따라온다.
 * ponytail: 템플릿은 이 하나다 — KPI 카드형·요약형은 어느 칸이 지표인지 사용자가 골라야 해서 선택 UI 와 함께 붙인다.
 */
export function onePageReport(sheet: { id: string; name: string }, facts: { range: string; charts: string[] }): string {
  // 블록 글은 HTML 안의 텍스트다 — 이름의 <>& 는 이스케이프해야 해석 전에 요소로 갈라지지 않는다(textContent 가 원래 글로 되돌린다).
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const ref = `sheet: ${esc(sheet.name.replace(/[\r\n()]/g, " ").trim() || t("liveView.block"))} (${sheet.id})`;
  const blocks = [
    ...facts.charts.map((c) => `<div data-b="view" style="width:100%;max-width:640px;height:240px;margin:1rem 0">view: sheet\n${ref}\nshow: chart\nchart: ${c}</div>`),
    `<div data-b="view" style="margin:1rem 0">view: sheet\n${ref}\nrange: ${facts.range}</div>`,
  ];
  const style = "<style>h1{font-size:1.6rem;margin:0 0 .5rem}table{width:100%}th{background:var(--hover)}</style>";
  const title = esc(sheet.name) || "Report";
  return `${style}\n<h1>${title}</h1>\n${blocks.join("\n")}\n`;
}
