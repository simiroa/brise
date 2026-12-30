import { describe, it, expect } from "vitest";
import { buildStartConds, columnFor, sampleMatchesKind, SAMPLES, startColumns } from "./brainStartModel";
import { cycleWhen } from "../../lib/brainStartPlan";

describe("startColumns — 방식의 실제 폴더 이름", () => {
  it("기본은 자료·기록·위키, PARA 는 보관을 뺀 세 칸, 제텔카스텐은 '임시'가 맨 앞", () => {
    expect(startColumns("basic").map((c) => c.name)).toEqual(["자료", "기록", "위키"]);
    expect(startColumns("para").map((c) => c.name)).toEqual(["1 프로젝트", "2 영역", "3 자료"]);
    expect(startColumns("zettel")[0]).toEqual({ name: "임시", kind: "keep" });
  });
  it("모든 방식에서 모든 예시가 어느 칸에든 간다", () => {
    for (const m of ["basic", "para", "zettel", "llm", "gtd", "jd", "lyt", "daily"]) {
      const cols = startColumns(m);
      expect(cols.length).toBeGreaterThan(0);
      for (const s of SAMPLES) expect(columnFor(cols, s.origin)).toBeLessThan(cols.length);
    }
  });
  it("웹에서 모은 글은 자료 칸으로, 출처 없는 메모는 제텔카스텐에서 '임시'로", () => {
    expect(startColumns("basic")[columnFor(startColumns("basic"), "web")].name).toBe("자료");
    expect(startColumns("zettel")[columnFor(startColumns("zettel"), "memo")].name).toBe("임시");
  });
});

describe("cycleWhen — 고른 주기 → 저장 모양", () => {
  it("들어올 때마다 = arrive, 매일·매주 = repeat + 시각", () => {
    expect(cycleWhen("arrive", "07:00")).toMatchObject({ trigger_kind: "arrive", trigger: { event: "new" } });
    expect(cycleWhen("daily", "09:00")).toMatchObject({ trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", time: "09:00" } });
    expect(cycleWhen("weekly", "21:00").trigger).toMatchObject({ rrule: "FREQ=WEEKLY;BYDAY=SU", time: "21:00" });
  });
});

describe("buildStartConds & sampleMatchesKind", () => {
  it("builds empty conds for default selections", () => {
    expect(buildStartConds("all", "all", { op: "none", value: "" })).toEqual([]);
    expect(buildStartConds("all", "all", { op: "has", value: "   " })).toEqual([]);
    expect(buildStartConds("all", "all", { op: "not", value: "###" })).toEqual([]);
  });

  it("maps kind, age, and tag filters into scope.conds", () => {
    expect(buildStartConds("clip", "7d", { op: "has", value: "#업무" })).toEqual([
      { field: "type", op: "is", value: "clip" },
      { field: "created", op: "within", n: 7, unit: "day", from: "today" },
      { field: "tag", op: "has", value: "업무" },
    ]);
    expect(buildStartConds("voice", "30d", { op: "not", value: "  초안 " })).toEqual([
      { field: "type", op: "is", value: "voice" },
      { field: "created", op: "within", n: 30, unit: "day", from: "today" },
      { field: "tag", op: "not", value: "초안" },
    ]);
    expect(buildStartConds("memo", "all", { op: "none", value: "#무시" })).toEqual([
      { field: "type", op: "not", value: "clip" },
      { field: "type", op: "not", value: "voice" },
    ]);
  });

  it("filters preview samples by kind", () => {
    expect(sampleMatchesKind("all", "memo")).toBe(true);
    expect(sampleMatchesKind("clip", "web")).toBe(true);
    expect(sampleMatchesKind("clip", "memo")).toBe(false);
    expect(sampleMatchesKind("voice", "voice")).toBe(true);
    expect(sampleMatchesKind("memo", "memo")).toBe(true);
    expect(sampleMatchesKind("memo", "voice")).toBe(false);
  });
});
