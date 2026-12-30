import { describe, expect, it } from "vitest";
import { breathOn, HOLD_MS, MOVE_PX, pressKind } from "./breathPress";
import { BREATH_MAX_C } from "./fogGrid";

describe("breathOn — 추울 때만, 모션 줄이기면 없음", () => {
  it.each([
    [5, false, true],
    [BREATH_MAX_C, false, true],
    [5.1, false, false],
    [-12, false, true],
    [30, false, false],
    [-2, true, false],
    [null, false, false],
    [undefined, false, false],
    [Number.NaN, false, false],
  ] as [number | null | undefined, boolean, boolean][])("기온 %s · 모션 줄이기 %s → %s", (t, reduced, want) => expect(breathOn(t, reduced)).toBe(want));
});

describe("pressKind — 한 번의 누름은 하나만", () => {
  const base = { moved: false, heldMs: 0, fogLeft: false, onText: false };
  it.each([
    ["짧게 누름 = click(pickTap)", { heldMs: HOLD_MS - 1 }, "tap"],
    ["길게 누름 = 입김", { heldMs: HOLD_MS }, "breath"],
    ["길게 누르고 안 움직임 + 김이 있어도 입김(겹쳐 분다)", { heldMs: 900, fogLeft: true }, "breath"],
    ["김이 있을 때 끌기 = 닦기", { moved: true, fogLeft: true }, "rub"],
    ["오래 누른 뒤 끌어도 닦기", { moved: true, fogLeft: true, heldMs: 2000 }, "rub"],
    ["김이 없을 때 끌기 = 글자 선택 몫", { moved: true }, "native"],
    ["글자 위에서 시작한 끌기 = 글자 선택 몫", { moved: true, fogLeft: true, onText: true }, "native"],
  ] as [string, Partial<typeof base>, string][])("%s", (_, a, want) => expect(pressKind({ ...base, ...a })).toBe(want));
  it("움직임 기준은 6px", () => expect(MOVE_PX).toBe(6));
});
