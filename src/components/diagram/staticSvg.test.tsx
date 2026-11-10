import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { DiagramStaticSvg } from "./staticSvg";
import { emptyDiagram, parseMap } from "./model";
import { starterBody } from "./starters";

describe("DiagramStaticSvg", () => {
  it("노드 수만큼 rect, 접힌 가지는 그리지 않는다", () => {
    const m = parseMap(starterBody("mind"))!;
    const { container, rerender } = render(<DiagramStaticSvg model={m} fit />);
    expect(container.querySelectorAll("g[data-node] rect").length).toBe(m.nodes.length);
    const root = m.nodes.find((n) => !n.parent)!;
    const folded = { ...m, nodes: m.nodes.map((n) => (n.id === root.id ? { ...n, collapsed: true } : n)) };
    rerender(<DiagramStaticSvg model={folded} fit />);
    expect(container.querySelectorAll("g[data-node]").length).toBe(1);
  });
  it("빈 모델은 null", () => {
    const { container } = render(<DiagramStaticSvg model={emptyDiagram()} />);
    expect(container.firstChild).toBeNull();
  });
});
