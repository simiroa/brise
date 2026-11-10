// 관계도 자동 배치 — 순수 함수. 배치는 하나다(R1 개정): 교차 연결이 없으면 parent 트리 배치, 있으면 parent+edges 를 DAG 로
// 보고 층 배치(dagre, W6 b). 방향은 `dir`(right/down/both, W6 a). 노드 크기는 라벨·모양으로 어림한다(실측 없이도 겹치지 않을 만큼).
import { Graph, layout } from "@dagrejs/dagre";
import { visibleIds, rootsOf, type DiagramV2, type MapNode, type Shape } from "./model";

export interface Size {
  w: number;
  h: number;
}
export type Layout = Record<string, { x: number; y: number }>;

export const NODE_H = 36;
const GAP_X = 56;
const GAP_Y = 14;
/** 이미지 노드 크기 — 작은 미리보기 + 라벨. */
const IMAGE_SIZE: Size = { w: 128, h: 96 };

/** 라벨·모양 → 노드 크기 어림. CJK 는 한 글자가 영문의 두 배 가까이 넓다. 마름모는 안쪽 글자 자리를 위해 더 크다. */
export function nodeSize(label: string, opts: { shape?: Shape; image?: boolean } = {}): Size {
  if (opts.image) return IMAGE_SIZE;
  let w = 0;
  for (const ch of label) w += ch.charCodeAt(0) >= 0x2e80 ? 15 : 8;
  const base = Math.min(280, Math.max(88, w + 36));
  if (opts.shape === "decision") return { w: Math.min(320, Math.round(base * 1.4)), h: 56 };
  return { w: base, h: NODE_H };
}

export const sizeOf = (n: MapNode): Size => nodeSize(n.label, { shape: n.shape, image: !!n.link?.attachmentRel });

/** 가로 트리 배치(깊이 = 열, 잎 = 칸, 부모 = 자식 가운데). `kidsOf` 로 자식을 거르고 `cursor0` 부터 아래로 쌓는다. */
function horizontal(
  roots: string[],
  kidsOf: (id: string) => string[],
  size: Map<string, Size>,
  gapD: number,
  gapC: number,
  cursor0: number,
): { out: Layout; cursor: number } {
  const out: Layout = {};
  const depthW: number[] = [];
  const depthOf = new Map<string, number>();
  const measure = (id: string, depth: number) => {
    depthOf.set(id, depth);
    depthW[depth] = Math.max(depthW[depth] ?? 0, size.get(id)!.w);
    for (const c of kidsOf(id)) measure(c, depth + 1);
  };
  for (const r of roots) measure(r, 0);
  const colX: number[] = [];
  depthW.reduce((x, w, i) => ((colX[i] = x), x + w + gapD), 0);

  let cursor = cursor0;
  const place = (id: string): number => {
    const kids = kidsOf(id);
    const h = size.get(id)!.h;
    let cy: number;
    if (!kids.length) {
      cy = cursor + h / 2;
      cursor += h + gapC;
    } else {
      const ys = kids.map(place);
      cy = (ys[0] + ys[ys.length - 1]) / 2;
    }
    out[id] = { x: colX[depthOf.get(id)!], y: cy - h / 2 };
    return cy;
  };
  for (const r of roots) {
    place(r);
    cursor += gapC * 2; // 루트 사이 숨 쉴 틈
  }
  return { out, cursor };
}

/** 트리 배치. right = 왼→오, down = 위→아래(축을 바꿔 같은 알고리즘), both = 루트 자식 반반·왼쪽은 거울상. */
/** parent → 자식들(문서 순서) — childrenOf 를 노드마다 부르면 O(n²). 한 번만 만든다. */
function childMap(d: DiagramV2): Map<string, MapNode[]> {
  const m = new Map<string, MapNode[]>();
  for (const n of d.nodes) if (n.parent) (m.get(n.parent) ?? m.set(n.parent, []).get(n.parent)!).push(n);
  return m;
}

export function layoutTree(d: DiagramV2, dir = d.dir ?? "right"): Layout {
  const vis = visibleIds(d);
  const nodes = d.nodes.filter((n) => vis.has(n.id));
  const real = new Map(nodes.map((n) => [n.id, sizeOf(n)]));
  const cm = childMap(d);
  const kids = (id: string) => (cm.get(id) ?? []).filter((c) => vis.has(c.id)).map((c) => c.id);
  const roots = rootsOf(d).filter((r) => vis.has(r.id)).map((r) => r.id);

  if (dir === "down") {
    // 가로 알고리즘에 폭·높이를 뒤집어 넣고 결과 x↔y 를 바꾼다.
    const swapped = new Map([...real].map(([id, s]) => [id, { w: s.h, h: s.w }]));
    const { out } = horizontal(roots, kids, swapped, 44, 24, 0);
    return Object.fromEntries(Object.entries(out).map(([id, p]) => [id, { x: p.y, y: p.x }]));
  }
  if (dir === "right") return horizontal(roots, kids, real, GAP_X, GAP_Y, 0).out;

  // both: 루트마다 자식을 반반(앞쪽이 오른쪽) — 두 번 가로 배치해 왼쪽을 거울로 뒤집고 루트 높이를 맞춘다.
  const out: Layout = {};
  let cursor = 0;
  for (const r of roots) {
    const all = kids(r);
    const right = all.slice(0, Math.ceil(all.length / 2));
    const left = all.slice(Math.ceil(all.length / 2));
    const only = (set: string[]) => (id: string) => (id === r ? set : kids(id));
    const a = horizontal([r], only(right), real, GAP_X, GAP_Y, cursor);
    const b = horizontal([r], only(left), real, GAP_X, GAP_Y, cursor);
    const dy = a.out[r].y - b.out[r].y;
    const rw = real.get(r)!.w;
    Object.assign(out, a.out);
    for (const [id, p] of Object.entries(b.out)) {
      if (id === r) continue;
      out[id] = { x: rw - p.x - real.get(id)!.w, y: p.y + dy };
    }
    cursor = Math.max(a.cursor, b.cursor + dy);
  }
  return out;
}

/** 보이는 노드 사이에 교차 연결이 하나라도 있나 — 있으면 층 배치(W6 b). */
export function usesLayered(d: DiagramV2): boolean {
  const vis = visibleIds(d);
  return d.edges.some((e) => vis.has(e.from) && vis.has(e.to));
}

/**
 * 합류 배치: parent+교차 연결 전체를 DAG 로 보고 층(rank)에 놓는다. 되돌아가는 선(순환)은 dagre 가 역방향 간선으로
 * 층 계산에서 빼 주고, 선은 그대로 그어진다. both 는 층 배치에서 right 로 취급한다(ponytail: 거울 합류는 안 한다).
 */
export function layoutLayered(d: DiagramV2, dir = d.dir ?? "right"): Layout {
  const vis = visibleIds(d);
  const g = new Graph();
  g.setGraph({ rankdir: dir === "down" ? "TB" : "LR", nodesep: dir === "down" ? 24 : 18, ranksep: dir === "down" ? 44 : GAP_X, acyclicer: "greedy" });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of d.nodes) {
    if (!vis.has(n.id)) continue;
    const s = sizeOf(n);
    g.setNode(n.id, { width: s.w, height: s.h });
  }
  for (const n of d.nodes) if (n.parent && vis.has(n.id) && vis.has(n.parent)) g.setEdge(n.parent, n.id);
  for (const e of d.edges) if (vis.has(e.from) && vis.has(e.to)) g.setEdge(e.from, e.to);
  layout(g);
  const out: Layout = {};
  for (const id of g.nodes()) {
    const p = g.node(id);
    out[id] = { x: p.x - p.width / 2, y: p.y - p.height / 2 };
  }
  return out;
}

/**
 * 배치는 하나: 연결 유무로 트리/층을 고른다. `pos` 가 있는 노드(사용자가 끌어 고정한 것)는 그 자리.
 * 고정하지 않은 하위는 가장 가까운 고정 조상이 자동 자리에서 옮겨진 만큼(델타) 함께 간다 — 부모를 끌면 가지가 따라온다.
 * 자식 자신에게 pos 가 있으면 그게 우선. 접힌 가지의 노드는 키가 없다.
 */
export function layoutFor(d: DiagramV2): Layout {
  const auto = usesLayered(d) ? layoutLayered(d) : layoutTree(d);
  const pos = d.pos;
  if (!pos) return auto;
  const by = new Map(d.nodes.map((n) => [n.id, n]));
  /** 가장 가까운 고정 조상의 이동량. */
  const shift = (id: string): { x: number; y: number } => {
    for (let cur = by.get(id)?.parent, hops = 0; cur && hops < d.nodes.length; cur = by.get(cur)?.parent, hops++) {
      const p = pos[cur];
      if (p && auto[cur]) return { x: p[0] - auto[cur].x, y: p[1] - auto[cur].y };
    }
    return { x: 0, y: 0 };
  };
  const out: Layout = {};
  for (const id of Object.keys(auto)) {
    const p = pos[id];
    if (p) out[id] = { x: p[0], y: p[1] };
    else {
      const s = shift(id);
      out[id] = { x: auto[id].x + s.x, y: auto[id].y + s.y };
    }
  }
  return out;
}

/** both 배치에서 거울쪽(루트의 왼쪽)에 놓인 노드 — 핸들이 반대편에 붙는다. both + 트리 배치일 때만 비어 있지 않다. */
export function flippedIds(d: DiagramV2, lay: Layout): Set<string> {
  const out = new Set<string>();
  if (d.dir !== "both" || usesLayered(d)) return out;
  const by = new Map(d.nodes.map((n) => [n.id, n]));
  const center = (id: string) => lay[id].x + sizeOf(by.get(id)!).w / 2;
  for (const n of d.nodes) {
    if (!lay[n.id] || !n.parent) continue;
    let r = n;
    while (r.parent && by.get(r.parent)) r = by.get(r.parent)!;
    if (lay[r.id] && center(n.id) < center(r.id)) out.add(n.id);
  }
  return out;
}

/** 선 색(수동) — 노드 색 톤과 같은 토큰. default 는 없음(= 기본: 트리 가지색 / 교차 중립). */
export const TONE_STROKE = { accent: "var(--accent)", warn: "var(--warn)", done: "var(--ok)", muted: "var(--muted)" } as const;

/** 가지색 — diagram.css 의 `.map-node[data-branch]` 와 같은 순서. */
export const BRANCH_COLORS = ["var(--accent)", "var(--info)", "var(--ok)", "var(--warn)", "var(--danger)", "var(--muted)"] as const;

/** 가지별 자동 색 번호(O6): 루트의 직계 자식마다 0,1,2… 루트와 그 아래 없는 노드는 -1. */
export function branchIndex(d: DiagramV2): Map<string, number> {
  const out = new Map<string, number>();
  let i = 0;
  const cm = childMap(d);
  const paint = (id: string, idx: number) => {
    out.set(id, idx);
    for (const c of cm.get(id) ?? []) paint(c.id, idx);
  };
  for (const r of rootsOf(d)) {
    out.set(r.id, -1);
    for (const c of cm.get(r.id) ?? []) paint(c.id, i++);
  }
  return out;
}
