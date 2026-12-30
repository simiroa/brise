import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PetMessage, PetSessionSummary } from "../lib/commands.gen";
import type { QueueStatus } from "./syncQueue";

const mocks = vi.hoisted(() => ({
  send: vi.fn(async () => {}),
  stopWait: vi.fn(),
  detach: vi.fn(),
  clearTurnUi: vi.fn(),
  regenAt: vi.fn(async () => {}),
  retryFailed: vi.fn(),
  call: vi.fn(async (_cmd: string, _args?: unknown) => ({}) as unknown),
  callSilent: vi.fn(async (_cmd: string, _args?: unknown) => ({ messages: [] as PetMessage[] }) as unknown),
  emitNotice: vi.fn(),
  aiEnabled: true,
  aiReachable: true as boolean | null,
  sessions: [] as PetSessionSummary[],
  messages: [] as PetMessage[],
  applyWrites: vi.fn(async () => ({ applied: 1, undoToken: "undo-1" })),
  undoWrites: vi.fn(async () => true),
  applyChatSectionDetailed: vi.fn(async () => ({ noteId: "new-note-1", sectionId: "", newNote: true })),
  recordChatSectionDone: vi.fn(async () => {}),
  activeNote: null as { note: { id: string; title: string } } | null,
}));

vi.mock("../stores/settings", () => {
  const state = {
    uiLang: "ko",
    activeWorkspaceId: "ws1",
    get aiEnabled() {
      return mocks.aiEnabled;
    },
    chatGhostSuggest: true,
    customStatuses: [],
  };
  const fn = (sel: (s: typeof state) => unknown) => sel(state);
  fn.getState = () => state;
  return { useSettingsStore: fn };
});

vi.mock("../stores/ai", async (orig) => {
  const mod = await orig<typeof import("../stores/ai")>();
  const state = {
    get aiReachable() {
      return mocks.aiReachable;
    },
    ensureAiReachable: vi.fn(async () => {}),
  };
  const useAiStore = (sel: (s: typeof state) => unknown) => sel(state);
  useAiStore.getState = () => state;
  return { ...mod, useAiStore };
});

vi.mock("../stores/aiPresets", async (orig) => {
  const mod = await orig<typeof import("../stores/aiPresets")>();
  const state = {
    list: [
      { id: "summarize", name: "요약", prompt: "요약해 주세요.", kind: "text" as const, isBuiltin: true, hidden: false },
    ],
    loaded: true,
    load: vi.fn(async () => {}),
  };
  const useAiPresetsStore = (sel: (s: typeof state) => unknown) => sel(state);
  useAiPresetsStore.getState = () => state;
  return { ...mod, useAiPresetsStore };
});

vi.mock("../stores/taxonomy", () => {
  const state = { statuses: [] };
  const fn = (sel: (s: typeof state) => unknown) => sel(state);
  fn.getState = () => state;
  return { useTaxonomyStore: fn };
});

vi.mock("../stores/notes", () => {
  const state = {
    folders: [{ id: "f1", name: "기록" }],
    get activeNote() {
      return mocks.activeNote;
    },
  };
  const fn = (sel: (s: typeof state) => unknown) => sel(state);
  fn.getState = () => state;
  return { useNotesStore: fn };
});

vi.mock("../plugins/pet/bridge/petChatSection", () => ({
  applyChatSectionDetailed: mocks.applyChatSectionDetailed,
  recordChatSectionDone: mocks.recordChatSectionDone,
}));

vi.mock("../lib/invoke", async (orig) => ({
  ...(await orig<typeof import("../lib/invoke")>()),
  call: mocks.call,
  callSilent: mocks.callSilent,
  emitNotice: mocks.emitNotice,
  flushAll: vi.fn(async () => {}),
}));

vi.mock("../lib/env", () => ({
  isBrowser: () => true,
  isMobileViewport: () => true,
  isPhoneApp: () => true,
  isTauri: () => false,
}));

vi.mock("../lib/chatWritesApply", () => ({
  applyChatWrites: mocks.applyWrites,
  undoChatWrites: mocks.undoWrites,
  writeBundlePlan: vi.fn(),
}));

vi.mock("../components/leftpanel/chat/useChatTurn", async (orig) => {
  const mod = await orig<typeof import("../components/leftpanel/chat/useChatTurn")>();
  return {
    ...mod,
    listenEvent: vi.fn(async () => () => {}),
    useChatTurn: () => ({
      pending: false,
      pendingRef: { current: false },
      steps: [],
      failure: null,
      setFailure: vi.fn(),
      stopped: false,
      stopWait: mocks.stopWait,
      detach: mocks.detach,
      clearTurnUi: mocks.clearTurnUi,
      send: mocks.send,
      truncateFrom: vi.fn(async () => true),
      regenAt: mocks.regenAt,
      regenLast: vi.fn(),
      retryFailed: mocks.retryFailed,
    }),
  };
});

import { MobileChatTab } from "./MobileChatTab";

const ST = (over: Partial<QueueStatus> = {}): QueueStatus => ({
  pending: 0,
  stuck: 0,
  hasConn: true,
  reachable: true,
  running: false,
  lastOkAt: Date.now(),
  lastTryAt: 0,
  lastError: null,
  ...over,
});

beforeEach(() => {
  mocks.send.mockClear();
  mocks.call.mockReset();
  mocks.callSilent.mockReset();
  mocks.applyWrites.mockClear();
  mocks.undoWrites.mockClear();
  mocks.applyChatSectionDetailed.mockClear();
  mocks.recordChatSectionDone.mockClear();
  mocks.activeNote = null;
  mocks.aiEnabled = true;
  mocks.aiReachable = true;
  mocks.messages = [];
  mocks.sessions = [
    { id: "s1", title: "주간 정리 대화", live: true, created_at: "2026-12-03T01:00:00Z", message_count: 2, preview: "주간 정리" },
    { id: "s2", title: "이전 대화", live: false, created_at: "2026-12-01T01:00:00Z", message_count: 4, preview: "예전 질문" },
  ];
  mocks.callSilent.mockImplementation(async (cmd: string) => {
    if (cmd === "pet_chat_history") return { messages: mocks.messages };
    return {};
  });
  mocks.call.mockImplementation(async (cmd: string) => {
    if (cmd === "pet_session_list") return { sessions: mocks.sessions };
    if (cmd === "pet_session_open") return { session_id: "s2", messages: [{ role: "user", text: "예전 질문", created_at: "2026-12-01T01:00:00Z" }] };
    if (cmd === "pet_session_new") return { session_id: "s3", messages: [] };
    if (cmd === "pet_session_delete") return { was_live: false };
    return {};
  });
});

describe("MobileChatTab", () => {
  it("빈 챗 화면 예상 질문 알약을 누르면 바로 전송한다", async () => {
    render(<MobileChatTab status={ST()} onOpenNote={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("chat-empty")).toBeTruthy());
    const suggs = screen.getAllByTestId("chat-suggestion");
    expect(suggs.length).toBeGreaterThan(0);
    fireEvent.click(suggs[0]);
    expect(mocks.send).toHaveBeenCalledWith(suggs[0].textContent);
  });

  it("A1 프리셋 칩을 고르고 내용을 쳐서 보내면 composeChatPreset 결과로 전송한다", async () => {
    render(<MobileChatTab status={ST()} onOpenNote={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("chat-preset-summarize")).toBeTruthy());

    fireEvent.click(screen.getByTestId("chat-preset-summarize"));
    expect(screen.getByTestId("chat-active-preset")).toBeTruthy();

    fireEvent.change(screen.getByTestId("chat-input"), { target: { value: "회의 핵심" } });
    fireEvent.click(screen.getByTestId("chat-send"));

    expect(mocks.send).toHaveBeenCalledWith(
      expect.stringContaining("회의 핵심"),
      expect.objectContaining({ presetLabel: "요약하기", displayText: "요약하기: 회의 핵심" }),
    );
  });

  it("A2 고스트 문장 받기·다음 후보 전환이 동작한다", async () => {
    render(<MobileChatTab status={ST()} onOpenNote={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("chat-ghost-overlay")).toBeTruthy());

    const firstText = screen.getByTestId("chat-ghost-overlay").textContent ?? "";
    fireEvent.click(screen.getByTestId("chat-ghost-next"));
    const secondText = screen.getByTestId("chat-ghost-overlay").textContent ?? "";
    expect(secondText).not.toBe(firstText);

    fireEvent.click(screen.getByTestId("chat-ghost-accept"));
    expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).value).toBe(secondText);
  });

  it("세션 시트에서 세션 전환·삭제가 동작한다", async () => {
    render(<MobileChatTab status={ST()} onOpenNote={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("chat-session-trigger").textContent).toContain("주간 정리 대화"));

    fireEvent.click(screen.getByTestId("chat-session-trigger"));
    await waitFor(() => expect(screen.getByTestId("chat-session-s2")).toBeTruthy());

    // 삭제 무장 → 재탭 삭제
    fireEvent.click(screen.getByTestId("chat-session-del-s2"));
    fireEvent.click(screen.getByTestId("chat-session-del-s2"));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("pet_session_delete", { session_id: "s2" }));
  });

  it("A3 도구·근거 시트 + A4 단건 쓰기 적용/되돌리기 + A5 다건 쓰기 PC 안내가 동작한다", async () => {
    mocks.messages = [
      {
        role: "assistant",
        text: "결과를 정리했어요.",
        created_at: "2026-12-03T01:00:01Z",
        meta: JSON.stringify({
          hits: [{ note_id: "n9", title: "근거 노트", snippet: "발췌" }],
          planned_writes: [{ id: "w1", tool: "section_create", summary: "새 섹션 추가", args: {} }],
        }),
      },
      {
        role: "assistant",
        text: "여러 건 변경 제안이에요.",
        created_at: "2026-12-03T01:00:05Z",
        meta: JSON.stringify({
          planned_writes: [
            { id: "w2", tool: "section_create", summary: "A", args: {} },
            { id: "w3", tool: "section_create", summary: "B", args: {} },
          ],
        }),
      },
    ];
    const onOpenNote = vi.fn();
    render(<MobileChatTab status={ST()} onOpenNote={onOpenNote} />);

    // A4 단건 쓰기 적용 → 되돌리기
    await waitFor(() => expect(screen.getByTestId("chat-writes-apply")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-writes-apply"));
    await waitFor(() => expect(mocks.applyWrites).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("chat-writes-undo")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-writes-undo"));
    await waitFor(() => expect(mocks.undoWrites).toHaveBeenCalled());

    // A5 2건 이상 쓰기 → PC에서 이어서 안내
    expect(screen.getByTestId("chat-pc-only-1")).toBeTruthy();

    // A3 도구·근거 시트 → 근거 노트 탭 시 onOpenNote 호출
    fireEvent.click(screen.getByTestId("chat-inspect-0"));
    await waitFor(() => expect(screen.getByTestId("chat-inspect-note-n9")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-inspect-note-n9"));
    expect(onOpenNote).toHaveBeenCalledWith("n9");
  });

  it("오프라인 또는 AI 비활성 시 이유 안내 문구를 표시한다", () => {
    const { rerender } = render(<MobileChatTab status={ST({ reachable: false })} onOpenNote={vi.fn()} />);
    expect(screen.getByTestId("chat-offline")).toBeTruthy();

    mocks.aiEnabled = false;
    rerender(<MobileChatTab status={ST({ reachable: true })} onOpenNote={vi.fn()} />);
    expect(screen.getByTestId("chat-ai-disabled")).toBeTruthy();
  });

  it("폰에서 처리 못 하는 plan 행은 죽은 chat-plan-chip 을 숨기고 PC 안내를 표시한다(결함 4)", async () => {
    mocks.messages = [
      {
        role: "assistant",
        text: "이름 정리 계획을 만들었어요.",
        created_at: "2026-12-03T01:10:00Z",
        meta: JSON.stringify({
          plan_kind: "rename_plan",
          plan_id: "plan-1",
        }),
      },
    ];
    render(<MobileChatTab status={ST()} onOpenNote={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("chat-pc-only-0")).toBeTruthy());
    expect(screen.queryByTestId("chat-plan-chip")).toBeNull();
  });

  it("noteId 없는 섹션 삽입은 이전에 연 activeNote 로 떨어지지 않고 새 노트 경로(newNoteOnly)만 사용한다(결함 6)", async () => {
    mocks.activeNote = { note: { id: "stale-note-99", title: "예전에 열어본 노트" } };
    mocks.messages = [
      {
        role: "assistant",
        text: "새 섹션 초안이에요.",
        created_at: "2026-12-03T01:20:00Z",
        meta: JSON.stringify({
          section_title: "회의 요약",
          section_body: "# 회의 요약\n핵심 정리",
        }),
      },
    ];
    render(<MobileChatTab status={ST()} onOpenNote={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("chat-insert-section")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-insert-section"));

    await waitFor(() => expect(mocks.applyChatSectionDetailed).toHaveBeenCalledTimes(1));
    expect(mocks.applyChatSectionDetailed).toHaveBeenCalledWith(
      expect.objectContaining({
        note_id: undefined,
        newNoteOnly: true,
      }),
    );
  });
});
