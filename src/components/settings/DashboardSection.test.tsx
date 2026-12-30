import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { useSettingsStore } from "../../stores/settings";
import { SettingsAnchorContext } from "./settingsAnchor";
import { DashboardSection } from "./DashboardSection";
import { SETTINGS_TARGETS } from "../../briefing/openSettings";
import { resolveSettingsTarget } from "../../lib/openSettings";
import * as phraseLib from "../../lib/phrasePacks";

const callMock = vi.fn();
vi.mock("../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
  registerFlush: vi.fn(),
  flushAll: vi.fn().mockResolvedValue(undefined),
}));
const envMock = vi.hoisted(() => ({ browser: false }));
vi.mock("../../lib/env", async (orig) => ({ ...(await orig<typeof import("../../lib/env")>()), isBrowser: () => envMock.browser }));

// 2026-11-09: 서브탭 없는 한 페이지 — 탭 구성 → 브리프 카드들 → 목표·습관. 옛 "briefing" 페이지 딥링크는 앵커 블록에 닿는다.
describe("DashboardSection — 한 페이지", () => {
  beforeEach(() => {
    envMock.browser = false;
    callMock.mockReset().mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "habit_list" ? { habits: [] } : { ok: true }),
    );
    vi.spyOn(phraseLib, "loadAllPhrasePacks").mockResolvedValue([]);
    useSettingsStore.setState({ briefingEnabled: true, briefingWhen: "launch", phrasePackId: "off" } as never);
  });

  it("서브탭 없이 탭 구성 → 블록 표(문구는 '오늘의 한 문장' 줄 안) → 자동으로 열기 → 목표·습관 순서, 문구는 브리핑이 꺼져도 잠기지 않는다", async () => {
    useSettingsStore.setState({ briefingEnabled: false } as never);
    render(<DashboardSection />);
    expect(screen.queryByRole("radiogroup")).toBeNull();
    fireEvent.click(screen.getByTestId("brief-block-hero_phrase-expand"));
    await waitFor(() => expect(phraseLib.loadAllPhrasePacks).toHaveBeenCalled());
    expect(screen.getByTestId("briefing-cards-card").contains(screen.getByTestId("settings-phrase-sources"))).toBe(true);
    const order = ["settings-dashboard-tabs", "briefing-cards-card", "briefing-schedule-card", "briefing-habits-section"].map((id) => screen.getByTestId(id));
    for (let i = 1; i < order.length; i += 1) {
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.queryByTestId("settings-dashboard-mini-preview")).toBeNull();
    expect(screen.getByTestId("settings-phrase-sources").getAttribute("aria-disabled")).toBeNull();
    // 마스터 스위치가 자동 열기 카드의 첫 행이고, 꺼지면 아래 행이 막힌다.
    const sched = screen.getByTestId("briefing-schedule-card");
    expect(sched.contains(screen.getByTestId("briefing-enabled-toggle"))).toBe(true);
    expect(sched.querySelector("[aria-disabled='true']")?.getAttribute("data-disabled-reason")).toBe("Turn on the brief to change this");
  });

  it("브라우저(태블릿) 모드는 탭 구성만", () => {
    envMock.browser = true;
    render(<DashboardSection />);
    expect(screen.getByTestId("settings-dashboard-tabs")).toBeTruthy();
    expect(screen.queryByTestId("briefing-cards-card")).toBeNull();
    expect(screen.queryByTestId("briefing-habits-section")).toBeNull();
  });

  // 딥링크: 브리프 창의 "설정 열기" 버튼(SETTINGS_TARGETS)이 앵커 블록에 닿는다.
  it.each([
    ["habits", "briefing-habits-section"],
    ["habits_list", "briefing-habits-section"],
    ["schedule", "briefing-schedule-card"],
  ] as const)("SETTINGS_TARGETS.%s → 대시보드 페이지, 앵커 블록이 그려진다", async (key, testId) => {
    const target = resolveSettingsTarget(SETTINGS_TARGETS[key]) as { page: string; anchor: string };
    expect(target.page).toBe("dashboard");
    render(
      <SettingsAnchorContext.Provider value={{ name: target.anchor }}>
        <DashboardSection />
      </SettingsAnchorContext.Provider>,
    );
    const block = await screen.findByTestId(testId);
    expect(block.closest(`#settings-anchor-${target.anchor}`) ?? document.getElementById(`settings-anchor-${target.anchor}`)).toBeTruthy();
  });
});
