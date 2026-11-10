import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { PlannedWrite } from "../../../lib/commands.gen";

const callMock = vi.fn();
vi.mock("../../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
  flushAll: vi.fn().mockResolvedValue(undefined),
  registerFlush: vi.fn(),
}));
vi.mock("../../../stores/notes", () => ({
  useNotesStore: { getState: () => ({ loadTree: vi.fn().mockResolvedValue(undefined), reloadActive: vi.fn().mockResolvedValue(undefined) }) },
}));

import { WriteChips } from "./WriteParts";
import { chatParts } from "./chatParts";
import { parsePetMessageMeta } from "../../../plugins/pet/bridge/petChatHistory";
import { AiAgentReviewModal } from "../../../lazySurfaces";

beforeAll(async () => {
  await AiAgentReviewModal.preload();
});

let seq = 0;
const w = (tool: string, summary: string, fromWeb = false): PlannedWrite => ({
  id: `w${++seq}`,
  tool,
  args: { note_id: "n1", title: summary, body: `${summary} 본문` },
  summary,
  note_id: "n1",
  note_title: "회의록",
  from_web: fromWeb,
});

const applyCalls = () => callMock.mock.calls.filter((c) => c[0] === "chat_plan_apply");

describe("쓰기 제안 파트(W9)", () => {
  beforeEach(() => {
    callMock.mockReset();
    callMock.mockImplementation(async (cmd: string) =>
      cmd === "chat_plan_apply" ? { applied: 1, undo_token: "chat-plan:x" } : { undone: 1, conflicts: 0, unrestorable: 0, skipped: [] },
    );
  });

  it("1건 → [적용] 칩 → chat_plan_apply 한 번, 되돌리기 → chat_plan_undo", async () => {
    const one = w("section_create", "요약");
    render(<WriteChips writes={[one]} stale={false} />);
    expect(screen.getByTestId("chat-writes-summary").textContent).toContain("요약");
    expect(screen.queryByTestId("chat-writes-review")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-writes-apply"));
    await waitFor(() => expect(screen.getByTestId("chat-writes-done")).toBeTruthy());
    expect(applyCalls()).toHaveLength(1);
    expect(applyCalls()[0][1]).toEqual({ items: [{ tool: "section_create", args: one.args }] });
    fireEvent.click(screen.getByTestId("chat-writes-undo"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("chat_plan_undo", { undo_token: "chat-plan:x" }));
    await waitFor(() => expect(screen.getByTestId("chat-writes-apply")).toBeTruthy());
    expect(screen.queryByTestId("chat-writes-web")).toBeNull();
  });

  it("3건 → [쓰기 3건 검토] → 모달 체크박스(웹 항목은 기본 해제) → 체크한 것만 적용", async () => {
    const a = w("section_create", "요약");
    const b = w("note_set_status", "done");
    const c = w("attachment_add_link", "https://web.test", true);
    render(<WriteChips writes={[a, b, c]} stale={false} />);
    expect(screen.queryByTestId("chat-writes-apply")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-writes-review"));
    const boxA = (await screen.findByTestId(`ai-plan-action-${a.id}`)) as HTMLInputElement;
    const boxB = screen.getByTestId(`ai-plan-action-${b.id}`) as HTMLInputElement;
    const boxC = screen.getByTestId(`ai-plan-action-${c.id}`) as HTMLInputElement;
    expect([boxA.checked, boxB.checked, boxC.checked]).toEqual([true, true, false]);
    expect(screen.getByTestId(`ai-plan-badge-${c.id}-web`)).toBeTruthy();
    fireEvent.click(boxB); // 상태 변경은 뺀다
    fireEvent.click(screen.getByTestId("ai-plan-apply"));
    await waitFor(() => expect(screen.getByTestId("chat-writes-done")).toBeTruthy());
    expect(applyCalls()).toHaveLength(1);
    expect((applyCalls()[0][1] as { items: { tool: string }[] }).items.map((i) => i.tool)).toEqual(["section_create"]);
  });

  it("1건이 웹 턴 제안이면 칩에 웹 근거 배지", () => {
    render(<WriteChips writes={[w("attachment_add_link", "https://web.test", true)]} stale={false} />);
    expect(screen.getByTestId("chat-writes-web")).toBeTruthy();
  });

  it("적용 실패(call 이 throw) → 칩이 그대로 남는다(되돌릴 것 없음)", async () => {
    callMock.mockRejectedValueOnce(new Error("item 1: boom"));
    render(<WriteChips writes={[w("note_create", "새 노트")]} stale={false} />);
    fireEvent.click(screen.getByTestId("chat-writes-apply"));
    await waitFor(() => expect(applyCalls()).toHaveLength(1));
    expect(screen.queryByTestId("chat-writes-done")).toBeNull();
    expect(screen.getByTestId("chat-writes-apply")).toBeTruthy();
  });

  it("meta: 정상은 plannedWrites(적용 가능), 잘린 것은 stub → stale 파트(적용 불가)", () => {
    const full = parsePetMessageMeta(JSON.stringify({ planned_writes: [{ id: "a", tool: "note_create", args: { title: "t", body: "b" }, summary: "t", from_web: false }] }));
    expect(full.plannedWrites?.[0].args).toEqual({ title: "t", body: "b" });
    const cut = parsePetMessageMeta(JSON.stringify({ planned_truncated: true, planned_writes: [{ id: "a", tool: "note_create", summary: "t", from_web: false }] }));
    expect(cut.plannedWrites).toBeUndefined();
    const parts = chatParts({ role: "assistant", text: "x", ...cut }, "x");
    expect(parts.find((p) => p.kind === "writes")).toMatchObject({ stale: true });
    render(<WriteChips writes={cut.plannedStubs ?? []} stale />);
    expect(screen.getByTestId("chat-writes-stale")).toBeTruthy();
    expect(screen.queryByTestId("chat-writes-apply")).toBeNull();
  });
});
