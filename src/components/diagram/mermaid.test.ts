import { describe, expect, it } from "vitest";
import { importMermaid, toMermaid } from "./mermaid";
import { parseText } from "./text";

const base = (t: string) => {
  const r = parseText(t);
  if (!r.ok) throw new Error("fixture");
  return r.diagram;
};

describe("mermaid", () => {
  it("내보내기: 교차 연결 없으면 mindmap, 있으면 flowchart", () => {
    expect(toMermaid(base("루트\n  가\n    가1\n  나"))).toBe("mindmap\n  루트\n    가\n      가1\n    나");
    const f = toMermaid(base("A\n  -> B: 결정\nB"));
    expect(f).toContain("flowchart LR");
    expect(f).toContain('n1["A"]');
    expect(f).toContain("n1 -->|결정| n2");
  });

  it("내보내기: 루트가 여럿이면 가짜 루트로 묶는다", () => {
    expect(toMermaid(base("A\nB"))).toBe("mindmap\n  root((Map))\n    A\n    B");
  });

  it("가져오기: mindmap → 트리", async () => {
    const r = await importMermaid("```mermaid\nmindmap\n  root((Biz))\n    Customers\n      Price\n    Product\n```");
    expect(r.ok && r.diagram.nodes.map((n) => [n.label, n.parent])).toEqual([["Biz", undefined], ["Customers", "n1"], ["Price", "n2"], ["Product", "n1"]]);
  });

  it("가져오기: flowchart → 라벨 없는 첫 선은 parent, 나머지는 교차 연결(순환은 parent 안 됨)", async () => {
    const r = await importMermaid("flowchart LR\n  A[Start] -->|yes| B(Next)\n  A --> C{Decide}\n  C --> B\n  B --> C");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const d = r.diagram;
    expect(d.nodes.map((n) => [n.label, n.parent])).toEqual([["Start", undefined], ["Next", "n3"], ["Decide", "n1"]]);
    expect(d.edges.map((e) => [e.from, e.to, e.label])).toEqual([["n1", "n2", "yes"], ["n2", "n3", undefined]]);
  });

  it("가져오기: 지원 안 하는 종류·문법 오류·빈 입력", async () => {
    expect(await importMermaid('pie\n  "a": 1')).toMatchObject({ ok: false, error: "unsupported" });
    expect(await importMermaid("flowchart LR\n  A -->")).toMatchObject({ ok: false });
    expect(await importMermaid("  ")).toMatchObject({ ok: false, error: "empty" });
  });
});
