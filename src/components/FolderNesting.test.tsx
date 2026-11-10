// 하위 폴더(1단 중첩) UI — 폴더 컨텍스트 메뉴의 "다른 폴더 안으로…/밖으로 빼기"와 폴더 설정의 상위 폴더 칸 (PLAN-2026-10-29-subfolders S4).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const callMock = vi.fn();
vi.mock("../lib/invoke", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/invoke")>();
  return {
    ...actual,
    call: (...args: unknown[]) => callMock(...args),
    callSilent: (...args: unknown[]) => callMock(...args),
    flushAll: vi.fn(async () => {}),
    emitNotice: vi.fn(),
  };
});

import { ContextMenu } from "./ContextMenu";
import { FolderOrganizeModal } from "./FolderOrganizeModal";
import { useUiStore } from "../stores/ui";
import { useNotesStore } from "../stores/notes";
import { useSettingsStore } from "../stores/settings";
import type { Folder } from "../lib/commands.gen";

const folder = (id: string, name: string, parent_id: string | null = null): Folder => ({
  id, workspace_id: "ws", name, position: 0, is_open: true, note_count: 0, color_hue: null, icon: null, rules: null,
  search_excluded: false, ai_excluded: false, parent_id,
});

const loadTree = vi.fn(async () => {});

function setUp(folders: Folder[], inboxId: string | null = null) {
  useNotesStore.setState({ folders, noteIndex: new Map(), notesByFolder: {}, activeNote: null, inboxId, loadTree } as never);
}

beforeEach(() => {
  callMock.mockReset();
  loadTree.mockClear();
  callMock.mockImplementation((cmd: string) => (cmd === "note_query" ? Promise.resolve({ notes: [], total: 0 }) : Promise.resolve({})));
  useUiStore.setState({ ctxOpen: null, folderFilesOpen: null });
  useSettingsStore.setState({ aiEnabled: false, uiLang: "ko" });
});

describe("폴더 컨텍스트 메뉴 — 다른 폴더 안으로 / 밖으로 빼기", () => {
  it("최상위 폴더: '안으로' 는 있고 '밖으로 빼기' 는 없다. 후보는 다른 최상위 폴더뿐(미분류·자기 제외)", async () => {
    setUp([folder("a", "A"), folder("b", "B"), folder("inbox", "Inbox")], "inbox");
    useUiStore.getState().openCtx("a", 10, 10);
    render(<ContextMenu />);
    expect(screen.queryByTestId("ctx-folder-move-out")).toBeNull();
    fireEvent.click(screen.getByTestId("ctx-folder-move-into"));
    expect(await screen.findByText("B")).toBeTruthy();
    expect(screen.queryByText("Inbox")).toBeNull();
    fireEvent.click(screen.getByText("B"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("folder_set_parent", { id: "a", parent_id: "b" }));
    await waitFor(() => expect(loadTree).toHaveBeenCalled());
  });

  it("하위 폴더: '밖으로 빼기' 가 parent_id null 로 부르고, 안으로 후보에서 지금 부모는 빠진다", async () => {
    setUp([folder("a", "A"), folder("c", "C", "a"), folder("b", "B")]);
    useUiStore.getState().openCtx("c", 10, 10);
    render(<ContextMenu />);
    fireEvent.click(screen.getByTestId("ctx-folder-move-out"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("folder_set_parent", { id: "c", parent_id: null }));
  });

  it("하위 폴더를 가진 폴더는 '안으로' 가 잠기고 이유를 알린다", () => {
    setUp([folder("a", "A"), folder("c", "C", "a"), folder("b", "B")]);
    useUiStore.getState().openCtx("a", 10, 10);
    render(<ContextMenu />);
    const btn = screen.getByTestId("ctx-folder-move-into") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toContain("하위 폴더");
    fireEvent.click(btn);
    expect(callMock).not.toHaveBeenCalledWith("folder_set_parent", expect.anything());
  });

  it("실패하면(call 이 던짐) 트리를 다시 읽지 않고 조용히 끝난다 — 토스트는 call() 몫", async () => {
    setUp([folder("a", "A"), folder("b", "B")]);
    callMock.mockImplementation((cmd: string) => (cmd === "folder_set_parent" ? Promise.reject(new Error("folder_nesting: x")) : Promise.resolve({})));
    useUiStore.getState().openCtx("a", 10, 10);
    render(<ContextMenu />);
    fireEvent.click(screen.getByTestId("ctx-folder-move-into"));
    fireEvent.click(await screen.findByText("B"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("folder_set_parent", { id: "a", parent_id: "b" }));
    expect(loadTree).not.toHaveBeenCalled();
  });
});

describe("폴더 설정 — 상위 폴더 칸", () => {
  it("다른 최상위 폴더가 있으면 상위 폴더를 고를 수 있다(folder_set_parent)", async () => {
    setUp([folder("a", "A"), folder("b", "B")]);
    useUiStore.setState({ folderFilesOpen: "a" });
    render(<FolderOrganizeModal />);
    fireEvent.click(await screen.findByTestId("folder-parent"));
    fireEvent.click(await screen.findByRole("option", { name: "B" }));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("folder_set_parent", { id: "a", parent_id: "b" }));
  });

  it("하위 폴더를 가진 폴더는 칸이 잠긴다", async () => {
    setUp([folder("a", "A"), folder("c", "C", "a"), folder("b", "B")]);
    useUiStore.setState({ folderFilesOpen: "a" });
    render(<FolderOrganizeModal />);
    expect(((await screen.findByTestId("folder-parent")) as HTMLButtonElement).disabled).toBe(true);
  });

  it("폴더가 하나뿐이면 칸을 그리지 않는다", async () => {
    setUp([folder("a", "A")]);
    useUiStore.setState({ folderFilesOpen: "a" });
    render(<FolderOrganizeModal />);
    await screen.findByTestId("folder-role");
    expect(screen.queryByTestId("folder-parent")).toBeNull();
  });
});
