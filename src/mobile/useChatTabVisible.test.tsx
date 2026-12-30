import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, renderHook, screen } from "@testing-library/react";
import { useSettingsStore } from "../stores/settings";
import { CHAT_TAB_HIDE_AFTER_MS, useChatTabVisible } from "./useChatTabVisible";
import { MobileTabBar } from "./MobileTabBar";
import type { QueueStatus } from "./syncQueue";

const ST = (reachable: boolean | null): QueueStatus => ({ pending: 0, stuck: 0, hasConn: true, reachable, running: false, lastOkAt: 0, lastTryAt: 0, lastError: null });

beforeEach(() => {
  vi.useFakeTimers();
  useSettingsStore.setState({ loaded: true, aiEnabled: true });
});
afterEach(() => vi.useRealTimers());

describe("useChatTabVisible (M1-3)", () => {
  it("AI 켜짐 + 닿음 → 보인다. 셸 없음(status null)도 보인다", () => {
    expect(renderHook(() => useChatTabVisible(ST(true))).result.current).toBe(true);
    expect(renderHook(() => useChatTabVisible(null)).result.current).toBe(true);
  });

  it("AI 꺼짐이거나 설정이 아직 안 왔으면 숨긴다 — 보였다 사라지지 않게", () => {
    useSettingsStore.setState({ aiEnabled: false });
    expect(renderHook(() => useChatTabVisible(ST(true))).result.current).toBe(false);
    useSettingsStore.setState({ aiEnabled: true, loaded: false });
    expect(renderHook(() => useChatTabVisible(ST(true))).result.current).toBe(false);
  });

  it("PC 가 끊겨도 유예 시간 안엔 유지, 계속되면 숨기고, 닿자마자 다시 보인다", () => {
    const { result, rerender } = renderHook(({ s }) => useChatTabVisible(s), { initialProps: { s: ST(true) } });
    rerender({ s: ST(false) });
    act(() => { vi.advanceTimersByTime(CHAT_TAB_HIDE_AFTER_MS - 1); });
    expect(result.current).toBe(true);
    act(() => { vi.advanceTimersByTime(2); });
    expect(result.current).toBe(false);
    rerender({ s: ST(true) });
    expect(result.current).toBe(true);
  });

  it("짧은 끊김이 반복돼도 매번 유예가 처음부터 — 누적되어 숨겨지지 않는다", () => {
    const { result, rerender } = renderHook(({ s }) => useChatTabVisible(s), { initialProps: { s: ST(true) } });
    for (let i = 0; i < 3; i++) {
      rerender({ s: ST(false) });
      act(() => { vi.advanceTimersByTime(CHAT_TAB_HIDE_AFTER_MS - 5_000); });
      rerender({ s: ST(true) });
    }
    expect(result.current).toBe(true);
  });
});

describe("MobileTabBar 탭 수", () => {
  it("chat=false 면 탭은 넷이고 챗 버튼이 없다", () => {
    const { rerender } = render(<MobileTabBar tab="brief" onTab={() => {}} chat />);
    expect(screen.getAllByRole("button")).toHaveLength(5);
    rerender(<MobileTabBar tab="brief" onTab={() => {}} chat={false} />);
    expect(screen.getAllByRole("button")).toHaveLength(4);
  });
});
