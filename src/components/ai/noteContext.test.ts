import { describe, it, expect, vi, beforeEach } from "vitest";

const invoke = vi.hoisted(() => ({ callSilent: vi.fn() }));
vi.mock("../../lib/invoke", () => ({ callSilent: invoke.callSilent }));
const store = vi.hoisted(() => ({ folders: [] as Array<{ id: string; ai_excluded: boolean; effective_ai_excluded?: boolean }> }));
vi.mock("../../stores/notes", () => ({ useNotesStore: { getState: () => store } }));

import { readNoteForContext } from "./noteContext";

const detail = {
  note: { id: "n1", title: "내 이력", folder_id: "f1" },
  sections: [
    { id: "a", body_md: "첫째" },
    { id: "b", body_md: "둘째" },
  ],
};

beforeEach(() => {
  invoke.callSilent.mockReset();
  store.folders = [];
});

describe("readNoteForContext", () => {
  it("joins the section bodies with a blank line, exactly as the AI-ask `note` reference did", async () => {
    invoke.callSilent.mockResolvedValue(detail);
    expect(await readNoteForContext("n1")).toEqual({ title: "내 이력", body: "첫째\n\n둘째" });
    expect(invoke.callSilent).toHaveBeenCalledWith("note_get", { id: "n1" });
  });

  it("leaves out the one section it is told to skip", async () => {
    invoke.callSilent.mockResolvedValue(detail);
    expect((await readNoteForContext("n1", { skipSectionId: "a" }))?.body).toBe("둘째");
    expect((await readNoteForContext("n1", { skipSectionId: null }))?.body).toBe("첫째\n\n둘째");
  });

  it("returns null when the note cannot be read", async () => {
    invoke.callSilent.mockRejectedValue(new Error("NOT_FOUND"));
    expect(await readNoteForContext("gone")).toBeNull();
  });

  it("returns null for a note in an AI-excluded folder (inherited from the parent too)", async () => {
    invoke.callSilent.mockResolvedValue(detail);
    store.folders = [{ id: "f1", ai_excluded: false, effective_ai_excluded: true }];
    expect(await readNoteForContext("n1")).toBeNull();
  });
});
