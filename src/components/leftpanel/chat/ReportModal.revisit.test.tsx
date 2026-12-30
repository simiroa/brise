import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

// W4 — 다시 볼 기록이 첫 구역, 관리 항목은 "정리 요청 N건" 한 묶음(접지 않음). 옛 형식 보고서는 그대로.
const callMock = vi.fn();
vi.mock("../../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
  flushAll: vi.fn(async () => {}),
  registerFlush: () => () => {},
}));
vi.mock("../../../lib/undo", () => ({ showUndoToast: vi.fn() }));
vi.mock("../../../lazySurfaces", () => ({ LazyChatMarkdown: ({ text }: { text: string }) => <div>{text}</div> }));
vi.mock("../../../lib/env", async (orig) => ({ ...(await orig<typeof import("../../../lib/env")>()), isBrowser: () => false }));

import { ReportModal } from "./ReportModal";

const show = (report: object) => {
  callMock.mockImplementation(async (cmd: string) => {
    if (cmd === "note_get") return { note: { id: "rep", title: "보고", status: null }, sections: [{ body_md: "본문" }] };
    if (cmd === "brain_run_get") return { report };
    return {};
  });
  render(<ReportModal runId="r" noteId="rep" onClose={() => {}} onOpenNote={() => {}} onFollowup={() => {}} />);
};

beforeEach(() => callMock.mockReset());

describe("ReportModal — 업무/관리 구분", () => {
  it("revisit 가 있으면 첫 구역으로 그린다", async () => {
    show({ revisit: [{ note_id: "b", title: "B 노트", reason: "open_item" }], counts: {}, today: [{ kind: "x", text: "오늘" }] });
    const sec = await screen.findByTestId("chat-report-revisit");
    expect(sec.textContent).toContain("B 노트");
    expect(screen.getAllByTestId("chat-report-revisit-row")).toHaveLength(1);
    const modal = screen.getByTestId("chat-report-modal");
    expect(modal.firstElementChild).toBe(sec);
  });

  it("옛 형식(revisit 없음)·빈 목록은 구역을 그리지 않는다", async () => {
    show({ today: [{ kind: "x", text: "오늘" }] });
    await screen.findByTestId("chat-report-today");
    expect(screen.queryByTestId("chat-report-revisit")).toBeNull();
    expect(screen.queryByTestId("chat-report-maintenance")).toBeNull();
  });

  it("관리 항목은 '정리 요청 N건' 아래에 접히지 않고 보인다(확인 필요 포함)", async () => {
    show({
      revisit: [],
      today: [{ kind: "review", text: "확인 필요 1" }],
      needs_review: [{ id: "n9", title: "수상한 노트" }],
      merge_suggestions: [{ keep_id: "k", keep_title: "달리기", drop_id: "d", drop_title: "러닝" }],
      suggestion: { key: "k1", folder_id: "f", reason: "r", line: "지침 한 줄" },
    });
    const group = await screen.findByTestId("chat-report-maintenance");
    expect(group.textContent).toContain("3");
    expect(group.querySelector('[data-testid="chat-report-review"]')).not.toBeNull();
    expect(group.querySelector('[data-testid="chat-report-merge"]')).not.toBeNull();
    expect(group.querySelector('[data-testid="chat-report-suggestion"]')).not.toBeNull();
    expect(group.closest("details")).toBeNull();
  });
});
