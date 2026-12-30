import { t } from "../../i18n/t";
import { describe, it, expect, vi, beforeEach, afterAll, beforeAll } from "vitest";
import { render, screen, waitFor, fireEvent, act } from "@testing-library/react";
import { SidebarChat } from "./SidebarChat";
import { useNotesStore } from "../../stores/notes";
import { useAiPresetsStore } from "../../stores/aiPresets";
import { useSettingsStore } from "../../stores/settings";
import { rankGhosts } from "../../lib/ghostRank";
import { LazyChatRichComposer, LazyChatMarkdown, LazyChatSearchToolCard } from "../../lazySurfaces";
import { useChatInbox } from "../../lib/chatInbox";
import { builtinDefault } from "../../stores/aiPrompts";
import { PET_REVIEW_CHAT_PLAN_EVENT } from "../../plugins/pet/bridge/petChatPlan";
import { PET_CHAT_UPDATED_EVENT, resetChatExtrasCache } from "../../plugins/pet/bridge/petChatHistory";

const callMock = vi.fn();
const emitMock = vi.fn();
const emitNoticeMock = vi.fn();
const applyChatSectionMock = vi.fn().mockResolvedValue(true);
const applyChatSectionDetailedMock = vi.fn().mockResolvedValue({ noteId: "n-1", sectionId: "sec-1" });
const recordSectionDoneMock = vi.fn();
const listenHandlers: Record<string, (e: { payload?: unknown }) => void> = {};

vi.mock("../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  flushAll: vi.fn(),
  registerFlush: () => () => {},
  emitNotice: (...args: unknown[]) => emitNoticeMock(...args),
}));

vi.mock("../../plugins/pet/bridge/petChatSection", () => ({
  applyChatSection: (...args: unknown[]) => applyChatSectionMock(...args),
  applyChatSectionDetailed: (...args: unknown[]) => applyChatSectionDetailedMock(...args),
  recordChatSectionDone: async (...args: unknown[]) => void recordSectionDoneMock(...args),
  PET_APPLY_CHAT_SECTION_EVENT: "pet-apply-chat-section",
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, handler: (e: { payload?: unknown }) => void) => {
    listenHandlers[event] = handler;
    return Promise.resolve(() => {});
  }),
  emit: (...args: unknown[]) => emitMock(...args),
}));

// 기존 시나리오는 폰 textarea 경로로 돈다(보내기 로직은 두 입력이 공유). 데스크톱 AskAi 상자는 아래 describe.
const viewport = { mobile: true };
const envOverride: { browser?: boolean } = {};
vi.mock("../../lib/env", async (importOrig) => {
  const orig = await importOrig<typeof import("../../lib/env")>();
  return {
  ...orig,
  isPhoneApp: () => viewport.mobile,
  // 일정 칩의 반복 일정(띠)은 데스크톱 전용 — 기본은 실제 판정, 필요한 테스트만 덮어쓴다.
  isBrowser: () => envOverride.browser ?? orig.isBrowser(),
  };
});

if (!Element.prototype.scrollTo) {
  Element.prototype.scrollTo = () => {};
}
if (!URL.createObjectURL) {
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => {};
}

// 첫 질문이 처음 부르는 조각들 — 파일이 많이 함께 돌 때 첫 변환이 waitFor 1초를 넘겼다(늘 첫 전송 테스트만 실패).
beforeAll(async () => {
  await Promise.all([LazyChatSearchToolCard.preload(), LazyChatMarkdown.preload(), import("../../lib/chatScheduleProposal")]);
}, 30_000);

describe("SidebarChat", () => {
  beforeEach(() => {
    callMock.mockReset();
    emitMock.mockReset();
    emitNoticeMock.mockReset();
    applyChatSectionMock.mockReset();
    applyChatSectionMock.mockResolvedValue(true);
    resetChatExtrasCache();
    for (const key of Object.keys(listenHandlers)) delete listenHandlers[key];
    emitMock.mockResolvedValue(undefined);
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") return { messages: [] };
      if (cmd === "pet_session_list") return { sessions: [] };
      if (cmd === "pet_session_new") return { session_id: "s-live", messages: [] };
      if (cmd === "pet_chat") {
        return {
          reply: "found it",
          action: "search",
          hits: [{ note_id: "n1", title: "Alpha", snippet: "snippet" }],
        };
      }
      if (cmd === "pet_note_create") return { note_id: "n2", title: "Memo" };
      if (cmd === "search_notes") return { results: [], total: 0 };
      return {};
    });
    useNotesStore.setState({
      selectNote: vi.fn().mockResolvedValue(undefined),
      activeNote: null,
    } as never);
    useAiPresetsStore.setState({
      list: [builtinDefault("list")!, builtinDefault("ask_note")!, builtinDefault("fill_note")!],
      loaded: true,
    });
    useSettingsStore.setState({ chatWriteEnabled: true });
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  it("loads history and shows empty hint", async () => {
    render(<SidebarChat />);
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith("pet_chat_history", {});
    });
    expect(screen.getByTestId("view-chat")).toBeTruthy();
    expect(screen.getByText(/Ask anything|메모해줘|Mémo/)).toBeTruthy();
  });

  it("sends via pet_chat and renders search tool card", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));

    const input = screen.getByPlaceholderText(/Ask anything|무엇이든|Posez/);
    fireEvent.change(input, { target: { value: "find alpha" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith(
        "pet_chat",
        expect.objectContaining({ message: expect.stringMatching(/^find alpha/), allow_write: true }),
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId("chat-search-tool-card")).toBeTruthy();
      expect(screen.getByText("Alpha")).toBeTruthy();
    });
    expect(rankGhosts([["other", "find alpha"]]).all[0]).toBe("other"); // 폰은 문장 제안이 없다 — 쌓지 않는다
  });

  it("has no image attach button or hidden file picker", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    expect(screen.queryByRole("button", { name: /^(Image|이미지)$/ })).toBeNull();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });

  it("composer field is textarea plus stacked preset/send actions only", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    const field = screen.getByTestId("chat-composer-field");
    const buttons = field.querySelectorAll("button");
    expect(buttons).toHaveLength(2);
    expect(buttons[0].getAttribute("data-testid")).toBe("chat-presets-btn");
    expect(buttons[1].getAttribute("aria-label")).toMatch(/Send|보내기|Envoyer/);
    expect(screen.queryByRole("button", { name: /Save content|내용저장|Enregistrer le contenu/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Save chat|대화저장|Enregistrer le dialogue/ })).toBeNull();
    expect(screen.getByTestId("chat-tools-btn")).toBeTruthy();
    expect(screen.getByTestId("chat-presets-btn")).toBeTruthy();
  });

  it("drops a File onto the chat panel as a pending thumb", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    const file = new File(["hello body"], "note.txt", { type: "text/plain" });
    fireEvent.drop(screen.getByTestId("view-chat"), {
      dataTransfer: { files: [file], types: ["Files"] },
    });
    await waitFor(() => {
      expect(screen.getByTestId("chat-pending-attaches").textContent).toContain("note.txt");
    });
    fireEvent.click(screen.getByRole("button", { name: /Send|보내기|Envoyer/ }));
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith(
        "pet_chat",
        expect.objectContaining({
          message: expect.stringContaining("[첨부: note.txt]"),
        }),
      );
    });
    expect(callMock).toHaveBeenCalledWith(
      "pet_chat",
      expect.objectContaining({ message: expect.stringContaining("hello body") }),
    );
  });

  it("drops an image File with empty MIME as a pending thumb", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", { type: "" });
    fireEvent.drop(screen.getByTestId("view-chat"), {
      dataTransfer: { files: [file], types: ["Files"] },
    });
    await waitFor(() => {
      const pending = screen.getByTestId("chat-pending-attaches");
      expect(pending.querySelector("img")).toBeTruthy();
    });
  });

  it("saves memo via the virtual preset and pet_note_create", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));

    fireEvent.click(screen.getByTestId("chat-presets-btn"));
    fireEvent.click(screen.getByTestId("chat-preset-save_memo"));
    // 칩으로 등록 — 내용저장은 입력이 곧 메모라 빈 입력으로는 못 보낸다.
    expect(screen.getByTestId("chat-preset-chip")).toBeTruthy();
    const send = screen.getByLabelText(/Send|보내기|Envoyer/) as HTMLButtonElement;
    expect(send.disabled).toBe(true);

    const input = screen.getByTestId("chat-composer-textarea");
    fireEvent.change(input, { target: { value: "quick note" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith("pet_note_create", { text: "quick note" });
    });
    expect(callMock.mock.calls.some((c) => c[0] === "pet_chat")).toBe(false);
    expect(screen.queryByText("quick note")).toBeNull();
    expect(emitNoticeMock).toHaveBeenCalled();
  });

  it("passes the active note excerpt on pet_chat", async () => {
    useNotesStore.setState({
      selectNote: vi.fn().mockResolvedValue(undefined),
      activeNote: {
        note: { id: "n-active", title: "현재 노트" },
        sections: [{ id: "s", name: "Overview", body_md: "<p>본문 앞부분</p>", position: 0, kind: "text" }],
      },
    } as never);
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    const input = screen.getByPlaceholderText(/Ask anything|무엇이든|Posez/);
    fireEvent.change(input, { target: { value: "이 노트 설명해줘" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith(
        "pet_chat",
        expect.objectContaining({
          message: "이 노트 설명해줘",
          active_note_id: "n-active",
          active_note_title: "현재 노트",
          active_note_excerpt: "본문 앞부분",
          allow_write: true,
        }),
      );
    });
  });

  it("renders a plan chip and emits the review event", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") return { messages: [] };
      if (cmd === "pet_chat") {
        return {
          reply: "정리할까요?",
          action: "propose_plan",
          plan_kind: "prune_plan",
          plan_id: "plan-1",
          hits: [],
        };
      }
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    const input = screen.getByPlaceholderText(/Ask anything|무엇이든|Posez/);
    fireEvent.change(input, { target: { value: "정리해줘" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const chip = await screen.findByTestId("chat-plan-chip");
    expect(chip.textContent).toMatch(/자세히 보기|See details|Voir le détail/);
    fireEvent.click(chip);
    expect(emitMock).toHaveBeenCalledWith(
      PET_REVIEW_CHAT_PLAN_EVENT,
      expect.objectContaining({ plan_kind: "prune_plan", instruction: "정리해줘" }),
    );
  });

  it("registers the preset as a chip instead of inserting its text, and the chip can be removed", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    fireEvent.change(screen.getByTestId("chat-composer-textarea"), { target: { value: "draft" } });
    fireEvent.click(screen.getByTestId("chat-presets-btn"));
    fireEvent.click(screen.getByTestId("chat-preset-ask_note"));
    const textarea = screen.getByTestId("chat-composer-textarea") as HTMLTextAreaElement;
    expect(textarea.value).toBe("draft"); // 프롬프트 텍스트는 들어오지 않는다
    expect(screen.getByTestId("chat-preset-chip").textContent).toContain(builtinDefault("ask_note")!.name);
    expect(callMock.mock.calls.some((c) => c[0] === "pet_chat")).toBe(false);
    expect(screen.queryByTestId("chat-preset-list")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-preset-chip-remove"));
    expect(screen.queryByTestId("chat-preset-chip")).toBeNull();
  });

  it("sends preset instruction + typed input together; a targeted preset sends with an empty input", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    fireEvent.click(screen.getByTestId("chat-presets-btn"));
    // 컨테이너 testid 가 빌트인 id `list` 와 겹친다 — 버튼만 고른다.
    fireEvent.click(screen.getAllByTestId("chat-preset-list").find((el) => el.tagName === "BUTTON")!);
    const ta = screen.getByTestId("chat-composer-textarea");
    fireEvent.change(ta, { target: { value: "사과, 배, 귤" } });
    fireEvent.keyDown(ta, { key: "Enter" });
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith(
        "pet_chat",
        expect.objectContaining({
          message: expect.stringMatching(/항목별 리스트[\s\S]*대상\(덧붙인 내용\):[\s\S]*사과, 배, 귤$/),
          display_text: expect.stringMatching(/: 사과, 배, 귤$/),
        }),
      );
    });
    expect(screen.queryByTestId("chat-preset-chip")).toBeNull();

    callMock.mockClear();
    fireEvent.click(screen.getByTestId("chat-presets-btn"));
    fireEvent.click(screen.getByTestId("chat-preset-summarize"));
    fireEvent.keyDown(screen.getByTestId("chat-composer-textarea"), { key: "Enter" });
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith(
        "pet_chat",
        expect.objectContaining({ message: expect.stringMatching(/대상: 지금 보고 있는 노트/) }),
      );
    });
  });

  it("sends the unedited preset prompt tagged with the preset's display name", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    fireEvent.click(screen.getByTestId("chat-presets-btn"));
    fireEvent.click(screen.getByTestId("chat-preset-ask_note"));
    fireEvent.keyDown(screen.getByTestId("chat-composer-textarea"), { key: "Enter" });
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith(
        "pet_chat",
        expect.objectContaining({
          message: builtinDefault("ask_note")!.prompt,
          display_text: builtinDefault("ask_note")!.name,
        }),
      );
    });
    expect((screen.getByTestId("chat-composer-textarea") as HTMLTextAreaElement).value).toBe("");
  });

  it("saves the conversation via pet_conversation_save", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") {
        return {
          messages: [
            { role: "user", text: "hello", created_at: "t1" },
            { role: "assistant", text: "hi", created_at: "t2" },
          ],
        };
      }
      if (cmd === "pet_conversation_save") return { note_id: "n3", title: "대화" };
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(screen.getByText("hello")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-tools-btn"));
    fireEvent.click(screen.getByTestId("chat-tool-save_session"));
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith("pet_conversation_save", {
        messages: [
          { role: "user", text: "hello", created_at: "t1" },
          { role: "assistant", text: "hi", created_at: "t2" },
        ],
      });
    });
  });

  it("archives the live session via pet_session_new after confirm", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") {
        return {
          messages: [
            { role: "user", text: "hello", created_at: "t1" },
            { role: "assistant", text: "hi", created_at: "t2" },
          ],
        };
      }
      if (cmd === "pet_session_list") return { sessions: [] };
      if (cmd === "pet_session_new") {
        return { session_id: "s-new", archived_id: "s-old", messages: [] };
      }
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(screen.getByText("hello")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-new-session"));
    expect(callMock.mock.calls.some((c) => c[0] === "pet_session_new")).toBe(false); // 확인 전엔 부르지 않는다
    expect(await screen.findByText(/보관하고 새로|Archive this conversation|Archiver cette conversation/)).toBeTruthy();
    { const bs = screen.getAllByRole("button", { name: t("search.chat_new_session") }); fireEvent.click(bs[bs.length - 1]); } // 대화상자 쪽(나중에 그려짐)
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith("pet_session_new", {});
    });
    expect(callMock.mock.calls.some((c) => c[0] === "pet_chat_clear")).toBe(false);
    expect(screen.queryByText("hello")).toBeNull();
    expect(screen.queryByText("hi")).toBeNull();
  });

  it("does not confirm or call pet_session_new when the conversation is empty", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    const btn = screen.getByTestId("chat-new-session") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    expect(callMock.mock.calls.some((c) => c[0] === "pet_session_new")).toBe(false);
  });

  it("loads pet_session_list when session history opens", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    expect(callMock.mock.calls.some((c) => c[0] === "pet_session_list")).toBe(false);
    fireEvent.click(screen.getByTestId("chat-history-btn"));
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith("pet_session_list", {});
    });
  });

  it("opens a closed session and renders its messages", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") {
        return { messages: [{ role: "user", text: "live now", created_at: "t1" }] };
      }
      if (cmd === "pet_session_list") {
        return {
          sessions: [
            {
              id: "s-live",
              title: "live now",
              live: true,
              created_at: "2026-08-13T00:00:00Z",
              message_count: 1,
              preview: "live now",
            },
            {
              id: "s-old",
              title: "old chat",
              live: false,
              created_at: "2026-08-12T00:00:00Z",
              closed_at: "2026-08-12T01:00:00Z",
              message_count: 2,
              preview: "archived preview",
            },
          ],
        };
      }
      if (cmd === "pet_session_open") {
        return {
          session_id: "s-old",
          messages: [
            { role: "user", text: "old hello", created_at: "o1" },
            { role: "assistant", text: "old hi", created_at: "o2" },
          ],
        };
      }
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(screen.getByText("live now")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-history-btn"));
    await waitFor(() => expect(screen.getByTestId("chat-session-s-old")).toBeTruthy());
    expect(screen.getByTestId("chat-session-s-live").textContent).toMatch(/Live|진행 중|En cours/);
    expect(screen.getByTestId("chat-session-s-old").textContent).toContain("archived preview");
    fireEvent.click(screen.getByTestId("chat-session-s-old"));
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith("pet_session_open", { session_id: "s-old" });
      expect(screen.getByText("old hello")).toBeTruthy();
      expect(screen.getByText("old hi")).toBeTruthy();
    });
    expect(screen.queryByText("live now")).toBeNull();
  });

  it("stacks the preset icon above send inside the field and overlays the list upward", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    const presets = screen.getByTestId("chat-presets-btn");
    const field = screen.getByTestId("chat-composer-field");
    const send = field.querySelector('button[aria-label*="보내기"], button[aria-label*="Send"], button[aria-label*="Envoyer"]');
    expect(field.contains(presets)).toBe(true);
    expect(presets.compareDocumentPosition(send!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(presets);
    // 컨테이너 testid 가 빌트인 프리셋 id `list` (`chat-preset-list`) 와 겹친다.
    const list = document.querySelector(".pet-chat__presets") as HTMLElement;
    expect(list?.classList.contains("pet-chat__presets--overlay")).toBe(true);
    expect(list.compareDocumentPosition(presets) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("rewinds a persisted user bubble into the composer", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") {
        return {
          messages: [
            { role: "user", text: "first", created_at: "t1" },
            { role: "assistant", text: "ok", created_at: "t2" },
            { role: "user", text: "second", created_at: "t3" },
            { role: "assistant", text: "later", created_at: "t4" },
          ],
        };
      }
      if (cmd === "pet_chat_rewind") {
        return {
          truncated: 2,
          messages: [
            { role: "user", text: "first", created_at: "t1" },
            { role: "assistant", text: "ok", created_at: "t2" },
          ],
        };
      }
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(screen.getByText("second")).toBeTruthy());
    fireEvent.contextMenu(screen.getByText("second"));
    fireEvent.click(screen.getByTestId("chat-menu-edit_resend"));
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith("pet_chat_rewind", { created_at: "t3" });
    });
    expect(screen.queryByText("later")).toBeNull();
    expect((screen.getByTestId("chat-composer-textarea") as HTMLTextAreaElement).value).toBe("second");
  });

  it("deletes a persisted turn pair", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") {
        return {
          messages: [
            { role: "user", text: "keep", created_at: "t1" },
            { role: "assistant", text: "keep-a", created_at: "t2" },
            { role: "user", text: "drop", created_at: "t3" },
            { role: "assistant", text: "drop-a", created_at: "t4" },
          ],
        };
      }
      if (cmd === "pet_chat_delete") {
        return {
          deleted: 2,
          messages: [
            { role: "user", text: "keep", created_at: "t1" },
            { role: "assistant", text: "keep-a", created_at: "t2" },
          ],
        };
      }
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(screen.getByText("drop")).toBeTruthy());
    fireEvent.contextMenu(screen.getByText("drop"));
    fireEvent.click(screen.getByTestId("chat-menu-delete"));
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith("pet_chat_delete", { created_at: "t3", role: "user" });
    });
    expect(screen.queryByText("drop-a")).toBeNull();
    expect(screen.getByText("keep")).toBeTruthy();
  });

  it("keeps search and plan extras after send and remount when timestamps differ", async () => {
    let history: { messages: { role: string; text: string; created_at: string }[] } = { messages: [] };
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") return history;
      if (cmd === "pet_chat") {
        history = {
          messages: [
            { role: "user", text: "정리해줘", created_at: "2026-08-13T00:00:00.100Z" },
            { role: "assistant", text: "정리할까요?", created_at: "2026-08-13T00:00:00.101Z" },
          ],
        };
        return {
          reply: "정리할까요?",
          action: "propose_plan",
          plan_kind: "prune_plan",
          plan_id: "plan-1",
          hits: [{ note_id: "n1", title: "Alpha", snippet: "snippet" }],
          user_created_at: "2026-08-13T00:00:00.100Z",
          assistant_created_at: "2026-08-13T00:00:00.101Z",
        };
      }
      return {};
    });
    const { unmount } = render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    const input = screen.getByPlaceholderText(/Ask anything|무엇이든|Posez/);
    fireEvent.change(input, { target: { value: "정리해줘" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(screen.getByTestId("chat-plan-chip")).toBeTruthy();
      expect(screen.getByTestId("chat-search-tool-card")).toBeTruthy();
      expect(screen.getByText("Alpha")).toBeTruthy();
    });
    expect(callMock.mock.calls.filter((c) => c[0] === "pet_chat_history")).toHaveLength(1);
    unmount();
    render(<SidebarChat />);
    await waitFor(() => {
      expect(screen.getByTestId("chat-plan-chip")).toBeTruthy();
      expect(screen.getByTestId("chat-search-tool-card")).toBeTruthy();
      expect(screen.getByText("Alpha")).toBeTruthy();
    });
  });

  it("reloads history on pet-chat-updated when not pending", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    await waitFor(() => expect(listenHandlers[PET_CHAT_UPDATED_EVENT]).toBeTruthy());
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") {
        return { messages: [{ role: "user", text: "from pet", created_at: "t9" }] };
      }
      return {};
    });
    listenHandlers[PET_CHAT_UPDATED_EVENT]({ payload: { reason: "append" } });
    await waitFor(() => {
      expect(screen.getByText("from pet")).toBeTruthy();
    });
  });

  it("ignores pet-chat-updated while a send is pending", async () => {
    let resolveChat: ((value: unknown) => void) | undefined;
    callMock.mockImplementation((cmd: string) => {
      if (cmd === "pet_chat_history") return Promise.resolve({ messages: [] });
      if (cmd === "pet_chat") {
        return new Promise((resolve) => {
          resolveChat = resolve;
        });
      }
      return Promise.resolve({});
    });
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    await waitFor(() => expect(listenHandlers[PET_CHAT_UPDATED_EVENT]).toBeTruthy());
    const input = screen.getByPlaceholderText(/Ask anything|무엇이든|Posez/);
    fireEvent.change(input, { target: { value: "hi" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(callMock.mock.calls.some((c) => c[0] === "pet_chat")).toBe(true));
    const histBefore = callMock.mock.calls.filter((c) => c[0] === "pet_chat_history").length;
    listenHandlers[PET_CHAT_UPDATED_EVENT]({ payload: { reason: "append" } });
    expect(callMock.mock.calls.filter((c) => c[0] === "pet_chat_history")).toHaveLength(histBefore);
    resolveChat?.({
      reply: "ok",
      action: "answer",
      hits: [],
      user_created_at: "u",
      assistant_created_at: "a",
    });
    await waitFor(() => expect(screen.getByText("ok")).toBeTruthy());
  });

  it("drops the late reply when another surface starts a new session while pending", async () => {
    let resolveChat: ((value: unknown) => void) | undefined;
    callMock.mockImplementation((cmd: string) => {
      if (cmd === "pet_chat_history") return Promise.resolve({ messages: [] });
      if (cmd === "pet_chat") {
        return new Promise((resolve) => {
          resolveChat = resolve;
        });
      }
      return Promise.resolve({});
    });
    render(<SidebarChat />);
    await waitFor(() => expect(listenHandlers[PET_CHAT_UPDATED_EVENT]).toBeTruthy());
    const input = screen.getByPlaceholderText(/Ask anything|무엇이든|Posez/);
    fireEvent.change(input, { target: { value: "old turn" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(callMock.mock.calls.some((c) => c[0] === "pet_chat")).toBe(true));
    const histBefore = callMock.mock.calls.filter((c) => c[0] === "pet_chat_history").length;
    // 트레이/펫 "새 세션 열기" — 새 라이브(빈 세션)를 다시 읽는다.
    listenHandlers[PET_CHAT_UPDATED_EVENT]({ payload: { reason: "session" } });
    await waitFor(() =>
      expect(callMock.mock.calls.filter((c) => c[0] === "pet_chat_history").length).toBe(histBefore + 1),
    );
    await waitFor(() => expect(screen.queryByText("old turn")).toBeNull());
    // 늦은 답은 Rust 가 시작 세션에 저장했다 — 새 세션 화면에 붙지 않는다.
    resolveChat?.({ reply: "late", action: "answer", hits: [], user_created_at: "u", assistant_created_at: "a" });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText("late")).toBeNull();
  });

  // chat-answer-ui W8 — 앱의 것은 가리킴만 실려 가고, 쓰던 글은 지워지지 않으며, 보내지 않는다.
  it("app data chips go out as refs (no value), the draft is appended to, and nothing is sent by itself", async () => {
    useChatInbox.setState({ refs: [], noteIds: [], draft: "" });
    useSettingsStore.setState({ chatReadFiles: true });
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    const ta = screen.getByTestId("chat-composer-textarea") as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: "쓰던 글" } });
    act(() => {
      useChatInbox.getState().add({ label: "칸반 · 완료", ref: { t: "column", status: "done" } });
      useChatInbox.getState().put({ draft: "이걸로 자세히" });
    });
    await waitFor(() => expect((screen.getByTestId("chat-composer-textarea") as HTMLTextAreaElement).value).toBe("쓰던 글\n이걸로 자세히"));
    expect(screen.getByText("칸반 · 완료")).toBeTruthy();
    expect(callMock.mock.calls.some((c) => c[0] === "pet_chat")).toBe(false);
    fireEvent.keyDown(screen.getByTestId("chat-composer-textarea"), { key: "Enter" });
    await waitFor(() => expect(callMock.mock.calls.some((c) => c[0] === "pet_chat")).toBe(true));
    const sent = callMock.mock.calls.find((c) => c[0] === "pet_chat")![1] as { message: string; context: string };
    expect(sent.message).toBe("쓰던 글\n이걸로 자세히");
    expect(JSON.parse(sent.context)).toEqual([{ kind: "data", label: "칸반 · 완료", ref: { t: "column", status: "done" } }]);
    expect(useChatInbox.getState().refs).toEqual([]);
  });

  it("with file reading off an app chip is left out and says so — a picked line of text still goes", async () => {
    useChatInbox.setState({ refs: [], noteIds: [], draft: "" });
    useSettingsStore.setState({ chatReadFiles: false });
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    act(() => {
      useChatInbox.getState().add({ label: "11월 28일", ref: { t: "day", day: "2026-11-28" } });
      useChatInbox.getState().add({ label: "경포호", ref: { t: "text", text: "경포호 | 산책로" } });
    });
    fireEvent.change(screen.getByTestId("chat-composer-textarea"), { target: { value: "질문" } });
    fireEvent.keyDown(screen.getByTestId("chat-composer-textarea"), { key: "Enter" });
    await waitFor(() => expect(callMock.mock.calls.some((c) => c[0] === "pet_chat")).toBe(true));
    const chips = JSON.parse((callMock.mock.calls.find((c) => c[0] === "pet_chat")![1] as { context: string }).context) as { label: string; state?: string }[];
    expect(chips.map((c) => [c.label, c.state])).toEqual([["11월 28일", "dropped"], ["경포호", undefined]]);
    useSettingsStore.setState({ chatReadFiles: true });
  });

  it("the message menu opened on a card row offers asking about that row, and only there (chat-answer-ui W8)", async () => {
    useChatInbox.setState({ refs: [], noteIds: [], draft: "" });
    await LazyChatMarkdown.preload();
    callMock.mockImplementation(async (cmd: string) => (cmd === "pet_chat_history" ? { messages: [{ role: "assistant", text: "갈 곳이에요\n\n```places\n경포호 | 산책로\n```", created_at: "a1" }] } : {}));
    render(<SidebarChat />);
    fireEvent.contextMenu(await screen.findByText("경포호"), { clientX: 3, clientY: 3 });
    fireEvent.click(await screen.findByTestId("chat-menu-ask"));
    await waitFor(() => expect((screen.getByTestId("chat-composer-textarea") as HTMLTextAreaElement).value).toContain("경포호"));
    expect(screen.getByTestId("askai-ctx-section-0").textContent).toBe("경포호");
    expect(callMock.mock.calls.some((c) => c[0] === "pet_chat")).toBe(false);
    fireEvent.contextMenu(screen.getByText("갈 곳이에요"), { clientX: 3, clientY: 3 });
    await screen.findByTestId("chat-menu-copy");
    expect(screen.queryByTestId("chat-menu-ask")).toBeNull();
    useChatInbox.setState({ refs: [] });
  });

  it("a session switch from another window shows only that session's own cards (chat-answer-ui W7)", async () => {
    const views = [{ tool: "tag_counts", data: { tags: [{ tag: "a", count: 1 }] } }];
    let history = { messages: [{ role: "user", text: "q", created_at: "a1" }, { role: "assistant", text: "정리했어요", created_at: "a2", meta: JSON.stringify({ views }) }] as unknown[] };
    callMock.mockImplementation(async (cmd: string) => (cmd === "pet_chat_history" ? history : {}));
    render(<SidebarChat />);
    await waitFor(() => expect(screen.getByTestId("chat-view")).toBeTruthy());
    history = { messages: [{ role: "user", text: "q", created_at: "b1" }, { role: "assistant", text: "정리했어요", created_at: "b2" }] };
    act(() => listenHandlers[PET_CHAT_UPDATED_EVENT]({ payload: { reason: "session" } }));
    await waitFor(() => expect(screen.queryByTestId("chat-view")).toBeNull());
    expect(screen.getByText("정리했어요")).toBeTruthy();
  });

  it("shows the bracketed preset name in the user bubble, reveals the full prompt on click, and keeps it for rewind", async () => {
    const preset = builtinDefault("ask_note")!;
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") return { messages: [] };
      if (cmd === "pet_chat") {
        return {
          reply: "설명할게요",
          action: "answer",
          hits: [],
          user_created_at: "t1",
          assistant_created_at: "t2",
        };
      }
      if (cmd === "pet_chat_rewind") return { truncated: 2, messages: [] };
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    fireEvent.click(screen.getByTestId("chat-presets-btn"));
    fireEvent.click(screen.getByTestId("chat-preset-ask_note"));
    // Filled into the composer, not sent yet — send the unedited prompt as-is.
    fireEvent.keyDown(screen.getByTestId("chat-composer-textarea"), { key: "Enter" });
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith(
        "pet_chat",
        expect.objectContaining({ message: preset.prompt, display_text: preset.name }),
      );
    });
    const reveal = screen.getByTestId("chat-preset-reveal");
    expect(reveal.textContent).toBe(`[${preset.name}]`);
    expect(screen.queryByText(preset.prompt)).toBeNull();

    fireEvent.click(reveal);
    expect(screen.getByTestId("chat-preset-reveal").textContent).toBe(preset.prompt);
    fireEvent.click(screen.getByTestId("chat-preset-reveal"));
    expect(screen.getByTestId("chat-preset-reveal").textContent).toBe(`[${preset.name}]`);

    // Clicking the reveal label toggles the body instead of selecting the bubble — select via the
    // bubble container itself to reach the rewind toolbar.
    fireEvent.contextMenu(document.querySelector("[data-chat-bubble]")!);
    fireEvent.click(screen.getByTestId("chat-menu-edit_resend"));
    await waitFor(() => {
      expect((screen.getByTestId("chat-composer-textarea") as HTMLTextAreaElement).value).toBe(
        preset.prompt,
      );
    });
  });

  it("offers a next action by failure cause: timeout → shorter retry, auth → open settings, transient → plain retry", async () => {
    const cases: [string, RegExp][] = [
      ["request timed out", /더 짧게 다시|Retry shorter|plus court/],
      ["401 unauthorized api key", /설정 열기|Open settings|Ouvrir les réglages/],
      ["connection refused", /다시 시도|Retry|Réessayer/],
    ];
    for (const [message, label] of cases) {
      callMock.mockReset();
      callMock.mockImplementation(async (cmd: string) => {
        if (cmd === "pet_chat_history") return { messages: [] };
        if (cmd === "pet_chat") throw { code: "IO", message };
        return {};
      });
      const { unmount } = render(<SidebarChat />);
      await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
      const input = screen.getByPlaceholderText(/Ask anything|무엇이든|Posez/);
      fireEvent.change(input, { target: { value: "hello" } });
      fireEvent.keyDown(input, { key: "Enter" });
      const retry = await screen.findByTestId("chat-failure-retry");
      expect(retry.textContent).toMatch(label);
      unmount();
    }
  });

  // PLAN-2026-11-20 W2 — 프로필 하루 한도 실패: 프로필을 골라 같은 문장을 그 한 턴만 다른 프로필로 다시 보낸다.
  it("profile cap failure → pick a profile → [retry with another profile] resends the same message with profile_id, saving nothing", async () => {
    let turns = 0;
    callMock.mockReset();
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") return { messages: [] };
      if (cmd === "settings_get_all") return { settings: { ai_profiles: [{ id: "work", name: "회사", provider: "openai" }] } };
      if (cmd === "pet_chat") {
        if (++turns === 1) throw { code: "VALIDATION", message: "profile_cap_reached: today's AI call limit (5) for this profile is used up" };
        return { reply: "ok", action: "answer", user_created_at: "u1", assistant_created_at: "a1" };
      }
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    const input = screen.getByPlaceholderText(/Ask anything|무엇이든|Posez/);
    fireEvent.change(input, { target: { value: "hello" } });
    fireEvent.keyDown(input, { key: "Enter" });

    const retry = await screen.findByTestId("chat-failure-retry");
    expect(retry.textContent).toBe(t("search.chat_retry_other_profile"));
    fireEvent.click(await screen.findByRole("button", { name: t("settings.ai_profile_select_label") }));
    fireEvent.click(await screen.findByRole("option", { name: "회사" }));
    fireEvent.click(retry);

    await waitFor(() => expect(callMock.mock.calls.filter((c) => c[0] === "pet_chat")).toHaveLength(2));
    const second = callMock.mock.calls.filter((c) => c[0] === "pet_chat")[1][1] as Record<string, unknown>;
    expect(second.profile_id).toBe("work");
    expect(String(second.message)).toContain("hello");
    // 첫 시도는 프로필을 싣지 않았고, 설정은 저장하지 않았다.
    expect((callMock.mock.calls.filter((c) => c[0] === "pet_chat")[0][1] as Record<string, unknown>).profile_id).toBeUndefined();
    expect(callMock.mock.calls.some((c) => c[0] === "settings_set")).toBe(false);
  });

  it("a failed send shows the server-recorded failure once, without a second user row", async () => {
    let history: { messages: { role: string; text: string; created_at: string; meta?: string }[] } = {
      messages: [],
    };
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") return history;
      if (cmd === "pet_chat") {
        // Rust 가 턴 시작 때 user 행을, 실패 시 fail_text 로 실패 행을 시작 세션에 남긴 뒤 거절한다.
        history = {
          messages: [
            { role: "user", text: "hello", created_at: "u1" },
            {
              role: "assistant",
              text: "잘 안 됐어요. 잠시 뒤 다시 시도해 주세요.",
              created_at: "a1",
              meta: JSON.stringify({ failed: true }),
            },
          ],
        };
        throw { code: "IO", message: "down" };
      }
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    const input = screen.getByPlaceholderText(/Ask anything|무엇이든|Posez/);
    fireEvent.change(input, { target: { value: "hello" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(document.querySelector('[data-failed="true"]')).toBeTruthy();
    });
    expect(callMock).toHaveBeenCalledWith(
      "pet_chat",
      expect.objectContaining({
        message: "hello",
        fail_text: expect.stringMatching(/Failed|응답 실패|Échec/i),
      }),
    );
    expect(callMock.mock.calls.some(([cmd]) => cmd === "pet_chat_record_failure")).toBe(false);
    expect(document.querySelectorAll("[data-chat-bubble]").length).toBe(2);
  });

  it("stop waiting clears pending and ignores late setItems from that send", async () => {
    let resolveChat: ((value: unknown) => void) | undefined;
    callMock.mockImplementation((cmd: string) => {
      if (cmd === "pet_chat_history") return Promise.resolve({ messages: [] });
      if (cmd === "pet_chat") {
        return new Promise((resolve) => {
          resolveChat = resolve;
        });
      }
      return Promise.resolve({});
    });
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    await waitFor(() => expect(listenHandlers[PET_CHAT_UPDATED_EVENT]).toBeTruthy());
    const input = screen.getByPlaceholderText(/Ask anything|무엇이든|Posez/);
    fireEvent.change(input, { target: { value: "hi" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("chat-stop-wait")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-stop-wait"));
    expect(screen.queryByTestId("chat-stop-wait")).toBeNull();
    expect(screen.getByTestId("chat-stopped")).toBeTruthy(); // 실패가 아니라 "멈췄어요" 한 줄
    await act(async () => {
      resolveChat?.({
        reply: "late",
        action: "answer",
        hits: [],
        user_created_at: "u",
        assistant_created_at: "a",
      });
    });
    expect(screen.queryByText("late")).toBeNull();
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") {
        return {
          messages: [
            { role: "user", text: "hi", created_at: "u" },
            { role: "assistant", text: "late", created_at: "a" },
          ],
        };
      }
      return {};
    });
    listenHandlers[PET_CHAT_UPDATED_EVENT]({ payload: { reason: "append" } });
    await waitFor(() => {
      expect(screen.getByText("late")).toBeTruthy();
    });
  });

  it("restores a plan chip from history meta", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") {
        return {
          messages: [
            { role: "user", text: "정리해줘", created_at: "t1" },
            {
              role: "assistant",
              text: "정리할까요?",
              created_at: "t2",
              meta: JSON.stringify({ plan_kind: "prune_plan", plan_id: "plan-9" }),
            },
          ],
        };
      }
      return {};
    });
    render(<SidebarChat />);
    const chip = await screen.findByTestId("chat-plan-chip");
    expect(chip.textContent).toMatch(/자세히 보기|See details|Voir le détail/);
  });

  it("copies bubble text", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") {
        return { messages: [{ role: "user", text: "copy me", created_at: "t1" }] };
      }
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(screen.getByText("copy me")).toBeTruthy());
    fireEvent.contextMenu(screen.getByText("copy me"));
    fireEvent.click(screen.getByTestId("chat-menu-copy"));
    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith("copy me");
    });
  });

  it("top bar: tools · new session · history · settings · labelled edit switch (side-chat 2026-10-16)", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    expect(screen.getByTestId("chat-tools-btn")).toBeTruthy();
    expect(screen.getByTestId("chat-new-session").getAttribute("aria-label")).toMatch(
      /새 세션|New session|Nouvelle session/,
    );
    expect(screen.getByTestId("chat-history-btn")).toBeTruthy();
    fireEvent.click(screen.getByTestId("chat-settings-btn"));
    expect(callMock).toHaveBeenCalledWith("settings_window_open", { page: "ai_chat" });
    // 도구 메뉴는 포털(document.body)로 뜬다 — 사이드바 overflow 에 잘리지 않게.
    fireEvent.click(screen.getByTestId("chat-tools-btn"));
    const menu = screen.getByTestId("chat-tools-list");
    expect(menu.parentElement).toBe(document.body);
    expect(screen.queryByTestId("chat-tool-clear_session")).toBeNull();
  });

  describe("기억 추출(도구 메뉴)", () => {
    const mockHistory = (generate: () => Promise<unknown>) => {
      useSettingsStore.setState({ aiEnabled: true } as never);
      callMock.mockImplementation(async (cmd: string) => {
        if (cmd === "pet_chat_history") {
          return {
            messages: [
              { role: "user", text: "나는 디자이너야", created_at: "t1" },
              { role: "assistant", text: "반가워요", created_at: "t2" },
            ],
          };
        }
        if (cmd === "settings_get_all") return { settings: {} };
        if (cmd === "ai_generate_from_prompt") return generate();
        return {};
      });
    };
    const runExtract = async () => {
      render(<SidebarChat />);
      await waitFor(() => expect(screen.getByText("나는 디자이너야")).toBeTruthy());
      fireEvent.click(screen.getByTestId("chat-tools-btn"));
      fireEvent.click(screen.getByTestId("chat-tool-extract_memory"));
      await waitFor(() => expect(callMock).toHaveBeenCalledWith("ai_generate_from_prompt", expect.anything()));
      // 요청이 끝나고 상태가 정리될 때까지 흘려보낸다.
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    };

    it("모델 호출이 실패하면 모달을 열지 않는다 — '후보 없음' 으로 보이면 안 된다", async () => {
      mockHistory(async () => {
        throw new Error("403 forbidden");
      });
      await runExtract();
      expect(screen.queryByTestId("chat-memory-extract-modal")).toBeNull();
    });

    it("성공했지만 후보가 없으면 '후보 없음' 모달을 연다", async () => {
      mockHistory(async () => ({ generated: "[]" }));
      await runExtract();
      expect(await screen.findByTestId("chat-memory-extract-empty")).toBeTruthy();
    });

    it("후보가 있으면 체크 목록 모달을 연다", async () => {
      mockHistory(async () => ({ generated: '["사용자는 디자이너다"]' }));
      await runExtract();
      expect(await screen.findByTestId("chat-memory-extract-item-0")).toBeTruthy();
    });
  });

  it("the header has no persona button and the composer has no write switch — that lives in Settings → AI permissions", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    expect(screen.queryByTestId("chat-persona-btn")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  describe("session delete", () => {
    const sessions = [
      { id: "s-live", title: "지금", live: true, created_at: "2026-08-12T00:00:00Z", message_count: 1, preview: "p" },
      { id: "s-old", title: "옛것", live: false, created_at: "2026-08-11T00:00:00Z", message_count: 1, preview: "o" },
    ];
    const setup = (del: () => unknown) => {
      callMock.mockImplementation(async (cmd: string) => {
        if (cmd === "pet_chat_history") return { messages: [] };
        if (cmd === "pet_session_list") return { sessions };
        if (cmd === "pet_session_delete") return del();
        return {};
      });
    };
    const open = async () => {
      render(<SidebarChat />);
      await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
      fireEvent.click(screen.getByTestId("chat-history-btn"));
      await screen.findByTestId("chat-session-s-old");
    };

    it("needs a second press (the confirm state), then deletes and refreshes the list", async () => {
      setup(() => ({ was_live: false }));
      await open();
      const del = screen.getByTestId("chat-del-session-s-old");
      fireEvent.click(del);
      expect(callMock).not.toHaveBeenCalledWith("pet_session_delete", expect.anything());
      fireEvent.click(del);
      await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_session_delete", { session_id: "s-old" }));
      await waitFor(() => expect(callMock.mock.calls.filter((c) => c[0] === "pet_session_list").length).toBeGreaterThan(1));
    });

    it("the Delete key on a focused row arms it, the second press deletes", async () => {
      setup(() => ({ was_live: false }));
      await open();
      const row = screen.getByTestId("chat-session-s-old");
      row.focus();
      fireEvent.keyDown(row, { key: "Delete" });
      expect(callMock).not.toHaveBeenCalledWith("pet_session_delete", expect.anything());
      fireEvent.keyDown(row, { key: "Delete" });
      await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_session_delete", { session_id: "s-old" }));
    });

    it("a failed delete leaves the list as it was", async () => {
      setup(() => {
        throw new Error("boom");
      });
      await open();
      const del = screen.getByTestId("chat-del-session-s-old");
      fireEvent.click(del);
      fireEvent.click(del);
      await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_session_delete", { session_id: "s-old" }));
      expect(screen.getByTestId("chat-session-s-old")).toBeTruthy();
    });
  });

  it("session history shows 3 recent and opens the full list modal via more", async () => {
    const sessions = [1, 2, 3, 4, 5].map((n) => ({
      id: `s${n}`,
      title: `chat ${n}`,
      live: n === 1,
      created_at: "2026-08-12T00:00:00Z",
      message_count: 1,
      preview: `p${n}`,
    }));
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") return { messages: [] };
      if (cmd === "pet_session_list") return { sessions };
      return {};
    });
    render(<SidebarChat />);
    fireEvent.click(screen.getByTestId("chat-history-btn"));
    await waitFor(() => expect(screen.getByTestId("chat-session-s3")).toBeTruthy());
    expect(screen.queryByTestId("chat-session-s4")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-history-more"));
    const all = await screen.findByTestId("chat-history-all");
    expect(all.querySelectorAll("[data-testid^='chat-session-']").length).toBe(5);
  });

  it("searching conversations calls pet_session_search (2+ chars) and lists matched sessions with snippets; click opens that session", async () => {
    const sessions = [1, 2].map((n) => ({ id: `s${n}`, title: `chat ${n}`, live: n === 1, created_at: "2026-08-12T00:00:00Z", message_count: 1, preview: `p${n}` }));
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") return { messages: [] };
      if (cmd === "pet_session_list") return { sessions };
      if (cmd === "pet_session_search") return { hits: [{ session_id: "s2", match_count: 2, snippets: ["…제주 맛집 추천…"] }] };
      if (cmd === "pet_session_open") return { session_id: "s2", messages: [] };
      return {};
    });
    render(<SidebarChat />);
    fireEvent.click(screen.getByTestId("chat-history-btn"));
    const box = await screen.findByTestId("chat-history-search");
    fireEvent.change(box, { target: { value: "제" } });
    await new Promise((r) => setTimeout(r, 350));
    expect(callMock.mock.calls.some((c) => c[0] === "pet_session_search")).toBe(false);
    fireEvent.change(box, { target: { value: "제주" } });
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_session_search", { query: "제주" }));
    const snip = await screen.findByTestId("chat-session-snippet");
    expect(snip.textContent).toContain("제주 맛집");
    expect(screen.queryByTestId("chat-session-s1")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-session-s2"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_session_open", { session_id: "s2" }));
  });

  it("passes allow_write false when the setting is off", async () => {
    useSettingsStore.setState({ chatWriteEnabled: false });
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    const input = screen.getByPlaceholderText(/Ask anything|무엇이든|Posez/);
    fireEvent.change(input, { target: { value: "find alpha" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith(
        "pet_chat",
        expect.objectContaining({ allow_write: false }),
      );
    });
  });

  it("a create_section reply never writes on its own — even with edit-allowed on, only the chip does", async () => {
    useNotesStore.setState({
      selectNote: vi.fn().mockResolvedValue(undefined),
      activeNote: {
        note: { id: "n-active", title: "현재 노트" },
        sections: [{ id: "s", name: "Overview", body_md: "old", position: 0, kind: "text" }],
      },
    } as never);
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") return { messages: [] };
      if (cmd === "pet_chat") {
        return {
          reply: "요청을 구체화했습니다.",
          action: "create_section",
          section_title: "업무일지 템플릿",
          section_body: "# 템플릿\n- 날짜",
          hits: [],
        };
      }
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    fireEvent.change(screen.getByTestId("chat-composer-textarea"), {
      target: { value: "100줄짜리 템플릿으로 만들어줘" },
    });
    fireEvent.keyDown(screen.getByTestId("chat-composer-textarea"), { key: "Enter" });
    const chip = await screen.findByTestId("chat-insert-section");
    expect(applyChatSectionDetailedMock).not.toHaveBeenCalled();
    expect(applyChatSectionMock).not.toHaveBeenCalled();
    expect(callMock.mock.calls.some((c) => c[0] === "pet_note_create")).toBe(false);
    expect(screen.getByText("요청을 구체화했습니다.")).toBeTruthy();
    // 빠른 더블클릭은 한 번만 넣는다.
    fireEvent.click(chip);
    fireEvent.click(chip);
    await screen.findByTestId("chat-section-done");
    expect(applyChatSectionDetailedMock).toHaveBeenCalledTimes(1);
    expect(applyChatSectionDetailedMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: "업무일지 템플릿", body: "# 템플릿\n- 날짜", note_id: "n-active" }),
    );
  });
});

describe("SidebarChat section chip result", () => {
  it("after pressing the insert chip the result stays in the chip's place: added · open · undo (section_delete)", async () => {
    viewport.mobile = true;
    useNotesStore.setState({ selectNote: vi.fn().mockResolvedValue(undefined), activeNote: null } as never);
    callMock.mockReset();
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") return { messages: [] };
      if (cmd === "pet_chat") return { reply: "초안이에요", action: "create_section", section_title: "초안", section_body: "# 초안\n- a", hits: [], assistant_created_at: "a1" };
      return {};
    });
    recordSectionDoneMock.mockClear();
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    const ta = screen.getByTestId("chat-composer-textarea");
    fireEvent.change(ta, { target: { value: "초안 만들어줘" } });
    fireEvent.keyDown(ta, { key: "Enter" });
    fireEvent.click(await screen.findByTestId("chat-insert-section"));
    await screen.findByTestId("chat-section-done");
    expect(screen.queryByTestId("chat-insert-section")).toBeNull();
    expect(recordSectionDoneMock).toHaveBeenCalledWith("a1", expect.objectContaining({ sectionId: "sec-1" })); // 다시 켜도 두 번 넣지 않게(W7)
    fireEvent.click(screen.getByTestId("chat-section-undo"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("section_delete", { id: "sec-1" }));
    await screen.findByTestId("chat-insert-section");
    expect(recordSectionDoneMock).toHaveBeenLastCalledWith("a1", undefined);
  });

  it("a reopened create card keeps its body, its inserted state — and says so honestly when the body was not kept (chat-answer-ui W7)", async () => {
    const row = (created_at: string, meta: object) => ({ role: "assistant", text: "요청을 구체화했습니다.", created_at, meta: JSON.stringify({ action: "create_section", section_title: "계획", ...meta }) });
    callMock.mockReset();
    callMock.mockImplementation(async (cmd: string) => (cmd === "pet_chat_history"
      ? { messages: [row("r1", { section_body: "## 준비\n- 표" }), row("r2", { section_body: "b", section_done: { note_id: "n1", section_id: "s1" } }), row("r3", { section_outline: ["준비", "할 일"] }), row("r4", {})] }
      : {}));
    render(<SidebarChat />);
    expect(await screen.findAllByTestId("chat-insert-section")).toHaveLength(1);
    expect(screen.getAllByTestId("chat-section-done")).toHaveLength(1);
    expect(screen.getAllByTestId("chat-section-lost")).toHaveLength(2);
    expect(screen.getByText("준비 · 할 일")).toBeTruthy();
  });
});

describe("SidebarChat menu 섹션 넣기 shares the chip gate", () => {
  it("the message menu insert shows the same done + undo, survives a refetch, and cannot insert twice", async () => {
    viewport.mobile = true;
    resetChatExtrasCache();
    useNotesStore.setState({ selectNote: vi.fn().mockResolvedValue(undefined), activeNote: { note: { id: "n-1", title: "t" }, sections: [] } } as never);
    applyChatSectionDetailedMock.mockClear();
    callMock.mockReset();
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") {
        return { messages: [{ role: "user", text: "q1", created_at: "t1" }, { role: "assistant", text: "답변이에요", created_at: "t2" }] };
      }
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(screen.getByText("답변이에요")).toBeTruthy());
    const open = () => fireEvent.keyDown(screen.getByText("답변이에요").closest("[data-chat-bubble]") as HTMLElement, { key: "F10", shiftKey: true });
    open();
    fireEvent.click(screen.getByTestId("chat-menu-insert_section"));
    await screen.findByTestId("chat-section-done");
    expect(applyChatSectionDetailedMock).toHaveBeenCalledTimes(1);
    // 같은 말풍선에서 다시 메뉴로 넣어도 두 번째 삽입은 없다.
    open();
    fireEvent.click(screen.getByTestId("chat-menu-insert_section"));
    await Promise.resolve();
    expect(applyChatSectionDetailedMock).toHaveBeenCalledTimes(1);
    // 되돌리기도 같은 줄에서.
    fireEvent.click(screen.getByTestId("chat-section-undo"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("section_delete", { id: "sec-1" }));
  });
});

describe("SidebarChat message menu (W2)", () => {
  beforeEach(() => {
    viewport.mobile = true;
    callMock.mockReset();
    resetChatExtrasCache();
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") {
        return {
          messages: [
            { role: "user", text: "q1", created_at: "t1" },
            { role: "assistant", text: "a1", created_at: "t2" },
            { role: "user", text: "q2", created_at: "t3" },
            { role: "assistant", text: "a2", created_at: "t4" },
          ],
        };
      }
      if (cmd === "pet_chat_rewind") return { truncated: 1, messages: [] };
      return {};
    });
  });

  it("long-press, right-click and Shift+F10 open the same menu; click alone does not", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<SidebarChat />);
      await waitFor(() => expect(screen.getByText("a1")).toBeTruthy());
      const msg = screen.getByText("a1").closest("[data-chat-bubble]") as HTMLElement;
      fireEvent.click(msg);
      expect(screen.queryByTestId("chat-message-menu")).toBeNull();
      fireEvent.pointerDown(msg, { button: 0, clientX: 5, clientY: 5 });
      await act(async () => {
        vi.advanceTimersByTime(450);
      });
      expect(screen.getByTestId("chat-message-menu")).toBeTruthy();
      fireEvent.pointerUp(window);
      // 손을 떼면 click 이 따라온다 — 롱프레스가 삼킨다(메뉴는 그대로).
      fireEvent.click(msg);
      expect(screen.getByTestId("chat-message-menu")).toBeTruthy();
      fireEvent.keyDown(document, { key: "Escape" });
      await waitFor(() => expect(screen.queryByTestId("chat-message-menu")).toBeNull());
      fireEvent.keyDown(msg, { key: "F10", shiftKey: true });
      expect(screen.getByTestId("chat-menu-regen")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("AI menu: rewind-to-here keeps this answer and drops what follows; user menu has edit+resend", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(screen.getByText("a1")).toBeTruthy());
    fireEvent.contextMenu(screen.getByText("q1"));
    expect(screen.getByTestId("chat-menu-edit_resend")).toBeTruthy();
    expect(screen.queryByTestId("chat-menu-regen")).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.contextMenu(screen.getByText("a1"));
    expect(screen.queryByTestId("chat-menu-decision")).toBeNull(); // W5 전
    fireEvent.click(screen.getByTestId("chat-menu-rewind"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_rewind", { created_at: "t3" }));
  });

  it("hover row sits only on the last answer", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(screen.getByText("a2")).toBeTruthy());
    const rows = screen.getAllByTestId("chat-hover-row");
    expect(rows).toHaveLength(1);
    expect(rows[0].closest("[data-chat-bubble]")?.textContent).toContain("a2");
  });
});

describe("SidebarChat desktop composer (AskAi 상자)", () => {
  // 입력 상자(TipTap)는 지연 로드 — 받아 둔 뒤에는 동기로 그려진다.
  beforeAll(() => LazyChatRichComposer.preload());
  beforeEach(() => {
    viewport.mobile = false;
    callMock.mockReset();
    resetChatExtrasCache();
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") return { messages: [] };
      if (cmd === "pet_session_list") return { sessions: [] };
      if (cmd === "pet_chat") return { reply: "**답**", action: "answer" };
      return {};
    });
    useNotesStore.setState({
      selectNote: vi.fn().mockResolvedValue(undefined),
      activeNote: {
        note: { id: "n-active", title: "현재 노트" },
        sections: [{ id: "s", name: "O", body_md: "<p>본문</p>", position: 0, kind: "text" }],
      },
    } as never);
  });
  afterAll(() => {
    viewport.mobile = true;
  });

  const editorOf = () =>
    (document.querySelector(".askai-composer__editor") as unknown as { editor: import("@tiptap/react").Editor }).editor;

  it("uses the AskAi box instead of the textarea and sends on Enter with the current note", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    expect(screen.queryByTestId("chat-composer-textarea")).toBeNull();
    await act(async () => {
      editorOf().commands.insertContent("요약해");
    });
    await act(async () => {
      editorOf().view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith(
        "pet_chat",
        expect.objectContaining({ message: "요약해", active_note_id: "n-active" }),
      ),
    );
    // AI 응답은 말풍선 없이 마크다운으로.
    await waitFor(() => expect(document.querySelector(".chat-msg--assistant strong")?.textContent).toBe("답"));
    expect(rankGhosts([["다른 글", "요약해"]]).all[0]).toBe("요약해"); // 보낸 글을 배운다(W12)
  });

  it("toggling the current-note chip off stops sending its excerpt", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    fireEvent.click(screen.getByTestId("askai-ctx-body-0"));
    await act(async () => {
      editorOf().commands.insertContent("hi");
    });
    fireEvent.click(screen.getByRole("button", { name: /Send|보내기|Envoyer/ }));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat", expect.anything()));
    const args = callMock.mock.calls.find((c) => c[0] === "pet_chat")![1] as Record<string, unknown>;
    expect(args.active_note_id).toBeUndefined();
  });
});

describe("SidebarChat decisions (W5)", () => {
  const setup = (brainOn: boolean) => {
    viewport.mobile = true;
    callMock.mockReset();
    resetChatExtrasCache();
    useSettingsStore.setState({ activeWorkspaceId: "w1" } as never);
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") {
        return {
          messages: [
            { role: "user", text: "그럼 A안으로 하기로 하자", created_at: "2026-10-30T01:00:00.000Z" },
            { role: "assistant", text: "좋아요, A안으로 정리할게요.", created_at: "2026-10-30T01:00:01.000Z", meta: JSON.stringify({ hits: [{ note_id: "ev1", title: "근거", snippet: "" }] }) },
          ],
        };
      }
      if (cmd === "brain_status") return { enabled: brainOn };
      if (cmd === "chat_decision_save") return { note_id: "d1" };
      return {};
    });
  };

  it("brain on: the menu item and the detect chip both save once with evidence links", async () => {
    setup(true);
    render(<SidebarChat />);
    await waitFor(() => expect(screen.getByTestId("chat-ask-decision")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-ask-decision"));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith(
        "chat_decision_save",
        expect.objectContaining({ year: expect.any(Number), month: 10, evidence_note_ids: ["ev1"] }),
      ),
    );
    // 저장한 뒤엔 칩이 사라진다.
    await waitFor(() => expect(screen.queryByTestId("chat-ask-decision")).toBeNull());
    fireEvent.contextMenu(screen.getByText(/A안으로 정리할게요/));
    expect(screen.getByTestId("chat-menu-decision")).toBeTruthy();
  });

  it("brain off: no decision entry points", async () => {
    setup(false);
    render(<SidebarChat />);
    await waitFor(() => expect(screen.getByText(/A안으로 정리할게요/)).toBeTruthy());
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_status", { workspace_id: "w1" }));
    expect(screen.queryByTestId("chat-ask-decision")).toBeNull();
    fireEvent.contextMenu(screen.getByText(/A안으로 정리할게요/));
    expect(screen.queryByTestId("chat-menu-decision")).toBeNull();
  });
});

describe("SidebarChat step events (W3)", () => {
  beforeEach(() => {
    viewport.mobile = true;
    callMock.mockReset();
    resetChatExtrasCache();
  });

  it("shows live steps, folds them into one line on the answer, and ignores other turns' events", async () => {
    let finish: (v: unknown) => void = () => {};
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") return { messages: [] };
      if (cmd === "pet_chat") return new Promise((r) => (finish = r));
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(listenHandlers["chat-step"]).toBeTruthy());
    const input = screen.getByPlaceholderText(/Ask anything|무엇이든|Posez/);
    fireEvent.change(input, { target: { value: "일정이랑 노트 같이 봐줘" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat", expect.objectContaining({ request_id: expect.any(String) })));
    const rid = (callMock.mock.calls.find((c) => c[0] === "pet_chat")![1] as { request_id: string }).request_id;
    act(() => {
      listenHandlers["chat-step"]({ payload: { request_id: "other", step: "cap" } });
      listenHandlers["chat-step"]({ payload: { request_id: rid, step: "searching" } });
      listenHandlers["chat-step"]({ payload: { request_id: rid, step: "read", n: 1 } });
    });
    expect(screen.getByText(/읽는 중|Reading|Lecture/)).toBeTruthy();
    await act(async () => {
      listenHandlers["chat-step"]({ payload: { request_id: rid, step: "writing" } });
      listenHandlers["chat-step"]({ payload: { request_id: rid, step: "done" } });
      finish({ reply: "답", action: "answer" });
    });
    const summary = await screen.findByTestId("chat-step-summary");
    expect(summary.getAttribute("title")).toMatch(/3/); // searching·read·writing = 3단계(done 제외, 남의 cap 제외)
  });

  it("stop cancels the in-flight turn by request_id", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") return { messages: [] };
      if (cmd === "pet_chat") return new Promise(() => {});
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    const input = screen.getByPlaceholderText(/Ask anything|무엇이든|Posez/);
    fireEvent.change(input, { target: { value: "hi" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat", expect.anything()));
    const rid = (callMock.mock.calls.find((c) => c[0] === "pet_chat")![1] as { request_id: string }).request_id;
    fireEvent.click(screen.getByTestId("chat-stop-wait"));
    expect(callMock).toHaveBeenCalledWith("ai_cancel_call", { request_id: rid });
  });
});

describe("SidebarChat daily report (W6)", () => {
  it("renders the delivery card from meta.report and opens the modal with the note body + undo", async () => {
    viewport.mobile = true;
    callMock.mockReset();
    resetChatExtrasCache();
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") {
        return {
          messages: [
            {
              role: "assistant",
              text: "2026-10-30 정돈 보고",
              created_at: "t1",
              meta: JSON.stringify({ report: { run_id: "r1", note_id: "rn", date: "2026-10-30", counts: { topics: 2, links: 3, needs_review: 4 } } }),
            },
          ],
        };
      }
      if (cmd === "note_get")
        return { note: { id: "rn", title: "2026-10-30 정돈 보고", status: null }, sections: [{ body_md: "## 새 주제\n\n- 항목" }] };
      if (cmd === "brain_run_get") return { id: "r1", report: { tidy_run_ids: ["t9"], counts: { topics: 2, links: 3, needs_review: 4 } } };
      if (cmd === "brain_run_undo") return { undone: 2, conflicts: 0, unrestorable: 0, skipped: [] };
      return {};
    });
    render(<SidebarChat />);
    const card = await screen.findByTestId("chat-report-card");
    expect(card.textContent).toMatch(/4/);
    fireEvent.click(screen.getByTestId("chat-report-open"));
    await waitFor(() => expect(screen.getByText("새 주제")).toBeTruthy());
    expect((await screen.findByTestId("chat-report-modal-chips")).querySelectorAll(".bsc__chip")).toHaveLength(3); // 보고서 모달 머리도 같은 칩
    fireEvent.click(await screen.findByTestId("chat-report-undo"));
    { const bs = await screen.findAllByRole("button", { name: t("search.chat_report_undo") }); fireEvent.click(bs[bs.length - 1]); }
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_run_undo", { run_id: "t9" }));
  });
});

describe("SidebarChat report delivery card — 넘기기", () => {
  it("[넘기기]를 누르면 한 줄로 접히고 [펼치기]로 돌아온다", async () => {
    localStorage.removeItem("chat.reportsSkipped");
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history")
        return { messages: [{ role: "assistant", text: "r", created_at: "t1", meta: JSON.stringify({ report: { run_id: "rs", note_id: "rn", date: "2026-10-30", counts: { topics: 2 } } }) }] };
      return {};
    });
    render(<SidebarChat />);
    fireEvent.click(await screen.findByTestId("chat-report-skip"));
    expect(screen.getByTestId("chat-report-card").getAttribute("data-skipped")).toBe("true");
    expect(screen.queryByTestId("chat-report-chips")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-report-unskip"));
    expect(await screen.findByTestId("chat-report-chips")).toBeTruthy();
    localStorage.removeItem("chat.reportsSkipped");
  });
});

describe("SidebarChat correction signals (W7)", () => {
  const history = {
    messages: [
      { role: "user", text: "q", created_at: "t1" },
      { role: "assistant", text: "a", created_at: "t2", meta: JSON.stringify({ hits: [{ note_id: "n7", title: "T", snippet: "" }] }) },
    ],
  };
  beforeEach(() => {
    viewport.mobile = true;
    callMock.mockReset();
    resetChatExtrasCache();
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") return history;
      if (cmd === "pet_chat_rewind") return { truncated: 2, messages: [] };
      if (cmd === "pet_chat") return { reply: "again", action: "answer" };
      return {};
    });
  });

  it("thumbs-down opens reason chips and logs ids + reason only", async () => {
    render(<SidebarChat />);
    fireEvent.click(await screen.findByTestId("chat-down"));
    fireEvent.click(screen.getByTestId("chat-down-no_evidence"));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith("chat_signal_log", { kind: "chat_down", reason: "no_evidence", note_ids: ["n7"] }),
    );
    expect(screen.queryByTestId("chat-down-reasons")).toBeNull();
  });

  it("regenerating a good answer logs chat_regen with evidence ids", async () => {
    render(<SidebarChat />);
    await waitFor(() => expect(screen.getByText("a")).toBeTruthy());
    fireEvent.contextMenu(screen.getByText("a"));
    fireEvent.click(screen.getByTestId("chat-menu-regen"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("chat_signal_log", { kind: "chat_regen", note_ids: ["n7"] }));
  });
});

describe("SidebarChat regenerate keeps the original request's chips", () => {
  it("re-sends the same context chips instead of dropping them", async () => {
    viewport.mobile = true;
    callMock.mockReset();
    resetChatExtrasCache();
    const chips = [{ kind: "note", label: "여행 계획" }, { kind: "image", label: "a.png", state: "dropped" }];
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history")
        return {
          messages: [
            { role: "user", text: "요약해줘", created_at: "t1", meta: JSON.stringify({ context: chips }) },
            { role: "assistant", text: "답", created_at: "t2" },
          ],
        };
      if (cmd === "pet_chat_rewind") return { truncated: 2, messages: [] };
      if (cmd === "pet_chat") return { reply: "again", action: "answer" };
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(screen.getByText("답")).toBeTruthy());
    fireEvent.contextMenu(screen.getByText("답"));
    fireEvent.click(screen.getByTestId("chat-menu-regen"));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith("pet_chat", expect.objectContaining({ context: JSON.stringify(chips) })),
    );
  });
});

describe("SidebarChat capability notice (기능 안내)", () => {
  it("[일단 응답하기] re-asks the previous user turn with allow_model_knowledge", async () => {
    viewport.mobile = true;
    callMock.mockReset();
    resetChatExtrasCache();
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history")
        return {
          messages: [
            { role: "user", text: "오늘 정치 이슈 알려줘", created_at: "t1" },
            { role: "assistant", text: "서버 템플릿", created_at: "t2", meta: JSON.stringify({ action: "need_capability", capability: "realtime" }) },
          ],
        };
      if (cmd === "pet_chat_rewind") return { truncated: 2, messages: [] };
      if (cmd === "pet_chat") return { reply: "학습 데이터 기준", action: "answer", stale_knowledge: true };
      return {};
    });
    render(<SidebarChat />);
    fireEvent.click(await screen.findByTestId("chat-cap-answer-anyway"));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith(
        "pet_chat",
        expect.objectContaining({ message: "오늘 정치 이슈 알려줘", allow_model_knowledge: true }),
      ),
    );
    expect(await screen.findByTestId("chat-stale-badge")).toBeTruthy();
  });
});

describe("SidebarChat web search chips (PLAN-2026-11-02 W7)", () => {
  const seed = (capability: string) => {
    viewport.mobile = true;
    callMock.mockReset();
    resetChatExtrasCache();
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history")
        return {
          messages: [
            { role: "user", text: "오늘 환율 알려줘", created_at: "t1" },
            { role: "assistant", text: "서버 템플릿", created_at: "t2", meta: JSON.stringify({ action: "need_capability", capability }) },
          ],
        };
      if (cmd === "pet_chat_rewind") return { truncated: 2, messages: [] };
      if (cmd === "pet_chat") return { reply: "웹 기준 답", action: "answer" };
      return {};
    });
  };

  it("[웹에서 찾기] re-asks the previous user turn with allow_web", async () => {
    seed("realtime");
    render(<SidebarChat />);
    fireEvent.click(await screen.findByTestId("chat-cap-search-web"));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith("pet_chat", expect.objectContaining({ message: "오늘 환율 알려줘", allow_web: true })),
    );
    expect(callMock).not.toHaveBeenCalledWith("chat_signal_log", expect.anything());
  });

  it.each(["search_unconfigured", "web_off"])("%s notice is localized and its chip opens the AI settings page", async (kind) => {
    seed(kind);
    render(<SidebarChat />);
    expect(await screen.findByText(new RegExp(kind === "web_off" ? "Web search is turned off" : "isn't connected yet"))).toBeTruthy();
    expect(screen.queryByTestId("chat-cap-search-web")).toBeNull();
    fireEvent.click(await screen.findByTestId("chat-cap-web-settings"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("settings_window_open", { page: "ai" }));
  });
});

describe("ReportModal suggestion (W7)", () => {
  it("accept adds the rule line once; dismiss logs rule_dismiss with the key", async () => {
    viewport.mobile = true;
    callMock.mockReset();
    resetChatExtrasCache();
    const sg = { key: "f1:long", folder_id: "f1", reason: "long", line: "요약과 주제 문장은 짧게 쓴다." };
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history")
        return { messages: [{ role: "assistant", text: "r", created_at: "t1", meta: JSON.stringify({ report: { run_id: "r1", note_id: "rn", date: "2026-10-30", counts: {} } }) }] };
      if (cmd === "note_get") return { note: { id: "rn", title: "보고", status: null }, sections: [{ body_md: "x" }] };
      if (cmd === "brain_run_get") return { id: "r1", report: { tidy_run_ids: [], suggestion: sg } };
      if (cmd === "chat_rule_add") return { added: true };
      return {};
    });
    render(<SidebarChat />);
    fireEvent.click(await screen.findByTestId("chat-report-open"));
    fireEvent.click(await screen.findByTestId("chat-rule-add"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("chat_rule_add", { folder_id: "f1", reason: "long", key: "f1:long" }));
    expect(screen.queryByTestId("chat-report-suggestion")).toBeNull();
  });
});

describe("SidebarChat turn lifecycle (2026-10-31 fixes)", () => {
  beforeEach(() => {
    viewport.mobile = true;
    callMock.mockReset();
    emitNoticeMock.mockReset();
    resetChatExtrasCache();
    for (const key of Object.keys(listenHandlers)) delete listenHandlers[key];
  });
  const typeAndSend = (text: string) => {
    const input = screen.getByPlaceholderText(/Ask anything|무엇이든|Posez/);
    fireEvent.change(input, { target: { value: text } });
    fireEvent.keyDown(input, { key: "Enter" });
  };

  it("a session switch from another window detaches the wait without cancelling the turn", async () => {
    callMock.mockImplementation((cmd: string) => {
      if (cmd === "pet_chat_history") return Promise.resolve({ messages: [] });
      if (cmd === "pet_chat") return new Promise(() => {});
      return Promise.resolve({});
    });
    render(<SidebarChat />);
    await waitFor(() => expect(listenHandlers[PET_CHAT_UPDATED_EVENT]).toBeTruthy());
    typeAndSend("old turn");
    await waitFor(() => expect(screen.getByTestId("chat-stop-wait")).toBeTruthy());
    act(() => listenHandlers[PET_CHAT_UPDATED_EVENT]({ payload: { reason: "session" } }));
    await waitFor(() => expect(screen.queryByTestId("chat-stop-wait")).toBeNull());
    expect(callMock.mock.calls.some((c) => c[0] === "ai_cancel_call")).toBe(false);
    expect(screen.queryByTestId("chat-stopped")).toBeNull();
  });

  it("after a stop, the user row is re-read from the server so rewind hits the DB row", async () => {
    let rejectChat: ((e: unknown) => void) | undefined;
    let history = { messages: [] as { role: string; text: string; created_at: string }[] };
    callMock.mockImplementation((cmd: string) => {
      if (cmd === "pet_chat_history") return Promise.resolve(history);
      if (cmd === "pet_chat") {
        history = { messages: [{ role: "user", text: "hi", created_at: "u1" }] }; // Rust 가 턴 시작에 저장
        return new Promise((_r, rej) => {
          rejectChat = rej;
        });
      }
      if (cmd === "pet_chat_rewind") return Promise.resolve({ truncated: 1, messages: [] });
      return Promise.resolve({});
    });
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    typeAndSend("hi");
    await waitFor(() => expect(screen.getByTestId("chat-stop-wait")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-stop-wait"));
    await act(async () => {
      rejectChat?.({ code: "IO", message: "AI call was cancelled by the user" });
    });
    await waitFor(() => expect(callMock.mock.calls.filter((c) => c[0] === "pet_chat_history").length).toBe(2));
    expect(emitNoticeMock).not.toHaveBeenCalled(); // 멈춤은 실패 토스트가 아니다
    fireEvent.contextMenu(screen.getByText("hi"));
    fireEvent.click(screen.getByTestId("chat-menu-rewind"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_rewind", { created_at: "u1" }));
  });

  it("double-clicking regenerate rewinds once", async () => {
    let releaseRewind: (() => void) | undefined;
    callMock.mockImplementation((cmd: string) => {
      if (cmd === "pet_chat_history")
        return Promise.resolve({ messages: [{ role: "user", text: "q", created_at: "t1" }, { role: "assistant", text: "a", created_at: "t2" }] });
      if (cmd === "pet_chat_rewind")
        return new Promise((r) => {
          releaseRewind = () => r({ truncated: 2, messages: [] });
        });
      if (cmd === "pet_chat") return new Promise(() => {});
      return Promise.resolve({});
    });
    render(<SidebarChat />);
    await waitFor(() => expect(screen.getByText("a")).toBeTruthy());
    const regen = screen.getByRole("button", { name: /다시 생성|Regenerate|Régénérer/ });
    fireEvent.click(regen);
    fireEvent.click(regen);
    await act(async () => releaseRewind?.());
    expect(callMock.mock.calls.filter((c) => c[0] === "pet_chat_rewind")).toHaveLength(1);
  });

  it("retry regenerates the failed turn itself, and a session switch clears the failure", async () => {
    let history: { messages: { role: string; text: string; created_at: string; meta?: string }[] } = {
      messages: [{ role: "user", text: "earlier", created_at: "u0" }, { role: "assistant", text: "fine", created_at: "a0" }],
    };
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") return history;
      if (cmd === "pet_chat") {
        history = {
          messages: [
            ...history.messages,
            { role: "user", text: "hello", created_at: "u1" },
            { role: "assistant", text: "x", created_at: "a1", meta: JSON.stringify({ failed: true }) },
          ],
        };
        throw { code: "IO", message: "provider 500" };
      }
      if (cmd === "pet_chat_rewind") return { truncated: 2, messages: history.messages.slice(0, 2) };
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(screen.getByText("fine")).toBeTruthy());
    typeAndSend("hello");
    const retry = await screen.findByTestId("chat-failure-retry");
    expect(emitNoticeMock).toHaveBeenCalledTimes(1); // 진짜 실패는 한 번 알린다
    fireEvent.click(retry);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_rewind", { created_at: "u1" }));

    // 실패 줄이 남은 채 세션이 바뀌면 지운다 — 다시 시도가 새 세션의 턴을 다시 만들지 않게.
    history = { messages: [{ role: "user", text: "q", created_at: "t1" }] };
    await waitFor(() => expect(screen.queryByTestId("chat-stop-wait")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("chat-failure-retry")).toBeTruthy());
    act(() => listenHandlers[PET_CHAT_UPDATED_EVENT]({ payload: { reason: "session" } }));
    await waitFor(() => expect(screen.queryByTestId("chat-failure-retry")).toBeNull());
  });

  it("add_collect_source registers only when the chip is clicked, with the typed text", async () => {
    useSettingsStore.setState({ chatWriteEnabled: true, collectChatRegister: true });
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") return { messages: [] };
      if (cmd === "pet_chat") return { reply: "등록할까요", action: "add_collect_source", user_created_at: "u1", assistant_created_at: "a1" };
      if (cmd === "collect_source_add_nl") return { id: "s1", name: "Feed", kind: "rss" };
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
    typeAndSend("https://example.com/feed 등록해줘");
    const chip = await screen.findByTestId("chat-collect-register");
    expect(chip.textContent).toContain("https://example.com/feed");
    expect(callMock.mock.calls.some((c) => c[0] === "collect_source_add_nl")).toBe(false);
    fireEvent.click(chip);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("collect_source_add_nl", { input: "https://example.com/feed 등록해줘" }));
    expect((await screen.findByTestId("chat-collect-done")).textContent).toContain("Feed");
  });

  it("regenerating a collect turn with an attachment gives the chip only the typed part", async () => {
    useSettingsStore.setState({ chatWriteEnabled: true, collectChatRegister: true });
    const stored = "https://example.com/feed 등록해줘\n\n[첨부: a.txt]\n비밀 발췌";
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history")
        return { messages: [{ role: "user", text: stored, created_at: "t1" }, { role: "assistant", text: "등록할까요", created_at: "t2" }] };
      if (cmd === "pet_chat_rewind") return { truncated: 2, messages: [] };
      if (cmd === "pet_chat") return { reply: "등록할까요", action: "add_collect_source", user_created_at: "u2", assistant_created_at: "a2" };
      if (cmd === "collect_source_add_nl") return { id: "s1", name: "Feed", kind: "rss" };
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(screen.getByText("등록할까요")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /다시 생성|Regenerate|Régénérer/ }));
    fireEvent.click(await screen.findByTestId("chat-collect-register"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("collect_source_add_nl", { input: "https://example.com/feed 등록해줘" }));
  });
});

describe("SidebarChat schedule chip (일정 칩)", () => {
  const send = (text: string) => {
    const ta = screen.getByTestId("chat-composer-textarea");
    fireEvent.change(ta, { target: { value: text } });
    fireEvent.keyDown(ta, { key: "Enter" });
  };
  const boot = async () => {
    viewport.mobile = true;
    callMock.mockReset();
    resetChatExtrasCache();
    useSettingsStore.setState({ uiLang: "ko" });
    useNotesStore.setState({ activeNote: null, selectNote: vi.fn().mockResolvedValue(undefined) } as never);
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat_history") return { messages: [] };
      if (cmd === "pet_chat") return { reply: "알겠어요", action: "answer", hits: [] };
      if (cmd === "pet_note_create") return { note_id: "n-new", title: "팀 회의" };
      if (cmd === "folder_list") return { folders: [], notes_by_folder: {} }; // createInboxMemo 의 loadTree
      if (cmd === "settings_get_all") return { settings: {} };
      if (cmd === "note_date_add") return { id: "d-1" };
      if (cmd === "note_dates_list") return { dates: [{ id: "p-0", position: 0 }] };
      if (cmd === "timeline_routine_create") return { id: "r-1" };
      return {};
    });
    render(<SidebarChat />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("pet_chat_history", {}));
  };

  it("'반복 일정 만들어줘' → band chip; pressing it creates a timeline routine (Monday, 10:00–11:00), undo deletes it", async () => {
    envOverride.browser = false;
    try {
      await boot();
      send("매주 월요일 오전 10시 팀 회의 반복 일정 만들어줘");
      const chip = await screen.findByTestId("chat-schedule-create");
      expect(screen.getByTestId("chat-schedule-summary").textContent).toBe("팀 회의 · 매주 월 10:00–11:00");
      expect(screen.getByTestId("chat-schedule-as-event")).toBeTruthy();
      expect(callMock.mock.calls.some((c) => c[0] === "timeline_routine_create")).toBe(false); // 누르기 전엔 쓰지 않는다
      fireEvent.click(chip);
      await screen.findByTestId("chat-schedule-done");
      expect(callMock).toHaveBeenCalledWith("timeline_routine_create", { title: "팀 회의", weekday_mask: 1, start_time: "10:00", end_time: "11:00" });
      fireEvent.click(screen.getByTestId("chat-schedule-undo"));
      await waitFor(() => expect(callMock).toHaveBeenCalledWith("timeline_routine_delete", { id: "r-1" }));
      await screen.findByTestId("chat-schedule-create");
    } finally {
      envOverride.browser = undefined;
    }
  });

  it("[알림 있는 일정으로] turns the band into an event on a new inbox note", async () => {
    envOverride.browser = false;
    try {
      await boot();
      send("매주 월요일 오전 10시 팀 회의 반복 일정 만들어줘");
      fireEvent.click(await screen.findByTestId("chat-schedule-as-event"));
      await screen.findByTestId("chat-schedule-done");
      expect(callMock.mock.calls.some((c) => c[0] === "timeline_routine_create")).toBe(false);
      expect(callMock).toHaveBeenCalledWith("note_date_update", expect.objectContaining({ id: "p-0", rrule: "FREQ=WEEKLY;BYDAY=MO", start_time: "10:00", remind: true }));
    } finally {
      envOverride.browser = undefined;
    }
  });

  it("[일정 만들기] with no open note → pet_note_create, then its primary date becomes the schedule (start_time, rrule)", async () => {
    await boot();
    send("매주 월요일 오전 10시 팀 회의 등록해줘");
    const chip = await screen.findByTestId("chat-schedule-create");
    fireEvent.click(chip);
    fireEvent.click(chip); // 더블클릭은 한 번만
    await screen.findByTestId("chat-schedule-done");
    const order = callMock.mock.calls.map((c) => c[0]).filter((c) => c === "pet_note_create" || c === "note_date_add" || c === "note_date_update");
    expect(order).toEqual(["pet_note_create", "note_date_update"]);
    expect(callMock).toHaveBeenCalledWith("pet_note_create", { text: "팀 회의", title: "팀 회의" });
    expect(callMock).toHaveBeenCalledWith("note_date_update", expect.objectContaining({ id: "p-0", start_time: "10:00", rrule: "FREQ=WEEKLY;BYDAY=MO", label: null, remind: true }));
  });

  it("a search request ('어제 회의 노트 찾아줘') gets no schedule chip", async () => {
    await boot();
    send("어제 회의 노트 찾아줘");
    await screen.findByText("알겠어요");
    expect(screen.queryByTestId("chat-schedule")).toBeNull();
  });
});
