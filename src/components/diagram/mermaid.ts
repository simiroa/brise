// Mermaid 출입구 — 내보내기(자작)와 가져오기(pele 파서). 렌더러로는 쓰지 않는다(R6).
// 가져오기는 flowchart·mindmap 만 받는다. 그 밖의 종류는 `unsupported` 로 거절.
import { childrenOf, emptyDiagram, nextId, rootsOf, type DiagramV2, type MapEdge, type MapNode } from "./model";

const esc = (s: string) => s.replace(/"/g, "#quot;").replace(/\r?\n/g, " ");

/**
 * 모델 → Mermaid. 교차 연결이 있거나 `kind: "flow"` 면 flowchart, 아니면 mindmap.
 * ponytail: mindmap 은 트리만 담는다(교차 연결·노트 링크는 버림). 루트가 여럿이면 가짜 루트 하나로 묶는다.
 */
export function toMermaid(d: DiagramV2, kind: "flow" | "mind" = d.edges.length ? "flow" : "mind"): string {
  if (kind === "mind") {
    const lines = ["mindmap"];
    const walk = (n: MapNode, depth: number) => {
      lines.push(`${"  ".repeat(depth)}${esc(n.label) || " "}`);
      for (const c of childrenOf(d, n.id)) walk(c, depth + 1);
    };
    const roots = rootsOf(d);
    if (roots.length === 1) walk(roots[0], 1);
    else {
      lines.push("  root((Map))");
      for (const r of roots) walk(r, 2);
    }
    return lines.join("\n");
  }
  const lines = ["flowchart LR"];
  for (const n of d.nodes) lines.push(`  ${n.id}["${esc(n.label)}"]`);
  for (const n of d.nodes) if (n.parent) lines.push(`  ${n.parent} --> ${n.id}`);
  for (const e of d.edges) lines.push(`  ${e.from} -->${e.label ? `|${esc(e.label)}|` : ""} ${e.to}`);
  return lines.join("\n");
}

export type MermaidImport = { ok: true; diagram: DiagramV2 } | { ok: false; error: "empty" | "unsupported" | "syntax"; detail?: string };

const stripFence = (s: string) => s.replace(/^\s*```(?:mermaid)?\s*\n?/i, "").replace(/\n?```\s*$/, "").trim();

/** 붙여넣은 Mermaid → 모델. pele 는 큼직해서 이 함수가 불릴 때만 지연 로드한다. */
export async function importMermaid(raw: string): Promise<MermaidImport> {
  const text = stripFence(raw);
  if (!text) return { ok: false, error: "empty" };
  const [{ register, parse, detectType }, flowchart, mindmap] = await Promise.all([
    import("pele/core"),
    import("pele/diagrams/flowchart"),
    import("pele/diagrams/mindmap"),
  ]);
  register(flowchart.default, mindmap.default);
  const type = detectType(text);
  if (type !== "flowchart" && type !== "mindmap") return { ok: false, error: "unsupported", detail: String(type) };
  let model: ReturnType<typeof parse>;
  try {
    model = parse(text);
  } catch (e) {
    return { ok: false, error: "syntax", detail: e instanceof Error ? e.message.split("\n")[0] : undefined };
  }
  if (model.type === "mindmap") return { ok: true, diagram: fromMindmap(model.nodes) };
  if (model.type === "flowchart") return { ok: true, diagram: fromFlowchart(model.nodes, model.edges) };
  return { ok: false, error: "unsupported", detail: model.type };
}

interface PeleMind {
  descr: string;
  children: PeleMind[];
  isRoot: boolean;
}

function fromMindmap(all: PeleMind[]): DiagramV2 {
  const d = emptyDiagram();
  const nodes: MapNode[] = [];
  const add = (m: PeleMind, parent?: string) => {
    const id = `n${nodes.length + 1}`;
    nodes.push(parent ? { id, label: m.descr, parent } : { id, label: m.descr });
    for (const c of m.children) add(c, id);
  };
  for (const r of all.filter((n) => n.isRoot)) add(r);
  return { ...d, nodes };
}

function fromFlowchart(
  pnodes: Map<string, { id: string; text?: string }>,
  pedges: { start: string; end: string; text?: string }[],
): DiagramV2 {
  const idOf = new Map<string, string>();
  const nodes: MapNode[] = [];
  for (const [k, v] of pnodes) {
    const id = `n${nodes.length + 1}`;
    idOf.set(k, id);
    nodes.push({ id, label: v.text ?? v.id ?? k });
  }
  // 라벨 없는 첫 들어오는 선은 트리(parent)로 — 마인드맵 보기에서도 구조가 보이게. 나머지는 교차 연결.
  const edges: MapEdge[] = [];
  const by = new Map(nodes.map((n) => [n.id, n]));
  const reaches = (from: string, target: string): boolean => {
    for (let p: string | undefined = from; p; p = by.get(p)?.parent) if (p === target) return true;
    return false;
  };
  let d: DiagramV2 = { ...emptyDiagram(), nodes, edges };
  for (const e of pedges) {
    const from = idOf.get(e.start);
    const to = idOf.get(e.end);
    if (!from || !to || from === to) continue;
    const child = by.get(to)!;
    if (!e.text && !child.parent && !reaches(from, to)) {
      child.parent = from;
    } else if (!edges.some((x) => x.from === from && x.to === to)) {
      const id = nextId({ ...d, edges }, "e");
      edges.push(e.text ? { id, from, to, label: e.text } : { id, from, to });
    }
  }
  d = { ...d, nodes, edges };
  return d;
}
