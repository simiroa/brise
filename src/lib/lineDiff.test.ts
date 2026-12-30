import { describe, expect, it } from "vitest";
import { DIFF_MAX_LINES, lineDiff } from "./lineDiff";

describe("lineDiff", () => {
  it("keeps common lines and shows a changed line as del then add", () => {
    expect(lineDiff("a\nb\nc", "a\nB\nc\nd").lines).toEqual([
      { op: "same", text: "a" },
      { op: "del", text: "b" },
      { op: "add", text: "B" },
      { op: "same", text: "c" },
      { op: "add", text: "d" },
    ]);
  });

  it("empty before = everything added; identical = no change", () => {
    expect(lineDiff("", "x").lines).toEqual([{ op: "del", text: "" }, { op: "add", text: "x" }]);
    expect(lineDiff("x\ny", "x\ny").lines.every((l) => l.op === "same")).toBe(true);
  });

  it("caps very long sections and says so", () => {
    const long = Array.from({ length: DIFF_MAX_LINES + 5 }, (_, i) => `l${i}`).join("\n");
    const r = lineDiff(long, long);
    expect(r.truncated).toBe(true);
    expect(r.lines).toHaveLength(DIFF_MAX_LINES);
  });
});
