import { describe, expect, it } from "vitest";
import { addChild, emptyDiagram, patchNode } from "./model";
import { commitEdit, keyVerb, type EditState } from "./editVerbs";
import { parseText, serializeText } from "./text";

const init = (): EditState => ({ d: emptyDiagram(), sel: null, editing: null, fresh: null });
const press = (s: EditState, key: string, shift = false) => keyVerb(s, { key, shift })!;
/** 편집 중인 노드에 이름을 붙여 확정(그리고 이어서). 캔버스의 ctx.commit 과 같은 순서. */
const type = (s: EditState, label: string, then: "stay" | "child" | "sibling" = "stay") => commitEdit(s, label, then).after;

describe("keyboard verbs", () => {
  it("키보드만으로 3단 트리: 루트 → Tab → Tab, 그리고 Enter 형제", () => {
    let s = press(init(), "Enter"); // 선택 없음 + Enter = 루트
    expect(s.editing).toBe("n1");
    s = type(s, "사업", "child");
    expect(s.editing).toBe("n2");
    s = type(s, "고객", "sibling"); // 같은 단계
    s = type(s, "가격", "stay");
    expect(s.d.nodes.map((n) => [n.label, n.parent])).toEqual([["사업", undefined], ["고객", "n1"], ["가격", "n1"]]);
    // 3단째: 고객 선택 후 Tab
    s = { ...s, sel: "n2" };
    s = press(s, "Tab");
    s = type(s, "세부");
    expect(s.d.nodes.find((n) => n.label === "세부")!.parent).toBe("n2");
  });

  it("Enter 연속: 형제가 계속 생기고, 빈 이름이어도 이어 만든다(루트의 형제 = 새 루트)", () => {
    let s = press(init(), "Enter");
    s = type(s, "a", "sibling");
    s = type(s, "", "sibling");
    s = type(s, "", "sibling");
    expect(s.d.nodes.map((n) => [n.id, n.label, n.parent])).toEqual([["n1", "a", undefined], ["n2", "", undefined], ["n3", "", undefined], ["n4", "", undefined]]);
    expect(s.editing).toBe("n4");
    expect(commitEdit(s, "", "stay").after.d.nodes).toHaveLength(4); // stay 는 만들지 않는다
  });

  it("빈 라벨 노드는 텍스트 투영 왕복에서 id·구조가 그대로", () => {
    let s = press(init(), "Enter");
    s = type(s, "루트", "child");
    s = type(s, "", "sibling");
    s = type(s, "", "stay");
    const back = parseText(serializeText(s.d), s.d);
    expect(back.ok && back.diagram.nodes.map((n) => [n.id, n.label, n.parent])).toEqual(s.d.nodes.map((n) => [n.id, n.label, n.parent]));
  });

  it("편집 중이면 키 동사는 아무것도 하지 않는다", () => {
    const s = press(init(), "Enter");
    expect(keyVerb(s, { key: "Tab" })).toBeNull();
  });

  it("Shift+Tab 은 한 단계 위로, 루트에선 무시", () => {
    let d = addChild(emptyDiagram(), undefined, "a").d;
    d = addChild(d, "n1", "b").d;
    d = addChild(d, "n2", "c").d;
    const out = press({ d, sel: "n3", editing: null, fresh: null }, "Tab", true);
    expect(out.d.nodes.find((n) => n.id === "n3")!.parent).toBe("n1");
    expect(keyVerb({ d, sel: "n1", editing: null, fresh: null }, { key: "Tab", shift: true })).toBeNull();
  });

  it("Delete 는 그 노드만 지우고(자식은 독립 루트) 형제로 선택을 옮기며, Shift+Delete 는 하위째 지운다", () => {
    let d = addChild(emptyDiagram(), undefined, "a").d;
    d = addChild(d, "n1", "b").d;
    d = addChild(d, "n1", "c").d;
    d = addChild(d, "n2", "b1").d;
    const out = press({ d, sel: "n2", editing: null, fresh: null }, "Delete");
    expect(out.d.nodes.map((n) => [n.id, n.parent])).toEqual([["n1", undefined], ["n4", undefined], ["n3", "n1"]]);
    expect(out.d.pos?.n4).toBeDefined(); // 지금 보이던 자리에 고정
    expect(out.sel).toBe("n3");
    const deep = press({ d, sel: "n2", editing: null, fresh: null }, "Delete", true);
    expect(deep.d.nodes.map((n) => n.id)).toEqual(["n1", "n3"]);
  });

  it("Space 접기, 방향키 이동", () => {
    let d = addChild(emptyDiagram(), undefined, "a").d;
    d = addChild(d, "n1", "b").d;
    d = addChild(d, "n1", "c").d;
    let s: EditState = { d, sel: "n1", editing: null, fresh: null };
    s = press(s, "ArrowRight");
    expect(s.sel).toBe("n2");
    s = press(s, "ArrowDown");
    expect(s.sel).toBe("n3");
    s = press(s, "ArrowLeft");
    expect(s.sel).toBe("n1");
    s = press(s, " ");
    expect(s.d.nodes[0].collapsed).toBe(true);
    s = press(s, "ArrowRight"); // 접힌 가지에 들어가면 펴진다
    expect(patchNode(s.d, "n1", {}).nodes[0].collapsed).toBeUndefined();
  });

  it("commitEdit: 새 노드 이름 붙이기와 다음 노드 만들기는 문서가 둘이다(되돌리기 두 단계)", () => {
    const s = press(init(), "Enter");
    const { rename, after } = commitEdit(s, "A", "child");
    expect(rename.nodes.map((n) => n.label)).toEqual(["A"]);
    expect(after.d.nodes.length).toBe(2);
    expect(after.fresh).toBe("n2");
  });
});
