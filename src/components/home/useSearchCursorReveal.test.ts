import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("../../lib/invoke", () => ({
  call: vi.fn(async () => ({})),
  callSilent: vi.fn(async () => ({})),
  registerFlush: () => () => {},
  flushAll: async () => {},
  emitNotice: () => {},
}));

import { useSearchCursorReveal } from "./useSearchCursorReveal";
import { useSearchStore } from "../../stores/search";
import { useUiStore } from "../../stores/ui";

beforeEach(() => {
  useUiStore.setState({ homeInnerTab: "calendar", dashboardReveal: null } as never);
  useSearchStore.setState({ matchIds: ["a", "b", "c"], matchRowIndices: [0, 1, 2], matchCursor: null } as never);
});

describe("useSearchCursorReveal (W12 D2)", () => {
  it("커서가 없으면 쏘지 않고, 커서가 노트로 옮겨 갈 때마다 search-cursor 출처로 쏜다", () => {
    renderHook(() => useSearchCursorReveal());
    expect(useUiStore.getState().dashboardReveal).toBeNull();
    act(() => useSearchStore.setState({ matchCursor: 1 } as never));
    expect(useUiStore.getState().dashboardReveal).toEqual({ noteId: "b", seq: 1, source: "search-cursor" });
    act(() => useSearchStore.setState({ matchCursor: 2 } as never));
    expect(useUiStore.getState().dashboardReveal).toMatchObject({ noteId: "c", seq: 2 });
  });

  it("같은 노트에 머무는 동안(목록 재동기화)에는 다시 쏘지 않는다 — 루프 없음", () => {
    renderHook(() => useSearchCursorReveal());
    act(() => useSearchStore.setState({ matchCursor: 0 } as never));
    act(() => useSearchStore.setState({ matchIds: ["a", "z"], matchRowIndices: [0, 1] } as never));
    expect(useUiStore.getState().dashboardReveal?.seq).toBe(1);
  });

  it("브리프 탭(소비처 없음)에서는 쏘지 않는다", () => {
    useUiStore.setState({ homeInnerTab: "brief" } as never);
    renderHook(() => useSearchCursorReveal());
    act(() => useSearchStore.setState({ matchCursor: 1 } as never));
    expect(useUiStore.getState().dashboardReveal).toBeNull();
  });

  it("출처 없는 옛 호출은 신호 모양이 그대로다({noteId, seq})", () => {
    useUiStore.getState().triggerDashboardReveal("n1");
    expect(useUiStore.getState().dashboardReveal).toEqual({ noteId: "n1", seq: 1 });
  });
});
