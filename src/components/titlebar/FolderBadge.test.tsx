import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { Folder } from "../../lib/commands.gen";

const callMock = vi.fn();
const loadTreeMock = vi.fn(async () => {});
const selectNoteMock = vi.fn(async () => {});
const patchNoteSummaryMock = vi.fn();

vi.mock("../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  flushAll: vi.fn(async () => {}),
  registerFlush: () => () => {},
  emitNotice: vi.fn(),
}));

vi.mock("../../stores/notes", () => ({
  // lib/noteActions.ts::moveNote (exercised for real by "clicking a folder" below) now calls
  // this — always false here (this note is never locked in this file's fixtures).
  isNoteContentLocked: () => false,
  folderColorOfHue: (h: number | null | undefined) => (h == null ? "var(--muted)" : `hsl(${h} 50% 50%)`),
  useNotesStore: Object.assign(
    (sel: (s: Record<string, unknown>) => unknown) =>
      sel({
        loadTree: loadTreeMock,
        selectNote: selectNoteMock,
        patchNoteSummary: patchNoteSummaryMock,
        activeNote: { note: { id: "n1", folder_id: "f1" } },
        getState: undefined,
      }),
    {
      getState: () => ({
        loadTree: loadTreeMock,
        selectNote: selectNoteMock,
        patchNoteSummary: patchNoteSummaryMock,
        activeNote: { note: { id: "n1", folder_id: "f1" } },
      }),
    },
  ),
}));

import { FolderBadge } from "./FolderBadge";

const folders: Folder[] = [
  {
    id: "f1",
    workspace_id: "ws",
    name: "Inbox",
    position: 0,
    is_open: true,
    note_count: 1,
    color_hue: null,
    icon: null,
    rules: null,
    search_excluded: false,
    ai_excluded: false,
  },
  {
    id: "f2",
    workspace_id: "ws",
    name: "Archive",
    position: 1,
    is_open: true,
    note_count: 0,
    color_hue: null,
    icon: null,
    rules: null,
    search_excluded: false,
    ai_excluded: false,
  },
];

describe("FolderBadge", () => {
  beforeEach(() => {
    callMock.mockReset();
    callMock.mockResolvedValue({ id: "n1", folder_id: "f2" });
    loadTreeMock.mockClear();
    selectNoteMock.mockClear();
    patchNoteSummaryMock.mockClear();
  });

  it("clicking a folder in the menu calls note_update and patches the tree with the returned row", async () => {
    render(<FolderBadge noteId="n1" folderId="f1" folders={folders} />);

    fireEvent.click(screen.getByTestId("folder-badge").querySelector("button")!);
    expect(screen.getByTestId("folder-badge-menu")).toBeTruthy();

    fireEvent.click(screen.getByRole("option", { name: /Archive/i }));

    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith("note_update", { id: "n1", folder_id: "f2" });
    });
    await waitFor(() => {
      expect(patchNoteSummaryMock).toHaveBeenCalledWith("n1", { id: "n1", folder_id: "f2" });
    });
    await waitFor(() => {
      expect(selectNoteMock).toHaveBeenCalledWith("n1");
    });
  });

  it("shows the leaf folder name on the badge", () => {
    render(<FolderBadge noteId="n1" folderId="f1" folders={folders} />);
    expect(screen.getByTestId("folder-badge").textContent).toContain("Unsorted");
  });

  describe("subfolder menu", () => {
    const mk = (id: string, name: string, position: number, parent_id: string | null = null): Folder => ({
      ...folders[0],
      id,
      name,
      position,
      parent_id,
    });
    const tree: Folder[] = [
      mk("a", "Work", 0),
      mk("b", "Personal", 1),
      mk("a1", "Reports", 0, "a"),
      mk("b1", "Taxes", 0, "b"),
    ];
    const openMenu = (current = "a1") => {
      render(<FolderBadge noteId="n1" folderId={current} folders={tree} />);
      fireEvent.click(screen.getByTestId("folder-badge").querySelector("button")!);
    };
    const names = () => screen.queryAllByRole("option").map((o) => o.textContent);

    it("orders parents before their children with a depth marker, tooltip shows the path", () => {
      openMenu();
      expect(names()).toEqual(["Work", "Reports", "Personal", "Taxes"]);
      const depths = screen.getAllByRole("option").map((o) => o.getAttribute("data-depth"));
      expect(depths).toEqual(["0", "1", "0", "1"]);
      expect(screen.getByTestId("folder-badge").querySelector("button")!.getAttribute("aria-label")).toContain(
        "Work / Reports",
      );
    });

    it("search keeps a parent when a child matches and shows children of a matching parent", () => {
      openMenu();
      const input = screen.getByTestId("folder-badge-search");
      fireEvent.change(input, { target: { value: "tax" } });
      expect(names()).toEqual(["Personal", "Taxes"]);
      fireEvent.change(input, { target: { value: "WORK" } });
      expect(names()).toEqual(["Work", "Reports"]);
      fireEvent.change(input, { target: { value: "zzz" } });
      expect(names()).toEqual([]);
      expect(screen.getByTestId("folder-badge-menu").textContent).toContain("No matching folders");
    });

    it("arrow keys + Enter pick a row, but Enter during IME composition does not", async () => {
      openMenu("a");
      const input = screen.getByTestId("folder-badge-search");
      expect(document.activeElement).toBe(input);
      fireEvent.keyDown(input, { key: "ArrowDown" });
      fireEvent.keyDown(input, { key: "Enter", isComposing: true });
      expect(callMock).not.toHaveBeenCalled();
      expect(screen.getByTestId("folder-badge-menu")).toBeTruthy();
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => {
        expect(callMock).toHaveBeenCalledWith("note_update", { id: "n1", folder_id: "a1" });
      });
    });
  });
});
