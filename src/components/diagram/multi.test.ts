import { describe, expect, it } from "vitest";
import { parseText } from "./text";
import type { DiagramV2 } from "./model";
import { copySubtrees, duplicate, patchNodes, pasteClip, pinPasted, removeNodes, setParents, topLevel, withDescendants } from "./multi";

const m = (t: string): DiagramV2 => {
  const r = parseText(t);
  if (!r.ok) throw new Error(r.error);
  return r.diagram;
};
// n1 루트 / n2 가 / n3 가1 / n4 나 / n5 다   +  n3 -> n4 교차 연결
const base = () => m("루트 ^n1\n  가 ^n2\n    가1 ^n3\n      -> 나\n  나 ^n4\n  다 ^n5");

describe("W7 다중 선택 동사", () => {
  it("topLevel: 조상이 선택에 있으면 자손은 뺀다", () => {
    const d = base();
    expect(topLevel(d, ["n3", "n2", "n5"])).toEqual(["n2", "n5"]);
    expect([...withDescendants(d, ["n2"])].sort()).toEqual(["n2", "n3"]);
  });

  it("patchNodes: 색·모양을 한꺼번에, undefined 는 필드를 지운다", () => {
    const d = patchNodes(base(), ["n2", "n4"], { color: "warn", shape: "round" });
    expect(d.nodes.filter((n) => n.color === "warn").map((n) => n.id)).toEqual(["n2", "n4"]);
    const back = patchNodes(d, ["n2", "n4"], { shape: undefined });
    expect(back.nodes.find((n) => n.id === "n2")).not.toHaveProperty("shape");
  });

  it("removeNodes: 단일 삭제 규칙(하위·연결·위치 정리)을 최상위마다, 부모+자손 동시 선택도 안전", () => {
    const d = { ...base(), pos: { n3: [1, 1] as [number, number], n5: [2, 2] as [number, number] } };
    const r = removeNodes(d, ["n2", "n3", "n5"]);
    expect(r.nodes.map((n) => n.id)).toEqual(["n1", "n4"]);
    expect(r.edges).toEqual([]);
    expect(r.pos).toBeUndefined();
  });

  it("setParents: 묶음 전체가 대상의 하위로, 사이클(대상이 자기 하위)은 건너뛰고, 변화 없으면 null", () => {
    const d = base();
    const r = setParents(d, ["n4", "n5"], "n2")!;
    expect(r.nodes.filter((n) => n.parent === "n2").map((n) => n.id)).toEqual(["n3", "n4", "n5"]);
    // n2 를 자기 하위 n3 으로는 못 옮긴다, n5 는 옮겨진다
    const mixed = setParents(d, ["n2", "n5"], "n3")!;
    expect(mixed.nodes.find((n) => n.id === "n2")!.parent).toBe("n1");
    expect(mixed.nodes.find((n) => n.id === "n5")!.parent).toBe("n3");
    expect(setParents(d, ["n2"], "n3")).toBeNull();
    expect(setParents(d, ["n2"], "n1")).toBeNull(); // 이미 그 부모
  });

  it("복제: 새 id, 내부 연결 유지, 바깥 연결은 버림, 같은 부모 아래, 원본 불변", () => {
    const d = { ...base(), pos: { n2: [10, 20] as [number, number] } };
    const r = duplicate(d, ["n2"])!;
    expect(r.ids).toEqual(["n6"]);
    const copy = r.d.nodes.filter((n) => ["n6", "n7"].includes(n.id));
    expect(copy.map((n) => [n.id, n.label, n.parent])).toEqual([["n6", "가", "n1"], ["n7", "가1", "n6"]]);
    expect(r.d.edges).toHaveLength(1); // n3->n4 는 바깥으로 나가므로 복사되지 않는다
    expect(r.d.pos?.n6).toEqual([34, 44]);
    expect(d.nodes).toHaveLength(5);
  });

  it("복제는 내부 연결을 새 id 로 잇는다", () => {
    const d = m("a ^n1\n  -> b\nb ^n2");
    const r = duplicate(d, ["n1", "n2"])!;
    expect(r.ids).toEqual(["n3", "n4"]);
    expect(r.d.edges.map((e) => [e.from, e.to])).toEqual([["n1", "n2"], ["n3", "n4"]]);
    expect(new Set(r.d.edges.map((e) => e.id)).size).toBe(2);
  });

  it("붙여넣기: 선택 노드의 하위로(접혀 있으면 펼침), 다른 문서로도", () => {
    const clip = copySubtrees(base(), ["n4"])!;
    const other = { ...m("x ^n1"), nodes: [{ id: "n1", label: "x", collapsed: true as const }] };
    const r = pasteClip(other, clip, "n1");
    expect(r.d.nodes.map((n) => [n.id, n.parent, n.collapsed])).toEqual([["n1", undefined, undefined], ["n2", "n1", undefined]]);
    expect(copySubtrees(base(), [])).toBeNull();
  });
});

describe("pinPasted", () => {
  it("최상위가 옮겨간 만큼 고정된 하위도 같이 옮긴다", () => {
    const d: DiagramV2 = { ...base(), pos: { n2: [100, 100], n3: [200, 150] } };
    const clip = copySubtrees(d, ["n2"])!;
    const r = pasteClip(d, clip, undefined); // 붙여넣기는 +24
    const out = pinPasted(r, [[500, 500]]);
    const kid = r.d.nodes.find((n) => n.parent === r.ids[0])!.id;
    expect(out.pos![r.ids[0]]).toEqual([500, 500]);
    expect(out.pos![kid]).toEqual([600, 550]); // 원래 (200,150) - (100,100) 상대 간격 유지
  });
});
