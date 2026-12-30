import { describe, it, expect } from "vitest";
import { normalizeFilterPresets } from "./filterPresets";

describe("normalizeFilterPresets", () => {
  it("모양이 틀린 항목만 버리고 나머지는 살린다", () => {
    const ok = { id: "p1", name: "진행 중", axes: { statusFilter: ["in_progress"] } };
    expect(normalizeFilterPresets([ok, null, { id: "", name: "x", axes: {} }, { id: "p2", name: " ", axes: {} }, { id: "p3", name: "n", axes: [] }])).toEqual([ok]);
    expect(normalizeFilterPresets("nope")).toEqual([]);
  });
});
