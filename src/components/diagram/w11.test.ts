// W11 — 펴기·접기(우클릭 메뉴와 검색이 같은 함수).
import { describe, expect, it } from "vitest";
import { parseText } from "./text";
import { collapseAll, expandAll, expandAncestors, type DiagramV2 } from "./model";

const m = (t: string): DiagramV2 => {
  const r = parseText(t);
  if (!r.ok) throw new Error(r.error);
  return r.diagram;
};
// n1 루트 / n2 가 / n3 가1 / n4 가11 / n5 나
const base = () => m("루트 ^n1\n  가 ^n2\n    가1 ^n3\n      가11 ^n4\n  나 ^n5");
const flag = (d: DiagramV2) => d.nodes.filter((n) => n.collapsed).map((n) => n.id);

describe("W11 펴기·접기", () => {
  it("collapseAll: 하위가 있는 노드만(루트 포함) 접고, 잎은 그대로, 이미 접혔으면 같은 문서", () => {
    const c = collapseAll(base());
    expect(flag(c)).toEqual(["n1", "n2", "n3"]);
    expect(collapseAll(c)).toBe(c);
    expect(collapseAll(m("혼자 ^n1"))).toEqual(m("혼자 ^n1"));
  });

  it("expandAll: 전부 펴고, 접힌 게 없으면 같은 문서", () => {
    const d = base();
    expect(expandAll(d)).toBe(d);
    const e = expandAll(collapseAll(d));
    expect(flag(e)).toEqual([]);
    expect(e.nodes.every((n) => !("collapsed" in n))).toBe(true);
  });

  it("expandAncestors: 대상의 접힌 조상만 펴고 대상·다른 가지는 건드리지 않는다, 펼 게 없으면 같은 문서", () => {
    const c = collapseAll(base());
    const r = expandAncestors(c, "n4");
    expect(flag(r)).toEqual([]); // n1,n2,n3 모두 n4 의 조상
    const r2 = expandAncestors(c, "n3");
    expect(flag(r2)).toEqual(["n3"]); // 자신(n3)은 그대로, 조상 n1·n2 만 폄
    expect(expandAncestors(base(), "n4")).toEqual(base());
    const d = base();
    expect(expandAncestors(d, "n4")).toBe(d);
    expect(expandAncestors(d, "없음")).toBe(d);
  });
});

import { foldState, foldTargets, toggleFold } from "./model";

describe("W12 선택 접기/펴기 토글", () => {
  it("하위 있는 노드만 대상, 전부 접혀 있으면 펴고, 아니면(펴짐·섞임) 접는다, 대상 없으면 같은 문서", () => {
    const d = base();
    expect(foldTargets(d, ["n1", "n3", "n5"])).toEqual(["n1", "n3"]); // n5 는 잎
    expect(foldState(d, ["n5"])).toBe("none");
    expect(toggleFold(d, ["n5"])).toBe(d);
    const folded = toggleFold(d, ["n2", "n3"]);
    expect(flag(folded)).toEqual(["n2", "n3"]);
    expect(foldState(folded, ["n2", "n3"])).toBe("folded");
    const open = toggleFold(folded, ["n2", "n3"]);
    expect(flag(open)).toEqual([]);
    // 혼합(n2 접힘, n3 펴짐) → 접기
    const mixedDoc = toggleFold(d, ["n2"]);
    expect(foldState(mixedDoc, ["n2", "n3"])).toBe("mixed");
    expect(flag(toggleFold(mixedDoc, ["n2", "n3"]))).toEqual(["n2", "n3"]);
  });
});
