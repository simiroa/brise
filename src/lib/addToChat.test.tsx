import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, renderHook, screen, act } from "@testing-library/react";

const emitNotice = vi.fn();
vi.mock("./invoke", () => ({ call: vi.fn(async () => ({})), callSilent: vi.fn(async () => ({})), emitNotice: (...a: unknown[]) => emitNotice(...a), flushAll: vi.fn(), registerFlush: () => () => {} }));

import { addNoteToChat, addRefToChat, dayLabel, useCanAddToChat } from "./addToChat";
import { CHAT_REFS_MAX, useChatInbox } from "./chatInbox";
import { startNoteDrag, registerNoteDropHandler, noteDropTargetProps, hoverChat, clearChatHover } from "./noteDrag";
import { useCalendarDrag } from "../components/home/calendar/useCalendarDrag";
import { BoardColumn } from "../components/home/board/BoardColumn";
import { useSearchStore } from "../stores/search";
import { useSettingsStore, normalizeFilterRoster } from "../stores/settings";
import { useUiStore } from "../stores/ui";

beforeEach(() => {
  emitNotice.mockReset();
  useChatInbox.setState({ refs: [], noteIds: [], draft: "" });
  useSearchStore.setState({ filterMode: "tree" });
  useUiStore.setState({ focusMode: false, sidebarCollapsed: false });
  useSettingsStore.setState({ aiEnabled: true, uiLang: "ko", filterRoster: normalizeFilterRoster([]) } as never);
});

describe("챗에 추가", () => {
  it("opens a closed chat and keeps only the pointer, never the value", () => {
    useUiStore.setState({ focusMode: true, sidebarCollapsed: true });
    const seq = useUiStore.getState().sidebarRevealSeq;
    addRefToChat({ t: "column", status: "done" }, "칸반 · 완료");
    expect(useSearchStore.getState().filterMode).toBe("chat");
    expect(useUiStore.getState()).toMatchObject({ focusMode: false, sidebarCollapsed: false, sidebarRevealSeq: seq + 1 });
    expect(useChatInbox.getState().refs).toEqual([{ label: "칸반 · 완료", ref: { t: "column", status: "done" }, active: true }]);
    addRefToChat({ t: "column", status: "done" }, "칸반 · 완료"); // 같은 것은 한 번
    expect(useChatInbox.getState().refs).toHaveLength(1);
  });

  it("stops at the server's limit and says so; notes and drafts queue until the composer takes them", () => {
    for (let i = 0; i < CHAT_REFS_MAX + 1; i++) addRefToChat({ t: "day", day: `2026-11-0${i + 1}` }, "날");
    expect(useChatInbox.getState().refs).toHaveLength(CHAT_REFS_MAX);
    expect(emitNotice).toHaveBeenCalledTimes(1);
    addNoteToChat("n1");
    useChatInbox.getState().put({ draft: "가" });
    useChatInbox.getState().put({ draft: "나" });
    expect(useChatInbox.getState().take()).toEqual({ noteIds: ["n1"], draft: "가\n나" });
    expect(useChatInbox.getState().take()).toEqual({ noteIds: [], draft: "" });
  });

  it("is not offered when the chat view is off", () => {
    expect(renderHook(() => useCanAddToChat()).result.current).toBe(true);
    useSettingsStore.setState({ aiEnabled: false } as never);
    expect(renderHook(() => useCanAddToChat()).result.current).toBe(false);
  });

  it("day label follows the app language", () => {
    expect(dayLabel("2026-11-28")).toBe("11월 28일");
  });
});

describe("챗 위에 놓기", () => {
  const chat = document.createElement("div");
  Object.entries(noteDropTargetProps("chat:list")).forEach(([k, v]) => chat.setAttribute(k, v));
  const other = document.createElement("div");
  Object.entries(noteDropTargetProps("folder:f1")).forEach(([k, v]) => other.setAttribute(k, v));
  let under: Element | null = null;
  beforeEach(() => {
    document.body.append(chat, other);
    document.elementFromPoint = () => under;
  });
  const gesture = (opts: Parameters<typeof startNoteDrag>[3]) => {
    startNoteDrag({ button: 0, clientX: 0, clientY: 0 } as never, "", "작성중", opts);
    fireEvent.pointerMove(window, { clientX: 30, clientY: 30 });
    fireEvent.pointerUp(window, { clientX: 30, clientY: 30 });
  };

  it("a board column drag means something only on the chat — and never reaches note drop handlers", () => {
    const onChatDrop = vi.fn();
    const notes = vi.fn();
    const off = registerNoteDropHandler(notes);
    under = other;
    gesture({ onChatDrop });
    expect([onChatDrop.mock.calls.length, notes.mock.calls.length]).toEqual([0, 0]);
    under = chat;
    gesture({ onChatDrop });
    expect([onChatDrop.mock.calls.length, notes.mock.calls.length]).toEqual([1, 0]);
    off();
  });

  it("a chat row nudged inside the chat does not attach itself", () => {
    const notes = vi.fn();
    const off = registerNoteDropHandler(notes);
    under = chat;
    gesture({ skipTarget: "chat:list" });
    expect(notes).not.toHaveBeenCalled();
    gesture({});
    expect(notes).toHaveBeenCalledWith("", "chat:list", 30, 30, undefined, undefined);
    off();
  });

  it("calendar: releasing over the chat adds the pressed day and makes no range; elsewhere the range still works", () => {
    const onPick = vi.fn();
    const onRange = vi.fn();
    const onChat = vi.fn();
    const { result } = renderHook(() => useCalendarDrag(onPick, onRange, onChat));
    const press = () => act(() => result.current.onCellPointerDown("2026-11-28", { button: 0, preventDefault() {} } as never));
    under = chat;
    press();
    act(() => result.current.onCellPointerEnter("2026-11-27"));
    act(() => void fireEvent.pointerMove(window, { clientX: 5, clientY: 5 }));
    expect(chat.classList.contains("note-drop-over")).toBe(true);
    act(() => void fireEvent.pointerUp(window, { clientX: 5, clientY: 5 }));
    expect(onChat.mock.calls).toEqual([["2026-11-28"]]);
    expect([onPick.mock.calls.length, onRange.mock.calls.length]).toEqual([0, 0]);
    expect(chat.classList.contains("note-drop-over")).toBe(false);
    under = null;
    press();
    act(() => result.current.onCellPointerEnter("2026-11-27"));
    act(() => void fireEvent.pointerUp(window, { clientX: 5, clientY: 5 }));
    expect(onRange.mock.calls).toEqual([["2026-11-27", "2026-11-28"]]);
  });

  it("hoverChat answers for the chat only", () => {
    under = other;
    expect(hoverChat(1, 1)).toBe(false);
    under = chat;
    expect(hoverChat(1, 1)).toBe(true);
    clearChatHover();
  });
});

describe("칸반 열 머리 메뉴", () => {
  it("right-click on the column header adds that column", () => {
    const col = { status: null, status_label: null, notes: [] };
    render(
      <BoardColumn
        {...({ col, selectedIds: new Set(), onPruneSelection() {}, onSelect() {}, onMarqueeSelect() {}, onClearSelection() {}, onContextMenu() {}, onOpen() {}, onToggleTodo() {}, onDragStartCollapse() {}, searchHits: null, folders: [], statuses: [], expandedIds: new Set() } as never as React.ComponentProps<typeof BoardColumn>)}
      />,
    );
    fireEvent.contextMenu(screen.getByTestId("board-column-header"), { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByTestId("board-column-add-chat"));
    expect(useChatInbox.getState().refs[0].ref).toEqual({ t: "column", status: null });
    expect(useSearchStore.getState().filterMode).toBe("chat");
  });
});
