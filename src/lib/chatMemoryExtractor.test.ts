import { describe, it, expect, vi, beforeEach } from "vitest";
import { useSettingsStore } from "../stores/settings";
import { extractChatMemoryCandidates, proposeChatMemories, saveChatMemories } from "./chatMemoryExtractor";

// 노트북 맥락(장기 유지 L4·R2) — 턴마다 추출은 후보만(저장 없음), 저장은 notebook_context_append 한 줄씩.
const callMock = vi.fn();

const AI_SETTINGS_RESPONSE = {
  settings: { ai_provider: "ollama", ai_endpoint: "http://localhost:11434", ai_api_key: "", ai_model: "llama3" },
};

vi.mock("./invoke", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./invoke")>();
  return {
    ...actual,
    call: (...args: unknown[]) => callMock(...args),
    callSilent: (...args: unknown[]) => callMock(...args),
  };
});

const reportFallbackMock = vi.fn();
vi.mock("./diag", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./diag")>()),
  reportFallback: (...args: unknown[]) => reportFallbackMock(...args),
}));

function ctx(me: string) {
  return { workspace_id: "w", sections: [{ section: "me", body: me, updated_at: null }, { section: "standards", body: "", updated_at: null }, { section: "ongoing", body: "", updated_at: null }], decisions: [], rule_folders: [], wiki_index_note_id: null };
}

/** 커맨드별 응답 — `me` 는 맥락 "나와 내 일" 본문(append 가 줄을 덧붙인다). */
function mockAll(gen: () => Promise<unknown>, me = "") {
  let body = me;
  callMock.mockImplementation((cmd: string, args?: { text?: string }) => {
    if (cmd === "settings_get_all") return Promise.resolve(AI_SETTINGS_RESPONSE);
    if (cmd === "ai_generate_from_prompt") return gen();
    if (cmd === "notebook_context_get") return Promise.resolve(ctx(body));
    if (cmd === "notebook_context_append") {
      const line = `- ${args?.text}`;
      if (!body.split("\n").includes(line)) body = body ? `${body}\n${line}` : line;
      return Promise.resolve(ctx(body));
    }
    return Promise.resolve({ ok: true });
  });
}

const cmds = () => callMock.mock.calls.map((c) => c[0]);

describe("chatMemoryExtractor — 노트북 맥락", () => {
  beforeEach(() => {
    callMock.mockReset();
    reportFallbackMock.mockClear();
    useSettingsStore.setState({ aiEnabled: true, aiChatMemory: true });
  });

  it("턴 추출은 후보만 돌려주고 저장하지 않는다(R2), 이미 맥락에 있는 문장은 뺀다", async () => {
    mockAll(async () => ({ generated: '["사용자는 디자이너다", "고양이를 키운다"]' }), "- 고양이를 키운다");
    const out = await extractChatMemoryCandidates({ userText: "나는 디자이너야", assistantText: "좋네요" });
    expect(out).toEqual(["사용자는 디자이너다"]);
    expect(cmds()).not.toContain("notebook_context_append");
    expect(cmds()).not.toContain("settings_set");
  });

  it("음성 — 토글이 꺼져 있거나 1인칭이 아니면 모델을 부르지 않는다", async () => {
    mockAll(async () => ({ generated: '["x"]' }));
    useSettingsStore.setState({ aiChatMemory: false });
    expect(await extractChatMemoryCandidates({ userText: "나는 디자이너야", assistantText: "" })).toEqual([]);
    useSettingsStore.setState({ aiChatMemory: true });
    expect(await extractChatMemoryCandidates({ userText: "날씨 어때?", assistantText: "" })).toEqual([]);
    expect(cmds()).not.toContain("ai_generate_from_prompt");
  });

  it("모델 실패는 조용히 진단만, 빈 후보", async () => {
    mockAll(async () => {
      throw new Error("boom");
    });
    expect(await extractChatMemoryCandidates({ userText: "나는 디자이너야", assistantText: "" })).toEqual([]);
    expect(reportFallbackMock).toHaveBeenCalledWith("chat", "memory_extraction_failed", expect.any(String));
  });

  it("저장 = 고른 섹션 끝에 한 줄씩, 늘어난 줄 수와 붙이기 전 본문(되돌리기용)을 돌려준다", async () => {
    mockAll(async () => ({}), "- 원래 줄");
    const r = await saveChatMemories(["새 기억", "원래 줄"], "me");
    expect(r).toEqual({ added: 1, before: "- 원래 줄" });
    expect(callMock).toHaveBeenCalledWith("notebook_context_append", { section: "me", text: "새 기억" });
  });

  it("이 대화 정리 후보도 맥락에 이미 있는 문장은 뺀다", async () => {
    mockAll(async () => ({ generated: '["서울에 산다", "커피를 좋아한다"]' }), "- 서울에 산다");
    const out = await proposeChatMemories([{ role: "user", text: "나는 서울에 살고 커피를 좋아해" }]);
    expect(out).toEqual(["커피를 좋아한다"]);
  });
});
