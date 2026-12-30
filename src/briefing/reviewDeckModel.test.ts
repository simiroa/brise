import { describe, it, expect, vi, beforeEach } from "vitest";

const reportFallback = vi.hoisted(() => vi.fn());
vi.mock("../lib/diag", () => ({ reportFallback }));

import { loadReviewDeckState, saveReviewDeckState } from "./reviewDeckModel";

beforeEach(() => {
  sessionStorage.clear();
  reportFallback.mockReset();
});

describe("reviewDeckModel", () => {
  it("노트북마다 따로 저장하고 다시 읽는다", () => {
    saveReviewDeckState("w1", { postponed: ["review:a"], gone: [], focusedKey: null });
    expect(loadReviewDeckState("w1").postponed).toEqual(["review:a"]);
    expect(loadReviewDeckState("w2").postponed).toEqual([]);
  });

  it("저장이 막히면 조용히 삼키지 않고 기록하되 메모리엔 남는다", () => {
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    saveReviewDeckState("w1", { postponed: ["review:a"], gone: [], focusedKey: null });
    spy.mockRestore();
    expect(reportFallback).toHaveBeenCalledWith("brief-review", "review_state_write_failed", "quota");
  });
});
