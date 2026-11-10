// 하위 폴더(1단 중첩) 모바일 — 트리 들여쓰기·접힌 부모 노트 수·피커 중첩 표시·이름 변경 시트의 "안으로/밖으로" (PLAN-2026-10-29-subfolders S5).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const folderRow = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id, workspace_id: "ws1", name, position: 0, is_open: false, note_count: 1, color_hue: null, icon: null, rules: null,
  search_excluded: false, ai_excluded: false, parent_id: null, ...extra,
});

let metaFolders: ReturnType<typeof folderRow>[] = [];
const call = vi.fn(async (cmd: string, _args?: Record<string, unknown>): Promise<unknown> => {
  if (cmd === "folder_list_meta") return { folders: metaFolders };
  if (cmd === "settings_get_all") return { settings: {} };
  if (cmd === "note_query") return { notes: [], total: 0 };
  if (cmd === "note_trash_count" || cmd === "note_archived_count") return { count: 0 };
  return {};
});
vi.mock("../lib/invoke", () => ({
  call: (cmd: string, args?: Record<string, unknown>) => call(cmd, args),
  callSilent: (cmd: string, args?: Record<string, unknown>) => call(cmd, args),
  emitNotice: vi.fn(),
  registerFlush: vi.fn(() => () => {}),
  flushAll: vi.fn(async () => {}),
}));
vi.mock("./MobileNote", () => ({ MobileNote: () => null }));

import { useNotesStore } from "../stores/notes";
import { useSearchStore } from "../stores/search";
import { useWorkspacesStore } from "../stores/workspaces";
import { useSelectionStore } from "../stores/selection";
import { useAiStore } from "../stores/ai";
import { t } from "../i18n/t";
import { MobileNoteTree } from "./MobileNoteTree";
import { MobileFolderPicker } from "./MobileFolderPicker";
import type { Folder } from "../lib/commands.gen";

beforeEach(() => {
  call.mockClear();
  useWorkspacesStore.setState({ workspaces: [], activeId: "ws1", loaded: true } as never);
  useNotesStore.setState({ folders: [], notesByFolder: {}, noteIndex: new Map(), inboxId: null, isBooting: true } as never);
  useSearchStore.setState({
    query: "", yearFrom: 1900, yearTo: 2100, yearBounds: { min: 1900, max: 2100 }, selectedTags: [], tagMode: "or",
    regionFilter: null, statusFilter: [], dateRange: null, searchResults: [],
  } as never);
  useSelectionStore.setState({ notes: { ids: [], anchor: null, anchorIndex: null } } as never);
  useAiStore.setState({ aiReachable: null, ensureAiReachable: vi.fn(async () => {}) } as never);
});

async function longPress(label: string) {
  const rowEl = (await screen.findByText(label)).closest("button")!;
  fireEvent.pointerDown(rowEl);
  await new Promise((resolve) => setTimeout(resolve, 450));
  fireEvent.pointerUp(rowEl);
  fireEvent.click(rowEl);
}

describe("MobileNoteTree — 하위 폴더", () => {
  it("열린 부모 아래 하위 폴더 행은 들여쓰기 클래스를 달고, 접힌 부모는 자기 + 하위 폴더 노트 수를 보인다", async () => {
    metaFolders = [folderRow("p", "부모", { is_open: true, note_count: 2 }), folderRow("c", "자식", { parent_id: "p", note_count: 3 })];
    const { unmount } = render(<MobileNoteTree onOpenNote={() => {}} />);
    const child = (await screen.findByText("자식")).closest("button")!;
    expect(child.className).toContain("mobile-tree-row--sub");
    expect((await screen.findByText("부모")).closest("button")!.className).not.toContain("mobile-tree-row--sub");
    unmount();

    metaFolders = [folderRow("p", "부모", { is_open: false, note_count: 2 }), folderRow("c", "자식", { parent_id: "p", note_count: 3 })];
    useNotesStore.setState({ folders: [], isBooting: true } as never);
    render(<MobileNoteTree onOpenNote={() => {}} />);
    const parent = (await screen.findByText("부모")).closest("button")!;
    expect(parent.querySelector(".mobile-tree-row-count")?.textContent).toBe("5");
    expect(screen.queryByText("자식")).toBeNull(); // 부모를 접으면 하위 폴더도 숨는다
  });

  it("하위 폴더를 길게 누르면 이름 변경 시트에 '밖으로 빼기'가 있고 folder_set_parent(null)로 부른 뒤 folder_list_meta 로 다시 읽는다", async () => {
    metaFolders = [folderRow("p", "부모", { is_open: true }), folderRow("c", "자식", { parent_id: "p" })];
    render(<MobileNoteTree onOpenNote={() => {}} />);
    await longPress("자식");
    call.mockClear();
    fireEvent.click(await screen.findByTestId("mobile-folder-move-out"));
    await waitFor(() => expect(call).toHaveBeenCalledWith("folder_set_parent", { id: "c", parent_id: null }));
    await waitFor(() => expect(call.mock.calls.map((c) => c[0])).toContain("folder_list_meta"));
  });

  it("최상위 폴더를 길게 누르면 '다른 폴더 안으로…' 가 있고, 피커에서 고른 폴더가 상위 폴더가 된다(자기·하위 폴더는 후보가 아님)", async () => {
    metaFolders = [
      folderRow("a", "A", { is_open: true }),
      folderRow("b", "B", { is_open: true }),
      folderRow("bc", "B의 자식", { parent_id: "b" }),
    ];
    render(<MobileNoteTree onOpenNote={() => {}} />);
    await longPress("A");
    fireEvent.click(await screen.findByTestId("mobile-folder-move-into"));
    // 후보: B 만(A 자신·하위 폴더 'B의 자식' 은 아니다)
    const candidates = (await screen.findAllByRole("button")).filter((b) => b.classList.contains("mobile-ai-action") && !b.dataset.testid).map((b) => b.textContent);
    expect(candidates).toEqual(["B"]);
    call.mockClear();
    fireEvent.click(screen.getByText("B", { selector: "button.mobile-ai-action" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("folder_set_parent", { id: "a", parent_id: "b" }));
  });

  it("하위 폴더를 가진 폴더는 '다른 폴더 안으로…' 를 내지 않는다", async () => {
    metaFolders = [folderRow("p", "부모", { is_open: true }), folderRow("c", "자식", { parent_id: "p" }), folderRow("x", "X")];
    render(<MobileNoteTree onOpenNote={() => {}} />);
    await longPress("부모");
    await screen.findByTestId("mobile-folder-rename-input");
    expect(screen.queryByTestId("mobile-folder-move-into")).toBeNull();
  });
});

describe("MobileFolderPicker — 중첩 표시", () => {
  it("하위 폴더는 부모 바로 뒤에 '부모 / 자식' 으로 나온다", () => {
    const f = (id: string, name: string, parent_id: string | null = null) => folderRow(id, name, { parent_id }) as unknown as Folder;
    render(<MobileFolderPicker folders={[f("c", "자식", "p"), f("x", "X"), f("p", "부모")]} onPick={() => {}} onClose={() => {}} />);
    const labels = screen.getAllByRole("button").filter((b) => b.classList.contains("mobile-ai-action")).map((b) => b.textContent);
    expect(labels).toEqual(["X", "부모", "부모 / 자식"]);
    expect(screen.getByText(t("ctx.move_to_folder"))).toBeTruthy();
  });

  it("title 을 주면 제목이 바뀐다", () => {
    render(<MobileFolderPicker title="상위 폴더 선택" folders={[]} onPick={() => {}} onClose={() => {}} />);
    expect(screen.getByText("상위 폴더 선택")).toBeTruthy();
  });
});
