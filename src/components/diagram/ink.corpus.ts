// 합성 획 말뭉치 — 고정 시드로 "사람이 그린 듯한" 획을 만든다. 진짜 손글씨가 아니다:
// 흔들림·덜 닫힘·여러 획·겹침·화살촉 유무를 분포로 흉내 낸 것이라, 여기서 맞힌 비율은 실제 필기에서의 비율이 아니다.
import type { InkKind, InkStroke, Pt } from "./ink";

export function rng(seed: number) {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const range = (lo: number, hi: number) => lo + (hi - lo) * u();
  const gauss = () => Math.sqrt(-2 * Math.log(u() || 1e-9)) * Math.cos(2 * Math.PI * u());
  const pick = <T,>(xs: T[]): T => xs[Math.floor(u() * xs.length)];
  return { u, range, gauss, pick };
}
type R = ReturnType<typeof rng>;

export interface TruthNode {
  kind: InkKind;
  cx: number;
  cy: number;
  w: number;
  h: number;
}
export interface TruthLink {
  a: number;
  b: number;
  /** 화살촉이 있어 방향이 정해진 연결 — a→b. 없으면 방향 무관. */
  directed: boolean;
}
export interface Scene {
  seed: number;
  strokes: InkStroke[];
  nodes: TruthNode[];
  links: TruthLink[];
  /** 노드도 연결도 아닌 낙서 획 수 — 노드로 오인되면 안 된다. */
  noise: number;
}

/** 이상적인 경로(점열)를 사람 손처럼: 불규칙한 간격 + 느린 출렁임 + 잔떨림 + 모서리 둥글림. */
function handDraw(r: R, ideal: Pt[], size: number, opts: { wobble?: number } = {}): Pt[] {
  const total = ideal.reduce((s, p, i) => (i ? s + Math.hypot(p.x - ideal[i - 1].x, p.y - ideal[i - 1].y) : 0), 0);
  const amp = (opts.wobble ?? 1) * size * r.range(0.012, 0.03);
  const f1 = r.range(1.2, 2.6), f2 = r.range(3, 6), p1 = r.range(0, 6.28), p2 = r.range(0, 6.28);
  const out: Pt[] = [];
  let s = 0;
  const at = (dist: number): Pt => {
    // 이상 경로 위 호 길이 dist 의 점
    let acc = 0;
    for (let k = 1; k < ideal.length; k++) {
      const seg = Math.hypot(ideal[k].x - ideal[k - 1].x, ideal[k].y - ideal[k - 1].y);
      if (acc + seg >= dist || k === ideal.length - 1) {
        const t = seg ? Math.min(1, (dist - acc) / seg) : 0;
        return { x: ideal[k - 1].x + (ideal[k].x - ideal[k - 1].x) * t, y: ideal[k - 1].y + (ideal[k].y - ideal[k - 1].y) * t };
      }
      acc += seg;
    }
    return ideal[ideal.length - 1];
  };
  while (s <= total) {
    const q = at(s);
    const n = amp * (Math.sin((s / total) * f1 * 6.28 + p1) + 0.5 * Math.sin((s / total) * f2 * 6.28 + p2));
    // 법선 방향 대신 간단히 x·y 양쪽에 흔들림(근사)
    out.push({ x: q.x + n * 0.8 + r.gauss() * 0.7, y: q.y + n * 0.6 + r.gauss() * 0.7 });
    s += r.range(3, 9);
  }
  out.push(at(total));
  // 모서리 둥글림(이동 평균 2회)
  let cur = out;
  for (let pass = 0; pass < 2; pass++) {
    cur = cur.map((p, k) => {
      if (k === 0 || k === cur.length - 1) return p;
      return { x: (cur[k - 1].x + p.x + cur[k + 1].x) / 3, y: (cur[k - 1].y + p.y + cur[k + 1].y) / 3 };
    });
  }
  return cur;
}

const rot = (p: Pt, c: Pt, ang: number): Pt => {
  const co = Math.cos(ang), si = Math.sin(ang);
  return { x: c.x + (p.x - c.x) * co - (p.y - c.y) * si, y: c.y + (p.x - c.x) * si + (p.y - c.y) * co };
};

/** 모양의 이상 윤곽(시계 방향 닫힌 점열, 시작점 = 위쪽 왼쪽 부근). */
function outline(kind: InkKind, t: TruthNode): Pt[] {
  const x0 = t.cx - t.w / 2, x1 = t.cx + t.w / 2, y0 = t.cy - t.h / 2, y1 = t.cy + t.h / 2;
  if (kind === "box") return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }, { x: x0, y: y0 }];
  if (kind === "decision") return [{ x: t.cx, y: y0 }, { x: x1, y: t.cy }, { x: t.cx, y: y1 }, { x: x0, y: t.cy }, { x: t.cx, y: y0 }];
  const out: Pt[] = [];
  for (let k = 0; k <= 48; k++) {
    const a = -Math.PI / 2 + (k / 48) * 2 * Math.PI;
    out.push({ x: t.cx + (t.w / 2) * Math.cos(a), y: t.cy + (t.h / 2) * Math.sin(a) });
  }
  return out;
}

/** poly 위 호 길이 비율 [from,to] 구간을 촘촘히(to 가 1 을 넘으면 한 바퀴 넘겨 겹쳐 그림). */
const sub = (poly: Pt[], from: number, to: number): Pt[] => {
  const lens: number[] = [0];
  for (let i = 1; i < poly.length; i++) lens.push(lens[i - 1] + Math.hypot(poly[i].x - poly[i - 1].x, poly[i].y - poly[i - 1].y));
  const L = lens[lens.length - 1];
  const pointAt = (s: number): Pt => {
    s = ((s % L) + L) % L;
    for (let i = 1; i < poly.length; i++)
      if (lens[i] >= s) {
        const t = (s - lens[i - 1]) / (lens[i] - lens[i - 1] || 1);
        return { x: poly[i - 1].x + (poly[i].x - poly[i - 1].x) * t, y: poly[i - 1].y + (poly[i].y - poly[i - 1].y) * t };
      }
    return poly[poly.length - 1];
  };
  const out: Pt[] = [];
  const n = Math.max(2, Math.ceil(((to - from) * L) / 3));
  for (let k = 0; k <= n; k++) out.push(pointAt((from + ((to - from) * k) / n) * L));
  return out;
};

function drawShape(r: R, kind: InkKind, t: TruthNode, id: () => string): InkStroke[] {
  const size = Math.max(t.w, t.h);
  const tilt = r.gauss() * 0.04;
  const base = outline(kind, t);
  const tw = (pts: Pt[]) => pts.map((p) => rot(p, { x: t.cx, y: t.cy }, tilt));
  const strokesN = kind === "box" ? r.pick([1, 1, 1, 2, 3, 4, 4]) : kind === "decision" ? r.pick([1, 1, 4]) : r.pick([1, 1, 1, 2]);
  const mk = (pts: Pt[]) => ({ id: id(), pts: tw(handDraw(r, pts, size)) });
  if (strokesN === 1) {
    // 시작점·덜 닫힘(−0.2) ~ 겹쳐 그림(+0.1)
    const start = r.u();
    const over = r.range(-0.2, 0.1);
    return [mk(sub(base, start, start + 1 + over))];
  }
  if (kind === "box" && strokesN >= 3) {
    // 변마다 한 획(3획 = 한 변은 두 변을 이은 ㄱ자)
    const sides: Pt[][] = [0, 1, 2, 3].map((k) => [base[k], base[k + 1]]);
    const extend = (s: Pt[], a: number, b: number): Pt[] => {
      const [p, q] = s;
      const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
      const ux = (q.x - p.x) / len, uy = (q.y - p.y) / len;
      return [{ x: p.x - ux * a * len, y: p.y - uy * a * len }, { x: q.x + ux * b * len, y: q.y + uy * b * len }];
    };
    const groups = strokesN === 4 ? sides.map((s) => [s]) : [[sides[0], sides[1]], [sides[2]], [sides[3]]];
    return groups.map((g) => {
      const pts = g.length === 1
        ? extend(g[0], r.range(-0.1, 0.09), r.range(-0.1, 0.09))
        : [extend(g[0], r.range(-0.1, 0.09), 0)[0], g[0][1], extend(g[1], 0, r.range(-0.1, 0.09))[1]];
      return mk(pts);
    });
  }
  if (kind === "decision" && strokesN === 4) {
    return [0, 1, 2, 3].map((k) => {
      const [p, q] = [base[k], base[k + 1]];
      const e = () => r.range(-0.08, 0.08);
      return mk([{ x: p.x + (p.x - q.x) * e(), y: p.y + (p.y - q.y) * e() }, { x: q.x + (q.x - p.x) * e(), y: q.y + (q.y - p.y) * e() }]);
    });
  }
  // 2획: 윤곽을 절반씩(끝이 서로 조금 어긋남)
  const s0 = r.u();
  const cut = r.range(0.45, 0.55);
  return [mk(sub(base, s0, s0 + cut + r.range(-0.05, 0.04))), mk(sub(base, s0 + cut + r.range(-0.04, 0.05), s0 + 1 + r.range(-0.05, 0.05)))];
}

/** 모양 경계 위의 점 — 중심에서 방향 (dx,dy) 로 나가 만나는 곳. */
function boundary(t: TruthNode, kind: InkKind, dx: number, dy: number): Pt {
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  let s: number;
  if (kind === "box") s = Math.min(Math.abs(ux) > 1e-9 ? t.w / 2 / Math.abs(ux) : Infinity, Math.abs(uy) > 1e-9 ? t.h / 2 / Math.abs(uy) : Infinity);
  else if (kind === "decision") s = 1 / (Math.abs(ux) / (t.w / 2) + Math.abs(uy) / (t.h / 2));
  else s = 1 / Math.sqrt((ux / (t.w / 2)) ** 2 + (uy / (t.h / 2)) ** 2);
  return { x: t.cx + ux * s, y: t.cy + uy * s };
}

function drawLink(r: R, A: TruthNode, B: TruthNode, id: () => string): { strokes: InkStroke[]; directed: boolean } {
  const dx = B.cx - A.cx, dy = B.cy - A.cy;
  const off = () => r.range(-12, 14);
  const pa = boundary(A, A.kind, dx, dy);
  const pb = boundary(B, B.kind, -dx, -dy);
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const a = { x: pa.x + ux * off() - uy * r.range(-6, 6), y: pa.y + uy * off() + ux * r.range(-6, 6) };
  const b = { x: pb.x - ux * off() - uy * r.range(-6, 6), y: pb.y - uy * off() + ux * r.range(-6, 6) };
  const bend = r.range(-0.1, 0.1) * len;
  const mid = { x: (a.x + b.x) / 2 - uy * bend, y: (a.y + b.y) / 2 + ux * bend };
  const ideal: Pt[] = [];
  for (let k = 0; k <= 20; k++) {
    const t = k / 20;
    ideal.push({ x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * mid.x + t * t * b.x, y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * mid.y + t * t * b.y });
  }
  const shaft: InkStroke = { id: id(), pts: handDraw(r, ideal, len, { wobble: 0.5 }) };
  const headKind = r.pick(["none", "none", "none", "v", "v", "two", "two", "two"] as const);
  if (headKind === "none") return { strokes: [shaft], directed: false };
  // 화살촉: 끝점 b 에서 진행 반대 방향으로 ±각도
  const tip = { x: b.x + r.gauss() * 2, y: b.y + r.gauss() * 2 };
  const hl = r.range(10, 18);
  const ang = Math.atan2(b.y - mid.y, b.x - mid.x) + Math.PI; // 되돌아오는 방향
  const spread = r.range(0.4, 0.66);
  const barb = (s: number) => ({ x: tip.x + hl * r.range(0.9, 1.1) * Math.cos(ang + s * (spread + r.gauss() * 0.08)), y: tip.y + hl * r.range(0.9, 1.1) * Math.sin(ang + s * (spread + r.gauss() * 0.08)) });
  if (headKind === "v") {
    return { strokes: [shaft, { id: id(), pts: handDraw(r, [barb(1), tip, barb(-1)], hl * 3, { wobble: 0.3 }) }], directed: true };
  }
  return {
    strokes: [shaft, { id: id(), pts: handDraw(r, [barb(1), tip], hl * 2, { wobble: 0.3 }) }, { id: id(), pts: handDraw(r, [barb(-1), tip], hl * 2, { wobble: 0.3 }) }],
    directed: true,
  };
}

const segHitsBox = (p: Pt, q: Pt, t: TruthNode, pad: number): boolean => {
  for (let k = 0; k <= 30; k++) {
    const u = k / 30;
    const x = p.x + (q.x - p.x) * u, y = p.y + (q.y - p.y) * u;
    if (Math.abs(x - t.cx) < t.w / 2 + pad && Math.abs(y - t.cy) < t.h / 2 + pad) return true;
  }
  return false;
};

/** 장면 하나 — 노드 2~5개, 이어진 연결, 가끔 겹친 도형 한 쌍·낙서 한 획. 같은 시드 = 같은 장면. */
export function makeScene(seed: number): Scene {
  const r = rng(seed * 7919 + 13);
  let counter = 0;
  const id = () => `s${seed}-${counter++}`;
  const n = r.pick([2, 3, 3, 4, 4, 5]);
  const overlap = r.u() < 0.15;
  const nodes: TruthNode[] = [];
  const cols = 3;
  for (let k = 0; k < n; k++) {
    const w = r.range(70, 190), h = r.range(44, 120);
    const gx = (k % cols) * 300 + r.range(-25, 25), gy = Math.floor(k / cols) * 230 + r.range(-25, 25);
    nodes.push({ kind: r.pick<InkKind>(["box", "box", "round", "round", "decision"]), cx: 150 + gx, cy: 120 + gy, w: k === 0 && overlap ? w : w, h });
  }
  let overlapped = -1;
  if (overlap && n >= 2) {
    // 두 번째 노드를 첫 노드 모서리에 걸친다 — 겹침 비율 15~35%
    const A = nodes[0], B = nodes[1];
    B.cx = A.cx + A.w / 2 + B.w / 2 - Math.min(A.w, B.w) * r.range(0.15, 0.35);
    B.cy = A.cy + r.range(-0.2, 0.3) * A.h;
    overlapped = 1;
  }
  const strokes: InkStroke[] = [];
  for (const t of nodes) strokes.push(...drawShape(r, t.kind, t, id));
  const links: TruthLink[] = [];
  const wanted: [number, number][] = [];
  for (let k = 1; k < n; k++) wanted.push([r.range(0, 1) < 0.3 ? Math.floor(r.range(0, k)) : k - 1, k]);
  if (n >= 4 && r.u() < 0.5) wanted.push([0, n - 1]);
  for (const [i0, j0] of wanted) {
    const [i, j] = r.u() < 0.5 ? [i0, j0] : [j0, i0];
    if (i === overlapped || j === overlapped) {
      if ((i === 0 && j === overlapped) || (j === 0 && i === overlapped)) continue; // 겹친 한 쌍은 잇지 않는다
    }
    if (links.some((l) => (l.a === i && l.b === j) || (l.a === j && l.b === i))) continue;
    const A = nodes[i], B = nodes[j];
    if (nodes.some((m, k) => k !== i && k !== j && segHitsBox({ x: A.cx, y: A.cy }, { x: B.cx, y: B.cy }, m, 6))) continue;
    if (Math.hypot(A.cx - B.cx, A.cy - B.cy) < (A.w + B.w) / 2 * 0.6 + 40) continue;
    // 끝이 서로 다른 모양 곁에 닿아야 연결 — 너무 가까우면(경계 간격 < 45) 건너뛴다
    const pa = boundary(A, A.kind, B.cx - A.cx, B.cy - A.cy), pb = boundary(B, B.kind, A.cx - B.cx, A.cy - B.cy);
    if (Math.hypot(pa.x - pb.x, pa.y - pb.y) < 45) continue;
    const dl = drawLink(r, A, B, id);
    strokes.push(...dl.strokes);
    links.push({ a: i, b: j, directed: dl.directed });
  }
  let noise = 0;
  if (r.u() < 0.1) {
    // 낙서: 어느 노드와도 먼 곳의 짧은 물결선
    const x = 150 + r.range(0, 500), y = 560;
    const pts: Pt[] = [];
    for (let k = 0; k < 16; k++) pts.push({ x: x + k * 5, y: y + Math.sin(k) * 6 });
    strokes.push({ id: id(), pts });
    noise++;
  }
  return { seed, strokes, nodes, links, noise };
}

export interface Score {
  scenes: number;
  nodes: number;
  nodesFound: number;
  nodesKindOk: number;
  links: number;
  linksOk: number;
  falseNodes: number;
  falseLinks: number;
  byKind: Record<InkKind, { n: number; ok: number }>;
  misses: string[];
}

/** 인식 결과를 정답과 맞춰 본다 — 노드는 중심 거리(≤ 크기의 25%)로 짝짓고, 연결은 짝지은 노드 쌍·방향으로 판정. */
export function scoreScenes(seeds: number[], rec: (s: InkStroke[]) => import("./ink").Recognition): Score {
  const sc: Score = { scenes: seeds.length, nodes: 0, nodesFound: 0, nodesKindOk: 0, links: 0, linksOk: 0, falseNodes: 0, falseLinks: 0, byKind: { box: { n: 0, ok: 0 }, round: { n: 0, ok: 0 }, decision: { n: 0, ok: 0 } }, misses: [] };
  for (const seed of seeds) {
    const sn = makeScene(seed);
    const out = rec(sn.strokes);
    const match = new Map<number, number>(); // truth idx → recognized idx
    const usedR = new Set<number>();
    sn.nodes.forEach((t, i) => {
      sc.nodes++;
      sc.byKind[t.kind].n++;
      let best = -1, bd = Infinity;
      out.nodes.forEach((o, j) => {
        if (usedR.has(j)) return;
        const d = Math.hypot(o.cx - t.cx, o.cy - t.cy);
        if (d < 0.25 * Math.max(t.w, t.h) && d < bd) { bd = d; best = j; }
      });
      if (best >= 0) {
        usedR.add(best);
        match.set(i, best);
        sc.nodesFound++;
        if (out.nodes[best].kind === t.kind) { sc.nodesKindOk++; sc.byKind[t.kind].ok++; }
        else sc.misses.push(`seed ${seed} node ${i}: ${t.kind} → ${out.nodes[best].kind}`);
      } else sc.misses.push(`seed ${seed} node ${i}: ${t.kind} 못 찾음`);
    });
    sc.falseNodes += out.nodes.length - usedR.size;
    const usedL = new Set<number>();
    for (const l of sn.links) {
      sc.links++;
      const ra = match.get(l.a), rb = match.get(l.b);
      let ok = false;
      if (ra !== undefined && rb !== undefined) {
        const A = out.nodes[ra].id, B = out.nodes[rb].id;
        out.links.forEach((o, j) => {
          if (ok || usedL.has(j)) return;
          const fwd = o.from === A && o.to === B;
          const rev = o.from === B && o.to === A;
          if (l.directed ? fwd && o.directed : fwd || rev) { ok = true; usedL.add(j); }
        });
      }
      if (ok) sc.linksOk++;
      else sc.misses.push(`seed ${seed} link ${l.a}-${l.b}${l.directed ? " →" : ""}`);
    }
    sc.falseLinks += out.links.length - usedL.size;
  }
  return sc;
}
