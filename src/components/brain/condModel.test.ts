import { describe, it, expect } from "vitest";
import { COND_OPS, condLabel, condOf, condSentence, condsOf, condsValue, condValid, normCond, withCond, type Cond } from "./condModel";

// 조건 조립기의 모델 — 대상(field)마다 기본값·유효 범위·저장 모양·문장이 계약(Y1 `scope.conds`)대로 맞물린다. 테스트 로케일은 en.
describe("condModel — 대상마다 저장 모양·문장", () => {
  const cases: [string, Cond, boolean, string][] = [
    // field, 채운 값, (옛 기본값 유효 — 조건 조립기와 함께 빠짐), 문장(en)
    ["created", { field: "created", op: "before", n: 7, unit: "day", from: "today" }, true, "Created over 7 days ago"],
    ["edited", { field: "edited", op: "within", n: 1, unit: "week", from: "today" }, true, "Edited within 1 week"],
    ["opened", { field: "opened", op: "after", n: 2, unit: "month", from: "today" }, true, "Opened over 2 months from now"],
    ["event", { field: "event", op: "before", n: 3, unit: "day", from: "created" }, true, "Event date in the note over 3 days before creation"],
    ["tag", { field: "tag", op: "has", value: "회의" }, false, "tagged “회의”"],
    ["type", { field: "type", op: "not", value: "voice" }, true, "that aren't voice memos"],
    ["link_in", { field: "link_in", op: "atleast", n: 2 }, true, "linked from at least 2 other notes"],
    ["status", { field: "status", op: "is", value: "done" }, true, "whose kanban status is “Done”"],
    ["favorite", { field: "favorite", op: "is" }, true, "that are favorites"],
    ["title", { field: "title", op: "not", value: "초안" }, false, "without “초안” in the title"],
    ["length", { field: "length", op: "gt", n: 10 }, true, "longer than 10 lines"],
  ];
  for (const [field, filled, , text] of cases) {
    it(`${field} — 저장 모양 · 문장`, () => {
      expect(condValid(filled)).toBe(true);
      expect(normCond({ ...filled, junk: 1 } as Cond)).toEqual(normCond(filled)); // 알 수 없는 칸은 저장 모양에서 빠진다
      expect(condSentence(filled, () => "Done")).toBe(text);
      if (COND_OPS[field]) for (const op of COND_OPS[field]) expect(condValid({ ...filled, op, n: filled.n ?? 1 })).toBe(true); // 비교 선택지가 전부 유효한 op
    });
  }

  it("저장 모양은 대상에 맞는 칸만 — 날짜는 from 기본 today · link_in none 은 n 없음 · favorite 은 op 뿐", () => {
    expect(normCond({ field: "created", op: "before", n: 5, unit: "day" })).toEqual({ field: "created", op: "before", n: 5, unit: "day", from: "today" });
    expect(normCond({ field: "link_in", op: "none", n: 9 })).toEqual({ field: "link_in", op: "none" });
    expect(normCond({ field: "favorite", op: "not", value: "x", n: 3 })).toEqual({ field: "favorite", op: "not" });
  });

  it("범위 밖은 유효하지 않다 — 날짜 n 1..3650 · 단위 · 종류 값 · 빈 태그", () => {
    expect(condValid({ field: "edited", op: "before", n: 0, unit: "day" })).toBe(false);
    expect(condValid({ field: "edited", op: "before", n: 3651, unit: "day" })).toBe(false);
    expect(condValid({ field: "edited", op: "before", n: 5, unit: "year" })).toBe(false);
    expect(condValid({ field: "edited", op: "never", n: 5, unit: "day" })).toBe(false);
    expect(condValid({ field: "type", op: "is", value: "pdf" })).toBe(false);
    expect(condValid({ field: "tag", op: "has", value: "  " })).toBe(false);
    expect(condValid({ field: "length", op: "lt", n: 0 })).toBe(false);
    expect(condValid({ field: "future", op: "x" })).toBe(true); // 모르는 대상은 건드리지 않는다
  });
});

describe("condModel — 낱말 값(JSON) ↔ 조건 배열 ↔ scope", () => {
  const conds: Cond[] = [{ field: "edited", op: "before", n: 30, unit: "day", from: "today" }, { field: "tag", op: "not", value: "보관" }];
  it("왕복 · 빈 배열 = 조건 없음(빈 글) · 깨진 값은 빈 배열", () => {
    expect(condsOf(condsValue(conds))).toEqual(conds);
    expect(condsValue([])).toBe("");
    expect(condsOf("")).toEqual([]);
    expect(condsOf("{not json")).toEqual([]);
    expect(condsOf('{"a":1}')).toEqual([]);
  });
  it("withCond — conds 로 덮고(옛 cond 는 걷는다) 비우면 키가 사라진다 · 다른 칸은 그대로", () => {
    expect(withCond({ folders: ["a"], cond: { kind: "short" } }, condsValue(conds))).toEqual({ folders: ["a"], conds });
    expect(withCond({ folders: ["a"], conds }, "")).toEqual({ folders: ["a"] });
    expect(condOf(withCond({}, condsValue(conds)))).toBe(condsValue(conds));
  });
  it("칩 글 = 문장들을 ' · ' 로 잇는다", () => {
    expect(condLabel(condsValue(conds))).toBe("Edited over 30 days ago · not tagged “보관”");
    expect(condLabel("")).toBe("");
  });
  it("단수 단위(1일·1주)는 단수형", () => {
    expect(condSentence({ field: "created", op: "within", n: 1, unit: "day", from: "today" })).toBe("Created within 1 day");
  });
});
