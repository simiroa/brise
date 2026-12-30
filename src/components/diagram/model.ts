// 관계도 v2 데이터 모델 — 노드 + parent 트리 + 교차 연결(edges) + 노트 링크. PLAN-2026-10-30 §2.
// 순수 함수만 둔다(불변 갱신). 캔버스·텍스트 패널·AI 가 전부 이 한 모델을 거친다.
//
// 트리 = `parent`, 트리 밖 연결 = `edges`. 보기(마인드맵·자유·흐름)는 같은 데이터를 다르게 배치할 뿐이다.

export const TONES = ["default", "accent", "warn", "done", "muted"] as const;
export type Tone = (typeof TONES)[number];

export const DIRS = ["right", "down", "both"] as const;
/** 트리 배치 방향. right 가 기본(필드 생략). both = 루트 자식을 반반 나눠 왼쪽 가지는 거울상(방사형 아님). */
export type Dir = (typeof DIRS)[number];

export const SHAPES = ["round", "store", "external", "decision"] as const;
/** 노드 모양. 생략 = 상자(box). */
export type Shape = (typeof SHAPES)[number];

export interface NodeLink {
  noteId: string;
  sectionId?: string;
  /** 이미지 노드 — noteId 노트가 가진 첨부 이미지의 rel 경로(복사 아님, 참조만). */
  attachmentRel?: string;
}

/** 교차 연결의 선 스타일. 전부 생략 = 실선·보통·단방향. */
export interface EdgeStyle {
  dash?: true;
  thick?: true;
  both?: true;
  /** 선 색. 생략 = 기본(트리는 가지색, 교차는 중립). default 는 저장하지 않는다. */
  color?: Exclude<Tone, "default">;
}

export interface MapNode {
  id: string;
  label: string;
  /** 트리(개요) 부모. 없으면 루트 — 루트가 여럿이면 숲. */
  parent?: string;
  link?: NodeLink;
  shape?: Shape;
  color?: Tone;
  collapsed?: boolean;
  /** 부모→이 노드 트리 연결선의 스타일(dash·thick만 쓴다). 생략 = 실선·보통. 옛 문서와 호환되는 optional. */
  edgeStyle?: EdgeStyle;
}

export interface MapEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  style?: EdgeStyle;
}

/** 포인트(PLAN-2026-12-07-points) — 첨부 행 url "<section_id>#pt-<id>" 가 가리키는 노드. 노드가 지워지면 끊어짐(last 에 라벨이 남는다). */
export interface DiagramPoint {
  id: string;
  node_id: string;
  /** 마지막으로 본 노드 라벨(저장 때 갱신). */
  last: string;
}

export interface DiagramV2 {
  v: 2;
  /** 배치 방향(기본 right). */
  dir?: Dir;
  nodes: MapNode[];
  edges: MapEdge[];
  /** 사용자가 끌어 고정한 노드의 위치만. 없는 노드는 자동 배치. "자동 정리" = 비우기. */
  pos?: Record<string, [number, number]>;
  /** 시작 템플릿 id — 손대지 않은 예시 표지. 첫 편집에서 지운다(useDiagramDoc.commit). 정돈 등 본문 소비자는 표지 있는 관계도를 빈 것으로 본다. */
  starter?: string;
  /** 포인트 목록(없음 = 생략). */
  points?: DiagramPoint[];
}

export const emptyDiagram = (): DiagramV2 => ({ v: 2, nodes: [], edges: [] });

const isStr = (x: unknown): x is string => typeof x === "string" && x.length > 0;
const isShape = (x: unknown): x is Shape => typeof x === "string" && (SHAPES as readonly string[]).includes(x);
const isDir = (x: unknown): x is Dir => typeof x === "string" && (DIRS as readonly string[]).includes(x);
const isTone = (x: unknown): x is Tone => typeof x === "string" && (TONES as readonly string[]).includes(x);

/**
 * 본문 → 모델. v1(옛 관계도)·깨진 JSON·빈 본문은 null — 호출자가 빈 관계도로 연다(R9: 변환 코드 없음).
 * 통과한 값도 방어적으로 정리한다: 중복 id·없는 부모·부모 순환·끊긴 연결은 조용히 버린다.
 */
export function parseMap(body: string | null | undefined): DiagramV2 | null {
  if (!body || !body.trim()) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || (raw as { v?: unknown }).v !== 2) return null;
  return sanitize(raw as Record<string, unknown>);
}

function cleanStyle(raw: unknown): EdgeStyle | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const st = raw as Record<string, unknown>;
  const style: EdgeStyle = {};
  if (st.dash === true) style.dash = true;
  if (st.thick === true) style.thick = true;
  if (st.both === true) style.both = true;
  if (isTone(st.color) && st.color !== "default") style.color = st.color;
  return Object.keys(style).length ? style : undefined;
}

function sanitize(raw: Record<string, unknown>): DiagramV2 {
  const seen = new Set<string>();
  const nodes: MapNode[] = [];
  for (const n of Array.isArray(raw.nodes) ? raw.nodes : []) {
    if (!n || typeof n !== "object") continue;
    const r = n as Record<string, unknown>;
    if (!isStr(r.id) || seen.has(r.id)) continue;
    seen.add(r.id);
    const node: MapNode = { id: r.id, label: typeof r.label === "string" ? r.label : "" };
    if (isStr(r.parent) && r.parent !== r.id) node.parent = r.parent;
    const link = r.link as Record<string, unknown> | undefined;
    if (link && isStr(link.noteId)) {
      node.link = { noteId: link.noteId };
      if (isStr(link.sectionId)) node.link.sectionId = link.sectionId;
      if (isStr(link.attachmentRel)) node.link.attachmentRel = link.attachmentRel;
    }
    if (isShape(r.shape)) node.shape = r.shape;
    if (isTone(r.color) && r.color !== "default") node.color = r.color;
    if (r.collapsed === true) node.collapsed = true;
    const es = cleanStyle(r.edgeStyle);
    if (es) node.edgeStyle = es;
    nodes.push(node);
  }
  for (const n of nodes) if (n.parent && !seen.has(n.parent)) delete n.parent;
  breakCycles(nodes);
  const ids = new Set(nodes.map((n) => n.id));
  const edgeIds = new Set<string>();
  const edges: MapEdge[] = [];
  for (const e of Array.isArray(raw.edges) ? raw.edges : []) {
    if (!e || typeof e !== "object") continue;
    const r = e as Record<string, unknown>;
    if (!isStr(r.id) || edgeIds.has(r.id) || !isStr(r.from) || !isStr(r.to) || r.from === r.to) continue;
    if (!ids.has(r.from) || !ids.has(r.to)) continue;
    edgeIds.add(r.id);
    const edge: MapEdge = { id: r.id, from: r.from, to: r.to };
    if (isStr(r.label)) edge.label = r.label;
    const style = cleanStyle(r.style);
    if (style) edge.style = style;
    edges.push(edge);
  }
  const out: DiagramV2 = { v: 2, nodes, edges }; // 옛 본문의 `view` 는 읽고 버린다(R1 개정)
  if (isDir(raw.dir) && raw.dir !== "right") out.dir = raw.dir;
  if (isStr(raw.starter)) out.starter = raw.starter;
  if (Array.isArray(raw.points)) {
    const points: DiagramPoint[] = [];
    for (const p of raw.points) {
      const r = p as Record<string, unknown> | null;
      if (r && typeof r === "object" && isStr(r.id) && isStr(r.node_id)) points.push({ id: r.id, node_id: r.node_id, last: typeof r.last === "string" ? r.last : "" });
    }
    if (points.length) out.points = points; // 노드가 없어도 남긴다 — 끊어짐 표시가 마지막 값을 쓴다
  }
  const pos = raw.pos;
  if (pos && typeof pos === "object") {
    const p: Record<string, [number, number]> = {};
    for (const [id, v] of Object.entries(pos as Record<string, unknown>)) {
      if (ids.has(id) && Array.isArray(v) && Number.isFinite(v[0]) && Number.isFinite(v[1])) p[id] = [v[0] as number, v[1] as number];
    }
    if (Object.keys(p).length) out.pos = p;
  }
  return out;
}

function breakCycles(nodes: MapNode[]): void {
  const by = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) {
    const seen = new Set<string>([n.id]);
    for (let p = n.parent; p; p = by.get(p)?.parent) {
      if (seen.has(p)) {
        delete n.parent;
        break;
      }
      seen.add(p);
    }
  }
}

export const serializeMap = (d: DiagramV2): string => JSON.stringify(d, null, 2);

/** 포인트 추가(undo 는 문서 스냅샷이 맡는다). last = 노드 라벨. */
export function addPoint(d: DiagramV2, id: string, nodeId: string): DiagramV2 {
  const label = d.nodes.find((n) => n.id === nodeId)?.label ?? "";
  return { ...d, points: [...(d.points ?? []), { id, node_id: nodeId, last: label }] };
}

/** 저장 때 호출(useDiagramDoc.commit) — 살아 있는 노드의 last 를 지금 라벨로. 바뀐 게 없으면 같은 객체. */
export function refreshPointLasts(d: DiagramV2): DiagramV2 {
  if (!d.points?.length) return d;
  const by = byId(d);
  let changed = false;
  const points = d.points.map((p) => {
    const label = by.get(p.node_id)?.label;
    if (label === undefined || label === p.last) return p;
    changed = true;
    return { ...p, last: label };
  });
  return changed ? { ...d, points } : d;
}

/** 포인트 기록을 지운다(포인트 삭제의 본문 정리). 없으면 null. */
export function dropDiagramPoint(body: string, id: string): string | null {
  const d = parseMap(body);
  if (!d?.points?.some((x) => x.id === id)) return null;
  const { points, ...rest } = d;
  const left = points.filter((x) => x.id !== id);
  return serializeMap(left.length ? { ...rest, points: left } : rest);
}

/** 본문만으로 풀기 — 노드가 있으면 ok(값 = 라벨), 지워졌으면 끊어짐(값 = last). 포인트가 없으면 null. */
export function resolveDiagramPoint(body: string, id: string): { status: "ok" | "broken"; value: string; nodeId?: string } | null {
  const d = parseMap(body);
  const p = d?.points?.find((x) => x.id === id);
  if (!d || !p) return null;
  const node = d.nodes.find((n) => n.id === p.node_id);
  return node ? { status: "ok", value: node.label, nodeId: node.id } : { status: "broken", value: p.last };
}

/** 모델이 비어 있나(첫 편집 전 — 열자마자 커서를 첫 노드에 두는 분기에 쓴다). */
export const isEmptyMap = (d: DiagramV2): boolean => d.nodes.length === 0;

// ── 조회 ──────────────────────────────────────────────────────────────────

export const byId = (d: DiagramV2): Map<string, MapNode> => new Map(d.nodes.map((n) => [n.id, n]));

export function childrenOf(d: DiagramV2, id: string | undefined): MapNode[] {
  return d.nodes.filter((n) => n.parent === id);
}

export const rootsOf = (d: DiagramV2): MapNode[] => d.nodes.filter((n) => !n.parent);

/** `id` 와 그 하위 전체의 id. */
export function subtreeIds(d: DiagramV2, id: string): Set<string> {
  const kids = new Map<string, string[]>();
  for (const n of d.nodes) if (n.parent) (kids.get(n.parent) ?? kids.set(n.parent, []).get(n.parent)!).push(n.id);
  const out = new Set<string>();
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop()!;
    if (out.has(cur)) continue;
    out.add(cur);
    stack.push(...(kids.get(cur) ?? []));
  }
  return out;
}

/** 접힌 조상 때문에 숨겨진 노드를 뺀 보이는 노드 id. */
export function visibleIds(d: DiagramV2): Set<string> {
  const by = byId(d);
  const out = new Set<string>();
  for (const n of d.nodes) {
    let hidden = false;
    for (let p = n.parent ? by.get(n.parent) : undefined; p; p = p.parent ? by.get(p.parent) : undefined) {
      if (p.collapsed) {
        hidden = true;
        break;
      }
    }
    if (!hidden) out.add(n.id);
  }
  return out;
}

export function nextId(d: DiagramV2, prefix = "n"): string {
  let max = 0;
  const re = new RegExp(`^${prefix}(\\d+)$`);
  for (const x of prefix === "n" ? d.nodes : d.edges) {
    const m = re.exec(x.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${max + 1}`;
}

// ── 갱신(전부 새 객체를 돌려준다) ─────────────────────────────────────────

/** 부모 아래(없으면 루트로) 노드 하나를 맨 뒤에 붙인다. 새 id 는 `.id` 로 돌려받는다. */
export function addChild(d: DiagramV2, parent: string | undefined, label = ""): { d: DiagramV2; id: string } {
  const id = nextId(d);
  const node: MapNode = parent ? { id, label, parent } : { id, label };
  if (!parent) return { d: { ...d, nodes: [...d.nodes, node] }, id };
  // 부모의 마지막 하위 바로 뒤에 끼워 배열 순서가 곧 형제 순서가 되게 한다.
  const sub = subtreeIds(d, parent);
  let at = d.nodes.length;
  for (let i = d.nodes.length - 1; i >= 0; i--) {
    if (sub.has(d.nodes[i].id)) {
      at = i + 1;
      break;
    }
  }
  const nodes = [...d.nodes.slice(0, at), node, ...d.nodes.slice(at)];
  // 접힌 부모에 자식을 더하면 펼쳐서 보이게 한다.
  return { d: { ...d, nodes: nodes.map((n) => (n.id === parent && n.collapsed ? { ...n, collapsed: undefined } : n)) }, id };
}

/** `id` 의 형제를 그 하위 바로 뒤에 더한다. */
export function addSibling(d: DiagramV2, id: string, label = ""): { d: DiagramV2; id: string } {
  const me = d.nodes.find((n) => n.id === id);
  if (!me) return { d, id };
  return addChild(d, me.parent, label);
}

export function renameNode(d: DiagramV2, id: string, label: string): DiagramV2 {
  return { ...d, nodes: d.nodes.map((n) => (n.id === id ? { ...n, label } : n)) };
}

export function patchNode(d: DiagramV2, id: string, patch: Partial<Omit<MapNode, "id">>): DiagramV2 {
  return {
    ...d,
    nodes: d.nodes.map((n) => {
      if (n.id !== id) return n;
      const next = { ...n, ...patch };
      for (const k of Object.keys(next) as (keyof MapNode)[]) if (next[k] === undefined) delete next[k];
      return next;
    }),
  };
}

/** 노드와 그 하위 전체를 지우고, 그 노드들에 닿은 연결·위치도 정리한다. 부모 쪽 형제 순서는 그대로. */
export function removeNode(d: DiagramV2, id: string): DiagramV2 {
  const gone = subtreeIds(d, id);
  const pos = d.pos ? Object.fromEntries(Object.entries(d.pos).filter(([k]) => !gone.has(k))) : undefined;
  const out: DiagramV2 = {
    ...d,
    nodes: d.nodes.filter((n) => !gone.has(n.id)),
    edges: d.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to)),
  };
  if (pos && Object.keys(pos).length) out.pos = pos;
  else delete out.pos;
  return out;
}

/** 끌어 놓아 부모 바꾸기. 자기 자신·자기 하위로는 못 옮긴다(null 반환). parent undefined = 루트로. */
export function setParent(d: DiagramV2, id: string, parent: string | undefined): DiagramV2 | null {
  if (parent && subtreeIds(d, id).has(parent)) return null;
  const me = d.nodes.find((n) => n.id === id);
  if (!me || me.parent === parent) return d;
  // 하위 전체를 한 덩어리로 새 부모의 마지막 하위 뒤로 옮긴다(배열 순서 = 형제 순서 유지).
  const moving = d.nodes.filter((n) => subtreeIds(d, id).has(n.id));
  const rest = d.nodes.filter((n) => !subtreeIds(d, id).has(n.id));
  const head = { ...me };
  if (parent) head.parent = parent;
  else delete head.parent;
  const block = moving.map((n) => (n.id === id ? head : n));
  let at = rest.length;
  if (parent) {
    const sub = subtreeIds({ ...d, nodes: rest }, parent);
    for (let i = rest.length - 1; i >= 0; i--) {
      if (sub.has(rest[i].id)) {
        at = i + 1;
        break;
      }
    }
  }
  const nodes = [...rest.slice(0, at), ...block, ...rest.slice(at)];
  return { ...d, nodes: nodes.map((n) => (n.id === parent && n.collapsed ? { ...n, collapsed: undefined } : n)) };
}

export function hasEdge(d: DiagramV2, from: string, to: string): boolean {
  return d.edges.some((e) => e.from === from && e.to === to);
}

/** 교차 연결 하나. 자기 자신·중복·없는 노드는 거부(null). */
export function addEdge(d: DiagramV2, from: string, to: string, label?: string): { d: DiagramV2; id: string } | null {
  const ids = byId(d);
  if (from === to || !ids.has(from) || !ids.has(to) || hasEdge(d, from, to)) return null;
  const id = nextId(d, "e");
  const edge: MapEdge = label ? { id, from, to, label } : { id, from, to };
  return { d: { ...d, edges: [...d.edges, edge] }, id };
}

export function removeEdge(d: DiagramV2, id: string): DiagramV2 {
  return { ...d, edges: d.edges.filter((e) => e.id !== id) };
}

/** 라벨만 바꾼다 — 스타일은 그대로. 빈 라벨은 필드를 지운다. 값이 같으면 같은 문서를 돌려준다(호출자가 apply 를 건너뛴다). */
export function setEdgeLabel(d: DiagramV2, id: string, label: string): DiagramV2 {
  const cur = d.edges.find((e) => e.id === id);
  if (!cur || (cur.label ?? "") === label) return d;
  return {
    ...d,
    edges: d.edges.map((e) => {
      if (e.id !== id) return e;
      const { label: _l, ...rest } = e;
      return label ? { ...rest, label } : rest;
    }),
  };
}

/** 자동 정리 — 고정 위치를 전부 풀어 다시 자동 배치한다. */
export function clearPos(d: DiagramV2): DiagramV2 {
  if (!d.pos) return d;
  const { pos: _drop, ...rest } = d;
  return rest;
}

export function setPos(d: DiagramV2, positions: Record<string, [number, number]>): DiagramV2 {
  return { ...d, pos: { ...d.pos, ...positions } };
}


// ── W6 표현력: 방향·모양·선 스타일 ────────────────────────────────────────

/** 방향을 바꾸면 고정 위치를 비우고 다시 자동 배치한다(자동 정리와 같다). right 는 기본이라 필드를 지운다. */
export function setDir(d: DiagramV2, dir: Dir): DiagramV2 {
  if ((d.dir ?? "right") === dir) return d;
  const { pos: _p, dir: _d, ...rest } = d;
  return dir === "right" ? rest : { ...rest, dir };
}

export const setShape = (d: DiagramV2, id: string, shape: Shape | undefined): DiagramV2 => patchNode(d, id, { shape });

/** 트리 연결선 id — 자식 노드 id 앞에 `t:`. 교차 연결 id(e1…)와 겹치지 않는다. */
export const treeEdgeId = (childId: string) => `t:${childId}`;
export const isTreeEdgeId = (id: string) => id.startsWith("t:");

/** 연결선(교차 연결 또는 `t:` 트리 연결선)의 현재 스타일. */
export function edgeStyleOf(d: DiagramV2, id: string): EdgeStyle | undefined {
  return isTreeEdgeId(id) ? d.nodes.find((n) => n.id === id.slice(2))?.edgeStyle : d.edges.find((e) => e.id === id)?.style;
}

const BOOL_KEYS = ["dash", "thick", "both"] as const;
const sameStyle = (a?: EdgeStyle, b?: EdgeStyle) => BOOL_KEYS.every((k) => !!a?.[k] === !!b?.[k]) && a?.color === b?.color;

/** 스타일 한 벌을 연결선(교차 id 또는 `t:` 트리 id)에 쓴다. 비면 필드를 지우고, 같으면 같은 문서를 돌려준다. */
function writeEdgeStyle(d: DiagramV2, id: string, style: EdgeStyle): DiagramV2 {
  const next = Object.keys(style).length ? style : undefined;
  if (sameStyle(edgeStyleOf(d, id), next)) return d;
  if (isTreeEdgeId(id)) {
    return { ...d, nodes: d.nodes.map((n) => {
      if (n.id !== id.slice(2)) return n;
      const { edgeStyle: _s, ...rest } = n;
      return next ? { ...rest, edgeStyle: next } : rest;
    }) };
  }
  return { ...d, edges: d.edges.map((e) => {
    if (e.id !== id) return e;
    const { style: _s, ...rest } = e;
    return next ? { ...rest, style: next } : rest;
  }) };
}

/**
 * 선 스타일 속성을 켜고(true) 끈다(false). 전부 꺼지면 style 자체를 지운다. `t:` 트리 연결선은 자식 노드의 edgeStyle 에 쓴다.
 * 이미 그 값이면 같은 문서를 돌려준다(호출자가 apply 를 건너뛴다).
 */
export function patchEdgeStyle(d: DiagramV2, id: string, patch: Partial<Record<(typeof BOOL_KEYS)[number], boolean>>): DiagramV2 {
  const style: EdgeStyle = { ...edgeStyleOf(d, id) };
  for (const k of Object.keys(patch) as (typeof BOOL_KEYS)[number][]) {
    if (patch[k]) style[k] = true;
    else delete style[k];
  }
  return writeEdgeStyle(d, id, style);
}

/** 선 색. default = 기본 색으로(필드 삭제). */
export function setEdgeColor(d: DiagramV2, id: string, tone: Tone): DiagramV2 {
  const style: EdgeStyle = { ...edgeStyleOf(d, id) };
  if (tone === "default") delete style.color;
  else style.color = tone;
  return writeEdgeStyle(d, id, style);
}


// ── W11: 펴기·접기(우클릭 메뉴와 검색이 같은 함수를 쓴다) ────────────────

const uncollapsed = (n: MapNode): MapNode => {
  if (!n.collapsed) return n;
  const { collapsed: _c, ...rest } = n;
  return rest;
};

/** 모든 접힘을 푼다. 접힌 게 없으면 같은 문서. */
export function expandAll(d: DiagramV2): DiagramV2 {
  if (!d.nodes.some((n) => n.collapsed)) return d;
  return { ...d, nodes: d.nodes.map(uncollapsed) };
}

/** 하위가 있는 모든 노드를 접는다(루트 포함). 새로 접힐 게 없으면 같은 문서. */
export function collapseAll(d: DiagramV2): DiagramV2 {
  const parents = new Set(d.nodes.map((n) => n.parent).filter((p): p is string => !!p));
  if (![...parents].some((id) => !d.nodes.find((n) => n.id === id)?.collapsed)) return d;
  return { ...d, nodes: d.nodes.map((n) => (parents.has(n.id) && !n.collapsed ? { ...n, collapsed: true } : n)) };
}

/** `id` 가 보이도록 접힌 조상만 편다(자신은 건드리지 않는다). 펼 게 없으면 같은 문서. */
export function expandAncestors(d: DiagramV2, id: string): DiagramV2 {
  const by = byId(d);
  const open = new Set<string>();
  for (let p = by.get(id)?.parent, hops = 0; p && hops <= d.nodes.length; p = by.get(p)?.parent, hops++) if (by.get(p)?.collapsed) open.add(p);
  if (!open.size) return d;
  return { ...d, nodes: d.nodes.map((n) => (open.has(n.id) ? uncollapsed(n) : n)) };
}

/** 선택 중 하위가 있는 노드만(접기·펴기 대상). */
export function foldTargets(d: DiagramV2, ids: Iterable<string>): string[] {
  const parents = new Set(d.nodes.map((n) => n.parent).filter((p): p is string => !!p));
  return [...new Set(ids)].filter((id) => parents.has(id));
}

/** 대상 노드들의 접힘 상태 — none = 대상 없음, folded = 전부 접힘, open = 전부 펴짐, mixed = 섞임. */
export function foldState(d: DiagramV2, ids: Iterable<string>): "none" | "folded" | "open" | "mixed" {
  const by = byId(d);
  const t = foldTargets(d, ids);
  if (!t.length) return "none";
  const folded = t.filter((id) => by.get(id)?.collapsed).length;
  return folded === t.length ? "folded" : folded === 0 ? "open" : "mixed";
}

/**
 * 선택한 노드들의 접기/펴기 토글 — 전부 접혀 있으면 펴고, 아니면(펴짐·섞임) 접는다. 하위 없는 노드는 무시.
 * 메뉴·Space 키가 같은 함수를 쓴다. 한 번의 apply = 되돌리기 한 단계. 대상 없으면 같은 문서.
 */
export function toggleFold(d: DiagramV2, ids: Iterable<string>): DiagramV2 {
  const st = foldState(d, ids);
  if (st === "none") return d;
  const targets = new Set(foldTargets(d, ids));
  const open = st === "folded";
  return { ...d, nodes: d.nodes.map((n) => (targets.has(n.id) ? (open ? uncollapsed(n) : { ...n, collapsed: true as const }) : n)) };
}
