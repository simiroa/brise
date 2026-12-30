import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";

const callMock = vi.fn();
vi.mock("../../lib/invoke", () => ({ callSilent: (...a: unknown[]) => callMock(...a), call: vi.fn() }));
import { useNoteContext } from "./useNoteContext";

beforeEach(() => {
  callMock.mockReset();
});

describe("useNoteContext", () => {
  it("노트가 바뀌면 다시 읽고, reload 도 다시 읽는다. id 없으면 부르지 않는다", async () => {
    callMock.mockImplementation(async (_c: string, a: { note_id: string }) => ({ id: a.note_id }));
    const { result, rerender } = renderHook(({ id }: { id: string | null }) => useNoteContext(id), { initialProps: { id: null as string | null } });
    expect(callMock).not.toHaveBeenCalled();
    rerender({ id: "n1" });
    await waitFor(() => expect(result.current.ctx).toEqual({ id: "n1" }));
    act(() => result.current.reload());
    await waitFor(() => expect(callMock).toHaveBeenCalledTimes(2));
    expect(callMock).toHaveBeenCalledWith("note_context_get", { note_id: "n1" });
  });

  it("실패는 삼키고 ctx 는 null 로 남는다", async () => {
    callMock.mockRejectedValue(new Error("x"));
    const { result } = renderHook(() => useNoteContext("n1"));
    await waitFor(() => expect(callMock).toHaveBeenCalled());
    expect(result.current.ctx).toBeNull();
  });
});
