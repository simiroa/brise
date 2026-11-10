// 관계도 다중 선택 동사 — 순수 함수. 캔버스(MapCanvas)·도구줄·우클릭 메뉴가 같은 것을 쓴다.
// 선택 묶음은 "최상위만" 의미가 있다: 부모와 자손이 함께 골라져 있으면 부모가 자손을 이미 끌고 간다.
import { layoutFor } from "./treeLayout";
import {
  byId, nextId, patchNode, removeNode, setParent, subtreeIds,
  type DiagramV2, type MapEdge, type MapNode,
} from "./model";

/** 선택 중 조상이 선택에 없는 노드만, 문서 순서대로. */
export function topLevel(d: DiagramV2, ids: Iterable<string>): string[] {
  const set = new Set(ids);
  const by = byId(d);
  return d.nodes
    .filter((n) => {
      if (!set.has(n.id)) return false;
      for (let p = n.parent ? by.get(n.parent) : undefined; p; p = p.parent ? by.get(p.parent) : undefined) if (set.has(p.id)) return false;
      return true;
    })
    .map((n) => n.id);
}

/** 선택 묶음 + 그 하위 전체 — 드롭 대상에서 빼야 하는 노드. */
export function withDescendants(d: DiagramV2, ids: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const id of topLevel(d, ids)) for (const x of subtreeIds(d, id)) out.add(x);
  return out;
}

/** 여러 노드에 같은 속성을 한 번에(색·모양). 한 번의 apply = 되돌리기 한 단계. */
export function patchNodes(d: DiagramV2, ids: Iterable<string>, patch: Partial<Omit<MapNode, "id">>): DiagramV2 {
  let out = d;
  for (const id of ids) out = patchNode(out, id, patch);
  return out;
}

/** 단일 삭제 규칙 그대로(노드 + 하위 + 닿은 연결·위치)를 최상위 선택마다 적용. */
export function removeNodes(d: DiagramV2, ids: Iterable<string>): DiagramV2 {
  let out = d;
  for (const id of topLevel(d, ids)) out = removeNode(out, id);
  return out;
}

/**
 * 선택한 노드**만** 지운다(하위째가 아님). 직계 자식은 루트로 승격하되, 지우기 전에 보이던 자리에 `pos` 로 고정해
 * 레이아웃이 튀지 않게 한다(그 하위는 고정된 조상을 따라간다 — layoutFor). 지운 노드에 닿은 연결은 지우고
 * 자식 쪽 교차 연결은 유지한다. 부모와 자손을 함께 골랐으면 자손도 지우고, 남은 자식만 승격한다.
 */
export function removeKeepChildren(d: DiagramV2, ids: Iterable<string>): DiagramV2 {
  const gone = new Set(ids);
  if (![...gone].some((id) => d.nodes.some((n) => n.id === id))) return d;
  const lay = layoutFor(d);
  const pos: Record<string, [number, number]> = {};
  for (const [id, p] of Object.entries(d.pos ?? {})) if (!gone.has(id)) pos[id] = p;
  const nodes: MapNode[] = [];
  for (const n of d.nodes) {
    if (gone.has(n.id)) continue;
    if (n.parent && gone.has(n.parent)) {
      const { parent: _p, ...rest } = n;
      nodes.push(rest);
      if (lay[n.id]) pos[n.id] = [Math.round(lay[n.id].x), Math.round(lay[n.id].y)];
    } else nodes.push(n);
  }
  const out: DiagramV2 = { ...d, nodes, edges: d.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to)) };
  if (Object.keys(pos).length) out.pos = pos;
  else delete out.pos;
  return out;
}

/** 트리 연결선 삭제 = 자식(과 그 하위)을 부모에서 떼어 독립 루트로, 지금 보이던 자리에 고정. 부모가 없으면 같은 문서. */
export function detachFromParent(d: DiagramV2, id: string): DiagramV2 {
  const me = d.nodes.find((n) => n.id === id);
  if (!me?.parent) return d;
  const lay = layoutFor(d);
  const { parent: _p, ...rest } = me;
  const out: DiagramV2 = { ...d, nodes: d.nodes.map((n) => (n.id === id ? rest : n)) };
  if (lay[id]) out.pos = { ...d.pos, [id]: [Math.round(lay[id].x), Math.round(lay[id].y)] };
  return out;
}

/** 최상위 선택 전체를 `parent` 의 하위로. 사이클이 되는 항목(대상이 자기 하위)은 건너뛴다. 바뀐 게 없으면 null. */
export function setParents(d: DiagramV2, ids: Iterable<string>, parent: string | undefined): DiagramV2 | null {
  let out = d;
  for (const id of topLevel(d, ids)) {
    const moved = setParent(out, id, parent);
    if (moved) out = moved;
  }
  return out === d ? null : out;
}

/** 복사된 서브트리 묶음 — 내부 연결만 담는다(바깥으로 나가는 연결은 버린다). */
export interface Clip {
  nodes: MapNode[];
  edges: MapEdge[];
  tops: string[];
  pos: Record<string, [number, number]>;
}

export function copySubtrees(d: DiagramV2, ids: Iterable<string>): Clip | null {
  const tops = topLevel(d, ids);
  if (!tops.length) return null;
  const keep = withDescendants(d, tops);
  const pos: Clip["pos"] = {};
  for (const id of keep) if (d.pos?.[id]) pos[id] = d.pos[id];
  return {
    nodes: d.nodes.filter((n) => keep.has(n.id)),
    edges: d.edges.filter((e) => keep.has(e.from) && keep.has(e.to)),
    tops,
    pos,
  };
}

const PASTE_OFFSET = 24;

/** 클립을 `parent` 의 하위(없으면 루트)로 붙인다. id 는 전부 새로 발급, 내부 연결 유지. 새 최상위 id 를 돌려준다. */
export function pasteClip(d: DiagramV2, clip: Clip, parent: string | undefined): { d: DiagramV2; ids: string[] } {
  const live = parent && byId(d).has(parent) ? parent : undefined;
  let nCount = Number(nextId(d).slice(1));
  let eCount = Number(nextId(d, "e").slice(1));
  const map = new Map<string, string>();
  for (const n of clip.nodes) map.set(n.id, `n${nCount++}`);
  const topSet = new Set(clip.tops);
  const block = clip.nodes.map((n): MapNode => {
    const { parent: _p, ...rest } = n;
    const np = topSet.has(n.id) ? live : n.parent ? map.get(n.parent) : undefined;
    return { ...rest, id: map.get(n.id)!, ...(np ? { parent: np } : {}) };
  });
  const edges = clip.edges.map((e): MapEdge => ({ ...e, id: `e${eCount++}`, from: map.get(e.from)!, to: map.get(e.to)! }));

  // 부모의 마지막 하위 뒤에 끼운다(배열 순서 = 형제 순서). 루트면 맨 뒤.
  let at = d.nodes.length;
  if (live) {
    const sub = subtreeIds(d, live);
    for (let i = d.nodes.length - 1; i >= 0; i--) {
      if (sub.has(d.nodes[i].id)) {
        at = i + 1;
        break;
      }
    }
  }
  let nodes = [...d.nodes.slice(0, at), ...block, ...d.nodes.slice(at)];
  if (live) nodes = nodes.map((n) => (n.id === live && n.collapsed ? { ...n, collapsed: undefined } : n));
  const out: DiagramV2 = { ...d, nodes, edges: [...d.edges, ...edges] };
  const pinned = Object.entries(clip.pos);
  if (pinned.length) {
    out.pos = { ...d.pos, ...Object.fromEntries(pinned.map(([id, p]) => [map.get(id)!, [p[0] + PASTE_OFFSET, p[1] + PASTE_OFFSET] as [number, number]])) };
  }
  return { d: out, ids: clip.tops.map((id) => map.get(id)!) };
}

/** 붙여넣은 최상위들을 `targets[i]` 에 고정한다. 고정돼 있던 하위(절대 좌표)는 최상위가 움직인 만큼 같이 옮긴다. */
export function pinPasted(r: { d: DiagramV2; ids: string[] }, targets: [number, number][]): DiagramV2 {
  const pos = { ...r.d.pos };
  r.ids.forEach((id, i) => {
    const t = targets[i];
    const from = pos[id];
    if (from) {
      const [dx, dy] = [t[0] - from[0], t[1] - from[1]];
      for (const x of subtreeIds(r.d, id)) if (x !== id && pos[x]) pos[x] = [pos[x][0] + dx, pos[x][1] + dy];
    }
    pos[id] = t;
  });
  return { ...r.d, pos };
}

/** 복제(Ctrl+D) — 첫 최상위 선택과 같은 부모 아래 형제로. */
export function duplicate(d: DiagramV2, ids: Iterable<string>): { d: DiagramV2; ids: string[] } | null {
  const clip = copySubtrees(d, ids);
  if (!clip) return null;
  return pasteClip(d, clip, byId(d).get(clip.tops[0])?.parent);
}
