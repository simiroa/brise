import { describe, expect, it } from "vitest";
import { t } from "../../i18n/t";
import { emptyDiagram } from "./model";
import { inkToDiagram, recognize, type InkStroke, type Pt } from "./ink";
import { layoutFor } from "./treeLayout";

const line = (id: string, pts: [number, number][]): InkStroke => ({ id, pts: pts.map(([x, y]) => ({ x, y }) as Pt) });
const box = (id: string, x: number, y: number, w: number, h: number) =>
  line(id, [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x + 2, y + 2]]);

describe("inkToDiagram", () => {
  const strokes = [
    box("a", 0, 0, 120, 60),
    box("b", 300, 0, 120, 60),
    line("l", [[125, 30], [175, 31], [225, 29], [295, 30]]),
    line("h1", [[283, 22], [295, 30]]),
    line("h2", [[283, 38], [295, 30]]),
    line("junk", [[0, 300], [10, 305], [20, 300], [30, 306]]),
  ];
  it("노드·방향 있는 연결·남은 획", () => {
    const rec = recognize(strokes);
    expect(rec.nodes).toHaveLength(2);
    expect(rec.links).toEqual([expect.objectContaining({ directed: true })]);
    expect(rec.leftover).toEqual(["junk"]);
  });
  it("그린 자리에 빈 노드로 — 한 번의 새 문서", () => {
    const rec = recognize(strokes);
    const { d, ids } = inkToDiagram(emptyDiagram(), rec);
    expect(d.nodes.map((n) => n.label)).toEqual(["", ""]);
    expect(d.edges).toHaveLength(1);
    expect(ids).toHaveLength(2);
    const lay = layoutFor(d);
    expect(lay[ids[0]].x).toBeLessThan(lay[ids[1]].x);
    expect(Math.abs(lay[ids[0]].y + 18 - 30)).toBeLessThan(6); // 그린 중심 높이 근처
  });

  it("sketch_left 문구가 {{n}} 으로 보간되고, E4 labels 인자는 도형 인식과 분리해 얹는다", () => {
    const msg = t("diagram.sketch_left", { n: 3 });
    expect(msg).toContain("3");
    expect(msg).not.toContain("{n}");

    const rec = recognize(strokes);
    const labels = { [rec.nodes[0].id]: "첫 칸" };
    const { d } = inkToDiagram(emptyDiagram(), rec, labels);
    expect(d.nodes.map((n) => n.label)).toEqual(["첫 칸", ""]);
  });
});
