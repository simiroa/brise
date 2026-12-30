// 스케치 시험판(지시서 E) — 획 → 노드·연결 알아보기. 순수 함수, AI·새 라이브러리 없음.
// 좌표는 전부 "흐름 좌표"(xyflow flow space)라 화면 확대·이동과 무관하다. 규칙만으로 푸는 것이라
// 한계가 분명하다: 네모·동그라미·마름모만, 화살촉은 별도 짧은 획만 안다(docs/HANDOFF-2026-12-19-E-sketch.md).

import { addEdge, nextId, setPos, type DiagramV2, type MapNode, type Shape } from "./model";
import { nodeSize } from "./treeLayout";

export interface Pt {
  x: number;
  y: number;
}
export interface InkStroke {
  id: string;
  pts: Pt[];
}
/** 알아본 모양 — box 는 모델의 "모양 없음"(상자). */
export type InkKind = "box" | "round" | "decision";
export interface InkNode {
  id: string;
  kind: InkKind;
  cx: number;
  cy: number;
  w: number;
  h: number;
  strokeIds: string[];
}
export interface InkLink {
  from: string;
  to: string;
  /** 화살촉을 보고 방향을 정했나. false 면 그린 순서대로 가정. */
  directed: boolean;
  /** 양쪽 끝에 화살촉. */
  both: boolean;
  strokeIds: string[];
}
export interface Recognition {
  nodes: InkNode[];
  links: InkLink[];
  /** 못 알아본 획 id — 버리지 않고 그림으로 남긴다. */
  leftover: string[];
}

// ── 기하 ────────────────────────────────────────────────────────────────
export const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

export function pathLength(p: Pt[]): number {
  let s = 0;
  for (let i = 1; i < p.length; i++) s += dist(p[i - 1], p[i]);
  return s;
}

export function bboxOf(p: Pt[]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of p) {
    if (q.x < x0) x0 = q.x;
    if (q.x > x1) x1 = q.x;
    if (q.y < y0) y0 = q.y;
    if (q.y > y1) y1 = q.y;
  }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}

/** 같은 호 길이 간격으로 n 점 — 양 끝 포함. */
export function resample(p: Pt[], n: number): Pt[] {
  if (p.length < 2) return p.slice();
  const total = pathLength(p);
  if (total === 0) return [p[0]];
  const step = total / (n - 1);
  const out: Pt[] = [p[0]];
  let acc = 0;
  let need = step;
  for (let i = 1; i < p.length && out.length < n - 1; i++) {
    let a = p[i - 1];
    const b = p[i];
    let seg = dist(a, b);
    while (acc + seg >= need && out.length < n - 1) {
      const t = (need - acc) / seg;
      const q = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      out.push(q);
      a = q;
      seg = dist(a, b);
      acc = 0;
      need = step;
    }
    acc += seg;
  }
  out.push(p[p.length - 1]);
  return out;
}

const signedArea = (p: Pt[]) => {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
};

/** 부호 있는 총 회전각 — 닫힌 고리면 ±2π 근처, 선이면 0 근처. 흔들림은 부호가 상쇄된다. */
function totalTurning(p: Pt[]): number {
  const r = resample(p, 40);
  let sum = 0;
  for (let i = 2; i < r.length; i++) {
    const a1 = Math.atan2(r[i - 1].y - r[i - 2].y, r[i - 1].x - r[i - 2].x);
    const a2 = Math.atan2(r[i].y - r[i - 1].y, r[i].x - r[i - 1].x);
    let d = a2 - a1;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    sum += d;
  }
  return sum;
}

// ── 닫힌 윤곽 → 모양 ───────────────────────────────────────────────────
/** 점들이 닫힌 윤곽이면 모양을, 아니면 null. 임계값은 합성 말뭉치(ink.corpus.ts) 조정 세트로 맞췄다. */
export function classifyClosed(pts: Pt[]): { kind: InkKind; cx: number; cy: number; w: number; h: number } | null {
  const len = pathLength(pts);
  if (len < 50) return null;
  const bb = bboxOf(pts);
  if (Math.min(bb.w, bb.h) < Math.max(14, 0.15 * Math.max(bb.w, bb.h))) return null;
  const gap = dist(pts[0], pts[pts.length - 1]);
  if (gap > 0.3 * len) return null;
  if (Math.abs(totalTurning(pts)) < 1.25 * Math.PI) return null;
  const r = resample(pts, 64);
  const fill = Math.abs(signedArea(r)) / (bb.w * bb.h);
  if (fill < 0.3) return null;
  // 네 모서리 근처(bbox 의 18%)에 획이 지나가는 개수 — 네모는 3~4, 동그라미·마름모는 0.
  let corners = 0;
  for (const [cx, cy] of [[bb.x0, bb.y0], [bb.x1, bb.y0], [bb.x0, bb.y1], [bb.x1, bb.y1]]) {
    if (r.some((q) => Math.abs(q.x - cx) < 0.18 * bb.w && Math.abs(q.y - cy) < 0.18 * bb.h)) corners++;
  }
  let kind: InkKind;
  if (fill < 0.65) kind = "decision";
  else if (corners >= 3 && fill >= 0.8) kind = "box";
  else if (fill >= 0.9) kind = "box";
  else kind = "round";
  return { kind, cx: bb.x0 + bb.w / 2, cy: bb.y0 + bb.h / 2, w: bb.w, h: bb.h };
}

// ── 여러 획을 한 윤곽으로 ──────────────────────────────────────────────
/** 끝점끼리 가까운 획을 이어 사슬로 만든다(네모를 1~4획으로 그려도 하나로). 한 끝점은 한 번만 짝이 된다. */
function chains(strokes: InkStroke[]): InkStroke[][] {
  const n = strokes.length;
  const lens = strokes.map((s) => pathLength(s.pts));
  type E = { i: number; k: 0 | 1 };
  const ends = (i: number, k: 0 | 1) => (k === 0 ? strokes[i].pts[0] : strokes[i].pts[strokes[i].pts.length - 1]);
  const pairs: { d: number; a: E; b: E }[] = [];
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++)
      for (const ki of [0, 1] as const)
        for (const kj of [0, 1] as const) {
          const d = dist(ends(i, ki), ends(j, kj));
          if (d <= Math.max(8, 0.3 * Math.min(lens[i], lens[j]))) pairs.push({ d, a: { i, k: ki }, b: { i: j, k: kj } });
        }
  pairs.sort((p, q) => p.d - q.d);
  const partner = new Map<string, E>();
  const key = (e: E) => `${e.i}:${e.k}`;
  for (const p of pairs) {
    if (partner.has(key(p.a)) || partner.has(key(p.b))) continue;
    partner.set(key(p.a), p.b);
    partner.set(key(p.b), p.a);
  }
  const seen = new Array<boolean>(n).fill(false);
  const out: InkStroke[][] = [];
  const walk = (start: number, entry: 0 | 1) => {
    const order: InkStroke[] = [];
    let i = start;
    let k = entry;
    while (i >= 0 && !seen[i]) {
      seen[i] = true;
      const pts = k === 0 ? strokes[i].pts : strokes[i].pts.slice().reverse();
      order.push({ id: strokes[i].id, pts });
      const nx = partner.get(key({ i, k: (1 - k) as 0 | 1 }));
      if (!nx) break;
      i = nx.i;
      k = nx.k;
    }
    out.push(order);
  };
  // 사슬의 끝(짝 없는 끝점)에서 먼저 출발하고, 남은 건 고리.
  for (let i = 0; i < n; i++) {
    if (seen[i]) continue;
    if (!partner.has(key({ i, k: 0 }))) walk(i, 0);
    else if (!partner.has(key({ i, k: 1 }))) walk(i, 1);
  }
  for (let i = 0; i < n; i++) if (!seen[i]) walk(i, 0);
  return out;
}

/**
 * 끝점 후보 짝으로 이루어진 닫힌 고리(2~5획) 중 윤곽으로 인정되는 것 — 연결 끝이 모서리 곁을 지나도 고리를 뺏기지 않게
 * 탐욕 매칭이 아니라 고리 탐색으로 찾는다. 모서리 어긋남 합이 작은 고리부터 확정한다.
 */
function cycles(strokes: InkStroke[]): { chain: InkStroke[]; cost: number }[] {
  const n = strokes.length;
  const lens = strokes.map((s) => pathLength(s.pts));
  const end = (i: number, k: 0 | 1) => (k === 0 ? strokes[i].pts[0] : strokes[i].pts[strokes[i].pts.length - 1]);
  const nb = new Map<string, { j: number; m: 0 | 1; d: number }[]>();
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      for (const ki of [0, 1] as const)
        for (const kj of [0, 1] as const) {
          const d = dist(end(i, ki), end(j, kj));
          if (d <= Math.max(8, 0.3 * Math.min(lens[i], lens[j]))) {
            const key = `${i}:${ki}`;
            (nb.get(key) ?? nb.set(key, []).get(key)!).push({ j, m: kj, d });
          }
        }
    }
  const found: { chain: InkStroke[]; cost: number; key: string }[] = [];
  const seenKey = new Set<string>();
  const dfs = (s0: number, k0: 0 | 1, path: { i: number; k: 0 | 1 }[], cost: number) => {
    const last = path[path.length - 1];
    for (const c of nb.get(`${last.i}:${1 - last.k}`) ?? []) {
      if (c.j === s0) {
        if (c.m !== k0 || path.length < 2) continue;
        const key = path.map((p) => p.i).sort((a, b) => a - b).join(",");
        if (seenKey.has(key)) continue;
        const chain = path.map((p) => ({ id: strokes[p.i].id, pts: p.k === 0 ? strokes[p.i].pts : strokes[p.i].pts.slice().reverse() }));
        if (classifyClosed(join(chain))) {
          seenKey.add(key);
          found.push({ chain, cost: cost + c.d, key });
        }
      } else if (c.j > s0 && path.length < 5 && !path.some((p) => p.i === c.j)) {
        dfs(s0, k0, [...path, { i: c.j, k: c.m }], cost + c.d);
      }
    }
  };
  for (let i = 0; i < n; i++) for (const k of [0, 1] as const) dfs(i, k, [{ i, k }], 0);
  return found.sort((a, b) => a.cost / a.chain.length - b.cost / b.chain.length);
}

const join = (cs: InkStroke[]): Pt[] => cs.flatMap((s) => s.pts);

// ── 연결 ────────────────────────────────────────────────────────────────
function rectDist(p: Pt, n: InkNode): number {
  const dx = Math.max(Math.abs(p.x - n.cx) - n.w / 2, 0);
  const dy = Math.max(Math.abs(p.y - n.cy) - n.h / 2, 0);
  return Math.hypot(dx, dy);
}
const margin = (n: InkNode) => Math.min(40, Math.max(12, 0.25 * Math.min(n.w, n.h)));
function attach(p: Pt, nodes: InkNode[]): InkNode | null {
  let best: InkNode | null = null;
  let bd = Infinity;
  let ba = Infinity;
  for (const n of nodes) {
    const d = rectDist(p, n);
    if (d > margin(n)) continue;
    const a = n.w * n.h;
    // 안쪽(d=0)이 겹치면 작은 쪽 — 큰 틀 안의 작은 노드를 잇는 경우.
    if (d < bd - 1e-9 || (Math.abs(d - bd) < 1e-9 && a < ba)) {
      best = n;
      bd = d;
      ba = a;
    }
  }
  return best;
}

const ends2 = (s: InkStroke): [Pt, Pt] => [s.pts[0], s.pts[s.pts.length - 1]];

export function recognize(strokes: InkStroke[]): Recognition {
  const usable = strokes.filter((s) => s.pts.length >= 2);
  const used = new Set<string>();
  const nodes: InkNode[] = [];

  // 1) 닫힌 윤곽 → 노드. 한 획으로 닫힌 것을 먼저 확정한 뒤(연결 끝이 근처에 닿아 사슬이 엉키는 걸 막는다),
  //    남은 획을 끝점으로 이어 닫힌 윤곽을 찾는다(네모 2~4획).
  const push = (chain: InkStroke[], c: NonNullable<ReturnType<typeof classifyClosed>>) => {
    nodes.push({ id: `k${nodes.length}`, ...c, strokeIds: chain.map((s) => s.id) });
    for (const s of chain) used.add(s.id);
  };
  for (const s of usable) {
    const c = classifyClosed(s.pts);
    if (c) push([s], c);
  }
  for (const cy of cycles(usable.filter((s) => !used.has(s.id)))) {
    if (cy.chain.some((s) => used.has(s.id))) continue;
    const c = classifyClosed(join(cy.chain));
    if (c) push(cy.chain, c);
  }
  for (const chain of chains(usable.filter((s) => !used.has(s.id)))) {
    if (chain.length < 2) continue;
    const c = classifyClosed(join(chain));
    if (c) push(chain, c);
  }
  nodes.sort((a, b) => a.cy - b.cy || a.cx - b.cx);
  nodes.forEach((n, i) => (n.id = `k${i}`));

  // 2) 남은 획 → 연결 몸통(양 끝이 서로 다른 노드 곁) + 화살촉(몸통 끝 곁의 짧은 획).
  const rest = usable.filter((s) => !used.has(s.id));
  const info = rest.map((s) => {
    const [a, b] = ends2(s);
    return { s, len: pathLength(s.pts), a, b, na: attach(a, nodes), nb: attach(b, nodes) };
  });
  const isShaft = (x: (typeof info)[number]) => !!x.na && !!x.nb && x.na !== x.nb;
  const shafts: typeof info = [];
  const taken = new Set<string>();
  // 긴 몸통부터 확정 → 짧은 획(화살촉 후보)이 몸통으로 오인되는 걸 막는다.
  for (const x of info.filter((x) => x.len >= 45 && isShaft(x)).sort((p, q) => q.len - p.len)) {
    shafts.push(x);
    taken.add(x.s.id);
  }
  const headsOf = new Map<string, { s0: string[]; s1: string[] }>();
  for (const sh of shafts) headsOf.set(sh.s.id, { s0: [], s1: [] });
  const nearEnd = (h: InkStroke, e: Pt, len: number) => {
    const reach = Math.max(18, 0.12 * len);
    return h.pts.some((q) => dist(q, e) <= reach);
  };
  for (const x of info) {
    if (taken.has(x.s.id)) continue;
    let bestSh: (typeof shafts)[number] | null = null;
    let bestEnd: 0 | 1 = 1;
    let bd = Infinity;
    for (const sh of shafts) {
      if (x.len > Math.max(60, 0.4 * sh.len)) continue;
      for (const k of [0, 1] as const) {
        const e = k === 0 ? sh.a : sh.b;
        const o = k === 0 ? sh.b : sh.a;
        if (!nearEnd(x.s, e, sh.len)) continue;
        const dmin = Math.min(...x.s.pts.map((q) => dist(q, e)));
        const dother = Math.min(...x.s.pts.map((q) => dist(q, o)));
        if (dmin < dother && dmin < bd) {
          bd = dmin;
          bestSh = sh;
          bestEnd = k;
        }
      }
    }
    if (bestSh && x.len >= 6) {
      headsOf.get(bestSh.s.id)![bestEnd === 0 ? "s0" : "s1"].push(x.s.id);
      taken.add(x.s.id);
    }
  }
  // 짧은 몸통(가까운 두 노드 사이) — 화살촉으로 안 쓰인 남은 획.
  for (const x of info.filter((x) => !taken.has(x.s.id) && x.len >= 20 && isShaft(x)).sort((p, q) => q.len - p.len)) {
    shafts.push(x);
    taken.add(x.s.id);
    headsOf.set(x.s.id, { s0: [], s1: [] });
  }

  const links: InkLink[] = [];
  const seenPair = new Set<string>();
  for (const sh of shafts) {
    const h = headsOf.get(sh.s.id)!;
    const h0 = h.s0.length > 0;
    const h1 = h.s1.length > 0;
    let from = sh.na!;
    let to = sh.nb!;
    let directed = true;
    if (h0 && !h1) [from, to] = [to, from];
    else if (!h0 && !h1) directed = false;
    const both = h0 && h1;
    const k = `${from.id}>${to.id}`;
    const kr = `${to.id}>${from.id}`;
    if (seenPair.has(k) || (!directed && seenPair.has(kr))) {
      continue; // 같은 짝의 겹친 선 — 아래 leftover 로 가지 않게 획은 쓴 것으로 둔다
    }
    seenPair.add(k);
    links.push({ from: from.id, to: to.id, directed, both, strokeIds: [sh.s.id, ...h.s0, ...h.s1] });
  }
  const consumed = new Set<string>(used);
  for (const l of links) for (const id of l.strokeIds) consumed.add(id);
  for (const sh of shafts) {
    consumed.add(sh.s.id);
    const h = headsOf.get(sh.s.id)!;
    for (const id of [...h.s0, ...h.s1]) consumed.add(id);
  }
  const leftover = strokes.filter((s) => !consumed.has(s.id)).map((s) => s.id);
  return { nodes, links, leftover };
}

// ── 문서로 ──────────────────────────────────────────────────────────────
const SHAPE_OF: Record<InkKind, Shape | undefined> = { box: undefined, round: "round", decision: "decision" };

/** 알아본 결과를 문서에 얹는다 — 노드는 그린 자리(중심 기준) 그대로, 글자는 비어 있다(E4 손글씨 AI 인식은 도형 인식과 분리해 `labels` 로 얹는다). 한 번의 apply 용으로 새 문서를 돌려준다. */
export function inkToDiagram(d: DiagramV2, rec: Recognition, labels?: Readonly<Record<string, string>>): { d: DiagramV2; ids: string[] } {
  let cur = d;
  const idOf = new Map<string, string>();
  const pos: Record<string, [number, number]> = {};
  const ids: string[] = [];
  for (const n of rec.nodes) {
    const id = nextId(cur, "n");
    const shape = SHAPE_OF[n.kind];
    const label = labels?.[n.id] ?? "";
    const node: MapNode = { id, label, ...(shape ? { shape } : {}) };
    cur = { ...cur, nodes: [...cur.nodes, node] };
    const sz = nodeSize(label, { shape });
    pos[id] = [Math.round(n.cx - sz.w / 2), Math.round(n.cy - sz.h / 2)];
    idOf.set(n.id, id);
    ids.push(id);
  }
  for (const l of rec.links) {
    const a = idOf.get(l.from);
    const b = idOf.get(l.to);
    if (!a || !b) continue;
    const r = addEdge(cur, a, b);
    if (!r) continue;
    cur = l.both ? { ...r.d, edges: r.d.edges.map((e) => (e.id === r.id ? { ...e, style: { ...e.style, both: true as const } } : e)) } : r.d;
  }
  return { d: setPos(cur, pos), ids };
}
