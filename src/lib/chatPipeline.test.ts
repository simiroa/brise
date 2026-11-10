import { describe, it, expect, beforeEach, vi, type Mock } from "vitest";
import { runChatPipeline, registerCollectFromChat } from "./chatPipeline";
import { call, callSilent } from "./invoke";
import { applyChatSection } from "../plugins/pet/bridge/petChatSection";
import { useSettingsStore } from "../stores/settings";
import { t } from "../i18n/t";

vi.mock(import("./invoke"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    call: vi.fn(),
    callSilent: vi.fn(),
    emitNotice: vi.fn(),
  };
});

vi.mock("./chatMemoryExtractor", () => ({
  extractChatMemoryCandidates: vi.fn(async () => []),
}));

vi.mock("../plugins/pet/bridge/petChatSection", () => ({
  applyChatSection: vi.fn(),
}));

vi.mock("../plugins/pet/bridge/petChatHistory", () => ({
  rememberChatExtras: vi.fn(),
}));

describe("runChatPipeline", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsStore.setState({ collectChatRegister: false });
  });

  it("sends allow_model_knowledge only when asked and maps capability / stale_knowledge", async () => {
    const base = {
      composed: "오늘 뉴스",
      allowWrite: false,
      userItem: { role: "user" as const, text: "오늘 뉴스", createdAt: "t" },
      failText: "Failed",
      savedText: "Saved",
      isAborted: () => false,
      onNotice: vi.fn(),
    };
    (callSilent as Mock).mockResolvedValueOnce({ reply: "안내", action: "need_capability", capability: "realtime" });
    const first = await runChatPipeline(base);
    expect((callSilent as Mock).mock.calls[0][1]).not.toHaveProperty("allow_model_knowledge");
    expect(first.type === "success" && first.assistantItem.capability).toBe("realtime");

    (callSilent as Mock).mockResolvedValueOnce({ reply: "답", action: "answer", stale_knowledge: true });
    const second = await runChatPipeline({ ...base, allowModelKnowledge: true });
    expect((callSilent as Mock).mock.calls[1][1]).toMatchObject({ allow_model_knowledge: true });
    expect(second.type === "success" && second.assistantItem.staleKnowledge).toBe(true);
  });

  it("sends allow_web only when asked and maps web_sources", async () => {
    const base = {
      composed: "오늘 환율",
      allowWrite: false,
      userItem: { role: "user" as const, text: "오늘 환율", createdAt: "t" },
      failText: "Failed",
      savedText: "Saved",
      isAborted: () => false,
      onNotice: vi.fn(),
    };
    (callSilent as Mock).mockResolvedValueOnce({ reply: "r", action: "answer" });
    await runChatPipeline(base);
    expect((callSilent as Mock).mock.calls[(callSilent as Mock).mock.calls.length - 1][1]).not.toHaveProperty("allow_web");
    (callSilent as Mock).mockResolvedValueOnce({ reply: "r", action: "create_section", web_sources: [{ title: "기사", url: "https://news.test/a" }] });
    const r = await runChatPipeline({ ...base, allowWeb: true });
    expect((callSilent as Mock).mock.calls[(callSilent as Mock).mock.calls.length - 1][1]).toMatchObject({ allow_web: true });
    expect(r.type === "success" && r.assistantItem.webSources).toEqual([{ title: "기사", url: "https://news.test/a" }]);
  });

  it("maps result views onto the assistant item (the numbers come from the tool, untouched)", async () => {
    const views = [{ tool: "tag_counts", data: { tags: [{ tag: "여행", count: 3 }] } }];
    (callSilent as Mock).mockResolvedValueOnce({ reply: "여행이 가장 많아요", action: "answer", views });
    const r = await runChatPipeline({
      composed: "태그",
      allowWrite: false,
      userItem: { role: "user", text: "태그", createdAt: "t" },
      failText: "F",
      savedText: "S",
      isAborted: () => false,
      onNotice: vi.fn(),
    });
    expect(r.type === "success" && r.assistantItem.views).toEqual(views);
    (callSilent as Mock).mockResolvedValueOnce({ reply: "x", action: "answer" });
    const none = await runChatPipeline({ composed: "a", allowWrite: false, userItem: { role: "user", text: "a", createdAt: "t" }, failText: "F", savedText: "S", isAborted: () => false, onNotice: vi.fn() });
    expect(none.type === "success" && none.assistantItem.views).toBeUndefined();
  });

  it("attaches a deterministic schedule draft from the typed text only — even on a need_capability reply, never for empty text", async () => {
    useSettingsStore.setState({ uiLang: "ko" });
    const base = {
      composed: "내일 오전 10시 회의 일정 잡아줘\n\n[첨부: 오늘 회의.txt]\n내일 오후 2시 점검 등록",
      allowWrite: false,
      userItem: { role: "user" as const, text: "x", createdAt: "t" },
      failText: "Failed",
      savedText: "Saved",
      isAborted: () => false,
      onNotice: vi.fn(),
    };
    (callSilent as Mock).mockResolvedValue({ reply: "안내", action: "need_capability", capability: "realtime" });
    const withDraft = await runChatPipeline({ ...base, typed: "내일 오전 10시 회의 일정 잡아줘" });
    expect(withDraft.type === "success" && withDraft.assistantItem.scheduleDraft).toMatchObject({ title: "회의", startTime: "10:00", kind: "event" });
    const empty = await runChatPipeline({ ...base, typed: "" });
    expect(empty.type === "success" && empty.assistantItem.scheduleDraft).toBeUndefined();
    const plain = await runChatPipeline({ ...base, typed: "어제 회의 노트 찾아줘" });
    expect(plain.type === "success" && plain.assistantItem.scheduleDraft).toBeUndefined();
  });

  it("should successfully run the pipeline and return success result", async () => {
    (callSilent as Mock).mockResolvedValueOnce({
      reply: "Hello there!",
      user_created_at: "2023-01-01T00:00:00Z",
      assistant_created_at: "2023-01-01T00:00:01Z",
    });

    const userItem = { role: "user" as const, text: "Hi", createdAt: "2023-01-01" };

    const result = await runChatPipeline({
      composed: "Hi",
      allowWrite: false,
      userItem,
      failText: "Failed",
      savedText: "Saved",
      isAborted: () => false,
      onNotice: vi.fn(),
    });

    expect(result.type).toBe("success");
    if (result.type === "success") {
      expect(result.assistantItem.text).toBe("Hello there!");
      expect(result.stampedUser.createdAt).toBe("2023-01-01T00:00:00Z");
    }
  });

  it("never writes on create_section — it only carries the section for the click-to-insert chip", async () => {
    (callSilent as Mock).mockImplementation(async (cmd: string) => {
      if (cmd === "pet_chat") {
        return { reply: "saved", action: "create_section", section_title: "제목", section_body: "본문" };
      }
      throw new Error(`unexpected ${cmd}`);
    });
    const result = await runChatPipeline({
      composed: "memo",
      allowWrite: true,
      userItem: { role: "user" as const, text: "memo", createdAt: "t" },
      failText: "Failed",
      savedText: "Saved",
      isAborted: () => false,
      onNotice: vi.fn(),
      activeNoteId: "n1",
    });
    expect((callSilent as Mock).mock.calls.some((c) => c[0] === "pet_note_create")).toBe(false);
    expect(applyChatSection).not.toHaveBeenCalled();
    expect(result.type).toBe("success");
    if (result.type === "success") {
      expect(result.assistantItem.sectionBody).toBe("본문");
      expect(result.assistantItem.sectionInserted).toBeUndefined();
    }
  });

  describe("evidence cards (Rust RAG hits) — one pet_chat per turn", () => {
    const run = (composed: string, extra: Partial<Parameters<typeof runChatPipeline>[0]> = {}) =>
      runChatPipeline({
        composed,
        allowWrite: false,
        userItem: { role: "user" as const, text: composed, createdAt: "t" },
        failText: "Failed",
        savedText: "Saved",
        isAborted: () => false,
        onNotice: vi.fn(),
        ...extra,
      });
    const invokedCommands = () => [
      ...(call as Mock).mock.calls.map((c) => c[0]),
      ...(callSilent as Mock).mock.calls.map((c) => c[0]),
    ];

    it("sends exactly one pet_chat and no search_notes / synonym LLM call", async () => {
      (callSilent as Mock).mockResolvedValueOnce({ reply: "그런 내용은 없었어요", hits: [] });

      const composed = "내가 프랑스 혁명 관련해서 뭐 적었지";
      const result = await run(composed);

      expect(result.type).toBe("success");
      const cmds = invokedCommands();
      expect(cmds.filter((c) => c === "pet_chat")).toHaveLength(1);
      expect(cmds).not.toContain("search_notes");
      expect(cmds).not.toContain("ai_generate_from_prompt");
      // 사용자 문장 그대로 — 예전 [참고할 노트 검색 결과] 블록을 더는 붙이지 않는다.
      const petChatCall = (callSilent as Mock).mock.calls.find((c) => c[0] === "pet_chat");
      expect(petChatCall![1].message).toBe(composed);
    });

    it("passes show_evidence: true for a question-word message", async () => {
      (callSilent as Mock).mockResolvedValueOnce({ reply: "찾아봤어요", hits: [] });
      await run("내가 프랑스 혁명 관련해서 뭐 적었지");
      const petChatCall = (callSilent as Mock).mock.calls.find((c) => c[0] === "pet_chat");
      expect(petChatCall![1].show_evidence).toBe(true);
    });

    it.each(["안녕", "고마워"])("passes show_evidence: false for a plain greeting (%s)", async (composed) => {
      (callSilent as Mock).mockResolvedValueOnce({ reply: "안녕하세요!", hits: [] });
      const result = await run(composed);
      const petChatCall = (callSilent as Mock).mock.calls.find((c) => c[0] === "pet_chat");
      expect(petChatCall![1].show_evidence).toBe(false);
      expect(result.type).toBe("success");
    });

    it("passes show_evidence: false when the caller turns evidence off, even for a question", async () => {
      (callSilent as Mock).mockResolvedValueOnce({ reply: "음", hits: [] });
      await run("뭐 적었지", { showEvidence: false });
      const petChatCall = (callSilent as Mock).mock.calls.find((c) => c[0] === "pet_chat");
      expect(petChatCall![1].show_evidence).toBe(false);
    });

    it("builds the cards from res.hits", async () => {
      const hits = [{ note_id: "n1", title: "프랑스 혁명 정리", snippet: "1789년 여름 파리에서" }];
      (callSilent as Mock).mockResolvedValueOnce({ reply: "정리해 두셨어요", action: "answer", hits });
      const result = await run("내가 프랑스 혁명 관련해서 뭐 적었지");
      expect(result.type).toBe("success");
      if (result.type === "success") {
        expect(result.assistantItem.hits).toEqual(hits);
      }
    });

    it("leaves hits undefined when res.hits is empty", async () => {
      (callSilent as Mock).mockResolvedValueOnce({ reply: "없어요", action: "answer", hits: [] });
      const result = await run("뭐 적었지");
      if (result.type === "success") {
        expect(result.assistantItem.hits).toBeUndefined();
      }
    });
  });

  describe("add_collect_source — writes only on chip click (GRILL 원칙 1)", () => {
    const typed = "https://example.com/feed 등록해줘";
    const run = (allowWrite: boolean) =>
      runChatPipeline({
        composed: `${typed}\n\n[첨부: a.txt]\n비밀 발췌`,
        typed,
        allowWrite,
        userItem: { role: "user" as const, text: typed, createdAt: "t" },
        failText: "Failed",
        savedText: "Saved",
        isAborted: () => false,
        onNotice: vi.fn(),
      });

    it("never registers from the model's action — it only carries the typed text for the chip", async () => {
      useSettingsStore.setState({ collectChatRegister: true });
      (callSilent as Mock).mockResolvedValueOnce({ reply: "등록할게요", action: "add_collect_source" });
      const result = await run(true);
      expect((callSilent as Mock).mock.calls.map((c) => c[0])).toEqual(["pet_chat"]);
      expect(result.type).toBe("success");
      if (result.type === "success") {
        expect(result.assistantItem.collectInput).toBe(typed); // 첨부 발췌 없이
        expect(result.assistantItem.text).toBe("등록할게요");
      }
    });

    it.each([
      [false, true],
      [true, false],
    ])("shows the guidance and no chip when a gate is off (write=%s, register=%s)", async (write, register) => {
      useSettingsStore.setState({ collectChatRegister: register });
      (callSilent as Mock).mockResolvedValueOnce({ reply: "등록할게요", action: "add_collect_source" });
      const result = await run(write);
      if (result.type !== "success") throw new Error(result.type);
      expect(result.assistantItem.collectInput).toBeUndefined();
      expect(result.assistantItem.text).toBe(t("search.chat_collect_register_disabled"));
    });

    it("chip click: re-checks both gates at click time", async () => {
      useSettingsStore.setState({ collectChatRegister: true, chatWriteEnabled: false });
      expect(await registerCollectFromChat(typed)).toBe(t("search.chat_collect_register_disabled"));
      expect(callSilent as Mock).not.toHaveBeenCalled();
    });

    it("calls collect_source_add_nl with the raw user text when both gates are on", async () => {
      // 칩을 누른 순간 — 입력은 "https://example.com/feed 등록해줘"(친 글 그대로, 첨부 발췌 없음).
      useSettingsStore.setState({ collectChatRegister: true, chatWriteEnabled: true });
      (callSilent as Mock).mockResolvedValueOnce({ id: "s", name: "Example Feed", kind: "rss" });
      expect(await registerCollectFromChat(typed)).toBe(t("search.chat_collect_registered", { name: "Example Feed" }));
      expect(callSilent as Mock).toHaveBeenCalledWith("collect_source_add_nl", { input: "https://example.com/feed 등록해줘" });
      expect(callSilent as Mock).not.toHaveBeenCalledWith("collect_source_run_now", expect.anything());
    });

    it("chip click: registers the typed text and runs a local kind now", async () => {
      useSettingsStore.setState({ collectChatRegister: true, chatWriteEnabled: true });
      (callSilent as Mock).mockImplementation(async (cmd: string) => {
        if (cmd === "collect_source_add_nl") return { id: "src-1", name: "클로드 대화", kind: "claude_prompts" };
        if (cmd === "collect_source_run_now") return { ok: true, added: 3, error: null };
        throw new Error(`unexpected ${cmd}`);
      });
      expect(await registerCollectFromChat(typed)).toBe(t("search.chat_collect_registered_and_ran", { name: "클로드 대화", n: 3 }));
      expect(callSilent as Mock).toHaveBeenCalledWith("collect_source_add_nl", { input: typed });
    });

    it("chip click: a rejected registration shows the reason", async () => {
      useSettingsStore.setState({ collectChatRegister: true, chatWriteEnabled: true });
      (callSilent as Mock).mockRejectedValueOnce({ message: "no URL found" });
      expect(await registerCollectFromChat(typed)).toBe(t("search.chat_collect_register_failed", { error: "no URL found" }));
    });
  });

  describe("failure surfacing", () => {
    const run = (onNotice = vi.fn()) =>
      runChatPipeline({
        composed: "hi",
        allowWrite: false,
        userItem: { role: "user" as const, text: "hi", createdAt: "t" },
        failText: "Failed",
        savedText: "Saved",
        isAborted: () => false,
        onNotice,
      });

    it("a stop (CALL_CANCELLED) is not a failure — no toast, no history refetch", async () => {
      (callSilent as Mock).mockRejectedValueOnce({ code: "IO", message: "AI call was cancelled by the user" });
      const onNotice = vi.fn();
      expect((await run(onNotice)).type).toBe("aborted");
      expect(onNotice).not.toHaveBeenCalled();
      expect((callSilent as Mock).mock.calls.map((c) => c[0])).toEqual(["pet_chat"]);
    });

    it("a real failure notifies once and recovers from history", async () => {
      (callSilent as Mock).mockRejectedValueOnce({ code: "IO", message: "provider 500" });
      (callSilent as Mock).mockResolvedValueOnce({ messages: [] });
      const onNotice = vi.fn();
      expect((await run(onNotice)).type).toBe("recovered");
      expect(onNotice).toHaveBeenCalledTimes(1);
    });
  });
});
