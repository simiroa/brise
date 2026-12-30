// 관계도 v2 → 읽기 전용 미니 <svg>. 고스트(어시스트 호버)·섹션 미리보기가 쓴다. 훅 없음 — 어디서든 싸게 그린다.
// 배치는 캔버스와 같은 layoutFor/nodeSize. 색은 토큰만(리터럴 금지).
import { branchIndex, BRANCH_COLORS, TONE_STROKE, flippedIds, layoutFor, sizeOf } from "./treeLayout";
import { setDir, type DiagramV2, type Tone } from "./model";

const PAD = 16;
const TONE_LINE: Record<Tone, string> = {
  default: "var(--line)",
  accent: "var(--accent)",
  warn: "var(--warn)",
  done: "var(--ok)",
  muted: "var(--muted)",
};

type Box = { x: number; y: number; w: number; h: number };

/** nodeSize 가 쓰는 같은 폭 어림(CJK 15 / 그 밖 8)으로 상자에 들어갈 만큼만 남기고 …. */
function clip(label: string, w: number): string {
  const room = w - 24;
  let used = 0;
  let out = "";
  for (const ch of label) {
    const cw = ch.charCodeAt(0) >= 0x2e80 ? 15 : 8;
    if (used + cw > room) return out + "…";
    used += cw;
    out += ch;
  }
  return out;
}

/** 캔버스(MapCanvas.handlesFor)와 같은 붙는 면: down 은 아래→위, 그 밖은 오른쪽→왼쪽(거울쪽 노드가 끼면 반대). */
const curve = (a: Box, b: Box, down: boolean, left: boolean) => {
  if (down) {
    const sx = a.x + a.w / 2;
    const sy = a.y + a.h;
    const ex = b.x + b.w / 2;
    const ey = b.y;
    const m = (sy + ey) / 2;
    return `M${sx},${sy} C${sx},${m} ${ex},${m} ${ex},${ey}`;
  }
  const sx = left ? a.x : a.x + a.w;
  const sy = a.y + a.h / 2;
  const ex = left ? b.x + b.w : b.x;
  const ey = b.y + b.h / 2;
  const m = (sx + ex) / 2;
  return `M${sx},${sy} C${m},${sy} ${m},${ey} ${ex},${ey}`;
};

/** 좁은 자리(챗)에서 더 좁게 그려지는 방향 — 가로 트리가 넘치면 세로 트리로. 저장되는 관계도의 방향은 건드리지 않는다(그리기용). */
export function narrowerDir(model: DiagramV2): DiagramV2 {
  const width = (m: DiagramV2) => {
    const pos = layoutFor(m);
    const boxes = m.nodes.flatMap((n) => (pos[n.id] ? [{ x: pos[n.id].x, w: sizeOf(n).w }] : []));
    return Math.max(...boxes.map((b) => b.x + b.w)) - Math.min(...boxes.map((b) => b.x));
  };
  const down = setDir(model, "down");
  return model.nodes.length && width(down) < width(model) ? down : model;
}

/** `minScale` = `fit` 로 줄일 때의 바닥 — 그보다 좁으면 줄이지 않고 바깥이 가로로 민다(글자가 읽히게). */
export function DiagramStaticSvg({ model, fit, minScale }: { model: DiagramV2; fit?: boolean; minScale?: number }) {
  if (!model.nodes.length) return null;
  const pos = layoutFor(model);
  const branch = branchIndex(model);
  const flipped = flippedIds(model, pos);
  const down = model.dir === "down";
  const link = (from: string, to: string, a: Box, b: Box) => curve(a, b, down, flipped.has(from) || flipped.has(to));
  const box = new Map<string, Box>();
  for (const n of model.nodes) {
    const p = pos[n.id];
    if (p) box.set(n.id, { x: p.x, y: p.y, ...sizeOf(n) });
  }
  if (!box.size) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const b of box.values()) {
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  const vx = x0 - PAD;
  const vy = y0 - PAD;
  const vw = x1 - x0 + PAD * 2;
  const vh = y1 - y0 + PAD * 2;
  return (
    <svg
      viewBox={`${vx} ${vy} ${vw} ${vh}`}
      width={fit ? "100%" : vw}
      height={fit ? "100%" : vh}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      data-testid="diagram-static-svg"
      style={fit ? { maxWidth: vw, minWidth: minScale ? vw * minScale : undefined } : undefined}
    >
      {model.nodes.map((n) => {
        const a = n.parent ? box.get(n.parent) : undefined;
        const b = box.get(n.id);
        if (!a || !b) return null;
        const bi = branch.get(n.id) ?? -1;
        const stroke = n.edgeStyle?.color ? TONE_STROKE[n.edgeStyle.color] : bi < 0 ? "var(--muted)" : BRANCH_COLORS[bi % BRANCH_COLORS.length];
        return <path key={`t-${n.id}`} data-tree={n.id} d={link(n.parent!, n.id, a, b)} fill="none" stroke={stroke} strokeWidth={n.edgeStyle?.thick ? 3 : 1.5} strokeDasharray={n.edgeStyle?.dash ? "5 4" : undefined} opacity={0.7} />;
      })}
      {model.edges.map((e) => {
        const a = box.get(e.from);
        const b = box.get(e.to);
        if (!a || !b) return null;
        return <path key={e.id} data-edge={e.id} d={link(e.from, e.to, a, b)} fill="none" stroke={e.style?.color ? TONE_STROKE[e.style.color] : "var(--muted)"} strokeWidth={e.style?.thick ? 2.4 : 1.2} strokeDasharray="4 3" />;
      })}
      {model.nodes.map((n) => {
        const b = box.get(n.id);
        if (!b) return null;
        return (
          <g key={n.id} data-node={n.id}>
            <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={8} fill="var(--surface)" stroke={TONE_LINE[n.color ?? "default"]} strokeWidth={1.2} />
            <text x={b.x + 12} y={b.y + b.h / 2} dominantBaseline="central" fill="var(--text)" style={{ fontSize: "var(--diagram-static-text, var(--text-xs))" }}>
              {clip(n.label, b.w)}
            </text>
            {n.link && <circle data-link={n.id} cx={b.x + b.w - 10} cy={b.y + 10} r={3} fill="var(--accent)" />}
          </g>
        );
      })}
    </svg>
  );
}
