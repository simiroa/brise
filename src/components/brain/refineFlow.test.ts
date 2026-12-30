import { describe, expect, it, vi } from "vitest";
import type { BrainRefineOption, BrainRefineQuestion } from "../../lib/commands.gen";

vi.mock("../../lib/diag", () => ({ reportFallback: vi.fn() }));
vi.mock("../../lib/invoke", () => ({ callSilent: vi.fn(), call: vi.fn() }));
vi.mock("../../lib/undo", () => ({ showUndoToast: vi.fn() }));

import { reportFallback } from "../../lib/diag";
import { applyOptionToLines, decisionOf, resolveRefineTargets, type CardLineSnapshot } from "./refineFlow";

const q = (line: string): BrainRefineQuestion => ({ kind: "Q", line, ask: "?", candidates: [], options: [] });
const opt = (text: string | null): BrainRefineOption => ({ label: "l", line: "", text });
const base: CardLineSnapshot = { when: "W", steps: ["s0", "s1"], notify: "N" };

describe("applyOptionToLines", () => {
  it("answer A then B on the same line, then back to Q1 rewrites the right line", () => {
    const qs = [q("s1"), q("s1")];
    const t = resolveRefineTargets(base, qs);
    const a = applyOptionToLines(base, t, 0, opt("A"))!;
    expect(a.steps).toEqual(["s0", "A"]);
    const b = applyOptionToLines(a, t, 1, opt("B"))!;
    expect(b.steps).toEqual(["s0", "B"]);
    const re = applyOptionToLines(b, t, 0, opt("A2"))!;
    expect(re.steps).toEqual(["s0", "A2"]);
  });

  it("그대로 restores the pre-question text", () => {
    const t = resolveRefineTargets(base, [q("s0")]);
    const a = applyOptionToLines(base, t, 0, opt("A"))!;
    expect(applyOptionToLines(a, t, 0, opt(null))!.steps).toEqual(["s0", "s1"]);
  });

  it("그대로 on first visit changes nothing", () => {
    const t = resolveRefineTargets(base, [q("s0")]);
    expect(applyOptionToLines(base, t, 0, opt(null))).toBeNull();
  });

  it("targets when / notify", () => {
    const t = resolveRefineTargets(base, [q("W"), q("N")]);
    expect(applyOptionToLines(base, t, 0, opt("W2"))!.when).toBe("W2");
    expect(applyOptionToLines(base, t, 1, opt("N2"))!.notify).toBe("N2");
  });

  it("unresolved target leaves lines untouched and reports", () => {
    const t = resolveRefineTargets(base, [q("nope")]);
    expect(applyOptionToLines(base, t, 0, opt("X"))).toBeNull();
    expect(reportFallback).toHaveBeenCalled();
  });
});

describe("decisionOf (§5.2b 해석 기록)", () => {
  const kq = (kind: string, line: string): BrainRefineQuestion => ({ kind, line, ask: "?", candidates: [], options: [] });
  it("단계 줄의 Q-verb·Q-folder 답만 전·후 줄로 넘긴다", () => {
    const qs = [kq("Q-verb", "s1")];
    const t = resolveRefineTargets(base, qs);
    const next = applyOptionToLines(base, t, 0, opt("A"))!;
    expect(decisionOf(qs[0], t, 0, base, next)).toEqual({ kind: "Q-verb", before: "s1", after: "A" });
  });
  it("둘 곳·언제 줄·그대로(같은 줄)는 기록하지 않는다", () => {
    const dest = [kq("Q-dest", "s0")];
    const td = resolveRefineTargets(base, dest);
    expect(decisionOf(dest[0], td, 0, base, applyOptionToLines(base, td, 0, opt("A"))!)).toBeNull();
    const when = [kq("Q-verb", "W")];
    const tw = resolveRefineTargets(base, when);
    expect(decisionOf(when[0], tw, 0, base, applyOptionToLines(base, tw, 0, opt("W2"))!)).toBeNull();
    const same = [kq("Q-folder", "s0")];
    const ts = resolveRefineTargets(base, same);
    expect(decisionOf(same[0], ts, 0, base, base)).toBeNull();
  });
});
