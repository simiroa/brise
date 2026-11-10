import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { Folder } from "../../lib/commands.gen";

// 장기 유지 L5 — 세컨드 브레인 온보딩: 답 → 노트북 맥락·주기·폴더 제외, 건너뛰기 = 아무것도 안 씀, 끝 화면 [지금 10개].
const callMock = vi.fn();
vi.mock("../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
  flushAll: vi.fn(async () => {}),
  registerFlush: () => () => {},
}));

import { BrainOnboardingModal } from "./BrainOnboardingModal";
import { useSettingsStore } from "../../stores/settings";

const folders = [
  { id: "f1", name: "일기", auto_role: null, ai_excluded: false, search_excluded: true },
  { id: "f2", name: "자료", auto_role: "material", ai_excluded: false, search_excluded: false },
] as unknown as Folder[];

beforeEach(() => {
  callMock.mockReset();
  callMock.mockResolvedValue({});
  useSettingsStore.setState({ uiLang: "ko" } as never);
});

describe("BrainOnboardingModal", () => {
  it("답이 맥락 세 칸·주기·폴더 제외로 가고, 끝 화면의 [지금 10개]가 정돈을 부른다", async () => {
    const savePeriod = vi.fn(async () => {});
    const runTen = vi.fn(async () => {});
    render(<BrainOnboardingModal folders={folders} period="daily" onSavePeriod={savePeriod} onRunTen={runTen} onClose={() => {}} />);
    fireEvent.click(screen.getByTestId("onb-kind-design"));
    fireEvent.change(screen.getByTestId("onb-work-line"), { target: { value: "병원 홍보" } });
    fireEvent.click(screen.getByTestId("onb-length-short"));
    fireEvent.click(screen.getByTestId("onb-tone-plain"));
    fireEvent.change(screen.getByTestId("onb-ongoing"), { target: { value: "A병원 리뉴얼" } });
    fireEvent.click(screen.getByTestId("onb-period-weekly"));
    expect(screen.queryByTestId("onb-exclude-f2")).toBeNull(); // 역할 폴더는 제외 후보가 아니다
    fireEvent.click(screen.getByTestId("onb-exclude-f1"));
    fireEvent.click(screen.getByTestId("brain-onboarding-save"));
    await screen.findByTestId("brain-onboarding-done");
    expect(callMock).toHaveBeenCalledWith("notebook_context_append", { section: "me", text: "디자인 — 병원 홍보" });
    expect(callMock).toHaveBeenCalledWith("notebook_context_append", { section: "standards", text: "짧게, 담백하게" });
    expect(callMock).toHaveBeenCalledWith("notebook_context_append", { section: "ongoing", text: "A병원 리뉴얼" });
    expect(savePeriod).toHaveBeenCalledWith("weekly");
    expect(callMock).toHaveBeenCalledWith("folder_set_exclusions", { id: "f1", search_excluded: true, ai_excluded: true });
    fireEvent.click(screen.getByTestId("brain-onboarding-run-ten"));
    await waitFor(() => expect(runTen).toHaveBeenCalled());
  });

  it("건너뛰기 — 아무것도 쓰지 않는다", () => {
    const onClose = vi.fn();
    render(<BrainOnboardingModal folders={folders} period="daily" onSavePeriod={vi.fn()} onRunTen={vi.fn()} onClose={onClose} />);
    fireEvent.change(screen.getByTestId("onb-ongoing"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("brain-onboarding-skip"));
    expect(onClose).toHaveBeenCalled();
    expect(callMock).not.toHaveBeenCalled();
  });
});
