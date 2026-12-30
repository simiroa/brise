import { describe, expect, it } from "vitest";
import { addChild, addPoint, emptyDiagram, parseMap, refreshPointLasts, removeNode, renameNode, resolveDiagramPoint, serializeMap } from "./model";

function base() {
  const a = addChild(emptyDiagram(), undefined, "루트");
  const b = addChild(a.d, a.id, "자식");
  return { d: b.d, root: a.id, child: b.id };
}

describe("DiagramV2.points", () => {
  it("추가·왕복 직렬화·last = 노드 라벨", () => {
    const { d, child } = base();
    const withPt = addPoint(d, "p1", child);
    expect(withPt.points).toEqual([{ id: "p1", node_id: child, last: "자식" }]);
    expect(parseMap(serializeMap(withPt))!.points).toEqual(withPt.points);
    expect(serializeMap(d)).not.toContain("points");
  });

  it("저장 때 라벨 바뀐 노드의 last 를 갱신하고, 바뀐 게 없으면 같은 객체", () => {
    const { d, child } = base();
    const withPt = addPoint(d, "p1", child);
    const renamed = renameNode(withPt, child, "새 이름");
    expect(refreshPointLasts(renamed).points![0].last).toBe("새 이름");
    expect(refreshPointLasts(withPt)).toBe(withPt);
  });

  it("노드를 지우면 끊어짐 — 값은 마지막 라벨, 포인트 기록은 남는다", () => {
    const { d, child } = base();
    const withPt = addPoint(d, "p1", child);
    const gone = refreshPointLasts(removeNode(withPt, child));
    expect(gone.points).toEqual([{ id: "p1", node_id: child, last: "자식" }]);
    expect(resolveDiagramPoint(serializeMap(withPt), "p1")).toEqual({ status: "ok", value: "자식", nodeId: child });
    expect(resolveDiagramPoint(serializeMap(gone), "p1")).toEqual({ status: "broken", value: "자식" });
    expect(resolveDiagramPoint(serializeMap(gone), "zz")).toBeNull();
    expect(resolveDiagramPoint("깨진 본문", "p1")).toBeNull();
  });
});
