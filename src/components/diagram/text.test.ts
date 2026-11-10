import { describe, expect, it } from "vitest";
import { addChild, emptyDiagram, type DiagramV2 } from "./model";
import { parseOutline, parseText, serializeText } from "./text";

// 시드 고정 난수 — 속성 테스트(왕복 불변식: parse(serialize(d)) 가 구조를 보존).
const rng = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const WORDS = ["고객", "가격", "pipeline", "Build", "테스트", "a b", "x-y", "노트"];

function randomDiagram(seed: number): DiagramV2 {
  const r = rng(seed);
  let d = emptyDiagram();
  const n = 1 + Math.floor(r() * 12);
  for (let i = 0; i < n; i++) {
    const parent = d.nodes.length && r() < 0.8 ? d.nodes[Math.floor(r() * d.nodes.length)].id : undefined;
    d = addChild(d, parent, `${WORDS[Math.floor(r() * WORDS.length)]}${i}`).d; // 번호로 라벨을 유일하게 — 라벨 참조 연결용
  }
  const edges: DiagramV2["edges"] = [];
  for (let i = 0; i < n / 2; i++) {
    const a = d.nodes[Math.floor(r() * d.nodes.length)].id;
    const b = d.nodes[Math.floor(r() * d.nodes.length)].id;
    if (a !== b && !edges.some((e) => e.from === a && e.to === b)) {
      edges.push({ id: `e${edges.length + 1}`, from: a, to: b, ...(r() < 0.5 ? { label: "결정함", style: { dash: true as const, both: true as const } } : {}) });
    }
  }
  const link = d.nodes[0] && r() < 0.5 ? { noteId: "note-1" } : undefined;
  return { ...d, edges, nodes: d.nodes.map((x, i) => ({ ...x, ...(i === 0 && link ? { link } : {}), ...(i % 3 === 1 ? { shape: (["round", "store", "external", "decision"] as const)[i % 4] } : {}) })) };
}

const structure = (d: DiagramV2) => ({
  nodes: [...d.nodes].map((n) => ({ id: n.id, label: n.label, parent: n.parent, link: !!n.link, shape: n.shape })).sort((a, b) => a.id.localeCompare(b.id)),
  edges: [...d.edges].map((e) => ({ from: e.from, to: e.to, label: e.label, style: e.style })).sort((a, b) => (a.from + a.to).localeCompare(b.from + b.to)),
});

describe("text projection", () => {
  it("왕복 불변식 — 무작위 200개", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const d = randomDiagram(seed);
      const r = parseText(serializeText(d), d);
      expect(r.ok, `seed ${seed}\n${serializeText(d)}`).toBe(true);
      if (r.ok) expect(structure(r.diagram)).toEqual(structure(d));
    }
  });

  it("id 로 위치·색·링크·접힘이 살아남는다", () => {
    let d = addChild(emptyDiagram(), undefined, "루트").d;
    d = addChild(d, "n1", "자식").d;
    d = { ...d, pos: { n1: [5, 6], n2: [7, 8] }, nodes: d.nodes.map((n) => (n.id === "n2" ? { ...n, color: "warn" as const, link: { noteId: "x", sectionId: "s" } } : n)) };
    const text = serializeText(d).replace("자식", "자식 바꿈");
    const r = parseText(text, d);
    expect(r.ok && r.diagram.nodes[1]).toMatchObject({ id: "n2", label: "자식 바꿈", color: "warn", link: { noteId: "x", sectionId: "s" } });
    expect(r.ok && r.diagram.pos).toEqual({ n1: [5, 6], n2: [7, 8] });
  });

  it("id 없는 줄은 새 노드, 사라진 id 는 삭제(연결·위치 포함)", () => {
    const d = { ...parseOutline("A\n  B\n  C"), pos: { n3: [1, 1] as [number, number] } };
    const r = parseText("A ^n1\n  B ^n2\n  D", d);
    expect(r.ok && r.diagram.nodes.map((n) => [n.id, n.label])).toEqual([["n1", "A"], ["n2", "B"], ["n4", "D"]]);
    expect(r.ok && r.diagram.pos).toBeUndefined();
  });

  it("교차 연결: 라벨/^id 대상, 라벨, 오류 줄 번호", () => {
    const r = parseText("가격 ^n1\n  하위\n고객\n  -> 가격: 결정함\n  -> ^n1");
    expect(r.ok && r.diagram.edges.map((e) => [e.from, e.to, e.label])).toEqual([["n3", "n1", "결정함"]]);
    expect(parseText("-> x")).toEqual({ ok: false, error: "edge_no_node", line: 1 });
    expect(parseText("a\n  -> 없음")).toEqual({ ok: false, error: "unknown_target", line: 2 });
    expect(parseText("a ^n1\n  -> a")).toEqual({ ok: false, error: "self_edge", line: 2 });
    expect(parseText("a ^n1\nb ^n1")).toEqual({ ok: false, error: "dup_id", line: 2 });
  });

  it("[[제목]] 은 resolveTitle 로 링크를 얻는다", () => {
    const r = parseText("[[회의록]]", emptyDiagram(), { resolveTitle: (t) => (t === "회의록" ? { noteId: "N" } : undefined) });
    expect(r.ok && r.diagram.nodes[0]).toMatchObject({ label: "회의록", link: { noteId: "N" } });
  });

  it("탭 들여쓰기와 빈 줄을 견딘다", () => {
    const r = parseText("루트\n\n\t자식\n\t\t손자\n\t형제");
    expect(r.ok && r.diagram.nodes.map((n) => n.parent)).toEqual([undefined, "n1", "n2", "n1"]);
  });

  it("parseOutline 은 불릿·번호를 벗기고 트리로 만든다", () => {
    const d = parseOutline("- 사업\n  - 고객\n  - 가격\n1. 별도");
    expect(d.nodes.map((n) => [n.label, n.parent])).toEqual([["사업", undefined], ["고객", "n1"], ["가격", "n1"], ["별도", undefined]]);
  });
});
