import { describe, it, expect, vi, beforeEach } from "vitest";

let responses: Record<string, unknown> = {};
const callMock = vi.fn((...args: unknown[]) => Promise.resolve(responses[args[0] as string]));
const loadTreeMock = vi.fn(async () => {});

vi.mock("../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
}));

vi.mock("./notes", () => ({
  useNotesStore: {
    getState: () => ({ loadTree: loadTreeMock }),
  },
}));

import { useSettingsStore } from "./settings";
import { useTrashStore } from "./trash";

const note = (id: string, title: string): any => ({
  id,
  folder_id: "f1",
  title,
  year: 1900,
  is_favorite: false,
  exported_at: null,
  has_image: false,
  tag_names: [],
  region: null,
  status: null,
  icon: null,
});

describe("trash store", () => {
  beforeEach(() => {
    callMock.mockReset();
    useSettingsStore.setState({ activeWorkspaceId: "work" });
    loadTreeMock.mockClear();
    responses = {};
    useTrashStore.setState({ trashList: [], trashCount: 0, sectionTrash: [], purgeResult: null });
  });

  it("loadTrash() calls note_trash_list with no args (active-workspace convention) and sets trashList/trashCount from the result", async () => {
    responses.note_trash_list = [note("n1", "A"), note("n2", "B")];

    await useTrashStore.getState().loadTrash();

    expect(callMock).toHaveBeenCalledWith("note_trash_list", {});
    const state = useTrashStore.getState();
    expect(state.trashList).toHaveLength(2);
    expect(state.trashCount).toBe(2);
  });

  it("loadTrashCount() calls note_trash_count and sets only trashCount (badge path)", async () => {
    responses.note_trash_count = { count: 3 };

    await useTrashStore.getState().loadTrashCount();

    expect(callMock).toHaveBeenCalledWith("note_trash_count", {});
    expect(useTrashStore.getState().trashCount).toBe(3);
    expect(useTrashStore.getState().trashList).toHaveLength(0);
  });

  it("loadTrash() swallows a failure and leaves the previous state untouched (best-effort background refresh)", async () => {
    useTrashStore.setState({ trashList: [note("n1", "A")], trashCount: 1 });
    callMock.mockImplementationOnce(async () => {
      throw new Error("offline");
    });

    await expect(useTrashStore.getState().loadTrash()).resolves.toBeUndefined();
    expect(useTrashStore.getState().trashCount).toBe(1);
  });

  it("restoreNote() calls note_restore, reloads the notes tree, then refreshes the trash list", async () => {
    responses.note_trash_list = [];
    useTrashStore.setState({ trashList: [note("n1", "A")], trashCount: 1 });

    await useTrashStore.getState().restoreNote("n1");

    expect(callMock).toHaveBeenCalledWith("note_restore", { id: "n1" });
    expect(loadTreeMock).toHaveBeenCalledTimes(1);
    expect(useTrashStore.getState().trashCount).toBe(0);
  });

  it("purgeNote() calls note_purge then refreshes the trash list", async () => {
    responses.note_trash_list = [note("n2", "B")];
    useTrashStore.setState({ trashList: [note("n1", "A"), note("n2", "B")], trashCount: 2 });

    await useTrashStore.getState().purgeNote("n1");

    expect(callMock).toHaveBeenCalledWith("note_purge", { id: "n1" });
    expect(useTrashStore.getState().trashCount).toBe(1);
    expect(useTrashStore.getState().trashList.map((n) => n.id)).toEqual(["n2"]);
  });

  it("purgeAll() purges every currently-listed note then refreshes once", async () => {
    useTrashStore.setState({ trashList: [note("n1", "A"), note("n2", "B")], trashCount: 2 });
    responses.note_trash_list = [];

    await useTrashStore.getState().purgeAll();

    for (const id of ["n1", "n2"]) expect(callMock).toHaveBeenCalledWith("note_purge", { id, trash_workspace_id: "work" });
    expect(useTrashStore.getState().trashCount).toBe(0);
  });

  it("reconciles lost replies, retries only survivors and never deletes a new arrival", async () => {
    const rows = ["a","b","c"].map(id => note(id, id));
    useTrashStore.setState({ trashList: rows, trashCount: 3 });
    responses.note_trash_list = [rows[1], note("new","new")];
    responses.note_archived_count = { count: 1 };
    callMock.mockRejectedValueOnce(Error("lost")).mockRejectedValueOnce(Error("locked"));
    await Promise.all([useTrashStore.getState().purgeAll(), useTrashStore.getState().purgeAll()]);
    expect(useTrashStore.getState()).toMatchObject({ trashCount: 2, purgeResult: { removed: 2, remaining: ["b"] } });
    expect(callMock).toHaveBeenCalledWith("note_archived_count", { workspace_id: "work" });
    responses.note_trash_list = [note("new","new")];
    await useTrashStore.getState().retryPurge();
    expect(callMock.mock.calls.filter(([k]) => k === "note_purge").map(([,v]) => v)).toEqual(["a","b","c","b"].map(id => ({id, trash_workspace_id: "work"})));
  });

  it("reports two deleted and one failed when only B stays in trash", async () => {
    const rows = ["a", "b", "c"].map(id => note(id, id));
    useTrashStore.setState({ trashList: rows, trashCount: 3 });
    responses.note_trash_list = [rows[1]];
    responses.note_archived_count = { count: 0 };
    callMock.mockResolvedValueOnce({ deleted: true }).mockRejectedValueOnce(Error("busy"));
    await useTrashStore.getState().purgeAll();
    expect(useTrashStore.getState()).toMatchObject({
      trashCount: 1, trashList: [rows[1]], purgeResult: { removed: 2, remaining: ["b"], unknown: false }
    });
  });

  it("rechecks an unknown result without sending a second purge", async () => {
    useTrashStore.setState({ trashList: [note("a","a")] });
    callMock.mockResolvedValueOnce(null).mockRejectedValueOnce(Error("offline"));
    responses.note_archived_count = { count: 0 };
    await useTrashStore.getState().purgeAll();
    expect(useTrashStore.getState().purgeResult?.unknown).toBe(true);
    responses.note_trash_list = [];
    await useTrashStore.getState().retryPurge();
    expect(useTrashStore.getState().trashList).toEqual([]);
    expect(callMock.mock.calls.filter(([k]) => k === "note_purge")).toHaveLength(1);
  });

  it("does not publish results in a different workspace", async () => {
    useTrashStore.setState({ trashList: [note("a","a")] });
    responses.note_trash_list = [];
    const done = useTrashStore.getState().purgeAll();
    useSettingsStore.setState({ activeWorkspaceId: "other" });
    useTrashStore.setState({ trashList: [note("other","other")] });
    await done;
    expect(useTrashStore.getState().trashList[0].id).toBe("other");
    expect(useTrashStore.getState().purgeResult).toBeNull();
  });

  // W5 (PLAN-2026-09-10 D4): 섹션 휴지통은 같은 스토어에 얹히되 배지(trashCount)에는 안 섞인다.
  it("섹션 왕복 — 목록/복구/완전삭제가 각 커맨드를 부르고 목록을 다시 읽는다", async () => {
    const sec = { id: "sec-1", name: "참고", kind: "text", note_id: "n1", note_title: "회의", note_deleted: false, deleted_at: "2026-09-10T00:00:00Z" };
    responses.section_trash_list = [sec];
    useTrashStore.setState({ trashCount: 2 });

    await useTrashStore.getState().loadSectionTrash();
    expect(callMock).toHaveBeenCalledWith("section_trash_list", {});
    expect(useTrashStore.getState().sectionTrash).toHaveLength(1);
    // 배지는 노트 수 그대로 — 섹션 수를 더하지 않는다.
    expect(useTrashStore.getState().trashCount).toBe(2);

    responses.section_trash_list = [];
    await useTrashStore.getState().restoreSection("sec-1");
    expect(callMock).toHaveBeenCalledWith("section_restore", { id: "sec-1" });
    expect(useTrashStore.getState().sectionTrash).toHaveLength(0);

    await useTrashStore.getState().purgeSection("sec-2");
    expect(callMock).toHaveBeenCalledWith("section_purge", { id: "sec-2" });
  });

  it("purgeAll() on an empty trash calls no note_purge and still refreshes", async () => {
    useTrashStore.setState({ trashList: [], trashCount: 0 });
    responses.note_trash_list = [];

    await useTrashStore.getState().purgeAll();

    expect(callMock).not.toHaveBeenCalledWith("note_purge", expect.anything());
    expect(callMock).toHaveBeenCalledWith("note_trash_list", { workspace_id: "work" });
  });
});
