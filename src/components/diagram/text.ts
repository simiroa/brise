// 관계도 텍스트 투영 — 모델 ↔ 들여쓰기 문법. PLAN-2026-10-30 §2.1.
//
//   사업 개념 ^n1
//     고객 ^n2
//       -> 가격 정책: 결정함          교차 연결(대상은 라벨 또는 ^id, ": " 뒤는 연결 라벨)
//     가격 정책 ^n3
//     [[노트 제목]] ^n4               노트 링크 노드
//
// 사람이 편집기에서 쓰는 것과 AI 가 출력하는 것이 **같은 문법**이고 파서도 하나다(R5).
// 위치·색·접힘은 텍스트에 없고, 줄 끝 숨은 id(`^nN`)로 살아남는다 — 텍스트 → 모델은 id 기준 병합.

import { emptyDiagram, SHAPES, type DiagramV2, type EdgeStyle, type MapEdge, type MapNode, type NodeLink, type Shape } from "./model";

export type TextError = "dup_id" | "edge_no_node" | "unknown_target" | "self_edge";
export type ParseResult = { ok: true; diagram: DiagramV2 } | { ok: false; error: TextError; line: number };

export interface ParseOptions {
  /** `[[제목]]` 줄에 id 가 없거나 이전 링크가 없을 때 제목 → 노트 링크 해석(없으면 링크 없는 일반 노드). */
  resolveTitle?: (title: string) => NodeLink | undefined;
}

const SHAPE_TAIL = /\s*\{(round|store|external|decision)\}$/;
const STYLE_TAGS = ["dash", "thick", "both"] as const;
const EDGE_TAIL = /\s*\{([a-z ,]+)\}$/;
const ID_TAIL = /(?:^|\s)\^([A-Za-z0-9_-]+)$/;
const clean = (s: string) => s.replace(/\s+/g, " ").trim();

// ── 직렬화 ────────────────────────────────────────────────────────────────

export function serializeText(d: DiagramV2): string {
  const kids = new Map<string | undefined, MapNode[]>();
  for (const n of d.nodes) (kids.get(n.parent) ?? kids.set(n.parent, []).get(n.parent)!).push(n);
  const labelCount = new Map<string, number>();
  for (const n of d.nodes) labelCount.set(clean(n.label), (labelCount.get(clean(n.label)) ?? 0) + 1);
  const target = (id: string): string => {
    const n = d.nodes.find((x) => x.id === id)!;
    const l = clean(n.label);
    // 라벨이 유일하고 문법과 안 겹칠 때만 라벨로 가리킨다 — 아니면 id.
    return l && labelCount.get(l) === 1 && !l.includes(": ") && !l.startsWith("^") ? l : `^${id}`;
  };
  const edgesFrom = new Map<string, MapEdge[]>();
  for (const e of d.edges) (edgesFrom.get(e.from) ?? edgesFrom.set(e.from, []).get(e.from)!).push(e);

  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (n: MapNode, depth: number) => {
    if (seen.has(n.id)) return;
    seen.add(n.id);
    const pad = "  ".repeat(depth);
    const l = clean(n.label);
    const tag = n.shape ? `${l || n.link ? " " : ""}{${n.shape}}` : "";
    out.push(`${pad}${n.link ? `[[${l}]]` : l}${tag}${l || n.link || tag ? " " : ""}^${n.id}`);
    for (const e of edgesFrom.get(n.id) ?? []) {
      const st = STYLE_TAGS.filter((k) => e.style?.[k]).join(" ");
      out.push(`${pad}  -> ${target(e.to)}${st ? ` {${st}}` : ""}${e.label ? `: ${clean(e.label)}` : ""}`);
    }
    for (const c of kids.get(n.id) ?? []) walk(c, depth + 1);
  };
  for (const r of kids.get(undefined) ?? []) walk(r, 0);
  return out.join("\n");
}

// ── 파싱 + 병합 ───────────────────────────────────────────────────────────

interface Entry {
  line: number;
  parent: number; // entries 인덱스, 루트는 -1
  id?: string;
  label: string;
  isLink: boolean;
  shape?: Shape;
}
interface RawEdge {
  line: number;
  from: number;
  target: string;
  label?: string;
  style?: EdgeStyle;
}

const indentOf = (raw: string): number => {
  let w = 0;
  for (const ch of raw) {
    if (ch === " ") w += 1;
    else if (ch === "\t") w += 2;
    else break;
  }
  return w;
};

export function parseText(text: string, prev: DiagramV2 = emptyDiagram(), opts: ParseOptions = {}): ParseResult {
  const entries: Entry[] = [];
  const rawEdges: RawEdge[] = [];
  const stack: { indent: number; idx: number }[] = [];

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const content = raw.trim();
    if (!content) continue;
    const line = i + 1;
    if (content.startsWith("->")) {
      if (!entries.length) return { ok: false, error: "edge_no_node", line };
      const body = content.slice(2).trim();
      const cut = body.indexOf(": ");
      let target = clean(cut < 0 ? body : body.slice(0, cut));
      const label = cut < 0 ? undefined : clean(body.slice(cut + 2));
      let style: EdgeStyle | undefined;
      const et = EDGE_TAIL.exec(target);
      if (et) {
        const words = et[1].split(/[ ,]+/).filter(Boolean);
        if (words.every((w) => (STYLE_TAGS as readonly string[]).includes(w))) {
          style = {};
          for (const w of words) style[w as (typeof STYLE_TAGS)[number]] = true;
          target = clean(target.slice(0, et.index));
        }
      }
      rawEdges.push({ line, from: entries.length - 1, target, label: label || undefined, style });
      continue;
    }
    let rest = content;
    let id: string | undefined;
    const m = ID_TAIL.exec(rest);
    if (m) {
      id = m[1];
      rest = rest.slice(0, m.index).trim();
    }
    let shape: Shape | undefined;
    const sm = SHAPE_TAIL.exec(rest);
    if (sm) {
      shape = sm[1] as Shape;
      rest = rest.slice(0, sm.index).trim();
    }
    const isLink = /^\[\[.*\]\]$/.test(rest);
    const label = clean(isLink ? rest.slice(2, -2) : rest);
    const indent = indentOf(raw);
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    entries.push({ line, parent: stack.length ? stack[stack.length - 1].idx : -1, id, label, isLink, shape });
    stack.push({ indent, idx: entries.length - 1 });
  }

  // id 확정 — 글에 적힌 id 는 그대로, 없는 줄은 이전/글의 어떤 id 와도 안 겹치는 새 id.
  const used = new Set<string>();
  for (const e of entries) {
    if (!e.id) continue;
    if (used.has(e.id)) return { ok: false, error: "dup_id", line: e.line };
    used.add(e.id);
  }
  const prevNodes = new Map(prev.nodes.map((n) => [n.id, n]));
  let counter = 0;
  for (const id of [...used, ...prevNodes.keys()]) {
    const m = /^n(\d+)$/.exec(id);
    if (m) counter = Math.max(counter, Number(m[1]));
  }
  const ids = entries.map((e) => {
    if (e.id) return e.id;
    let id: string;
    do id = `n${++counter}`;
    while (used.has(id) || prevNodes.has(id));
    used.add(id);
    return id;
  });

  const nodes: MapNode[] = entries.map((e, i) => {
    const old = prevNodes.get(ids[i]);
    const n: MapNode = { id: ids[i], label: e.label };
    if (e.parent >= 0) n.parent = ids[e.parent];
    if (e.isLink) {
      const link = old?.link ?? opts.resolveTitle?.(e.label);
      if (link) n.link = link;
    }
    if (e.shape && (SHAPES as readonly string[]).includes(e.shape)) n.shape = e.shape;
    if (old?.color) n.color = old.color;
    if (old?.edgeStyle) n.edgeStyle = old.edgeStyle;
    if (old?.collapsed) n.collapsed = true;
    return n;
  });

  // 교차 연결 — 대상 해석 후, 같은 (from,to) 의 이전 연결 id 를 이어받는다.
  const byLabel = new Map<string, string>();
  entries.forEach((e, i) => {
    if (e.label && !byLabel.has(e.label)) byLabel.set(e.label, ids[i]);
  });
  const prevEdge = new Map(prev.edges.map((e) => [`${e.from}\u0000${e.to}`, e]));
  const pairs = new Map<string, { from: string; to: string; label?: string; style?: EdgeStyle }>();
  for (const re of rawEdges) {
    const to = re.target.startsWith("^") ? (used.has(re.target.slice(1)) ? re.target.slice(1) : undefined) : byLabel.get(re.target);
    if (!to) return { ok: false, error: "unknown_target", line: re.line };
    const from = ids[re.from];
    if (to === from) return { ok: false, error: "self_edge", line: re.line };
    const key = `${from}\u0000${to}`;
    if (!pairs.has(key)) pairs.set(key, { from, to, label: re.label, style: re.style }); // 같은 연결 중복은 조용히 합친다
  }
  // 이전 연결 id 를 이어받고, 새 연결은 어떤 이전 id 와도 안 겹치게.
  const edgeIds = new Set([...pairs.keys()].map((k) => prevEdge.get(k)?.id).filter(Boolean) as string[]);
  let ec = 0;
  for (const e of prev.edges) {
    const m = /^e(\d+)$/.exec(e.id);
    if (m) ec = Math.max(ec, Number(m[1]));
  }
  const edges: MapEdge[] = [];
  for (const [key, p] of pairs) {
    let id = prevEdge.get(key)?.id;
    if (!id) {
      do id = `e${++ec}`;
      while (edgeIds.has(id));
      edgeIds.add(id);
    }
    const edge: MapEdge = { id, from: p.from, to: p.to };
    if (p.label) edge.label = p.label;
    if (p.style && Object.keys(p.style).length) edge.style = p.style;
    edges.push(edge);
  }
  let merged: DiagramV2 = { v: 2, nodes, edges, ...(prev.dir ? { dir: prev.dir } : {}), ...(prev.points?.length ? { points: prev.points } : {}) };

  if (prev.pos) {
    const pos = Object.fromEntries(Object.entries(prev.pos).filter(([k]) => used.has(k)));
    if (Object.keys(pos).length) merged = { ...merged, pos };
  }
  return { ok: true, diagram: merged };
}

/**
 * 선택한 글(목록·들여쓰기)을 새 관계도로 — 불릿/번호 표식만 벗기고 같은 파서를 쓴다.
 * 소환(O4)·"선택 글 → 새 관계도"(O3 ①)의 입구. 파싱 실패는 줄을 평평하게 루트로 둔다.
 */
export function parseOutline(text: string): DiagramV2 {
  const flat = text
    .split(/\r?\n/)
    .map((l) => l.replace(/^(\s*)(?:[-*+•]|\d+[.)])\s+/, "$1").replace(/^(\s*)->/, "$1→"))
    .join("\n");
  const r = parseText(flat);
  if (r.ok) return r.diagram;
  const lines = flat.split(/\r?\n/).map(clean).filter(Boolean);
  return { v: 2, nodes: lines.map((label, i) => ({ id: `n${i + 1}`, label: label.replace(ID_TAIL, "") })), edges: [] };
}
