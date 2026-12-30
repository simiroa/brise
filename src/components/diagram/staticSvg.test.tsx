import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { DiagramStaticSvg, narrowerDir } from "./staticSvg";
import { emptyDiagram, parseMap } from "./model";
import { starterBody } from "./starters";
import { parseText } from "./text";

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
  it("narrowerDir: 긴 사슬은 세로로, 형제가 많은 얕은 가지는 그대로 — 원본은 안 바뀐다", () => {
    const ir = (text: string) => {
      const r = parseText(text);
      if (!r.ok) throw new Error("text");
      return r.diagram;
    };
    const chain = ir("가입\n  확인\n    결제\n      완료");
    expect(narrowerDir(chain).dir).toBe("down");
    expect(chain.dir).toBeUndefined();
    const wide = ir("뿌리\n" + Array.from({ length: 8 }, (_, i) => `  가지${i}`).join("\n"));
    expect(narrowerDir(wide)).toBe(wide);
  });
});
