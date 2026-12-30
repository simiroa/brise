import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useDashboardReveal } from "./useDashboardReveal";
import { useUiStore } from "../../stores/ui";

describe("useDashboardReveal", () => {
  beforeEach(() => {
    useUiStore.setState({ homeInnerTab: "board", dashboardReveal: null });
  });

  it("fires onReveal when a fresh reveal arrives while this pane's tab is active", () => {
    useUiStore.setState({ homeInnerTab: "board" });
    const onReveal = vi.fn();
    renderHook(() => useDashboardReveal("board", onReveal));

    act(() => useUiStore.getState().triggerDashboardReveal("note-1"));

    expect(onReveal).toHaveBeenCalledWith("note-1");
    expect(onReveal).toHaveBeenCalledTimes(1);
  });

  it("does not replay a reveal that arrived while this pane's tab was inactive, even after switching to it", () => {
    // Board is active, not graph — graph's hook still sees the reveal signal (every pane does)
    // and must record it as consumed without invoking onReveal.
    useUiStore.setState({ homeInnerTab: "board" });
    const onReveal = vi.fn();
    renderHook(() => useDashboardReveal("graph", onReveal));

    act(() => useUiStore.getState().triggerDashboardReveal("note-1"));
    expect(onReveal).not.toHaveBeenCalled();

    // Switching to the graph tab afterward must not replay the stale signal — this is the bug:
    // the old per-pane guard only recorded consumption once the tab guard had already passed, so
    // an inactive pane never marked the seq seen and replayed it the moment it became active.
    act(() => useUiStore.setState({ homeInnerTab: "graph" }));
    expect(onReveal).not.toHaveBeenCalled();
  });

  it("does not replay a reveal that happened before this pane mounted", () => {
    // Graph is not kept alive — every tab entry is a fresh mount (docs: see useDashboardReveal.ts
    // doc comment). A reveal fired earlier in the session, while some OTHER tab was active, must
    // not select a node the moment the user later opens the graph tab fresh.
    useUiStore.setState({ homeInnerTab: "board" });
    act(() => useUiStore.getState().triggerDashboardReveal("note-1"));

    useUiStore.setState({ homeInnerTab: "graph" });
    const onReveal = vi.fn();
    renderHook(() => useDashboardReveal("graph", onReveal));

    expect(onReveal).not.toHaveBeenCalled();
  });

  it("still fires for a genuinely new reveal after a pre-mount one was correctly ignored", () => {
    useUiStore.setState({ homeInnerTab: "board" });
    act(() => useUiStore.getState().triggerDashboardReveal("note-1"));

    useUiStore.setState({ homeInnerTab: "graph" });
    const onReveal = vi.fn();
    renderHook(() => useDashboardReveal("graph", onReveal));
    expect(onReveal).not.toHaveBeenCalled();

    act(() => useUiStore.getState().triggerDashboardReveal("note-2"));
    expect(onReveal).toHaveBeenCalledWith("note-2");
    expect(onReveal).toHaveBeenCalledTimes(1);
  });

  // 챗 [대시보드에서 보기](chat-answer-ui W7) — 지목한 탭은 아직 떠 있지 않아도 받는다. 한 번만, 데이터가 온 뒤에.
  it("a reveal aimed at this tab is received by a pane that mounts after it, once, when ready", () => {
    useUiStore.setState({ homeInnerTab: "board" });
    act(() => useUiStore.getState().triggerDashboardReveal("note-1", undefined, "board"));
    const onReveal = vi.fn();
    const { rerender, unmount } = renderHook(({ ready }) => useDashboardReveal("board", onReveal, ready), { initialProps: { ready: false } });
    expect(onReveal).not.toHaveBeenCalled();
    rerender({ ready: true });
    expect(onReveal.mock.calls).toEqual([["note-1"]]);
    unmount();
    renderHook(() => useDashboardReveal("board", onReveal)); // 노트 탭에 갔다 오면 페인이 다시 뜬다 — 재생되지 않는다
    expect(onReveal).toHaveBeenCalledTimes(1);
  });

  it("a pane that is not the aimed tab ignores it, and leaving before ready drops it", () => {
    useUiStore.setState({ homeInnerTab: "board" });
    act(() => useUiStore.getState().triggerDashboardReveal("note-1", undefined, "board"));
    const other = vi.fn();
    renderHook(() => useDashboardReveal("calendar", other));
    const board = vi.fn();
    const { rerender } = renderHook(({ ready }) => useDashboardReveal("board", board, ready), { initialProps: { ready: false } });
    act(() => useUiStore.setState({ homeInnerTab: "map" }));
    rerender({ ready: true });
    act(() => useUiStore.setState({ homeInnerTab: "board" }));
    expect(other).not.toHaveBeenCalled();
    expect(board).not.toHaveBeenCalled();
  });
});
