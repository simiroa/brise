import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushAll } from "../lib/invoke";
import { clearAllSaveFailures, failedFieldNoteCount, noteHasSaveFailure, retryFailedSaves } from "../lib/sectionSaveFailures";
import { useNotesStore } from "./notes";
import { useWorkspacesStore } from "./workspaces";

// 실제 스토어·저장 대기열을 사용한다. IPC 경계에서만 실패와 응답 순서를 제어한다.
type Fields = { title: string; year: number };
type Update = Partial<Fields> & { id: string };
const db = new Map<string, Fields>();
const write = vi.fn(async ({ id, ...patch }: Update) => {
  db.set(id, { ...db.get(id)!, ...patch });
});
vi.mock("../lib/invoke", async (original) => ({
  ...await original<typeof import("../lib/invoke")>(),
  emitNotice: vi.fn(),
  callSilent: async (cmd: string, args: Update) => {
    if (cmd === "note_update") return write(args);
    if (cmd === "note_get") return { note: { id: args.id, ...db.get(args.id) } };
    if (cmd === "folder_list") return { folders: [], notes_by_folder: {} };
    if (cmd === "settings_get_all") return { settings: {} };
  },
  call: async (cmd: string, { id }: { id?: string } = {}) => {
    if (cmd === "settings_set") return;
    if (cmd === "settings_get_all") return { settings: {} };
    if (cmd === "note_trash_count" || cmd === "note_archived_count") return { count: 0 };
    if (cmd === "section_trash_list") return [];
    if (cmd === "workspace_region_list") return { regions: [] };
    if (cmd === "workspace_era_list") return { eras: [] };
    if (!id) throw new Error(cmd);
    if (cmd !== "note_get") throw new Error(cmd);
    return { note: { id, folder_id: "inbox", ...db.get(id) }, sections: [], sources: [], attachments: [] };
  },
}));

const state = useNotesStore.getState;
beforeEach(async () => {
  db.set("A", { title: "old A", year: 2000 });
  db.set("B", { title: "old B", year: 2001 });
  write.mockReset();
  await state().selectNote("A");
});
afterEach(async () => {
  write.mockReset();
  await flushAll();
  clearAllSaveFailures();
});

it("switching notes after a failed save keeps both edits retryable", async () => {
  write.mockRejectedValueOnce(new Error("offline"));
  state().setTitle("new A");
  await state().selectNote("B");
  expect(noteHasSaveFailure("A", [])).toBe(true);
  expect(failedFieldNoteCount("B")).toBe(1);
  state().setTitle("new B");
  await flushAll();
  await retryFailedSaves();
  await flushAll();
  expect(db.get("B")?.title).toBe("new B");
  expect(db.get("A")?.title).toBe("new A");
  expect(noteHasSaveFailure("A", [])).toBe(false);
  expect(failedFieldNoteCount()).toBe(0);
  await state().selectNote("A");
  expect(state().activeNote?.note.title).toBe("new A");
});

it("reopening and reloading a note shows its unsent year until explicitly retried", async () => {
  write.mockRejectedValueOnce(new Error("offline"));
  state().setNoteYear(1848);
  await state().selectNote("B");
  expect(state().savedState).toBe("saved");
  await state().selectNote("A");
  expect(state().activeNote?.note.year).toBe(1848);
  expect(state().savedState).toBe("failed");
  await state().reloadActive();
  expect(state().activeNote?.note.year).toBe(1848);
  expect(db.get("A")?.year).toBe(2000);
  await retryFailedSaves();
  expect(db.get("A")?.year).toBe(1848);
  expect(state().savedState).toBe("saved");
});

it("a successful year write cannot hide a title failure, even on repeated failure", async () => {
  write.mockRejectedValueOnce(new Error("offline"));
  state().setTitle("title");
  await flushAll();
  state().setNoteYear(2022);
  await flushAll();
  expect(state().savedState).toBe("failed");
  write.mockRejectedValueOnce(new Error("offline"));
  await retryFailedSaves();
  await flushAll();
  expect(state().savedState).toBe("failed");
  expect(db.get("A")).toEqual({ title: "old A", year: 2022 });
  await retryFailedSaves();
  expect(db.get("A")).toEqual({ title: "title", year: 2022 });
});

it("waits for an in-flight save and persists the latest edit before switching", async () => {
  let release!: () => void;
  write.mockImplementationOnce(async ({ id, title }) => {
    await new Promise<void>((resolve) => { release = resolve; });
    db.get(id)!.title = title!;
  });
  state().setTitle("first");
  const first = flushAll();
  await vi.waitFor(() => expect(release).toBeDefined());
  state().setTitle("last");
  const switching = state().selectNote("B");
  release();
  await Promise.all([first, switching]);
  expect(db.get("A")?.title).toBe("last");
  expect(state().activeNote?.note.id).toBe("B");
});

it("does not overwrite a remote title on retry and drops a discarded local edit", async () => {
  write.mockRejectedValueOnce(new Error("offline"));
  state().setTitle("local edit");
  await flushAll();
  db.get("A")!.title = "remote edit";
  await retryFailedSaves();
  expect(db.get("A")?.title).toBe("remote edit");
  expect(noteHasSaveFailure("A", [])).toBe(true);
  clearAllSaveFailures();
  expect(state().activeNote?.note.title).toBe("remote edit");
  await state().reloadActive();
  expect(state().activeNote?.note.title).toBe("remote edit");
});

it("does not send a duplicate update when only the acknowledgement was lost", async () => {
  write.mockImplementationOnce(async ({ id, title }) => {
    db.get(id)!.title = title!;
    throw new Error("response lost");
  });
  state().setTitle("received once");
  await flushAll();
  expect(state().savedState).toBe("failed");
  await Promise.all([retryFailedSaves(), retryFailedSaves(), flushAll()]);
  expect(state().savedState).toBe("saved");
  expect(write).toHaveBeenCalledTimes(1);
});

it("does not retry a deleted note or leave a failure on the new note", async () => {
  write.mockRejectedValueOnce({ code: "NOT_FOUND" });
  state().setTitle("deleted");
  await state().selectNote("B");
  await retryFailedSaves();
  expect(write).toHaveBeenCalledTimes(1);
  expect(failedFieldNoteCount()).toBe(0);
  expect(state().savedState).toBe("saved");
});

it("retains failed edits across a workspace switch without applying them to the new workspace", async () => {
  write.mockRejectedValueOnce(new Error("offline"));
  state().setTitle("notebook one");
  await useWorkspacesStore.getState().switchTo("two");
  expect(state().activeNote).toBeNull();
  await state().selectNote("B");
  expect(state().activeNote?.note.title).toBe("old B");
  await useWorkspacesStore.getState().switchTo("one");
  await state().selectNote("A");
  expect(state().activeNote?.note.title).toBe("notebook one");
  expect(state().savedState).toBe("failed");
  await retryFailedSaves();
  expect(db.get("A")?.title).toBe("notebook one");
});
