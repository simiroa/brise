import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { NoteContext } from "../../lib/commands.gen";

const callMock = vi.fn();
vi.mock("../../lib/invoke", () => ({
  call: (...a: unknown[]) => callMock(...a),
  callSilent: (...a: unknown[]) => callMock(...a),
}));
vi.mock("../attachments/InternalNotePicker", () => ({ InternalNotePicker: () => <div data-testid="picker" /> }));

import { NoteContextPanel } from "./NoteContextPanel";
import { useSettingsStore } from "../../stores/settings";

const CTX = (over: Partial<NoteContext> = {}): NoteContext => ({
  knowledge: { note_id: "n1", kind: "note", description: null, lifecycle: "current", superseded_by: null, superseded_by_title: null, stale_after: null, generated_by: "brise/m", generated_at: "2020-01-01T00:00:00Z", trust: "unverified", verified_at: null, changed_since_verify: false },
  origin: { author_kind: "ai", generated_by: "brise/m", model: "m", external: "collected", source_count: 3, source_url_count: 2 },
  verification: { trust: "unverified", verified_at: null, changed_since_verify: false, ai_edited_after_verify: false },
  freshness: { generated_at: "2020-01-01T00:00:00Z", verified_at: null, stale_after: null, basis_at: "2020-01-01T00:00:00Z" },
  trace: [],
  signals: [],
  ai_view: "---\ntype: \"note\"\n---",
  ai_excluded: false,
  ...over,
});

let current: NoteContext;
beforeEach(() => {
  callMock.mockReset();
  useSettingsStore.setState({ uiLang: "ko" } as never);
  current = CTX();
  callMock.mockImplementation(async (cmd: string) => {
    if (cmd === "note_context_get") return current;
    if (cmd === "brain_run_undo") return { undone: 1, conflicts: 0, unrestorable: 0, skipped: [] };
    return {};
  });
});

const actions = () => ({ setVerified: vi.fn(async () => {}), setLifecycle: vi.fn(async () => {}) });

describe("NoteContextPanel", () => {
  it("신호 칩·지표 줄·처리 내역(×n)을 그린다", async () => {
    current = CTX({
      signals: ["failed_3x", "changed_since_verify"],
      trace: [{ at: "2026-12-01T00:00:00Z", automation_id: "a", automation_name: "정돈", action: "deferred", reason: "batch_cap", n: 3, run_id: "r1", undoable: false }],
    });
    render(<NoteContextPanel noteId="n1" actions={actions()} onClose={() => {}} />);
    const sig = await screen.findByTestId("nc-signals");
    expect(sig.textContent).toContain("3번 실패");
    expect(sig.textContent).toContain("확인 뒤 바뀜");
    expect(screen.getByTestId("nc-author").textContent).toBe("AI (m)");
    expect(screen.getByTestId("nc-external").textContent).toBe("수집한 글");
    expect(screen.getByTestId("nc-verify").textContent).toBe("미확인");
    expect(screen.getByTestId("nc-sources").textContent).toBe("3개 (링크 2개)");
    expect(screen.getByTestId("nc-basis").textContent).toContain("기준");
    const row = screen.getByTestId("nc-trace-row");
    expect(row.textContent).toContain("정돈");
    expect(row.textContent).toContain("미뤘어요");
    expect(row.textContent).toContain("×3");
    expect(screen.queryByTestId("nc-undo")).toBeNull();
  });

  it("신호가 없으면 칩 줄이 없다", async () => {
    render(<NoteContextPanel noteId="n1" actions={actions()} onClose={() => {}} />);
    await screen.findByTestId("note-context");
    expect(screen.queryByTestId("nc-signals")).toBeNull();
  });

  it("되돌리기 → brain_run_undo(run_id, [note]) 호출 후 다시 읽는다", async () => {
    current = CTX({ trace: [{ at: "2026-12-01T00:00:00Z", automation_id: "a", automation_name: "정돈", action: "moved", reason: "ai_classified", n: 1, run_id: "r1", undoable: true }] });
    render(<NoteContextPanel noteId="n1" actions={actions()} onClose={() => {}} />);
    fireEvent.click(await screen.findByTestId("nc-undo"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_run_undo", { run_id: "r1", note_ids: ["n1"] }));
    await waitFor(() => expect(callMock.mock.calls.filter((c) => c[0] === "note_context_get").length).toBe(2));
  });

  it("AI 제외 폴더면 안내만, 미리보기 토글 없음", async () => {
    current = CTX({ ai_excluded: true, ai_view: null });
    render(<NoteContextPanel noteId="n1" actions={actions()} onClose={() => {}} />);
    expect((await screen.findByTestId("nc-ai-excluded")).textContent).toContain("AI 제외");
    expect(screen.queryByTestId("nc-view-toggle")).toBeNull();
  });

  it("AI 가 보는 머리말은 펼쳐야 보인다", async () => {
    render(<NoteContextPanel noteId="n1" actions={actions()} onClose={() => {}} />);
    fireEvent.click(await screen.findByTestId("nc-view-toggle"));
    expect(screen.getByTestId("nc-ai-view").textContent).toContain("type:");
  });

  it("저장된 draft 는 현행으로 보이고, 확인 버튼은 setVerified 를 부른 뒤 다시 읽는다", async () => {
    current = CTX({ knowledge: { ...CTX().knowledge, lifecycle: "draft" } });
    const a = actions();
    render(<NoteContextPanel noteId="n1" actions={a} onClose={() => {}} />);
    await screen.findByTestId("note-context");
    expect(screen.getByTestId("nc-lifecycle-current").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("nc-lifecycle-past").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByTestId("nc-verify-btn"));
    await waitFor(() => expect(a.setVerified).toHaveBeenCalledWith(true));
    await waitFor(() => expect(callMock.mock.calls.filter((c) => c[0] === "note_context_get").length).toBe(2));
  });

  it("지난 글 버튼 → setLifecycle('past') 뒤 대체 노트 고르기가 열린다", async () => {
    const a = actions();
    render(<NoteContextPanel noteId="n1" actions={a} onClose={() => {}} />);
    fireEvent.click(await screen.findByTestId("nc-lifecycle-past"));
    await waitFor(() => expect(a.setLifecycle).toHaveBeenCalledWith("past"));
    expect(await screen.findByTestId("picker")).toBeTruthy();
  });

  it("수명 바꾸기가 실패하면(false) 대체 노트 고르기를 열지 않는다", async () => {
    const a = { setVerified: vi.fn(async () => {}), setLifecycle: vi.fn(async () => false) };
    render(<NoteContextPanel noteId="n1" actions={a} onClose={() => {}} />);
    fireEvent.click(await screen.findByTestId("nc-lifecycle-past"));
    await waitFor(() => expect(a.setLifecycle).toHaveBeenCalledWith("past"));
    await waitFor(() => expect(callMock.mock.calls.filter((c) => c[0] === "note_context_get").length).toBe(2));
    expect(screen.queryByTestId("picker")).toBeNull();
  });
});
