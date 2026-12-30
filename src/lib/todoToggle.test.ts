import { beforeEach, describe, expect, it, vi } from "vitest";

const log: string[] = [];
const callMock = vi.fn();
vi.mock("./invoke", () => ({
  call: (...a: unknown[]) => (log.push(String(a[0])), callMock(...a)),
  callSilent: async () => ({}),
  flushAll: async () => void log.push("flushAll"),
  registerFlush: () => () => {},
  emitNotice: () => {},
}));
import { useNotesStore } from "../stores/notes";
import { toggleTodo } from "./todoToggle";

const reloadActive = vi.fn(async () => void log.push("reloadActive"));
const selectNote = vi.fn();

beforeEach(() => {
  log.length = 0;
  vi.clearAllMocks();
  callMock.mockResolvedValue({ checked: true });
  useNotesStore.setState({ activeNote: { note: { id: "n1" } }, reloadActive, selectNote } as never);
});

describe("toggleTodo — 편집기 밖 체크의 한 길", () => {
  it("저장 대기분을 비우고 → 체크하고 → 열린 노트를 reloadActive 로 다시 읽는다(selectNote 아님)", async () => {
    expect(await toggleTodo("n1", "s1", 3, false)).toEqual({ checked: true });
    expect(log).toEqual(["flushAll", "todo_toggle", "reloadActive"]);
    expect(callMock).toHaveBeenCalledWith("todo_toggle", { note_id: "n1", section_id: "s1", line_index: 3, expected_checked: false });
    expect(selectNote).not.toHaveBeenCalled();
  });

  it("다른 노트가 열려 있으면 다시 읽지 않는다", async () => {
    await toggleTodo("n2", "s1", 0, true);
    expect(reloadActive).not.toHaveBeenCalled();
  });

  it("실패하면 던지고 다시 읽지 않는다", async () => {
    callMock.mockRejectedValue({ code: "CONFLICT" });
    await expect(toggleTodo("n1", "s1", 0, false)).rejects.toEqual({ code: "CONFLICT" });
    expect(reloadActive).not.toHaveBeenCalled();
  });
});
