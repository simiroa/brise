import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

// 장기 유지 L4·R2 — 기억 후보 칩: 누를 때만 맥락에 한 줄, 되돌리면 붙이기 전 본문으로.
const callMock = vi.fn();
vi.mock("../../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
  flushAll: vi.fn(async () => {}),
  registerFlush: () => () => {},
}));

import { MemoryChips } from "./MemoryChips";

let body = "- 원래 줄";
const ctx = () => ({ workspace_id: "w", sections: [{ section: "me", body, updated_at: null }], decisions: [], rule_folders: [], wiki_index_note_id: null });

beforeEach(() => {
  body = "- 원래 줄";
  callMock.mockReset();
  callMock.mockImplementation(async (cmd: string, args: { text?: string; body?: string }) => {
    if (cmd === "notebook_context_append") body = `${body}\n- ${args.text}`;
    if (cmd === "notebook_context_set") body = args.body ?? "";
    return ctx();
  });
});

describe("MemoryChips", () => {
  it("렌더만으로는 아무것도 저장하지 않는다", () => {
    render(<MemoryChips texts={["디자이너다"]} />);
    expect(screen.getByTestId("chat-memory-add").textContent).toContain("디자이너다");
    expect(callMock).not.toHaveBeenCalled();
  });

  it("누르면 '나와 내 일'에 한 줄, 되돌리면 붙이기 전 본문으로", async () => {
    render(<MemoryChips texts={["디자이너다"]} />);
    fireEvent.click(screen.getByTestId("chat-memory-add"));
    await screen.findByTestId("chat-memory-done");
    expect(callMock).toHaveBeenCalledWith("notebook_context_append", { section: "me", text: "디자이너다" });
    fireEvent.click(screen.getByTestId("chat-memory-undo"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("notebook_context_set", { section: "me", body: "- 원래 줄" }));
    expect(await screen.findByTestId("chat-memory-add")).toBeTruthy();
  });
});
