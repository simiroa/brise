import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useSettingsStore } from "../../stores/settings";
import { useFeatureBriefStore } from "../../stores/featureBrief";
import { FeatureBriefModal } from "./FeatureBriefModal";
import { FEATURE_BRIEFS, getFeatureBrief } from "../../lib/featureBriefs";
import { callSilent, call } from "../../lib/invoke";

vi.mock("../../lib/invoke", () => ({
  call: vi.fn(() => Promise.resolve()),
  callSilent: vi.fn(),
}));

const silent = vi.mocked(callSilent);

// DESIGN.md §안내 — 슬롯 고정(요약 · 도해 · 관련 개념 · [설정 열기][알겠습니다]).
describe("FeatureBriefModal (작동 안내)", () => {
  beforeEach(() => {
    silent.mockReset();
    silent.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "settings_get_all" ? { settings: { ai_enabled: true, ai_provider: "ollama", region_enabled: "0" } } : { sources: [] }),
    );
    useSettingsStore.setState({ seenFeatureBriefs: [], uiLang: "ko" } as never);
    useFeatureBriefStore.setState({ activeId: null });
  });

  it("activeId 가 없거나 모르는 id 면 아무 것도 그리지 않는다", () => {
    const { rerender } = render(<FeatureBriefModal />);
    expect(screen.queryByTestId("modal-shell")).toBeNull();
    useFeatureBriefStore.setState({ activeId: "nope" });
    rerender(<FeatureBriefModal />);
    expect(screen.queryByTestId("modal-shell")).toBeNull();
  });

  it("도해에 이 기능 칸을 강조하고, 살아있는 도해는 지금 설정을 읽는다", async () => {
    useFeatureBriefStore.setState({ activeId: "ai" });
    render(<FeatureBriefModal />);
    const fig = screen.getByTestId("concept-figure-data_map");
    expect(fig.getAttribute("data-highlight")).toBe("ai");
    // 로컬 Ollama → AI 화살표는 꺼진 경로, 상태 줄은 "밖으로 나가는 길: 웹" 만.
    await waitFor(() => expect(fig.querySelector('[data-arrow="ai"]')?.getAttribute("data-state")).toBe("off"));
    expect(fig.querySelector('[data-arrow="web"]')?.getAttribute("data-state")).toBe("on");
  });

  it("관련 개념 칩은 같은 모달을 그 개념으로 바꾼다", async () => {
    useFeatureBriefStore.setState({ activeId: "ai" });
    render(<FeatureBriefModal />);
    await userEvent.click(screen.getByRole("button", { name: "자동으로 바뀌는 것" }));
    expect(useFeatureBriefStore.getState().activeId).toBe("auto_change");
    expect(screen.getByTestId("concept-figure-auto_change")).toBeTruthy();
  });

  it("[설정 열기]는 그 설정 행으로 가고 모달을 닫는다", async () => {
    useFeatureBriefStore.setState({ activeId: "sync" });
    render(<FeatureBriefModal />);
    await userEvent.click(screen.getByTestId("feature-brief-settings"));
    expect(vi.mocked(call)).toHaveBeenCalledWith("settings_window_open", { page: "connect", anchor: "sync_enable" });
    expect(useFeatureBriefStore.getState().activeId).toBeNull();
  });

  it("등록된 안내는 모두 실재하는 관련 개념만 가리킨다", () => {
    for (const b of FEATURE_BRIEFS) for (const r of b.related ?? []) expect(getFeatureBrief(r), `${b.id} → ${r}`).toBeTruthy();
  });
});
