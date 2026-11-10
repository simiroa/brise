// W8 — 조사에서 나온 결함 수정 회귀: 선 라벨 스타일 보존, 고정 부모의 하위 따라가기, dir 별 방향키, PNG 배율, 정적 미리보기 방향.
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { parseText } from "./text";
import { patchEdgeStyle, setEdgeLabel, type DiagramV2 } from "./model";
import { layoutFor, layoutTree } from "./treeLayout";
import { keyVerb, type EditState } from "./editVerbs";
import { exportScale } from "./flowPng";
import { DiagramStaticSvg } from "./staticSvg";

const m = (t: string): DiagramV2 => {
  const r = parseText(t);
  if (!r.ok) throw new Error(r.error);
  return r.diagram;
};
// n1 루트 / n2 가 / n3 가1 / n4 나
const tree = () => m("루트 ^n1\n  가 ^n2\n    가1 ^n3\n  나 ^n4");

describe("W8 선 라벨", () => {
  it("라벨을 비워도 스타일은 남고, 같은 값이면 같은 문서(apply 안 함)", () => {
    const d0 = m("a ^n1\n  -> b\nb ^n2");
    const id = d0.edges[0].id;
    const styled = patchEdgeStyle(setEdgeLabel(d0, id, "원인"), id, { dash: true });
    const cleared = setEdgeLabel(styled, id, "");
    expect(cleared.edges[0].style).toEqual({ dash: true });
    expect(cleared.edges[0]).not.toHaveProperty("label");
    expect(setEdgeLabel(styled, id, "원인")).toBe(styled);
    expect(setEdgeLabel(d0, id, "")).toBe(d0);
  });
});

describe("W8 고정 부모의 하위", () => {
  it("고정한 부모를 옮기면 고정 안 한 하위가 같은 만큼 따라온다", () => {
    const d = tree();
    const auto = layoutTree(d);
    const moved = layoutFor({ ...d, pos: { n2: [auto.n2.x + 100, auto.n2.y + 50] } });
    expect(moved.n3).toEqual({ x: auto.n3.x + 100, y: auto.n3.y + 50 });
    expect(moved.n4).toEqual(auto.n4); // 형제는 그대로
  });

  it("자식 자신의 pos 가 우선", () => {
    const d = tree();
    const auto = layoutTree(d);
    const l = layoutFor({ ...d, pos: { n2: [auto.n2.x + 100, auto.n2.y], n3: [7, 9] } });
    expect(l.n3).toEqual({ x: 7, y: 9 });
  });

  it("가장 가까운 고정 조상 기준 — 손자는 가까운 쪽 델타", () => {
    const d = m("루트 ^n1\n  가 ^n2\n    가1 ^n3\n      가2 ^n4");
    const auto = layoutTree(d);
    const l = layoutFor({ ...d, pos: { n2: [auto.n2.x + 10, auto.n2.y], n3: [auto.n3.x + 30, auto.n3.y] } });
    expect(l.n4.x).toBe(auto.n4.x + 30);
  });

  it("층 배치(교차 연결)에서도 같다", () => {
    const d = m("루트 ^n1\n  가 ^n2\n    가1 ^n3\n  나 ^n4\n    -> 가1");
    const base = layoutFor(d);
    const l = layoutFor({ ...d, pos: { n2: [base.n2.x + 40, base.n2.y + 40] } });
    expect(l.n3).toEqual({ x: base.n3.x + 40, y: base.n3.y + 40 });
  });
});

describe("W8 방향키는 dir 을 안다", () => {
  const press = (d: DiagramV2, sel: string, key: string) => keyVerb({ d, sel, editing: null, fresh: null } as EditState, { key })?.sel ?? null;

  it("down: ↓ 자식 · ↑ 부모 · ←→ 형제", () => {
    const d = { ...tree(), dir: "down" as const };
    expect(press(d, "n1", "ArrowDown")).toBe("n2");
    expect(press(d, "n2", "ArrowUp")).toBe("n1");
    expect(press(d, "n2", "ArrowRight")).toBe("n4");
    expect(press(d, "n4", "ArrowLeft")).toBe("n2");
    expect(press(d, "n2", "ArrowLeft")).toBeNull();
  });

  it("right 는 그대로: → 자식 · ← 부모 · ↑↓ 형제", () => {
    const d = tree();
    expect(press(d, "n1", "ArrowRight")).toBe("n2");
    expect(press(d, "n2", "ArrowLeft")).toBe("n1");
    expect(press(d, "n2", "ArrowDown")).toBe("n4");
  });

  it("both: 루트 → 는 오른쪽 가지, ← 는 왼쪽 가지; 왼쪽 가지에선 ← 가 자식", () => {
    const d = { ...m("루트 ^n1\n  가 ^n2\n    가1 ^n3\n  나 ^n4\n    나1 ^n5"), dir: "both" as const };
    expect(press(d, "n1", "ArrowRight")).toBe("n2");
    expect(press(d, "n1", "ArrowLeft")).toBe("n4");
    expect(press(d, "n4", "ArrowLeft")).toBe("n5");
    expect(press(d, "n4", "ArrowRight")).toBe("n1");
    expect(press(d, "n2", "ArrowRight")).toBe("n3");
  });
});

describe("W8 PNG 배율", () => {
  it("한 변이 한도를 넘으면 비율을 줄이고 아니면 1:1", () => {
    expect(exportScale(1000, 800)).toBe(1);
    expect(exportScale(8000, 2000)).toBeCloseTo(0.5);
    expect(exportScale(1000, 6000)).toBeCloseTo(4000 / 6000);
  });
});

describe("W8 정적 미리보기 방향", () => {
  const firstTree = (d: DiagramV2) => render(<DiagramStaticSvg model={d} />).container.querySelector("[data-tree]")!.getAttribute("d")!;

  it("right 는 부모 오른쪽 가운데에서, down 은 부모 아래 가운데에서 시작한다", () => {
    const d = m("루트 ^n1\n  가 ^n2");
    const right = layoutFor(d).n1;
    expect(firstTree(d).startsWith(`M${right.x + 88},`)).toBe(true);
    const dd = { ...d, dir: "down" as const };
    const p = layoutFor(dd).n1;
    expect(firstTree(dd).startsWith(`M${p.x + 44},${p.y + 36} C${p.x + 44},`)).toBe(true);
  });
});
