import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useSettingsStore } from "../../stores/settings";
import { StackCollectLane } from "./StackLane";

vi.mock("../../lib/invoke", () => ({
  call: vi.fn().mockResolvedValue(undefined),
  callSilent: vi.fn(async (cmd: string) => (cmd === "collect_source_list" ? { sources: [{ id: "a" }, { id: "b" }] } : cmd === "collect_get_stats" ? { total_today: 3 } : undefined)),
  emitNotice: vi.fn(),
}));

describe("StackCollectLane — 수집 스위치는 AI 와 무관하다(PLAN-2026-12-19 G2)", () => {
  const setPaused = vi.fn().mockResolvedValue(undefined);
  beforeEach(() => {
    setPaused.mockClear();
    act(() => useSettingsStore.setState({ aiEnabled: false, collectPausedUntil: "", setCollectPausedUntil: setPaused } as never));
  });

  it("AI 가 꺼져 있어도 스위치가 잠기지 않고 끌 수 있다 — 먼 미래까지 멈춤으로 저장", async () => {
    render(<StackCollectLane onNavigate={vi.fn()} />);
    const sw = await screen.findByTestId("stack-collect-toggle");
    expect(sw.getAttribute("aria-disabled")).not.toBe("true");
    expect(sw.getAttribute("aria-checked")).toBe("true");
    await userEvent.click(sw);
    expect(setPaused).toHaveBeenCalledWith("2099-12-31T23:59:59+00:00");
  });

  it("AI 가 꺼져 있고 멈춘 상태에서도 켤 수 있다 — 멈춤 해제(빈 값)", async () => {
    act(() => useSettingsStore.setState({ collectPausedUntil: "2099-12-31T23:59:59+00:00" } as never));
    render(<StackCollectLane onNavigate={vi.fn()} />);
    const sw = await screen.findByTestId("stack-collect-toggle");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    await userEvent.click(sw);
    expect(setPaused).toHaveBeenCalledWith("");
  });

  it("한마디는 모으는 곳 수와 오늘 들어온 수 · 켜져 있을 때만 [모으는 곳] 으로 들어간다", async () => {
    const go = vi.fn();
    render(<StackCollectLane onNavigate={go} />);
    expect((await screen.findByTestId("stack-collect-line")).textContent).toMatch(/2/);
    await userEvent.click(await screen.findByTestId("stack-nav-collect"));
    expect(go).toHaveBeenCalledWith("collect");
  });
});
