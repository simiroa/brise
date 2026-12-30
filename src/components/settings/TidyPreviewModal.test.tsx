import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { TidyPreview } from "../../lib/commands.gen";

// PLAN-2026-12-14-brain-reuse W2 — 미리보기 항목을 그리고, 체크 해제한 것은 빼고 고른 id 만 적용하며, 적용이 실패하면 창이 남는다.
const callMock = vi.fn();
const silentMock = vi.fn();
vi.mock("../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => silentMock(...args),
  emitNotice: vi.fn(),
  flushAll: vi.fn(async () => {}),
  registerFlush: () => () => {},
}));
vi.mock("../../lib/openNoteInMain", () => ({ requestOpenNoteInMain: vi.fn(async () => {}) }));

import { TidyPreviewModal } from "./TidyPreviewModal";
import { useSettingsStore } from "../../stores/settings";

const item = (id: string, title: string, extra: Partial<TidyPreview["items"][number]> = {}) => ({
  note_id: id,
  title,
  folder_before: "받은편지함",
  folder_after: "자료",
  tags_before: [],
  tags_after: ["회의"],
  date_before: null,
  date_after: "2026-05-03",
  region_before: null,
  region_after: null,
  role: null,
  topic_hint: null,
  stale: false,
  hold: null,
  ...extra,
});

const preview: TidyPreview = {
  run_id: "p1",
  status: "ok",
  error_code: null,
  ai_calls: 3,
  expires_at: "2999-01-01T00:00:00Z",
  expired: false,
  applied_run_id: null,
  items: [item("n1", "첫 노트"), item("n2", "둘째 노트"), item("n3", "결정", { hold: "decision_note" })],
  excluded: [{ note_id: "n4", title: "빈 노트", reason: "empty_body" }],
};

const props = () => ({ runId: "p1", autoOn: true, onEnableAuto: vi.fn(async () => true), onUndo: vi.fn(async () => null), onClose: vi.fn() });

beforeEach(() => {
  callMock.mockReset();
  silentMock.mockReset();
  silentMock.mockResolvedValue(preview);
  useSettingsStore.setState({ uiLang: "ko" } as never);
});

describe("TidyPreviewModal", () => {
  it("항목·전후·제외 이유·호출 비용을 그리고, 보류 항목은 고를 수 없다", async () => {
    render(<TidyPreviewModal {...props()} />);
    await waitFor(() => expect(screen.getAllByTestId("tidy-preview-item")).toHaveLength(3));
    expect(screen.getByText("첫 노트")).toBeTruthy();
    expect(screen.getByTestId("tidy-preview-cost").textContent).toContain("3");
    expect(screen.getByTestId("tidy-preview-excluded").textContent).toContain("빈 노트");
    expect((screen.getByTestId("tidy-preview-check-n3") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId("tidy-preview-check-n1") as HTMLInputElement).checked).toBe(true);
  });

  it("체크 해제한 항목은 빼고 고른 id 만 보낸다", async () => {
    callMock.mockResolvedValue({ run_id: "r2", applied: 1, skipped: [], failed: 0 });
    render(<TidyPreviewModal {...props()} />);
    await waitFor(() => screen.getByTestId("tidy-preview-check-n2"));
    fireEvent.click(screen.getByTestId("tidy-preview-check-n2"));
    fireEvent.click(screen.getByTestId("tidy-preview-apply"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_tidy_apply", { run_id: "p1", item_ids: ["n1"] }));
    await waitFor(() => screen.getByTestId("tidy-preview-result"));
    expect(screen.getByTestId("tidy-preview-undo")).toBeTruthy();
  });

  it("적용이 실패하면 창이 남고 다시 누를 수 있다", async () => {
    callMock.mockRejectedValue(new Error("VALIDATION: preview_expired"));
    const p = props();
    render(<TidyPreviewModal {...p} />);
    await waitFor(() => screen.getByTestId("tidy-preview-apply"));
    fireEvent.click(screen.getByTestId("tidy-preview-apply"));
    await waitFor(() => expect(callMock).toHaveBeenCalled());
    await waitFor(() => expect((screen.getByTestId("tidy-preview-apply") as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByTestId("tidy-preview-result")).toBeNull();
    expect(p.onClose).not.toHaveBeenCalled();
  });

  it("도는 동안은 적용할 수 없다", async () => {
    silentMock.mockResolvedValue({ ...preview, status: "running", items: [], excluded: [] });
    render(<TidyPreviewModal {...props()} />);
    await waitFor(() => screen.getByTestId("tidy-preview-running"));
    expect((screen.getByTestId("tidy-preview-apply") as HTMLButtonElement).disabled).toBe(true);
  });
});
