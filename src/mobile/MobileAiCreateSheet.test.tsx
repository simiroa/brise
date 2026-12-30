import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  generateFromPrompt: vi.fn(),
  generateDiagramWithRepair: vi.fn(),
  generateSheetWithRepair: vi.fn(),
  call: vi.fn(async (_cmd?: string, _args?: unknown) => ({})),
  callSilent: vi.fn(async () => ({})),
  emitNotice: vi.fn(),
  loadTree: vi.fn(async () => {}),
  aiEnabled: true,
  aiReachable: true as boolean | null,
}));

vi.mock("../stores/settings", () => {
  const state = {
    uiLang: "ko",
    activeWorkspaceId: "ws1",
    get aiEnabled() {
      return mocks.aiEnabled;
    },
  };
  const fn = (sel: (s: typeof state) => unknown) => sel(state);
  fn.getState = () => state;
  return { useSettingsStore: fn };
});

vi.mock("../stores/workspaces", () => {
  const state = { activeId: "ws1" };
  const fn = (sel: (s: typeof state) => unknown) => sel(state);
  fn.getState = () => state;
  return { useWorkspacesStore: fn };
});

vi.mock("../stores/notes", () => {
  const state = { loadTree: mocks.loadTree };
  const fn = (sel: (s: typeof state) => unknown) => sel(state);
  fn.getState = () => state;
  return { useNotesStore: fn };
});

vi.mock("../stores/ai", async (orig) => {
  const mod = await orig<typeof import("../stores/ai")>();
  const state = {
    get aiReachable() {
      return mocks.aiReachable;
    },
    ensureAiReachable: vi.fn(async () => {}),
    generateFromPrompt: mocks.generateFromPrompt,
  };
  const useAiStore = (sel: (s: typeof state) => unknown) => sel(state);
  useAiStore.getState = () => state;
  return { ...mod, useAiStore };
});

vi.mock("../stores/runAiAction", () => ({
  generateDiagramWithRepair: mocks.generateDiagramWithRepair,
  generateSheetWithRepair: mocks.generateSheetWithRepair,
}));

vi.mock("../lib/invoke", async (orig) => ({
  ...(await orig<typeof import("../lib/invoke")>()),
  call: mocks.call,
  callSilent: mocks.callSilent,
  emitNotice: mocks.emitNotice,
}));

vi.mock("../components/preview/SectionBody", () => ({
  SectionBody: ({ section }: { section: { kind: string; body_md: string } }) => (
    <div data-testid={`preview-body-${section.kind}`}>{section.body_md}</div>
  ),
}));

import { MobileAiCreateSheet } from "./MobileAiCreateSheet";

beforeEach(() => {
  mocks.generateFromPrompt.mockReset();
  mocks.generateDiagramWithRepair.mockReset();
  mocks.generateSheetWithRepair.mockReset();
  mocks.call.mockReset();
  mocks.callSilent.mockReset();
  mocks.emitNotice.mockReset();
  mocks.loadTree.mockReset();
  mocks.call.mockResolvedValue({});
  mocks.callSilent.mockResolvedValue({});
  mocks.loadTree.mockResolvedValue(undefined);
  mocks.aiEnabled = true;
  mocks.aiReachable = true;

  mocks.generateFromPrompt.mockResolvedValue("# 제주 여행\n\n- 1일차: 공항 → 성산");
  mocks.generateDiagramWithRepair.mockResolvedValue({ ok: true, json: '{"v":2,"nodes":[],"edges":[]}', attempts: 1 });
  mocks.generateSheetWithRepair.mockResolvedValue({ ok: true, json: '{"v":1,"cells":{"A1":{"raw":"일정"}}}', attempts: 1 });
});

describe("MobileAiCreateSheet", () => {
  it("한 생성 요청으로 글·관계도·시트 섹션을 미리 본 뒤 노트로 저장할 수 있다", async () => {
    const onClose = vi.fn();
    const onSaved = vi.fn();
    render(<MobileAiCreateSheet onClose={onClose} onSaved={onSaved} />);

    fireEvent.change(screen.getByTestId("ai-create-prompt"), {
      target: { value: "3박 4일 제주 여행 계획" },
    });
    fireEvent.click(screen.getByTestId("ai-create-submit"));

    await waitFor(() => expect(screen.getByTestId("ai-create-preview")).toBeTruthy());
    expect((screen.getByTestId("ai-create-title") as HTMLInputElement).value).toBe("제주 여행");

    // 3종 섹션 탭 미리보기 전환(글 · 관계도 · 시트)
    expect(screen.getByTestId("preview-body-text").textContent).toContain("성산");
    fireEvent.click(screen.getByTestId("ai-create-tab-diagram"));
    expect(screen.getByTestId("preview-body-diagram")).toBeTruthy();
    fireEvent.click(screen.getByTestId("ai-create-tab-sheet"));
    expect(screen.getByTestId("preview-body-sheet")).toBeTruthy();

    // 노트로 저장 → note_create_queued 호출(sections 3개 포함)
    fireEvent.click(screen.getByTestId("ai-create-save"));
    await waitFor(() =>
      expect(mocks.call).toHaveBeenCalledWith(
        "note_create_queued",
        expect.objectContaining({
          workspace_id: "ws1",
          title: "제주 여행",
          sections: expect.arrayContaining([
            expect.objectContaining({ kind: "text" }),
            expect.objectContaining({ kind: "diagram" }),
            expect.objectContaining({ kind: "sheet" }),
          ]),
        }),
      ),
    );
    expect(onSaved).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("생성 중 중단 버튼을 누르면 ai_cancel_call 을 호출하고 입력 단계로 돌아간다", async () => {
    let resolveText: (v: string | null) => void = () => {};
    mocks.generateFromPrompt.mockImplementation(
      () =>
        new Promise<string | null>((r) => {
          resolveText = r;
        }),
    );

    render(<MobileAiCreateSheet onClose={vi.fn()} />);
    fireEvent.change(screen.getByTestId("ai-create-prompt"), { target: { value: "테스트" } });
    fireEvent.click(screen.getByTestId("ai-create-submit"));

    await waitFor(() => expect(screen.getByTestId("ai-create-busy")).toBeTruthy());
    fireEvent.click(screen.getByTestId("ai-create-cancel"));

    expect(mocks.callSilent).toHaveBeenCalledWith("ai_cancel_call", expect.objectContaining({ request_id: expect.any(String) }));
    expect(screen.getByTestId("ai-create-prompt")).toBeTruthy();
    resolveText(null);
  });

  it("오프라인이거나 AI 비활성이면 입력 폼을 숨기고 이유 안내와 설정 바로가기를 띄운다", () => {
    const onOpenSettings = vi.fn();
    const { rerender } = render(<MobileAiCreateSheet offline onClose={vi.fn()} onOpenSettings={onOpenSettings} />);
    expect(screen.getByTestId("ai-create-offline")).toBeTruthy();
    expect(screen.queryByTestId("ai-create-prompt")).toBeNull();
    fireEvent.click(screen.getByTestId("ai-create-open-settings"));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    mocks.aiEnabled = false;
    rerender(<MobileAiCreateSheet offline={false} onClose={vi.fn()} onOpenSettings={onOpenSettings} />);
    expect(screen.getByTestId("ai-create-disabled")).toBeTruthy();
    expect(screen.queryByTestId("ai-create-prompt")).toBeNull();
  });

  it("저장 버튼을 빠르게 두 번 눌러도 한 번만 저장하고, 실패 후 재시도해도 같은 id 를 재사용한다(결함 7a)", async () => {
    let rejectFirst!: (err: Error) => void;
    mocks.call
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockResolvedValueOnce({});

    const onClose = vi.fn();
    render(<MobileAiCreateSheet onClose={onClose} />);

    fireEvent.change(screen.getByTestId("ai-create-prompt"), { target: { value: "이중 탭 테스트" } });
    fireEvent.click(screen.getByTestId("ai-create-submit"));
    await waitFor(() => expect(screen.getByTestId("ai-create-preview")).toBeTruthy());

    // 빠른 이중 탭 → ref 잠금으로 한 번만 호출되어야 함
    const saveBtn = screen.getByTestId("ai-create-save");
    fireEvent.click(saveBtn);
    fireEvent.click(saveBtn);
    expect(mocks.call).toHaveBeenCalledTimes(1);
    const firstId = (mocks.call.mock.calls[0]?.[1] as { id: string }).id;

    // 첫 저장 실패 → 재시도 시 동일한 id 재사용
    rejectFirst(new Error("network"));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());

    fireEvent.click(screen.getByTestId("ai-create-save"));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(2));
    const secondId = (mocks.call.mock.calls[1]?.[1] as { id: string }).id;
    expect(secondId).toBe(firstId);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("취소 후 즉시 다시 실행해도 이전 생성 응답이 새 결과를 덮어쓰지 않는다", async () => {
    let resolveRun1!: (v: string | null) => void;
    let resolveRun2!: (v: string | null) => void;
    mocks.generateFromPrompt
      .mockImplementationOnce(() => new Promise<string | null>((r) => { resolveRun1 = r; }))
      .mockImplementationOnce(() => new Promise<string | null>((r) => { resolveRun2 = r; }));

    render(<MobileAiCreateSheet onClose={vi.fn()} />);
    fireEvent.change(screen.getByTestId("ai-create-prompt"), { target: { value: "첫 요청" } });
    fireEvent.click(screen.getByTestId("ai-create-submit"));
    await waitFor(() => expect(screen.getByTestId("ai-create-busy")).toBeTruthy());

    fireEvent.click(screen.getByTestId("ai-create-cancel"));
    fireEvent.change(screen.getByTestId("ai-create-prompt"), { target: { value: "새 요청" } });
    fireEvent.click(screen.getByTestId("ai-create-submit"));
    await waitFor(() => expect(screen.getByTestId("ai-create-busy")).toBeTruthy());

    // 1번 요청이 뒤늦게 끝나도 2번 결과를 덮어쓰거나 preview 로 조기 전환하면 안 된다
    resolveRun1("오래된 결과");
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByTestId("ai-create-busy")).toBeTruthy();

    resolveRun2("최신 결과");
    await waitFor(() => expect(screen.getByTestId("ai-create-preview")).toBeTruthy());
    expect(screen.getByTestId("ai-create-preview").textContent).toContain("최신 결과");
  });
});
