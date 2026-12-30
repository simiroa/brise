import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  chatMounts: 0,
  petChatCalls: 0,
  resolveTurn: null as ((val: unknown) => void) | null,
}));

vi.mock("../stores/settings", () => {
  const state = {
    uiLang: "ko",
    activeWorkspaceId: "ws1",
    loaded: true,
    aiEnabled: true,
    chatGhostSuggest: false,
    chatReadFiles: true,
    chatUseWeb: false,
    chatModel: "",
    chatReasoning: "default",
    personaPreset: "friendly",
    chatWriteEnabled: true,
  };
  const fn = (sel: (s: typeof state) => unknown) => sel(state);
  fn.getState = () => state;
  return { useSettingsStore: fn };
});

vi.mock("../stores/ai", async (orig) => {
  const mod = await orig<typeof import("../stores/ai")>();
  const state = {
    aiReachable: true as boolean | null,
    ensureAiReachable: vi.fn(async () => {}),
  };
  const useAiStore = (sel: (s: typeof state) => unknown) => sel(state);
  useAiStore.getState = () => state;
  return { ...mod, useAiStore };
});

vi.mock("../stores/aiPresets", async (orig) => {
  const mod = await orig<typeof import("../stores/aiPresets")>();
  const state = { list: [], loaded: true, load: vi.fn(async () => {}) };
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
  const state = { folders: [], activeNote: null, selectNoteWithResult: vi.fn(async () => {}) };
  const fn = (sel: (s: typeof state) => unknown) => sel(state);
  fn.getState = () => state;
  return { useNotesStore: fn };
});

vi.mock("../lib/env", () => ({
  isBrowser: () => true,
  isMobileViewport: () => true,
  isPhoneApp: () => true,
  isTauri: () => false,
}));

vi.mock("../lib/httpBridge", () => ({
  browserListen: vi.fn(async () => () => {}),
}));

vi.mock("../lib/invoke", async (orig) => ({
  ...(await orig<typeof import("../lib/invoke")>()),
  call: vi.fn(async (cmd: string) => {
    if (cmd === "pet_session_list") return { sessions: [] };
    return {};
  }),
  callSilent: vi.fn(async (cmd: string) => {
    if (cmd === "pet_chat_history") return { messages: [] };
    if (cmd === "pet_chat") {
      mocks.petChatCalls += 1;
      return await new Promise((resolve) => {
        mocks.resolveTurn = resolve;
      });
    }
    return {};
  }),
  emitNotice: vi.fn(),
  flushAll: vi.fn(async () => {}),
}));

vi.mock("./useMobileBoot", () => ({ useMobileBoot: () => {} }));
vi.mock("./useKeyboardOpen", () => ({ useKeyboardOpen: () => false }));
vi.mock("./useShareIn", () => ({ useShareIn: () => {} }));
vi.mock("./useBackClosable", () => ({ useBackClosable: () => {} }));
vi.mock("./useQueueStatus", () => ({
  useQueueStatus: () => ({
    status: {
      pending: 0,
      stuck: 0,
      hasConn: true,
      reachable: true,
      running: false,
      lastOkAt: Date.now(),
      lastTryAt: 0,
      lastError: null,
    },
  }),
}));

vi.mock("./lazyMobile", async () => {
  const { MobileChatTab } = await import("./MobileChatTab");
  const stub = (id: string) => {
    const Comp = () => <div data-testid={id}>{id}</div>;
    return Object.assign(Comp, { preload: async () => {} });
  };
  const WrappedChat = Object.assign(
    (props: React.ComponentProps<typeof MobileChatTab>) => {
      mocks.chatMounts += 1;
      return <MobileChatTab {...props} />;
    },
    { preload: async () => {} },
  );
  return {
    MobileAiResultSheet: stub("stub-ai-result"),
    MobileBriefTab: stub("stub-brief"),
    MobileHabitsTab: stub("stub-habits"),
    MobileNotesTab: stub("stub-notes"),
    MobileSettings: stub("stub-settings"),
    MobileSyncScreen: stub("stub-sync"),
    MobileNote: stub("stub-note"),
    MobileQaOverlay: stub("stub-qa"),
    MobileChatTab: WrappedChat,
  };
});

import { MobileApp } from "./MobileApp";
import { useSettingsStore } from "../stores/settings";

beforeEach(() => {
  mocks.chatMounts = 0;
  mocks.petChatCalls = 0;
  mocks.resolveTurn = null;
});

describe("MobileApp — 챗 턴 진행 상태 유지(결함 2)", () => {
  it("최초 진입 전에는 챗 탭을 마운트하지 않고, 응답 대기 중 탭 전환 후 복귀해도 대기 상태가 유지된다", async () => {
    render(<MobileApp />);

    // 최초 진입 전: 브리프만 보이고 챗 탭은 지연 로드 상태(미마운트)
    expect(screen.getByTestId("stub-brief")).toBeTruthy();
    expect(screen.queryByTestId("mobile-chat-tab")).toBeNull();
    expect(mocks.chatMounts).toBe(0);

    // 챗 탭 진입 → 질문 전송 → 대기 중 상태 진입
    const navButtons = screen.getByRole("navigation").querySelectorAll("button");
    const briefBtn = navButtons[0];
    const chatBtn = navButtons[3];
    fireEvent.click(chatBtn);

    await waitFor(() => expect(screen.getByTestId("chat-input")).toBeTruthy());
    fireEvent.change(screen.getByTestId("chat-input"), { target: { value: "오늘 일정 정리해 줘" } });
    fireEvent.click(screen.getByTestId("chat-send"));

    await waitFor(() => expect(screen.getByTestId("chat-pending")).toBeTruthy());
    await waitFor(() => expect(mocks.petChatCalls).toBe(1));

    // 브리프 탭으로 전환 → 다시 챗 탭으로 복귀
    fireEvent.click(briefBtn);
    expect(screen.getByTestId("stub-brief")).toBeTruthy();

    fireEvent.click(chatBtn);
    // 대기 상태가 그대로 유지되고 전송 버튼 대신 중단 버튼이 보여 중복 전송 불가
    expect(screen.getByTestId("chat-pending")).toBeTruthy();
    expect(screen.queryByTestId("chat-send")).toBeNull();
    expect(screen.getByTestId("chat-stop")).toBeTruthy();
    expect(mocks.petChatCalls).toBe(1);

    // 미완료 Promise 정리
    mocks.resolveTurn?.({ reply: "완료", action: "answer" });
  });

  it("AI 가 꺼지면 챗 탭이 접히고 브리프로 옮겨 가지만, 진행 중이던 턴은 마운트된 채 남아 켜지면 그대로 돌아온다(M1-3)", async () => {
    const { rerender } = render(<MobileApp />);
    fireEvent.click(screen.getByRole("navigation").querySelectorAll("button")[3]);
    await waitFor(() => expect(screen.getByTestId("chat-input")).toBeTruthy());
    fireEvent.change(screen.getByTestId("chat-input"), { target: { value: "정리해 줘" } });
    fireEvent.click(screen.getByTestId("chat-send"));
    await waitFor(() => expect(screen.getByTestId("chat-pending")).toBeTruthy());

    (useSettingsStore.getState() as { aiEnabled: boolean }).aiEnabled = false;
    rerender(<MobileApp />);
    await waitFor(() => expect(screen.getByRole("navigation").querySelectorAll("button")).toHaveLength(4));
    expect(screen.getByTestId("stub-brief")).toBeTruthy();
    expect(screen.getByTestId("mobile-chat-pane").hasAttribute("hidden")).toBe(true);
    expect(screen.getByTestId("chat-pending")).toBeTruthy(); // 언마운트되지 않았다

    (useSettingsStore.getState() as { aiEnabled: boolean }).aiEnabled = true;
    rerender(<MobileApp />);
    const nav = screen.getByRole("navigation").querySelectorAll("button");
    expect(nav).toHaveLength(5);
    fireEvent.click(nav[3]);
    expect(screen.getByTestId("chat-pending")).toBeTruthy();
    expect(mocks.petChatCalls).toBe(1);
    mocks.resolveTurn?.({ reply: "완료", action: "answer" });
  });
});
