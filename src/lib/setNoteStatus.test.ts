import { describe, it, expect, vi, beforeEach } from "vitest";

const callMock = vi.fn();

vi.mock("./invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  flushAll: vi.fn(async () => {}),
  registerFlush: () => () => {},
  emitNotice: vi.fn(),
}));

import { setNoteStatus } from "./noteActions";
import { useNotesStore } from "../stores/notes";
import type { NoteSummary } from "./commands.gen";

function makeNote(partial: Partial<NoteSummary> & { id: string }): NoteSummary {
  return {
    folder_id: "f1",
    title: partial.title ?? partial.id,
    year: 2024,
    is_favorite: false,
    exported_at: null,
    has_image: false,
    tag_names: [],
    region: null,
    status: partial.status ?? null,
    icon: null,
    lat: null,
    lng: null,
    created_at: "2024-01-01T00:00:00Z",
    updated_at: "2024-01-01T00:00:00Z",
    month: null,
    day: null,
    ...partial,
  };
}

describe("setNoteStatus", () => {
  beforeEach(() => {
    callMock.mockReset();
    const note = makeNote({ id: "n1", status: "in_progress" });
    useNotesStore.setState({
      noteIndex: new Map([["n1", note]]),
      notesByFolder: { f1: [note] },
      activeNote: null,
    });
  });

  it("rejected note_set_status rolls the note's summary status back to its previous value", async () => {
    callMock.mockImplementation((cmd: string) => {
      if (cmd === "note_set_status") {
        return Promise.reject(new Error("boom"));
      }
      return Promise.resolve({});
    });

    await setNoteStatus("n1", "done");

    expect(callMock).toHaveBeenCalledWith(
      "note_set_status",
      expect.objectContaining({ id: "n1", status: "done" }),
    );
    expect(useNotesStore.getState().noteIndex.get("n1")?.status).toBe("in_progress");
  });
});

describe("setNoteStatus — shared mover (GRILL-2026-11-10 Q3)", () => {
  beforeEach(async () => {
    callMock.mockReset();
    const note = makeNote({ id: "n1", status: "in_progress" });
    useNotesStore.setState({ noteIndex: new Map([["n1", note]]), notesByFolder: { f1: [note] }, activeNote: null });
    const { undoLast } = await import("./undo");
    undoLast(); // drop any undo slot a previous test left behind
  });

  it("success offers an undo that moves the note back, through the same path", async () => {
    callMock.mockImplementation((cmd: string, args: { id: string; status: string | null }) =>
      cmd === "note_set_status" ? Promise.resolve(makeNote({ id: args.id, status: args.status })) : Promise.resolve({}),
    );
    expect(await setNoteStatus("n1", "done")).toBe(true);
    const { undoLast } = await import("./undo");
    expect(undoLast()).toBe(true);
    await vi.waitFor(() =>
      expect(callMock).toHaveBeenLastCalledWith("note_set_status", { id: "n1", status: "in_progress" }),
    );
    // The undo move itself must not stack another undo.
    expect(undoLast()).toBe(false);
  });

  it("undo does not clobber a status changed elsewhere after the move", async () => {
    callMock.mockImplementation((cmd: string, args: { id: string; status: string | null }) =>
      cmd === "note_set_status" ? Promise.resolve(makeNote({ id: args.id, status: args.status })) : Promise.resolve({}),
    );
    await setNoteStatus("n1", "done");
    useNotesStore.getState().patchNoteSummary("n1", { status: "exported" }); // e.g. editor / agent
    const statusCalls = () => callMock.mock.calls.filter((c) => c[0] === "note_set_status").length;
    const before = statusCalls();
    const { undoLast } = await import("./undo");
    undoLast();
    await new Promise((r) => setTimeout(r, 0));
    expect(statusCalls()).toBe(before);
    expect(useNotesStore.getState().noteIndex.get("n1")?.status).toBe("exported");
  });

  it("failure returns false and offers no undo; a same-status call is a no-op", async () => {
    callMock.mockImplementation(() => Promise.reject(new Error("boom")));
    expect(await setNoteStatus("n1", "done")).toBe(false);
    const { undoLast } = await import("./undo");
    expect(undoLast()).toBe(false);
    callMock.mockReset();
    expect(await setNoteStatus("n1", "in_progress")).toBe(true);
    expect(callMock).not.toHaveBeenCalled();
  });
});
