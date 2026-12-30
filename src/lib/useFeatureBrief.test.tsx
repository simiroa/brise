import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { useSettingsStore } from "../stores/settings";
import { useFeatureBriefStore } from "../stores/featureBrief";
import { markArrowSeen, useFeatureBriefTrigger, useSeedFeatureBriefsOnce } from "./useFeatureBrief";
import { FEATURE_BRIEF_SEED_SENTINEL_V2 } from "./featureBriefs";
import type { DataArrow } from "./dataMap";

const callMock = vi.fn();
vi.mock("./invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
}));

let notify: (a: DataArrow, was: boolean, now: boolean) => void = () => {};
function TriggerHarness() {
  notify = useFeatureBriefTrigger();
  return null;
}
function SeedHarness() {
  useSeedFeatureBriefsOnce();
  return null;
}

const seen = () => useSettingsStore.getState().seenFeatureBriefs;

// GRILL-2026-11-20 Q5 — 자동 표시는 "바깥 화살표가 새로 생길 때만", 본 것은 화살표 단위.
describe("useFeatureBriefTrigger", () => {
  beforeEach(() => {
    callMock.mockReset();
    useFeatureBriefStore.setState({ activeId: null });
    useSettingsStore.setState({
      loaded: true,
      seenFeatureBriefs: [],
      setSeenFeatureBriefs: async (v: string[]) => useSettingsStore.setState({ seenFeatureBriefs: v }),
    } as never);
    render(<TriggerHarness />);
  });

  it("없던 화살표가 생기면 그 안내를 열고 본 것으로 남긴다", () => {
    notify("ai", false, true);
    expect(useFeatureBriefStore.getState().activeId).toBe("ai");
    expect(seen()).toContain("arrow:ai");
  });

  it("이미 있던 화살표(was=true)나 사라지는 화살표는 무시한다", () => {
    notify("ai", true, true);
    notify("devices", true, false);
    expect(useFeatureBriefStore.getState().activeId).toBeNull();
  });

  it("한 번 본 화살표는 다시 안 뜬다", () => {
    useSettingsStore.setState({ seenFeatureBriefs: ["arrow:devices"] } as never);
    notify("devices", false, true);
    expect(useFeatureBriefStore.getState().activeId).toBeNull();
  });

  it("화살표마다 자기 안내를 연다", () => {
    notify("devices", false, true);
    expect(useFeatureBriefStore.getState().activeId).toBe("sync");
    notify("web", false, true);
    expect(useFeatureBriefStore.getState().activeId).toBe("web_search");
  });

  it("markArrowSeen 은 안내 없이 본 것만 남긴다(온보딩 인라인)", () => {
    markArrowSeen("ai");
    expect(seen()).toContain("arrow:ai");
    expect(useFeatureBriefStore.getState().activeId).toBeNull();
  });
});

describe("useSeedFeatureBriefsOnce", () => {
  beforeEach(() => {
    callMock.mockReset();
    useSettingsStore.setState({
      loaded: true,
      seenFeatureBriefs: [],
      setSeenFeatureBriefs: async (v: string[]) => useSettingsStore.setState({ seenFeatureBriefs: v }),
    } as never);
  });

  it("지금 있는 화살표를 본 것으로 채우고 sentinel 을 심는다", async () => {
    callMock.mockImplementation((cmd: string) =>
      Promise.resolve(
        cmd === "settings_get_all"
          ? { settings: { ai_enabled: true, ai_provider: "gemini", sync_enabled: true, region_enabled: "0" } }
          : { sources: [] },
      ),
    );
    render(<SeedHarness />);
    await waitFor(() => expect(seen()).toContain(FEATURE_BRIEF_SEED_SENTINEL_V2));
    expect(seen()).toEqual(expect.arrayContaining(["arrow:ai", "arrow:web", "arrow:devices"]));
    expect(seen()).not.toContain("arrow:location");
  });

  it("sentinel 이 있으면 IPC 를 부르지 않는다", () => {
    useSettingsStore.setState({ seenFeatureBriefs: [FEATURE_BRIEF_SEED_SENTINEL_V2] } as never);
    render(<SeedHarness />);
    expect(callMock).not.toHaveBeenCalled();
  });
});
