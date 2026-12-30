import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const callSilent = vi.fn().mockResolvedValue(undefined);
vi.mock("../../lib/invoke", () => ({ callSilent: (...a: unknown[]) => callSilent(...a) }));
import { MARK_OPENED_AFTER_MS, useMarkOpened } from "./useMarkOpened";

describe("useMarkOpened (E1)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    callSilent.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it("3초 열려 있으면 한 번만 부른다", () => {
    renderHook(() => useMarkOpened("n1"));
    vi.advanceTimersByTime(MARK_OPENED_AFTER_MS - 1);
    expect(callSilent).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(callSilent).toHaveBeenCalledTimes(1);
    expect(callSilent).toHaveBeenCalledWith("note_mark_opened", { id: "n1" });
    vi.advanceTimersByTime(10_000);
    expect(callSilent).toHaveBeenCalledTimes(1);
  });

  it("3초 전에 노트가 바뀌면 앞 노트는 기록하지 않는다", () => {
    const { rerender } = renderHook(({ id }) => useMarkOpened(id), { initialProps: { id: "n1" as string | undefined } });
    vi.advanceTimersByTime(2000);
    rerender({ id: "n2" });
    vi.advanceTimersByTime(3000);
    expect(callSilent).toHaveBeenCalledTimes(1);
    expect(callSilent).toHaveBeenCalledWith("note_mark_opened", { id: "n2" });
  });

  it("노트가 없으면 부르지 않는다", () => {
    renderHook(() => useMarkOpened(undefined));
    vi.advanceTimersByTime(5000);
    expect(callSilent).not.toHaveBeenCalled();
  });
});
