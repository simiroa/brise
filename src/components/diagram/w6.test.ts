import { describe, expect, it } from "vitest";
import { clearPos, emptyDiagram, parseMap, patchEdgeStyle, serializeMap, setDir, setShape, type DiagramV2 } from "./model";
import { parseText, serializeText } from "./text";
import { flippedIds, layoutFor, layoutTree, nodeSize, sizeOf, usesLayered } from "./treeLayout";
import { buildProposal } from "./proposal";
import { dropImageOnDiagram, dropNoteOnDiagram } from "./noteLinks";

const m = (t: string, prev?: DiagramV2): DiagramV2 => {
  const r = parseText(t, prev);
  if (!r.ok) throw new Error(`fixture ${r.error}@${r.line}`);
  return r.diagram;
};
const boxes = (d: DiagramV2) => Object.entries(layoutFor(d)).map(([id, p]) => ({ id, ...p, ...sizeOf(d.nodes.find((n) => n.id === id)!) }));
const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const noOverlaps = (d: DiagramV2) => {
  const bs = boxes(d);
  for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) expect(overlap(bs[i], bs[j]), `${bs[i].id}×${bs[j].id}`).toBe(false);
};

describe("W6 모델 — 방향·모양·선 스타일(전부 optional)", () => {
  it("새 필드가 없는 기존 본문 그대로 유효, 잘못된 값은 버린다", () => {
    const d = parseMap(JSON.stringify({
      v: 2, dir: "sideways",
      nodes: [{ id: "a", label: "A", shape: "blob" }, { id: "b", label: "B", shape: "store" }],
      edges: [{ id: "e1", from: "a", to: "b", style: { dash: true, thick: "yes", both: true, junk: 1 } }],
    }))!;
    expect(d.dir).toBeUndefined();
    expect(d.nodes.map((n) => n.shape)).toEqual([undefined, "store"]);
    expect(d.edges[0].style).toEqual({ dash: true, both: true });
    expect(parseMap(serializeMap(d))).toEqual(d);
  });

  it("방향을 바꾸면 고정 위치를 비운다, right 는 필드를 지운다", () => {
    const d = { ...m("A\n  B"), pos: { n1: [1, 2] as [number, number] } };
    const down = setDir(d, "down");
    expect(down.dir).toBe("down");
    expect(down.pos).toBeUndefined();
    expect(setDir(down, "right").dir).toBeUndefined();
    expect(setDir(d, "right")).toBe(d);
    expect(clearPos(d).pos).toBeUndefined();
  });

  it("선 스타일 속성을 켜고 끄고, 전부 꺼지면 style 이 사라진다", () => {
    const d = m("A\n  -> B\nB");
    const on = patchEdgeStyle(d, d.edges[0].id, { dash: true, thick: true });
    expect(on.edges[0].style).toEqual({ dash: true, thick: true });
    const off = patchEdgeStyle(patchEdgeStyle(on, d.edges[0].id, { dash: false }), d.edges[0].id, { thick: false });
    expect(off.edges[0].style).toBeUndefined();
    expect(setShape(d, "n1", "decision").nodes[0].shape).toBe("decision");
    expect(setShape(setShape(d, "n1", "decision"), "n1", undefined).nodes[0].shape).toBeUndefined();
  });
});

describe("W6 텍스트 투영 — {shape} · -> {dash thick both} 왕복", () => {
  it("모양·선 스타일·연결 라벨이 왕복한다", () => {
    const d = m("입금 {store} ^n1\n  -> 출금 {dash thick}: 이체\n  -> 출금2 {both}\n출금 {decision} ^n2\n출금2 {external} ^n3");
    expect(d.nodes.map((n) => n.shape)).toEqual(["store", "decision", "external"]);
    expect(d.edges.map((e) => [e.to, e.label, e.style])).toEqual([["n2", "이체", { dash: true, thick: true }], ["n3", undefined, { both: true }]]);
    const again = parseText(serializeText(d), d);
    expect(again.ok && again.diagram.nodes.map((n) => n.shape)).toEqual(["store", "decision", "external"]);
    expect(again.ok && again.diagram.edges.map((e) => e.style)).toEqual([{ dash: true, thick: true }, { both: true }]);
  });

  it("태그가 없는 기존 문법은 그대로, 모르는 꼬리표는 라벨로 남는다", () => {
    const d = m("A ^n1\n  -> ^n2\nB {nothing} ^n2");
    expect(d.nodes[1]).toMatchObject({ label: "B {nothing}" });
    expect(d.nodes[1].shape).toBeUndefined();
    expect(d.edges[0].style).toBeUndefined();
  });

  it("텍스트로 고쳐도 dir·고정 위치가 살아남는다", () => {
    const d = { ...m("A\n  B"), dir: "down" as const, pos: { n2: [3, 4] as [number, number] } };
    const r = parseText(serializeText(d) + "\n  C", d);
    expect(r.ok && r.diagram.dir).toBe("down");
    expect(r.ok && r.diagram.pos).toEqual({ n2: [3, 4] });
  });

  it("AI 제안 병합은 live 의 모양·선 스타일을 이어받는다", () => {
    const live = m("A {round} ^n1\n  -> B {dash}\nB ^n2");
    const incoming = { ...m("A ^n1\n  -> B\nB ^n2") };
    const p = buildProposal(live, incoming);
    expect(p.next.nodes[0].shape).toBe("round");
    expect(p.next.edges[0].style).toEqual({ dash: true });
  });
});

describe("W6 배치 — 목업 4종 픽스처", () => {
  it("마인드맵(both): 루트 자식 반반, 왼쪽 가지는 거울상, 겹침 없음", () => {
    const d = { ...m("중심\n  가\n    가1\n  나\n  다\n  라"), dir: "both" as const };
    const l = layoutTree(d);
    const root = l.n1.x + sizeOf(d.nodes[0]).w / 2;
    const side = (id: string) => (l[id].x + 44 < root ? "L" : "R");
    expect(["n2", "n4", "n5", "n6"].map(side)).toEqual(["R", "R", "L", "L"]); // 앞 절반이 오른쪽
    expect(l.n3.x).toBeGreaterThan(l.n2.x); // 가1 은 가보다 더 바깥(오른쪽)
    expect(flippedIds(d, l)).toEqual(new Set(["n5", "n6"]));
    noOverlaps(d);
  });

  it("사다리형(down): 깊이 = 행, 같은 행은 가로로 펼쳐지고 겹치지 않는다", () => {
    const d = { ...m("단계0\n  A\n    A1\n    A2\n  B\n  C"), dir: "down" as const };
    const l = layoutTree(d);
    expect(l.n1.y).toBeLessThan(l.n2.y);
    expect(l.n2.y).toBeLessThan(l.n3.y);
    expect(l.n2.y).toBe(l.n5.y);
    expect(l.n2.x).toBeLessThan(l.n5.x);
    noOverlaps(d);
  });

  it("아이디어 연결: 교차 연결이 있으면 층 배치 — 합류 노드는 두 부모보다 뒤 층", () => {
    const d = m("P ^n1\n  X ^n2\n    -> 합류\nQ ^n3\n  -> 합류\n합류 ^n4");
    // P→X, X→합류(교차), Q→합류(교차): 합류 는 X·Q 의 오른쪽
    expect(usesLayered(d)).toBe(true);
    const l = layoutFor(d);
    expect(l.n4.x).toBeGreaterThan(l.n2.x);
    expect(l.n4.x).toBeGreaterThan(l.n3.x);
    noOverlaps(d);
  });

  it("현금흐름: 합류 + 되돌아가는 선이 있어도 모든 노드가 유한한 자리를 얻고 순방향은 층이 증가한다", () => {
    const d = m("매출 ^n1\n  -> 현금\n비용 ^n2\n  -> 현금\n현금 {store} ^n3\n  -> 매출 {dash}: 재투자");
    expect(d.edges.length).toBe(3);
    const l = layoutFor(d);
    for (const id of ["n1", "n2", "n3"]) expect(Number.isFinite(l[id].x + l[id].y)).toBe(true);
    expect(l.n3.x).toBeGreaterThan(l.n1.x);
    expect(l.n3.x).toBeGreaterThan(l.n2.x);
    noOverlaps(d);
  });

  it("교차 연결이 없으면 지금의 트리 배치 그대로, pos 고정은 층 배치에서도 먹는다", () => {
    const tree = m("A\n  B\n  C");
    expect(usesLayered(tree)).toBe(false);
    expect(layoutFor(tree)).toEqual(layoutTree(tree));
    const layered = { ...m("A\n  -> B\nB"), pos: { n2: [9, 9] as [number, number] } };
    expect(layoutFor(layered).n2).toEqual({ x: 9, y: 9 });
  });

  it("모양·이미지 크기: 마름모는 더 크고 이미지 노드는 고정 크기", () => {
    expect(nodeSize("분기", { shape: "decision" }).w).toBeGreaterThan(nodeSize("분기").w);
    expect(nodeSize("x", { image: true })).toEqual({ w: 128, h: 96 });
    const g = emptyDiagram();
    expect(g.nodes).toEqual([]);
  });
});

describe("W6 이미지 노드 — 참조만", () => {
  it("끌어 놓은 이미지는 노드 하나(소유 노트+rel 참조), 같은 이미지는 중복 안 만든다, 노트 링크 노드와 구분된다", () => {
    const d0 = m("루트");
    const a = dropImageOnDiagram(d0, { noteId: "N1", rel: "N1/a.png", title: "a.png" }, "n1");
    const node = a.d.nodes.find((n) => n.id === a.id)!;
    expect(node).toMatchObject({ label: "a.png", parent: "n1", link: { noteId: "N1", attachmentRel: "N1/a.png" } });
    expect(dropImageOnDiagram(a.d, { noteId: "N1", rel: "N1/a.png", title: "a.png" }, null).d).toBe(a.d);
    // 같은 노트를 노트로 끌어 놓으면 이미지 노드가 아니라 별도 링크 노드
    const n = dropNoteOnDiagram(a.d, { id: "N1", title: "노트" }, null);
    expect(n.id).not.toBe(a.id);
    expect(parseMap(serializeMap(n.d))!.nodes.find((x) => x.id === a.id)!.link).toEqual({ noteId: "N1", attachmentRel: "N1/a.png" });
  });

  it("텍스트 편집을 거쳐도 이미지 링크가 보존된다([[라벨]] 줄 + id)", () => {
    const d = dropImageOnDiagram(m("루트"), { noteId: "N1", rel: "N1/a.png", title: "a.png" }, "n1").d;
    const r = parseText(serializeText(d).replace("a.png", "사진"), d);
    expect(r.ok && r.diagram.nodes[1]).toMatchObject({ label: "사진", link: { attachmentRel: "N1/a.png" } });
  });
});
