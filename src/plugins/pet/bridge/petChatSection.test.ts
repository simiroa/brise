import { describe, it, expect, vi, beforeEach } from "vitest";
import { applyChatSection, applyChatSectionDetailed, applyChatSectionFromPet } from "./petChatSection";
import { applyHistory, resetChatExtrasCache } from "./petChatHistory";
import { useNotesStore } from "../../../stores/notes";
import { AI_GLOW_KEYS, useAiStore } from "../../../stores/ai";

const insertAiSection = vi.fn();
const emitNotice = vi.fn();
const createInboxMemo = vi.fn();

vi.mock("../../../lib/noteActions", () => ({
  createInboxMemo: (...args: unknown[]) => createInboxMemo(...args),
}));

vi.mock("../../../lib/aiSectionBridge", async (orig) => ({
  ...(await orig<typeof import("../../../lib/aiSectionBridge")>()),
  insertAiSection: (...args: unknown[]) => insertAiSection(...args),
}));

vi.mock("../../../lib/invoke", () => ({
  call: vi.fn(),
  callSilent: vi.fn(),
  flushAll: vi.fn(),
  registerFlush: () => () => {},
  emitNotice: (...args: unknown[]) => emitNotice(...args),
}));

describe("applyChatSection", () => {
  beforeEach(() => {
    insertAiSection.mockReset();
    emitNotice.mockReset();
    insertAiSection.mockResolvedValue({ id: "s1" });
    useNotesStore.setState({
      activeNote: { note: { id: "n1", title: "Open" } },
    } as never);
  });

  it("inserts a new section on the open note", async () => {
    await expect(
      applyChatSection({ title: "템플릿", body: "# 템플릿\n- 날짜" }),
    ).resolves.toBe(true);
    // No BUILTIN_DEFS id fits "펫/사이드바 비서" chat itself, so the raw secretary write is not
    // tagged with an ai_origin (W5) — undefined is forwarded, not a made-up id.
    expect(insertAiSection).toHaveBeenCalledWith("템플릿", "# 템플릿\n- 날짜", "n1", undefined, {
      aiOrigin: undefined,
    });
    expect(emitNotice).toHaveBeenCalled();
    // chat-answer-ui W4 — 채워진 섹션 탭이 잠깐 빛난다(열린 노트라 다시 열지 않는다).
    await vi.waitFor(() => expect(useAiStore.getState().aiGlowTargets.get(AI_GLOW_KEYS.section("s1"))).toBe("active"));
  });

  it("A3: grounds become a source line of note:// links; no grounds -> model-knowledge label", async () => {
    const B = "# 정리" + String.fromCharCode(10) + "내용";
    await applyChatSection({ body: B, aiOrigin: "chat", sources: [{ note_id: "a1", title: "부산 여행" }] });
    const body1 = insertAiSection.mock.calls[0][1] as string;
    expect(body1).toContain("[부산 여행](note://a1)");
    expect(insertAiSection.mock.calls[0][4]).toEqual({ aiOrigin: "chat" });
    await applyChatSection({ body: B, sources: [] });
    expect(insertAiSection.mock.calls[1][1] as string).toContain("No sources (model knowledge)");
    await applyChatSection({ body: B });
    expect(insertAiSection.mock.calls[2][1]).toBe(B);
  });

  it("W7: web sources join note sources as URL links; web alone is not 'model knowledge'", async () => {
    const B = "# 정리" + String.fromCharCode(10) + "내용";
    await applyChatSection({ body: B, sources: [{ note_id: "a1", title: "부산 여행" }], web_sources: [{ title: "기사 [속보]", url: "https://news.test/a" }] });
    const body = insertAiSection.mock.calls[0][1] as string;
    expect(body).toContain("[부산 여행](note://a1)");
    expect(body).toContain("[기사 속보](https://news.test/a)");
    await applyChatSection({ body: B, sources: [], web_sources: [{ title: "기사", url: "https://news.test/a" }] });
    const body2 = insertAiSection.mock.calls[1][1] as string;
    expect(body2).toContain("(https://news.test/a)");
    expect(body2).not.toContain("model knowledge");
  });

  it("A3: the new inbox memo branch gets the same source line", async () => {
    useNotesStore.setState({ activeNote: null } as never);
    createInboxMemo.mockResolvedValue({ note_id: "m1" });
    await applyChatSectionDetailed({ title: "메모", body: "내용", sources: [{ note_id: "a1", title: "원본" }] });
    expect(createInboxMemo.mock.calls[0][0]).toContain("[원본](note://a1)");
  });

  it("uses the first heading when title is missing", async () => {
    await applyChatSection({ body: "# 업무일지\n\n내용" });
    expect(insertAiSection).toHaveBeenCalledWith("업무일지", "# 업무일지\n\n내용", "n1", undefined, {
      aiOrigin: undefined,
    });
  });

  it("W5: forwards an explicit aiOrigin through to insertAiSection (generateAndInsertFillSection's fill_note tag)", async () => {
    await applyChatSection({ title: "초안", body: "# 초안\n내용", aiOrigin: "fill_note" });
    expect(insertAiSection).toHaveBeenCalledWith("초안", "# 초안\n내용", "n1", undefined, {
      aiOrigin: "fill_note",
    });
  });

  it("saves an inbox memo (not a section) when no note is open — chat create_note goes through this chip", async () => {
    useNotesStore.setState({ activeNote: null } as never);
    createInboxMemo.mockResolvedValue({ note_id: "m1", title: "메모" });
    await expect(applyChatSectionDetailed({ title: "메모", body: "x" })).resolves.toEqual({ noteId: "m1", sectionId: "", newNote: true });
    expect(createInboxMemo).toHaveBeenCalledWith("x", "메모");
    expect(insertAiSection).not.toHaveBeenCalled();
  });

  it("newNoteOnly=true ignores stale activeNote when note_id is absent (mobile chat)", async () => {
    createInboxMemo.mockReset();
    createInboxMemo.mockResolvedValue({ note_id: "m2", title: "새 메모" });
    await expect(applyChatSectionDetailed({ title: "새 메모", body: "본문", newNoteOnly: true })).resolves.toEqual({
      noteId: "m2",
      sectionId: "",
      newNote: true,
    });
    expect(createInboxMemo).toHaveBeenCalledWith("본문", "새 메모");
    expect(insertAiSection).not.toHaveBeenCalled();
  });
});

describe("applyChatSectionFromPet — 펫에서 넣은 결과가 사이드바 칩과 같은 기록을 쓴다", () => {
  beforeEach(() => {
    insertAiSection.mockReset();
    insertAiSection.mockResolvedValue({ id: "s1" });
    resetChatExtrasCache();
    useNotesStore.setState({ activeNote: { note: { id: "n1", title: "Open" } } } as never);
  });

  it("펫에서 넣은 뒤 다시 읽은 사이드바 행은 완료 상태(sectionDone)이고, 같은 말풍선은 두 번 들어가지 않는다", async () => {
    const req = { body: "# 제목 내용", created_at: "t1", request_id: "r1" };
    await expect(applyChatSectionFromPet(req)).resolves.toEqual({ request_id: "r1", done: { noteId: "n1", sectionId: "s1" } });
    const rows = applyHistory([{ role: "assistant", text: "답", created_at: "t1", meta: null } as never]);
    expect(rows[0].sectionDone).toEqual({ noteId: "n1", sectionId: "s1" });
    expect(rows[0].sectionInserted).toBe(true);
    await applyChatSectionFromPet({ ...req, request_id: "r2" });
    expect(insertAiSection).toHaveBeenCalledTimes(1);
  });

  it("실패하면 done 이 null 이고 아무것도 기록하지 않는다(롤백 — 칩은 그대로)", async () => {
    insertAiSection.mockRejectedValue(new Error("boom"));
    await expect(applyChatSectionFromPet({ body: "x", created_at: "t2", request_id: "r3" })).resolves.toEqual({ request_id: "r3", done: null });
    const rows = applyHistory([{ role: "assistant", text: "답", created_at: "t2", meta: null } as never]);
    expect(rows[0].sectionDone).toBeUndefined();
  });
});
