import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AiChangedBand } from "./AiChangedBand";
import type { NoteChange } from "../../lib/commands.gen";

let changes: NoteChange[] = [];
const callMock = vi.fn(async (cmd: string, _a?: Record<string, unknown>) => {
  if (cmd === "automation_run_changes") return { changes };
  if (cmd === "brain_run_undo") {
    changes = [];
    return { undone: 1, conflicts: 0, unrestorable: 0, skipped: [] };
  }
  return undefined;
});
vi.mock("../../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(...(a as [string])),
  callSilent: (...a: unknown[]) => callMock(...(a as [string])),
  emitNotice: vi.fn(),
}));

const c: NoteChange = {
  run_id: "r1", at: "2026-11-10T01:00:00.000Z", note_id: "n1", title: "회의록", moved_to_folder_name: "기록", tags_added: [], date: null, region: null, status: null,
  sections_written: 0, links_added: 0, created: false, trashed: false,
};

describe("AiChangedBand", () => {
  beforeEach(() => callMock.mockClear());

  it("최근 변경이 없으면 띠가 없다", async () => {
    changes = [];
    render(<AiChangedBand noteId="n1" />);
    await waitFor(() => expect(callMock).toHaveBeenCalled());
    expect(callMock.mock.calls[0][1]).toMatchObject({ note_id: "n1" });
    expect(callMock.mock.calls[0][1]?.since).toBeTruthy();
    expect(screen.queryByTestId("ai-changed-band")).toBeNull();
  });

  it("있으면 띠, 보기로 펼쳐 되돌리면 note_ids 로 부르고 띠가 사라진다", async () => {
    changes = [c];
    render(<AiChangedBand noteId="n1" />);
    await userEvent.click(await screen.findByTestId("ai-changed-view"));
    await userEvent.click(await screen.findByTestId("note-change-undo"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_run_undo", { run_id: "r1", note_ids: ["n1"] }));
    await waitFor(() => expect(screen.queryByTestId("ai-changed-band")).toBeNull());
  });
});
