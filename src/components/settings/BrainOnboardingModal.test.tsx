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
  it("답이 맥락 세 칸·폴더 제외로 가고, 끝 화면의 [최대 10개]가 정돈을 부른 뒤 접수되면 닫힌다", async () => {
    const runTen = vi.fn(async () => ({ ok: true as const }));
    const onClose = vi.fn();
    render(<BrainOnboardingModal folders={folders} pending={4} onRunTen={runTen} onClose={onClose} />);
    fireEvent.click(screen.getByTestId("onb-kind-design"));
    fireEvent.change(screen.getByTestId("onb-work-line"), { target: { value: "병원 홍보" } });
    fireEvent.click(screen.getByTestId("onb-length-short"));
    fireEvent.click(screen.getByTestId("onb-tone-plain"));
    fireEvent.change(screen.getByTestId("onb-ongoing"), { target: { value: "A병원 리뉴얼" } });
    expect(screen.queryByTestId("onb-period-weekly")).toBeNull(); // 주기는 카드의 "언제" 줄이 정한다(Z3)
    expect(screen.queryByTestId("onb-exclude-f2")).toBeNull(); // 역할 폴더는 제외 후보가 아니다
    fireEvent.click(screen.getByTestId("onb-exclude-f1"));
    fireEvent.click(screen.getByTestId("brain-onboarding-save"));
    await screen.findByTestId("brain-onboarding-done");
    expect(callMock).toHaveBeenCalledWith("notebook_context_append", { section: "me", text: "디자인 — 병원 홍보" });
    expect(callMock).toHaveBeenCalledWith("notebook_context_append", { section: "standards", text: "짧게, 담백하게" });
    expect(callMock).toHaveBeenCalledWith("notebook_context_append", { section: "ongoing", text: "A병원 리뉴얼" });
    expect(callMock).toHaveBeenCalledWith("folder_set_exclusions", { id: "f1", search_excluded: true, ai_excluded: true });
    // 누르기 전에 실제 실행(이동·태그 변경 가능)과 대상 수를 알린다(PLAN-2026-12-14 W0).
    expect(screen.getByTestId("brain-onboarding-run-explain").textContent).toContain("4");
    fireEvent.click(screen.getByTestId("brain-onboarding-run-ten"));
    await waitFor(() => expect(runTen).toHaveBeenCalled());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  const toDone = async (props: { pending: number | null; onRunTen?: () => Promise<{ ok: true } | { ok: false; error: string }>; onClose?: () => void }) => {
    render(<BrainOnboardingModal folders={folders} pending={props.pending} onRunTen={props.onRunTen ?? vi.fn()} onClose={props.onClose ?? (() => {})} />);
    fireEvent.click(screen.getByTestId("brain-onboarding-save"));
    await screen.findByTestId("brain-onboarding-done");
  };

  it("접수가 거절되면 이유를 보이고 창을 닫지 않는다 — 다시 누를 수 있다", async () => {
    const onClose = vi.fn();
    const runTen = vi.fn(async () => ({ ok: false as const, error: "검사가 필요해요" }));
    await toDone({ pending: 12, onRunTen: runTen, onClose });
    fireEvent.click(screen.getByTestId("brain-onboarding-run-ten"));
    expect((await screen.findByTestId("brain-onboarding-run-error")).textContent).toBe("검사가 필요해요");
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByTestId("brain-onboarding-run-ten") as HTMLButtonElement).disabled).toBe(false);
  });

  it("[변경 미리보기]는 실제 실행 버튼 옆에 따로 있고, 접수되면 닫힌다(W2 — W0 의 [최대 10개]는 그대로)", async () => {
    const onClose = vi.fn();
    const runTen = vi.fn(async () => ({ ok: true as const }));
    const onPreview = vi.fn(async () => ({ ok: true as const }));
    render(<BrainOnboardingModal folders={folders} pending={5} onRunTen={runTen} onPreview={onPreview} onClose={onClose} />);
    fireEvent.click(screen.getByTestId("brain-onboarding-save"));
    await screen.findByTestId("brain-onboarding-done");
    expect(screen.getByTestId("brain-onboarding-run-ten")).toBeTruthy();
    fireEvent.click(screen.getByTestId("brain-onboarding-preview"));
    await waitFor(() => expect(onPreview).toHaveBeenCalled());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(runTen).not.toHaveBeenCalled();
  });

  it("접수 중에는 버튼을 잠가 두 번 보내지 않는다", async () => {
    let resolve!: (v: { ok: true }) => void;
    const runTen = vi.fn(() => new Promise<{ ok: true }>((r) => (resolve = r)));
    await toDone({ pending: 3, onRunTen: runTen });
    fireEvent.click(screen.getByTestId("brain-onboarding-run-ten"));
    fireEvent.click(screen.getByTestId("brain-onboarding-run-ten"));
    expect(runTen).toHaveBeenCalledTimes(1);
    resolve({ ok: true });
  });

  it("정돈할 노트가 없으면 실행 버튼 대신 받은편지함으로 안내한다", async () => {
    await toDone({ pending: 0 });
    expect(screen.queryByTestId("brain-onboarding-run-ten")).toBeNull();
    expect(screen.getByTestId("brain-onboarding-run-explain").textContent).toContain("정리 전");
  });

  it("건너뛰기 — 아무것도 쓰지 않는다", () => {
    const onClose = vi.fn();
    render(<BrainOnboardingModal folders={folders} pending={null} onRunTen={vi.fn()} onClose={onClose} />);
    fireEvent.change(screen.getByTestId("onb-ongoing"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("brain-onboarding-skip"));
    expect(onClose).toHaveBeenCalled();
    expect(callMock).not.toHaveBeenCalled();
  });
});
