import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";

// jsdom doesn't implement Element.scrollTo — PetChat's list-autoscroll effect calls it on mount
// (same shim as PetChat.test.tsx).
if (!Element.prototype.scrollTo) {
  Element.prototype.scrollTo = () => {};
}

/** call()/callSilent() 커맨드별 그럴싸한 기본값 — PetApp.test.tsx와 같은 패턴. */
function defaultCall(cmd: string) {
  switch (cmd) {
    case "pet_bubble_state":
      return Promise.resolve({ mode: "chat", text: "", note_id: null });
    case "pet_chat_history":
      return Promise.resolve({ messages: [] });
    case "pet_bubble_resize":
    case "pet_bubble_close":
    case "pet_open_main":
    case "pet_conversation_save":
      return Promise.resolve({});
    default:
      return Promise.reject(new Error("unexpected pet cmd: " + cmd));
  }
}
const callMock = vi.fn(defaultCall);
vi.mock("../../lib/invoke", () => ({
  call: (...args: unknown[]) => (callMock as (...a: unknown[]) => unknown)(...args),
  callSilent: (...args: unknown[]) => (callMock as (...a: unknown[]) => unknown)(...args),
  emitNotice: vi.fn(),
  registerFlush: vi.fn(),
  flushAll: vi.fn(async () => {}),
}));

const listenHandlers: Record<string, (e: { payload: unknown }) => void> = {};
const listenMock = vi.fn((event: string, handler: (e: { payload: unknown }) => void) => {
  listenHandlers[event] = handler;
  return Promise.resolve(() => {
    delete listenHandlers[event];
  });
});
const emitMock = vi.fn();
vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => (listenMock as (...a: unknown[]) => unknown)(...args),
  emit: (...args: unknown[]) => emitMock(...args),
}));

vi.mock("../../lib/tauriListen", () => ({
  listenMany: () => () => {},
}));

vi.mock("./usePetTheme", () => ({
  usePetTheme: () => ({ aiEnabled: true, chatWriteEnabled: true, captureScreenshot: false, petDblclickAction: "new_note" }),
}));

vi.mock("../../lib/appearance", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/appearance")>();
  return { ...actual, applySavedAppearanceSeed: () => {} };
});

const runChatPipelineMock = vi.fn();
vi.mock("../../lib/chatPipeline", () => ({
  runChatPipeline: (...args: unknown[]) => runChatPipelineMock(...args),
}));

import { PetBubbleApp } from "./PetBubbleApp";

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}

function reset() {
  callMock.mockClear();
  callMock.mockImplementation(defaultCall);
  listenMock.mockClear();
  for (const key of Object.keys(listenHandlers)) delete listenHandlers[key];
  emitMock.mockReset();
  emitMock.mockResolvedValue(undefined);
  runChatPipelineMock.mockReset();
}

describe("PetBubbleApp — create_section never writes without a click", () => {
  beforeEach(() => {
    reset();
  });

  it("does not emit the section event on its own; the chip is the only way", async () => {
    runChatPipelineMock.mockImplementation(async () => ({
      type: "success" as const,
      stampedUser: { role: "user" as const, text: "이거 메모해줘", createdAt: "t0", persisted: true },
      assistantItem: { role: "assistant" as const, text: "메모해 뒀어요", sectionTitle: "요약", sectionBody: "본문 내용" },
    }));

    render(<PetBubbleApp />);
    await flush();

    const textarea = screen.getByPlaceholderText("무엇이든 물어보세요") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "이거 메모해줘" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await flush();

    expect(emitMock.mock.calls.filter((c) => c[0] === "pet-apply-chat-section")).toHaveLength(0);
    expect(await screen.findByTestId("chat-insert-section")).toBeDefined();
  });
});

describe("PetBubbleApp — section chip goes through the main window's gate", () => {
  beforeEach(() => {
    reset();
  });

  async function sendWithSection() {
    runChatPipelineMock.mockImplementation(async () => ({
      type: "success" as const,
      stampedUser: { role: "user" as const, text: "메모", createdAt: "t0", persisted: true },
      assistantItem: { role: "assistant" as const, text: "메모해 뒀어요", createdAt: "t1", sectionTitle: "요약", sectionBody: "본문 내용" },
    }));
    render(<PetBubbleApp />);
    await flush();
    const textarea = screen.getByPlaceholderText("무엇이든 물어보세요") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "메모" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await flush();
    fireEvent.click(await screen.findByTestId("chat-insert-section"));
    await flush();
    const sent = emitMock.mock.calls.find((c) => c[0] === "pet-apply-chat-section");
    return sent?.[1] as { request_id: string; created_at?: string };
  }

  it("marks done only after the main window answers ok; a double click sends once", async () => {
    const req = await sendWithSection();
    expect(req.request_id).toBeTruthy();
    fireEvent.click(screen.getByTestId("chat-insert-section"));
    await flush();
    expect(emitMock.mock.calls.filter((c) => c[0] === "pet-apply-chat-section")).toHaveLength(1);
    expect(screen.getByTestId("chat-insert-section")).toBeDefined(); // 아직 넣었다고 하지 않는다
    act(() => listenHandlers["pet-apply-chat-section-result"]({ payload: { request_id: req.request_id, done: { noteId: "n1", sectionId: "s1" } } }));
    await flush();
    expect(screen.queryByTestId("chat-insert-section")).toBeNull();
  });

  it("a failed insert leaves the chip as it was (rollback)", async () => {
    const req = await sendWithSection();
    act(() => listenHandlers["pet-apply-chat-section-result"]({ payload: { request_id: req.request_id, done: null } }));
    await flush();
    expect(screen.getByTestId("chat-insert-section")).toBeDefined();
  });
});

// C(AUDIT-2026-09-26): accepting the "collect" suggestion card in the pet bubble removed the card
// BEFORE the emit() that hands the request to the main window — same defect as SidebarChat.tsx's
// matching card. If that emit itself fails, the card must come back instead of vanishing silently.
describe("PetBubbleApp — 습관 알림의 [브리핑 열기]", () => {
  beforeEach(() => {
    reset();
  });

  const showNotice = (action: string | null) =>
    callMock.mockImplementation((cmd: string) =>
      cmd === "pet_bubble_state" ? Promise.resolve({ mode: "notice", text: "물 마시기 아직 안 했어요", action }) : defaultCall(cmd),
    );

  it("action 'briefing' 이면 버튼이 뜨고, 누르면 briefing_window_open 을 부른 뒤 말풍선을 닫는다", async () => {
    showNotice("briefing");
    render(<PetBubbleApp />);
    await flush();
    fireEvent.click(await screen.findByTestId("pet-notice-briefing"));
    await flush();
    expect(callMock).toHaveBeenCalledWith("briefing_window_open", {});
    expect(callMock).toHaveBeenCalledWith("pet_bubble_close", {});
  });

  it("action 이 없으면 버튼이 없다", async () => {
    showNotice(null);
    render(<PetBubbleApp />);
    await flush();
    expect(screen.getByText("물 마시기 아직 안 했어요")).toBeTruthy();
    expect(screen.queryByTestId("pet-notice-briefing")).toBeNull();
  });

  it("이벤트로 온 payload 의 action 도 같다", async () => {
    render(<PetBubbleApp />);
    await flush();
    act(() => {
      listenHandlers["pet-bubble-payload"]?.({ payload: { mode: "notice", text: "알림", note_id: null, action: "briefing" } });
    });
    expect(await screen.findByTestId("pet-notice-briefing")).toBeTruthy();
  });
});
