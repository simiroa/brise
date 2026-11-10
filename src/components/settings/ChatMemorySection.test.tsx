import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ChatMemorySection } from "./ChatMemorySection";
import { useSettingsStore } from "../../stores/settings";

// 장기 유지 L4 — 챗 기억 칸은 자동 추출 토글 + "AI 가 기억하는 것" 모달을 여는 줄 하나.
const callMock = vi.fn();
vi.mock("../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
  flushAll: vi.fn().mockResolvedValue(undefined),
  registerFlush: vi.fn(),
}));

const CTX = {
  workspace_id: "w",
  sections: [
    { section: "me", body: "- 고양이를 키움", updated_at: null },
    { section: "standards", body: "", updated_at: null },
    { section: "ongoing", body: "", updated_at: null },
  ],
  decisions: [],
  rule_folders: [],
  wiki_index_note_id: null,
};

describe("ChatMemorySection", () => {
  beforeEach(() => {
    callMock.mockReset();
    callMock.mockImplementation(async (cmd: string, args?: { section?: string; body?: string }) => {
      if (cmd === "notebook_context_get") return CTX;
      if (cmd === "notebook_context_set") return { ...CTX, sections: CTX.sections.map((s) => (s.section === args?.section ? { ...s, body: args?.body ?? "" } : s)) };
      return {};
    });
    useSettingsStore.setState({ aiChatMemory: true, uiLang: "ko" } as never);
  });

  it("토글과 맥락 열기 줄만 있다 — 옛 기억 목록·입력은 없다", () => {
    render(<ChatMemorySection />);
    expect(screen.getByTestId("settings-ai-chat-memory-toggle")).toBeTruthy();
    expect(screen.getByTestId("settings-open-context")).toBeTruthy();
    expect(screen.queryByTestId("settings-chat-memory-input")).toBeNull();
  });

  it("열면 노트북 맥락을 읽어 칸에 보이고, 고친 칸은 포커스를 잃을 때 저장한다", async () => {
    render(<ChatMemorySection />);
    fireEvent.click(screen.getByTestId("settings-open-context"));
    const me = (await screen.findByTestId("context-me")) as HTMLTextAreaElement;
    await waitFor(() => expect(me.value).toBe("- 고양이를 키움"));
    fireEvent.change(me, { target: { value: "- 고양이를 키움\n- 커피를 좋아함" } });
    fireEvent.blur(me);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("notebook_context_set", { section: "me", body: "- 고양이를 키움\n- 커피를 좋아함" }));
  });

  it("음성 — 바꾸지 않은 칸은 저장하지 않는다", async () => {
    render(<ChatMemorySection />);
    fireEvent.click(screen.getByTestId("settings-open-context"));
    const me = (await screen.findByTestId("context-me")) as HTMLTextAreaElement;
    await waitFor(() => expect(me.value).toBe("- 고양이를 키움"));
    fireEvent.blur(me);
    expect(callMock).not.toHaveBeenCalledWith("notebook_context_set", expect.anything());
  });
});
