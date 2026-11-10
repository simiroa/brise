import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

// 장기 유지 L7 — 보고서 모달의 [합치기] 칩: 누르면 brain_topic_merge, 칩은 사라지고 되돌리기 토스트.
const callMock = vi.fn();
vi.mock("../../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
  flushAll: vi.fn(async () => {}),
  registerFlush: () => () => {},
}));
const undoMock = vi.fn();
vi.mock("../../../lib/undo", () => ({ showUndoToast: (...a: unknown[]) => undoMock(...a) }));
vi.mock("../../../lazySurfaces", () => ({ LazyChatMarkdown: ({ text }: { text: string }) => <div>{text}</div> }));

const browserMock = vi.fn(() => false);
vi.mock("../../../lib/env", async (orig) => ({ ...(await orig<typeof import("../../../lib/env")>()), isBrowser: () => browserMock() }));

import { ReportModal } from "./ReportModal";

const SUGG = { keep_id: "k1", keep_title: "달리기", drop_id: "d1", drop_title: "러닝" };

beforeEach(() => {
  callMock.mockReset();
  undoMock.mockReset();
  browserMock.mockReturnValue(false);
  callMock.mockImplementation(async (cmd: string) => {
    if (cmd === "note_get") return { note: { id: "rep", title: "보고", status: null }, sections: [{ body_md: "본문" }] };
    if (cmd === "brain_run_get") return { report: { merge_suggestions: [SUGG] } };
    if (cmd === "brain_topic_merge") return { run_id: "run-m" };
    return {};
  });
});

describe("ReportModal — 합치기 칩", () => {
  it("제안마다 [합치기], 누르면 brain_topic_merge 후 사라지고 되돌리기는 그 실행을 되돌린다", async () => {
    render(<ReportModal runId="r" noteId="rep" onClose={() => {}} onOpenNote={() => {}} onFollowup={() => {}} />);
    const row = await screen.findByTestId("chat-report-merge");
    expect(row.textContent).toContain("달리기 ← 러닝");
    fireEvent.click(screen.getByTestId("chat-merge-accept"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_topic_merge", { keep_id: "k1", drop_id: "d1" }));
    await waitFor(() => expect(screen.queryByTestId("chat-report-merge")).toBeNull());
    const undo = undoMock.mock.calls[0][1] as () => void;
    undo();
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_run_undo", { run_id: "run-m" }));
  });

  it("L10 — 오늘 할 일이 맨 위, 확인 필요 줄의 [확인]은 brain_review_done 후 사라지고 본문은 접힌다", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "note_get") return { note: { id: "rep", title: "보고", status: null }, sections: [{ body_md: "본문" }] };
      if (cmd === "brain_run_get") return { report: { today: [{ kind: "review", text: "확인 필요 1" }], needs_review: [{ id: "n9", title: "수상한 노트" }] } };
      return {};
    });
    render(<ReportModal runId="r" noteId="rep" onClose={() => {}} onOpenNote={() => {}} onFollowup={() => {}} />);
    expect((await screen.findByTestId("chat-report-today")).textContent).toContain("확인 필요 1");
    expect((screen.getByTestId("chat-report-body") as HTMLDetailsElement).open).toBe(false);
    fireEvent.click(screen.getByTestId("chat-review-done"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_review_done", { note_id: "n9" }));
    await waitFor(() => expect(screen.queryByTestId("chat-report-review")).toBeNull());
  });

  it("음성 — 제안이 없으면 칩도 없다", async () => {
    callMock.mockImplementation(async (cmd: string) => (cmd === "brain_run_get" ? { report: {} } : cmd === "note_get" ? { note: { id: "rep", title: "보고", status: null }, sections: [] } : {}));
    render(<ReportModal runId="r" noteId="rep" onClose={() => {}} onOpenNote={() => {}} onFollowup={() => {}} />);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("brain_run_get", { run_id: "r" }));
    expect(screen.queryByTestId("chat-report-merge")).toBeNull();
  });

  it("폰(원격 HTTP) — 오늘 할 일·[확인]은 그대로, http:false 인 합치기 칩·되돌리기는 그리지 않는다 (L10 ⑤)", async () => {
    browserMock.mockReturnValue(true);
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "note_get") return { note: { id: "rep", title: "보고", status: null }, sections: [{ body_md: "본문" }] };
      if (cmd === "brain_run_get")
        return { report: { today: [{ kind: "review", text: "확인 필요 1" }], needs_review: [{ id: "n9", title: "수상한 노트" }], merge_suggestions: [SUGG], tidy_run_ids: ["t1"] } };
      return {};
    });
    render(<ReportModal runId="r" noteId="rep" onClose={() => {}} onOpenNote={() => {}} onFollowup={() => {}} />);
    expect((await screen.findByTestId("chat-report-today")).textContent).toContain("확인 필요 1");
    expect(screen.getByTestId("chat-review-done")).toBeTruthy();
    expect(screen.queryByTestId("chat-report-merge")).toBeNull();
    expect(screen.queryByTestId("chat-report-undo")).toBeNull();
  });
});
