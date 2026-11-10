// W10 — 삭제는 그 노드만(자식 승격), 트리 선 삭제 = 독립, 선 색 왕복, 호스트 포커스 링 없음.
import { describe, expect, it } from "vitest";
import css from "./diagram.css?raw";
import { parseText } from "./text";
import { edgeStyleOf, parseMap, serializeMap, setEdgeColor, treeEdgeId, type DiagramV2 } from "./model";
import { detachFromParent, removeKeepChildren, removeNodes } from "./multi";
import { layoutFor } from "./treeLayout";

const m = (t: string): DiagramV2 => {
  const r = parseText(t);
  if (!r.ok) throw new Error(r.error);
  return r.diagram;
};
// n1 루트 / n2 가 / n3 가1 / n4 가2 / n5 나   + n3 -> n5 교차, n5 -> n2 교차
const base = () => m("루트 ^n1\n  가 ^n2\n    가1 ^n3\n      -> 나\n    가2 ^n4\n  나 ^n5\n    -> 가");

describe("W10 중간 노드 삭제 = 그 노드만", () => {
  it("직계 자식은 루트로 승격해 보이던 자리에 고정, 하위는 따라가고, 그 노드에 닿은 연결만 지운다", () => {
    const d = base();
    const before = layoutFor(d);
    const r = removeKeepChildren(d, ["n2"]);
    expect(r.nodes.map((n) => [n.id, n.parent])).toEqual([["n1", undefined], ["n3", undefined], ["n4", undefined], ["n5", "n1"]]);
    expect(r.pos?.n3).toEqual([Math.round(before.n3.x), Math.round(before.n3.y)]);
    expect(r.pos?.n4).toEqual([Math.round(before.n4.x), Math.round(before.n4.y)]);
    expect(r.edges.map((e) => [e.from, e.to])).toEqual([["n3", "n5"]]); // n5->n2 는 n2 에 닿아 삭제, 자식의 교차 연결은 유지
    const after = layoutFor(r);
    expect(after.n3).toEqual({ x: Math.round(before.n3.x), y: Math.round(before.n3.y) });
  });

  it("서브트리는 승격한 자식을 따라간다(손자 위치 유지)", () => {
    const d = m("루트 ^n1\n  가 ^n2\n    가1 ^n3\n      가11 ^n4");
    const before = layoutFor(d);
    const after = layoutFor(removeKeepChildren(d, ["n2"]));
    expect(after.n4.x - after.n3.x).toBeCloseTo(before.n4.x - before.n3.x);
    expect(after.n4.y - after.n3.y).toBeCloseTo(before.n4.y - before.n3.y);
  });

  it("부모와 자손을 함께 골랐으면 둘 다 지우고 남은 자식만 승격, 하위까지 지우기는 removeNodes", () => {
    const d = base();
    const r = removeKeepChildren(d, ["n2", "n3"]);
    expect(r.nodes.map((n) => [n.id, n.parent])).toEqual([["n1", undefined], ["n4", undefined], ["n5", "n1"]]);
    expect(removeNodes(d, ["n2"]).nodes.map((n) => n.id)).toEqual(["n1", "n5"]);
    expect(removeKeepChildren(d, [])).toBe(d);
  });

  it("트리 선 삭제 = 자식(과 하위)을 독립 루트로, 그 자리에 고정. 루트면 같은 문서", () => {
    const d = base();
    const before = layoutFor(d);
    const r = detachFromParent(d, "n3");
    expect(r.nodes.find((n) => n.id === "n3")).not.toHaveProperty("parent");
    expect(r.nodes.find((n) => n.id === "n4")!.parent).toBe("n2");
    expect(r.pos?.n3).toEqual([Math.round(before.n3.x), Math.round(before.n3.y)]);
    expect(r.edges).toHaveLength(2);
    expect(detachFromParent(d, "n1")).toBe(d);
  });
});

describe("W10 선 색", () => {
  it("교차·트리 선 색을 정하고 default 로 되돌리면 필드가 사라지며, 저장 왕복에서 살아남는다", () => {
    const d = base();
    const e = d.edges[0].id;
    let r = setEdgeColor(setEdgeColor(d, e, "warn"), treeEdgeId("n2"), "done");
    expect(edgeStyleOf(r, e)).toEqual({ color: "warn" });
    expect(edgeStyleOf(r, treeEdgeId("n2"))).toEqual({ color: "done" });
    r = parseMap(serializeMap(r))!;
    expect(edgeStyleOf(r, e)?.color).toBe("warn");
    expect(edgeStyleOf(r, treeEdgeId("n2"))?.color).toBe("done");
    const off = setEdgeColor(r, e, "default");
    expect(off.edges.find((x) => x.id === e)).not.toHaveProperty("style");
    expect(setEdgeColor(d, e, "default")).toBe(d);
  });
});

describe("W10 캔버스 호스트 포커스 링", () => {
  it("키보드로 포커스가 와도 캔버스 전체에 외곽선을 그리지 않는다", () => {
    expect(css).not.toMatch(/\.map-canvas:focus-visible\s*\{[^}]*outline\s*:\s*[^n}]/);
  });
});
