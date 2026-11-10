import { describe, expect, it } from "vitest";
import { addChild, emptyDiagram, patchNode, type DiagramV2 } from "./model";
import { branchIndex, layoutFor, layoutTree, nodeSize } from "./treeLayout";

const sample = (): DiagramV2 => {
  let d = addChild(emptyDiagram(), undefined, "root").d;
  d = addChild(d, "n1", "a").d;
  d = addChild(d, "n1", "b").d;
  d = addChild(d, "n2", "a1").d;
  d = addChild(d, "n2", "a2").d;
  return d;
};

describe("layout", () => {
  it("마인드맵: 깊이 = 열, 부모는 자식 가운데, 같은 열은 안 겹친다", () => {
    const l = layoutTree(sample());
    expect(l.n1.x).toBeLessThan(l.n2.x);
    expect(l.n2.x).toBe(l.n3.x);
    expect(l.n4.y).toBeLessThan(l.n5.y);
    expect(l.n2.y + 18).toBeCloseTo((l.n4.y + 18 + l.n5.y + 18) / 2);
    const col = [l.n4, l.n5, l.n3].sort((a, b) => a.y - b.y);
    for (let i = 1; i < col.length; i++) expect(col[i].y - col[i - 1].y).toBeGreaterThanOrEqual(36);
  });

  it("접힌 가지는 배치에서 빠지고 부모는 잎이 된다", () => {
    const l = layoutTree(patchNode(sample(), "n2", { collapsed: true }));
    expect(Object.keys(l).sort()).toEqual(["n1", "n2", "n3"]);
  });

  it("pos 로 고정한 노드만 그 자리, 나머지는 자동 배치", () => {
    const d = { ...sample(), pos: { n2: [500, 600] as [number, number] } };
    const l = layoutFor(d);
    expect(l.n2).toEqual({ x: 500, y: 600 });
    expect(l.n3).toEqual(layoutTree(d).n3);
  });

  it("가지 색 번호: 루트 -1, 직계 자식마다 새 번호가 하위로 전파", () => {
    const b = branchIndex(sample());
    expect([b.get("n1"), b.get("n2"), b.get("n4"), b.get("n3")]).toEqual([-1, 0, 0, 1]);
  });

  it("CJK 가 더 넓다", () => {
    expect(nodeSize("가나다라마바사").w).toBeGreaterThan(nodeSize("abcdefg").w);
  });
});
