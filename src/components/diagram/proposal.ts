// AI 결과를 "유령 제안"으로 — 바로 적용하지 않고 캔버스에 겹쳐 보여 주고 수락/거절만 고르게 한다(O3 ②③, Napkin식 "고르기만").
// 텍스트 → 모델 해석은 AI 쪽(`parseText(cleaned, prevFromSourceText)`)이 했고, 여기서는 **살아 있는 모델과 id 로 병합**한다:
// AI 가 보존한 id 의 노드는 live 의 색·접힘·링크·위치를 그대로 물려받는다(텍스트에는 없는 것들이라 AI 출력에서 사라진다).
import { byId, type DiagramV2, type MapEdge, type MapNode } from "./model";

export interface Proposal {
  /** 수락하면 이 모델이 문서가 된다. */
  next: DiagramV2;
  /** 캔버스에 그릴 겹친 그림 = next + 지워질 노드(흐리게). */
  shown: DiagramV2;
  added: Set<string>;
  removed: Set<string>;
  changed: Set<string>;
  edgesAdded: Set<string>;
  edgesRemoved: Set<string>;
}

export function buildProposal(live: DiagramV2, incoming: DiagramV2): Proposal {
  const liveBy = byId(live);
  const nodes: MapNode[] = incoming.nodes.map((n) => {
    const old = liveBy.get(n.id);
    if (!old) return n;
    const merged: MapNode = { ...n };
    if (old.color) merged.color = old.color;
    if (old.edgeStyle) merged.edgeStyle = old.edgeStyle;
    if (old.collapsed) merged.collapsed = true;
    if (old.link) merged.link = old.link;
    if (!merged.shape && old.shape) merged.shape = old.shape;
    return merged;
  });
  const ids = new Set(nodes.map((n) => n.id));

  // 연결: (from,to) 가 같으면 live 의 id 를 이어받는다. 새 연결은 live 어떤 id 와도 안 겹치게.
  const liveEdge = new Map(live.edges.map((e) => [`${e.from}\u0000${e.to}`, e]));
  const taken = new Set<string>();
  let ec = live.edges.reduce((m, e) => Math.max(m, Number(/^e(\d+)$/.exec(e.id)?.[1] ?? 0)), 0);
  const edges: MapEdge[] = [];
  for (const e of incoming.edges) {
    if (!ids.has(e.from) || !ids.has(e.to) || e.from === e.to) continue;
    const key = `${e.from}\u0000${e.to}`;
    if (edges.some((x) => `${x.from}\u0000${x.to}` === key)) continue;
    const old = liveEdge.get(key);
    const id = old && !taken.has(old.id) ? old.id : `e${++ec}`;
    taken.add(id);
    const edge: MapEdge = { id, from: e.from, to: e.to };
    if (e.label) edge.label = e.label;
    const style = e.style ?? old?.style;
    if (style) edge.style = style;
    edges.push(edge);
  }

  const pos = live.pos ? Object.fromEntries(Object.entries(live.pos).filter(([k]) => ids.has(k))) : undefined;
  const next: DiagramV2 = { v: 2, ...(live.dir ? { dir: live.dir } : {}), nodes, edges, ...(pos && Object.keys(pos).length ? { pos } : {}), ...(live.points?.length ? { points: live.points } : {}) };

  const added = new Set(nodes.filter((n) => !liveBy.has(n.id)).map((n) => n.id));
  const changed = new Set(
    nodes.filter((n) => {
      const o = liveBy.get(n.id);
      return !!o && (o.label !== n.label || o.parent !== n.parent);
    }).map((n) => n.id),
  );
  const removed = new Set(live.nodes.filter((n) => !ids.has(n.id)).map((n) => n.id));
  const liveEdgeIds = new Set(live.edges.map((e) => e.id));
  const nextEdgeIds = new Set(edges.map((e) => e.id));
  const edgesAdded = new Set(edges.filter((e) => !liveEdgeIds.has(e.id)).map((e) => e.id));
  const edgesRemoved = new Set(live.edges.filter((e) => !nextEdgeIds.has(e.id)).map((e) => e.id));

  // 겹친 그림: 지워질 노드는 그대로 남겨 흐리게(부모가 같이 사라졌으면 루트 자리). 지워질 연결도 점선으로 남긴다.
  const keptRemoved = live.nodes
    .filter((n) => removed.has(n.id))
    .map((n) => (n.parent && !ids.has(n.parent) && !removed.has(n.parent) ? { ...n, parent: undefined } : n));
  const shown: DiagramV2 = {
    ...next,
    nodes: [...nodes, ...keptRemoved],
    edges: [...edges, ...live.edges.filter((e) => edgesRemoved.has(e.id) && (ids.has(e.from) || removed.has(e.from)) && (ids.has(e.to) || removed.has(e.to)))],
  };
  return { next, shown, added, removed, changed, edgesAdded, edgesRemoved };
}

export const isNoop = (p: Proposal): boolean =>
  !p.added.size && !p.removed.size && !p.changed.size && !p.edgesAdded.size && !p.edgesRemoved.size;
