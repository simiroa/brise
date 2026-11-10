import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

vi.mock("../../lib/invoke", () => ({ call: vi.fn(), callSilent: vi.fn() }));

import { callSilent } from "../../lib/invoke";
import { useSettingsStore } from "../../stores/settings";
import { useFeatureIntro } from "./FeatureIntro";

const callMock = vi.mocked(callSilent);

// 그릴 2026-10-30 F5·F9: 뜬 순간 본 것, 이미 쓰던 사용자에겐 띄우지 않는다.
describe("useFeatureIntro", () => {
  beforeEach(() => {
    callMock.mockReset();
    useSettingsStore.setState({
      loaded: true,
      seenFeatureBriefs: [],
      setSeenFeatureBriefs: async (v: string[]) => useSettingsStore.setState({ seenFeatureBriefs: v }),
    } as never);
  });

  it("처음이고 쓴 흔적이 없으면 열고, 그 순간 본 것으로 남긴다", async () => {
    callMock.mockResolvedValue({ messages: [] });
    const { result } = renderHook(() => useFeatureIntro("chat_intro"));
    await waitFor(() => expect(result.current.open).toBe(true));
    expect(useSettingsStore.getState().seenFeatureBriefs).toContain("chat_intro");
  });

  it("이미 쓰던 사용자는 열지 않고 본 것으로만 남긴다", async () => {
    callMock.mockResolvedValue({ messages: [{ role: "user", text: "하이" }] });
    const { result } = renderHook(() => useFeatureIntro("chat_intro"));
    await waitFor(() => expect(useSettingsStore.getState().seenFeatureBriefs).toContain("chat_intro"));
    expect(result.current.open).toBe(false);
  });

  it("이미 본 안내는 확인 호출조차 하지 않는다", () => {
    useSettingsStore.setState({ seenFeatureBriefs: ["collect_intro"] } as never);
    const { result } = renderHook(() => useFeatureIntro("collect_intro"));
    expect(result.current.open).toBe(false);
    expect(callMock).not.toHaveBeenCalled();
  });
});
