import { describe, it, expect } from "vitest";
import { groupRows, groupSteps, roleGroups } from "./roleGroups";
import type { RoleRow } from "../../lib/commands.gen";

const role = (id: string, over: Partial<RoleRow> = {}): RoleRow =>
  ({ id, kind: "move", name: id, instruction: "", condition: "", trigger_kind: "manual", trigger: {}, scope: {}, result: {}, config: {}, grade_overrides: {}, trial_left: 0, rank: 0, enabled: true, rides_tidy: false, ...over }) as RoleRow;
const builtins = [
  { id: "T", key: "tidy", enabled: true },
  { id: "R", key: "report", enabled: true },
];
const shape = (rows: ReturnType<typeof roleGroups>) => rows.map((r) => `${r.depth}${r.item.id}${r.no ? `#${r.no}` : ""}${r.via === "own" ? "" : `:${r.via}`}`);

describe("roleGroups", () => {
  it("정돈 → 사용자 최상위 → 보고서, 정돈 아래에 실려 가는 역할과 고정 단계", () => {
    const rows = roleGroups([role("a", { rides_tidy: true, trigger_kind: "arrive" }), role("b", { trigger_kind: "repeat" })], builtins);
    expect(shape(rows)).toEqual(["0T#1", "1a:tidy", "1T:stage:stage", "0b#2", "0R#3"]);
  });

  it("완료 후 역할은 부모 아래, 손자는 2단, 더 깊으면 2단에 평평하게", () => {
    const rows = roleGroups(
      [
        role("p", { trigger_kind: "repeat" }),
        role("c1", { trigger_kind: "after", trigger: { after_id: "p" } }),
        role("c2", { trigger_kind: "after", trigger: { after_id: "c1" } }),
        role("c3", { trigger_kind: "after", trigger: { after_id: "c2" } }),
      ],
      [],
    );
    expect(shape(rows)).toEqual(["0p#1", "1c1:after", "2c2:after", "2c3:after"]);
    expect(rows.every((r) => r.rootNo === 1)).toBe(true);
    expect(rows[3].parentId).toBe("c2"); // 끌어 바꾸기 묶음은 실제 부모
  });

  it("정돈에 실린 역할 뒤에 단 역할은 정돈 그룹 안 2단", () => {
    const rows = roleGroups([role("a", { rides_tidy: true, trigger_kind: "arrive" }), role("x", { trigger_kind: "after", trigger: { after_id: "a" } })], builtins);
    expect(shape(rows).slice(0, 3)).toEqual(["0T#1", "1a:tidy", "2x:after"]);
  });

  it("부모가 꺼지면 자식은 흐림 표시만 — 자식의 켜짐은 그대로", () => {
    const rows = roleGroups([role("p", { enabled: false, trigger_kind: "repeat" }), role("c", { enabled: true, trigger_kind: "after", trigger: { after_id: "p" } })], []);
    expect(rows[1].parentOff).toBe(true);
    expect(rows[1].item.enabled).toBe(true);
    const tidyOff = roleGroups([role("a", { rides_tidy: true })], [{ id: "T", key: "tidy", enabled: false }]);
    expect(tidyOff.filter((r) => r.depth === 1).every((r) => r.parentOff)).toBe(true);
  });

  it("앞 역할이 없거나 고리를 이루면 최상위로 둔다(숨기지 않는다)", () => {
    const lost = roleGroups([role("a", { trigger_kind: "after", trigger: { after_id: "gone" } })], []);
    expect(shape(lost)).toEqual(["0a#1"]);
    const loop = roleGroups([role("a", { trigger_kind: "after", trigger: { after_id: "b" } }), role("b", { trigger_kind: "after", trigger: { after_id: "a" } })], []);
    expect(loop.map((r) => r.item.id).sort()).toEqual(["a", "b"]);
  });

  it("정돈 줄이 없으면 정돈에 실린 역할도 최상위", () => {
    expect(shape(roleGroups([role("a", { rides_tidy: true })], []))).toEqual(["0a#1"]);
  });
});

describe("groupRows · groupSteps (W7)", () => {
  it("정돈 그룹 단계 = 분류(고정) → 실린 역할(꺼짐 표시) → 위키·점검(고정), 사용자 역할 그룹은 자기 자신이 1단계", () => {
    const rows = roleGroups([role("a", { rides_tidy: true, trigger_kind: "arrive" }), role("x", { rides_tidy: true, trigger_kind: "arrive", enabled: false, kind: "meta" }), role("b", { trigger_kind: "repeat" }), role("c", { trigger_kind: "after", trigger: { after_id: "b" }, kind: "answer" })], builtins);
    const groups = groupRows(rows);
    expect(groups.map((g) => g.head.item.id)).toEqual(["T", "b", "R"]);
    const tidy = groupSteps(groups[0]);
    expect(tidy.map((s) => `${s.kind}${s.fixed ? "!" : ""}${s.off ? "/off" : ""}`)).toEqual(["classify!", "move", "meta/off", "wiki!", "check!"]);
    expect(groupSteps(groups[1]).map((s) => `${s.id}:${s.kind}`)).toEqual(["b:move", "c:answer"]);
    expect(groupSteps(groups[2]).map((s) => s.kind)).toEqual(["report"]);
  });
});
