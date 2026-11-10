// W9 — 트리 연결선 스타일(자식 노드의 edgeStyle): 모델·왕복·보존.
import { describe, expect, it } from "vitest";
import { edgeStyleOf, parseMap, patchEdgeStyle, serializeMap, treeEdgeId, type DiagramV2 } from "./model";
import { parseText, serializeText } from "./text";
import { buildProposal } from "./proposal";

const m = (t: string): DiagramV2 => {
  const r = parseText(t);
  if (!r.ok) throw new Error(r.error);
  return r.diagram;
};
const base = () => m("루트 ^n1\n  가 ^n2\n  나 ^n3");

describe("W9 트리 연결선 스타일", () => {
  it("t: 연결선에 점선·굵게를 주면 자식 노드에 저장되고, 실선·보통으로 되돌리면 필드가 사라진다", () => {
    const id = treeEdgeId("n2");
    const on = patchEdgeStyle(patchEdgeStyle(base(), id, { dash: true }), id, { thick: true });
    expect(on.nodes.find((n) => n.id === "n2")!.edgeStyle).toEqual({ dash: true, thick: true });
    expect(edgeStyleOf(on, id)).toEqual({ dash: true, thick: true });
    expect(on.nodes.find((n) => n.id === "n3")).not.toHaveProperty("edgeStyle");
    const off = patchEdgeStyle(patchEdgeStyle(on, id, { dash: false }), id, { thick: false });
    expect(off.nodes.find((n) => n.id === "n2")).not.toHaveProperty("edgeStyle");
  });

  it("이미 그 값이면 같은 문서(undo 단계가 안 쌓인다)", () => {
    const d = base();
    expect(patchEdgeStyle(d, treeEdgeId("n2"), { dash: false })).toBe(d);
    const on = patchEdgeStyle(d, treeEdgeId("n2"), { dash: true });
    expect(patchEdgeStyle(on, treeEdgeId("n2"), { dash: true })).toBe(on);
  });

  it("저장 왕복에서 살아남고, 옛 문서(필드 없음)는 그대로 열린다", () => {
    const on = patchEdgeStyle(base(), treeEdgeId("n2"), { thick: true });
    expect(parseMap(serializeMap(on))!.nodes.find((n) => n.id === "n2")!.edgeStyle).toEqual({ thick: true });
    expect(parseMap(serializeMap(base()))!.nodes.some((n) => "edgeStyle" in n)).toBe(false);
  });

  it("텍스트 패널 편집·AI 제안은 이 필드를 모르는 채로도 지우지 않는다", () => {
    const on = patchEdgeStyle(base(), treeEdgeId("n2"), { dash: true });
    const r = parseText(serializeText(on) + "\n  다", on);
    expect(r.ok && r.diagram.nodes.find((n) => n.id === "n2")!.edgeStyle).toEqual({ dash: true });
    const p = buildProposal(on, base());
    expect(p.next.nodes.find((n) => n.id === "n2")!.edgeStyle).toEqual({ dash: true });
  });

  it("교차 연결 스타일은 그대로 동작한다", () => {
    const d = m("a ^n1\n  -> b\nb ^n2");
    const id = d.edges[0].id;
    expect(edgeStyleOf(patchEdgeStyle(d, id, { both: true }), id)).toEqual({ both: true });
  });
});
