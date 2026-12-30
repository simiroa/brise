// K6 데이터 블록 그리기 — `live_view_read` 의 sheet_block·section_block·video_block 결과 하나를 DOM 요소로 만든다.
// 두 소비처가 이 한 함수를 쓴다: 페이지 프레임(resolve.ts — 부모가 치환해 srcdoc 에 넣는다)과 글 섹션의 brise-view 카드.
// 값은 textContent 로만 넣는다(문자열을 innerHTML 로 만들지 않는다). 예외는 둘: 차트 SVG(우리 렌더러가 만든 마크업)와
// 글 섹션 HTML(DOMPurify 를 거친 것). 이 모듈은 지연 청크 — 부팅 번들에 들어가지 않는다(부르는 쪽이 동적 import).
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import DOMPurify from "dompurify";
import type { LiveViewResult } from "../commands.gen";
import { t } from "../../i18n/t";
import { missingText } from "./missing";
import { SheetEngine } from "../sheet/engine";
import { formatCell } from "../sheet/format";
import { isError } from "../sheet/eval";
import { colToLetters, parseRef } from "../sheet/a1";
import type { ChartSpec, SheetDoc } from "../sheet/types";
import { SheetChart } from "../../components/sheet/SheetChart";
import { createMarkdownEditor } from "../mdSerialize";
import { resolvePoint } from "../pointResolve";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, style?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (style) e.setAttribute("style", style);
  return e;
};


/** 못 읽은 블록의 자리표시 — 조용히 빈칸이 되지 않는다(호출자가 reportFallback 도 남긴다). */
export function placeholder(text: string): HTMLElement {
  return el("span", `[${text}]`, "display:inline-block;border:thin dashed var(--divider,currentColor);border-radius:.25rem;color:var(--muted,inherit);font-size:.875em;padding:.15em .5em");
}

interface SheetData {
  show: "value" | "table" | "kpi" | "chart";
  range?: string | null;
  chart?: string | null;
  delta?: string | null;
  doc: SheetDoc;
}

/** "B2:D9" | "B2" → [열0,행0,열1,행1] (Rust 파서가 이미 형식·상한을 검증했다). */
function bounds(range: string): [number, number, number, number] | null {
  const [a, b = a] = range.split(":");
  const p = parseRef(a);
  const q = parseRef(b);
  return p && q ? [p.col, p.row, q.col, q.row] : null;
}

function shown(engine: SheetEngine, doc: SheetDoc, col: number, row: number, locale: string): string {
  const ref = `${colToLetters(col)}${row + 1}`;
  const cell = doc.cells[ref];
  // 셀 서식이 없으면 열 서식 — 시트 화면(SheetGrid)과 같은 규칙이라 블록이 시트와 다른 숫자 모양을 내지 않는다.
  const spec = doc.cols[col];
  return formatCell(engine.getValue(ref), cell?.fmt ?? spec?.fmt, { dp: cell?.dp ?? spec?.dp, cur: cell?.cur ?? spec?.cur, locale });
}

const num = (engine: SheetEngine, ref: string): number | null => {
  const v = engine.getValue(ref);
  return typeof v === "number" && Number.isFinite(v) && !isError(v) ? v : null;
};

const CHART_W = 480;
const CHART_H = 240;

/**
 * 차트 → 정적 SVG. recharts 3 는 서버 렌더(renderToStaticMarkup)에서 빈 래퍼만 낸다(2026-12-05 실측) — 그래서 보이지 않는 곳에
 * 고정 크기로 실제로 한 번 그리고 그 SVG 를 떠 온다. 렌더러는 시트 차트(SheetChart)와 **같은 하나**다. 툴팁·호버는 없다(인터랙션은 시트에서).
 * ponytail: 폭 480 고정(CSS max-width:100% 로 줄어든다 — 벡터라 선명). 프레임 폭에 맞춰 다시 그리려면 폭을 인자로 받는다.
 */
async function chartSvg(doc: SheetDoc, spec: ChartSpec): Promise<HTMLElement | null> {
  const host = el("div", undefined, "position:fixed;left:-99999px;top:0;visibility:hidden");
  // z-ok: 화면에 나오지 않는 측정용 호스트(고정 위치·가려짐) — 레이어가 아니다. recharts 가 글자 크기를 재려면 문서에 붙어 있어야 한다.
  document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(<SheetChart spec={spec} doc={doc} engine={new SheetEngine(doc)} width={CHART_W} height={CHART_H} />));
    // recharts 는 레이아웃을 효과에서 채운다 — 그려질 때까지 몇 프레임만 기다린다(상한 있음).
    for (let i = 0; i < 20 && !host.querySelector("svg .recharts-layer, .sheet-chart-total-card, .sheet-chart-empty"); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const out = el("div", undefined, `max-width:100%;width:${CHART_W}px`);
    const title = spec.title ? el("div", spec.title, "font-weight:600;margin-bottom:.25em") : null;
    const svg = host.querySelector("svg");
    if (svg) {
      if (title) out.append(title);
      out.append(svg.cloneNode(true));
      return out;
    }
    const card = host.querySelector<HTMLElement>(".sheet-chart-total-card, .sheet-chart-empty");
    if (card) {
      out.append(card.cloneNode(true));
      return out;
    }
    return null;
  } finally {
    root.unmount();
    host.remove();
  }
}

async function sheetBlock(r: LiveViewResult, d: SheetData): Promise<HTMLElement | null> {
  if (d.show === "chart") {
    const spec = d.doc.charts.find((c) => c.id === d.chart);
    return spec ? chartSvg(d.doc, spec) : null;
  }
  const bb = d.range ? bounds(d.range) : null;
  if (!bb) return null;
  const engine = new SheetEngine(d.doc);
  const locale = document.documentElement.lang || "ko";
  const [c1, r1, c2, r2] = bb;
  if (d.show === "value") return el("span", shown(engine, d.doc, c1, r1, locale));
  if (d.show === "kpi") {
    const box = el("div", undefined, "display:inline-flex;flex-direction:column;gap:.15em;padding:.6em .9em;border:thin solid var(--divider,currentColor);border-radius:.5rem");
    if (r.title) box.append(el("span", r.title, "color:var(--muted,inherit);font-size:.85em"));
    box.append(el("strong", shown(engine, d.doc, c1, r1, locale), "font-size:2em;line-height:1.1"));
    const now = num(engine, d.range ?? "");
    const prev = d.delta ? num(engine, d.delta) : null;
    if (now !== null && prev !== null && prev !== 0) {
      const pct = ((now - prev) / Math.abs(prev)) * 100;
      box.append(el("span", `${pct >= 0 ? "▲" : "▼"} ${Math.abs(pct).toFixed(1)}%`, "font-size:.85em"));
    }
    return box;
  }
  const table = el("table");
  for (let row = r1; row <= r2; row++) {
    const tr = el("tr");
    for (let col = c1; col <= c2; col++) tr.append(el(row === r1 && r2 > r1 ? "th" : "td", shown(engine, d.doc, col, row, locale)));
    table.append(tr);
  }
  return table;
}

/** 같은 노트의 글 섹션 → 렌더 HTML(DOMPurify). 마크다운 해석은 편집기와 같은 하나(createMarkdownEditor). */
function sectionBlock(body: string): HTMLElement {
  const ed = createMarkdownEditor(body);
  try {
    const box = el("div");
    box.innerHTML = DOMPurify.sanitize(ed.getHTML(), { FORBID_TAGS: ["style", "form", "iframe", "object", "embed", "link", "meta", "base"], FORBID_ATTR: ["style", "href", "src"] });
    return box;
  } finally {
    ed.destroy();
  }
}

/**
 * 영상 — 이 웨이브에서는 **카드**(이름·주소)만. 첨부 영상 재생은 큰 파일을 blob 으로 올리는 비용을 실측한 뒤(PLAN §4.5 영상 규칙 ③),
 * 외부 링크는 제목·썸네일을 가져오는 한 번의 통신을 정한 뒤 붙인다 — 그 전까지 페이지를 열기만 해서는 어디에도 연결하지 않는다.
 */
function videoBlock(d: { att_id?: string; name?: string; url?: string }): HTMLElement {
  const box = el("div", undefined, "display:inline-flex;align-items:center;gap:.5em;padding:.5em .8em;border:thin solid var(--divider,currentColor);border-radius:.5rem");
  box.append(el("span", "▶"), el("span", d.name ?? d.url ?? ""));
  return box;
}

/** 포인트 — 라벨 + 값 한 줄. 풀이는 포인트 관문(resolvePoint) 한 곳이라 목록·열기와 같은 판정이다. 끊어졌으면 "끊어짐 · 마지막 값 …". */
function pointBlock(d: { point_id?: string; label?: string; section?: string; kind?: string; body_md?: string | null; too_large?: boolean }): HTMLElement {
  if (d.too_large) return placeholder(t("points.too_large")); // 본문을 안 받았다 — "끊어짐"이 아니다
  const label = String(d.label ?? "");
  const r = resolvePoint(d.body_md != null ? { kind: String(d.kind ?? ""), body_md: d.body_md } : undefined, `pt-${d.point_id ?? ""}`, label);
  const box = el("span", undefined, "display:inline-flex;align-items:baseline;gap:.5em");
  if (d.section) box.setAttribute("title", d.section);
  box.setAttribute("data-point-status", r.status);
  box.append(el("span", label, "color:var(--muted,inherit);font-size:.85em"));
  box.append(r.status === "broken" ? el("span", t("points.broken_row", { value: r.value }), "color:var(--muted,inherit);font-style:italic") : el("strong", r.value));
  return box;
}

/** 블록 하나. 읽지 못했거나 그릴 수 없으면 자리표시(호출자가 진단에 남긴다). */
export async function buildBlock(r: LiveViewResult): Promise<HTMLElement> {
  if (!r.valid) return placeholder(t("liveView.invalid_block"));
  if (r.missing.length) return placeholder(missingText(r.missing[0].kind, r.missing[0].name));
  const d = r.data as Record<string, unknown>;
  let out: HTMLElement | null = null;
  if (r.tool === "sheet_block") out = await sheetBlock(r, d as unknown as SheetData);
  else if (r.tool === "section_block") out = sectionBlock(String(d.body_md ?? ""));
  else if (r.tool === "point_block") out = pointBlock(d as Parameters<typeof pointBlock>[0]);
  else if (r.tool === "video_block") out = videoBlock(d as { att_id?: string; name?: string; url?: string });
  return out ?? placeholder(t("liveView.block_failed"));
}

export const BLOCK_TOOLS = ["sheet_block", "section_block", "video_block", "point_block"] as const;
