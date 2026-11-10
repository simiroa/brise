import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrainRunHistory } from "./BrainRunHistory";
import type { BrainRun, NoteChange } from "../../lib/commands.gen";

let changes: NoteChange[] = [];
const callMock = vi.fn(async (cmd: string) => (cmd === "automation_run_changes" ? { changes } : undefined));
vi.mock("../../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(...(a as [string])),
  callSilent: (...a: unknown[]) => callMock(...(a as [string])),
  emitNotice: vi.fn(),
}));

const ch = (id: string, over: Partial<NoteChange> = {}): NoteChange => ({
  run_id: "r1", at: "2026-11-10T01:00:00.000Z", note_id: id, title: `노트 ${id}`, moved_to_folder_name: null, tags_added: [], date: null, region: null, status: null,
  sections_written: 0, links_added: 0, created: false, trashed: false, ...over,
});
const run = { id: "r1", automation_kind: "tidy", trigger: "manual", dry_run: false, started_at: "2026-11-10T00:00:00.000Z", finished_at: null, status: "ok", notes_scanned: 2, applied_count: 2, skipped_count: 0, ai_calls: 1, model_used: null, redactions: 0, error_code: null, report: null, plan: null, pending_undo: 2 } as BrainRun;

describe("BrainRunHistory 노트별 변경", () => {
  beforeEach(() => {
    callMock.mockClear();
    changes = [ch("a", { moved_to_folder_name: "기록", tags_added: ["철수", "영희"] }), ch("b", { sections_written: 1 })];
  });

  it("펼치면 노트마다 한 줄, 한 노트 되돌리기는 note_ids 로 부르고 목록을 다시 읽는다", async () => {
    const onUndo = vi.fn(async () => ({ undone: 1, conflicts: 0, unrestorable: 0, skipped: [] }));
    render(<BrainRunHistory runs={[run]} onUndo={onUndo} />);
    await userEvent.click(screen.getByTestId("brain-run-expand"));
    const rows = await screen.findAllByTestId("note-change");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("→ 기록");
    expect(rows[0].textContent).toContain("+철수 +영희");
    changes = [changes[1]]; // 되돌린 줄은 저널에서 사라진다
    await userEvent.click(within(rows[0]).getByTestId("note-change-undo"));
    await waitFor(() => expect(onUndo).toHaveBeenCalledWith("r1", ["a"]));
    await waitFor(() => expect(screen.getAllByTestId("note-change")).toHaveLength(1));
    expect(callMock.mock.calls.filter((c) => c[0] === "automation_run_changes")).toHaveLength(2);
  });

  it("사용자 역할 실행(W4)은 정돈이 아니라 역할 유형으로 표시한다", () => {
    render(<BrainRunHistory runs={[{ ...run, id: "m1", automation_kind: "move", trigger: "arrive" }, { ...run, id: "m2", automation_kind: "meta" }]} onUndo={vi.fn()} />);
    const items = screen.getAllByTestId("brain-run").map((e) => e.textContent ?? "");
    expect(items[0]).toContain("Move");
    expect(items[1]).toContain("Fill details");
  });
});
