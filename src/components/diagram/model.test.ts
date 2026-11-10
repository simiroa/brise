import { describe, expect, it } from "vitest";
import {
  addChild, addEdge, addSibling, emptyDiagram, parseMap, removeNode, serializeMap, setParent, visibleIds, patchNode,
  type DiagramV2,
} from "./model";

const tree = (): DiagramV2 => {
  let d = emptyDiagram();
  d = addChild(d, undefined, "root").d; // n1
  d = addChild(d, "n1", "a").d; // n2
  d = addChild(d, "n1", "b").d; // n3
  d = addChild(d, "n2", "a1").d; // n4
  return d;
};

describe("model v2", () => {
  it("v1·깨진 JSON·빈 본문은 null (R9)", () => {
    expect(parseMap("")).toBeNull();
    expect(parseMap("{oops")).toBeNull();
    expect(parseMap(JSON.stringify({ v: 1, nodes: [], edges: [] }))).toBeNull();
  });

  it("파싱은 중복 id·없는 부모·순환·끊긴 연결을 버린다", () => {
    const d = parseMap(JSON.stringify({
      v: 2, view: "bogus",
      nodes: [{ id: "a", label: "A", parent: "b" }, { id: "b", label: "B", parent: "a" }, { id: "a", label: "dup" }, { id: "c", label: "C", parent: "zz" }],
      edges: [{ id: "e1", from: "a", to: "c" }, { id: "e2", from: "a", to: "nope" }, { id: "e3", from: "a", to: "a" }],
    }))!;
    expect("view" in d).toBe(false); // 옛 본문의 view 는 버린다
    expect(d.nodes.map((n) => n.id)).toEqual(["a", "b", "c"]);
    expect(d.nodes.filter((n) => n.parent).length).toBe(1); // 순환 하나는 끊김
    expect(d.nodes.find((n) => n.id === "c")!.parent).toBeUndefined();
    expect(d.edges.map((e) => e.id)).toEqual(["e1"]);
  });

  it("직렬화 왕복", () => {
    const d = tree();
    expect(parseMap(serializeMap(d))).toEqual(d);
  });

  it("addChild 는 부모의 마지막 하위 뒤에 끼워 배열 순서가 형제 순서가 된다", () => {
    let d = tree();
    d = addChild(d, "n1", "c").d;
    expect(d.nodes.map((n) => n.label)).toEqual(["root", "a", "a1", "b", "c"]);
    const s = addSibling(d, "n2", "a2");
    expect(s.d.nodes.find((n) => n.id === s.id)!.parent).toBe("n1");
  });

  it("removeNode 는 하위·연결·위치를 함께 지운다", () => {
    let d = tree();
    d = addEdge(d, "n4", "n3")!.d;
    d = { ...d, pos: { n4: [1, 2], n3: [3, 4] } };
    const r = removeNode(d, "n2");
    expect(r.nodes.map((n) => n.id)).toEqual(["n1", "n3"]);
    expect(r.edges).toEqual([]);
    expect(r.pos).toEqual({ n3: [3, 4] });
  });

  it("setParent 는 하위째 옮기고, 자기 하위로는 거부한다", () => {
    const d = tree();
    expect(setParent(d, "n2", "n4")).toBeNull();
    const m = setParent(d, "n2", "n3")!;
    expect(m.nodes.find((n) => n.id === "n2")!.parent).toBe("n3");
    expect(m.nodes.map((n) => n.id)).toEqual(["n1", "n3", "n2", "n4"]);
    expect(setParent(d, "n4", undefined)!.nodes.find((n) => n.id === "n4")!.parent).toBeUndefined();
  });

  it("addEdge 는 자기·중복·없는 노드를 거부", () => {
    const d = tree();
    expect(addEdge(d, "n2", "n2")).toBeNull();
    expect(addEdge(d, "n2", "zz")).toBeNull();
    const e = addEdge(d, "n2", "n3")!;
    expect(addEdge(e.d, "n2", "n3")).toBeNull();
  });

  it("접힌 가지는 보이는 id 에서 빠진다", () => {
    const d = patchNode(tree(), "n2", { collapsed: true });
    expect([...visibleIds(d)].sort()).toEqual(["n1", "n2", "n3"]);
  });
});
