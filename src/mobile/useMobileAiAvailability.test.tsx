import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  aiEnabled: true,
  aiReachable: true as boolean | null,
  ensureAiReachable: vi.fn(async () => {}),
}));

vi.mock("../stores/settings", () => {
  const getState = () => ({ uiLang: "ko", aiEnabled: mocks.aiEnabled });
  const fn = (sel: (s: { uiLang: string; aiEnabled: boolean }) => unknown) => sel(getState());
  fn.getState = getState;
  return { useSettingsStore: fn };
});

vi.mock("../stores/ai", async (orig) => {
  const mod = await orig<typeof import("../stores/ai")>();
  const state = {
    get aiReachable() {
      return mocks.aiReachable;
    },
    ensureAiReachable: mocks.ensureAiReachable,
  };
  const fn = (sel: (s: typeof state) => unknown) => sel(state);
  fn.getState = () => state;
  return { ...mod, useAiStore: fn };
});

import { resetMobileAiProbeCooldown, useMobileAiAvailability } from "./useMobileAiAvailability";

describe("useMobileAiAvailability", () => {
  beforeEach(() => {
    resetMobileAiProbeCooldown();
    mocks.aiEnabled = true;
    mocks.aiReachable = true;
    mocks.ensureAiReachable.mockReset().mockResolvedValue(undefined);
  });

  it("reports ready=false when disabled or unreachable and probes with cooldown reset on reconnect", async () => {
    mocks.aiReachable = false;
    mocks.ensureAiReachable.mockImplementation(async () => {
      mocks.aiReachable = false;
    });

    const { result, unmount } = renderHook(() => useMobileAiAvailability({ probe: true, offline: false }));
    expect(result.current.ready).toBe(false);
    expect(result.current.hint.length).toBeGreaterThan(0);
    await act(async () => { await Promise.resolve(); });
    expect(mocks.ensureAiReachable).toHaveBeenCalledTimes(1);
    unmount();

    // Within 3-minute cooldown, second mount skips redundant failed probe
    const r2 = renderHook(() => useMobileAiAvailability({ probe: true, offline: false }));
    await act(async () => { await Promise.resolve(); });
    expect(mocks.ensureAiReachable).toHaveBeenCalledTimes(1);
    r2.unmount();

    // Offline -> online reconnect clears cooldown and re-probes
    const r3 = renderHook(
      ({ offline }: { offline: boolean }) => useMobileAiAvailability({ probe: true, offline }),
      { initialProps: { offline: true } },
    );
    r3.rerender({ offline: false });
    await act(async () => { await Promise.resolve(); });
    expect(mocks.ensureAiReachable).toHaveBeenCalledTimes(2);
    r3.unmount();
  });
});
