import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { RunChip, ScheduledCard } from "./ScheduledRunParts";
import { chatParts } from "./chatParts";
import { parsePetMessageMeta } from "../../../plugins/pet/bridge/petChatHistory";
import { useAiPresetsStore } from "../../../stores/aiPresets";
import { useSettingsStore } from "../../../stores/settings";
import type { AiActionPreset } from "../../../stores/aiPrompts";

const callMock = vi.fn();
vi.mock("../../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
  flushAll: vi.fn().mockResolvedValue(undefined),
  registerFlush: vi.fn(),
}));

const draft = { name: "정치·경제 보고서", prompt: "정치·경제 보고서 만들어줘", rrule: "FREQ=DAILY", time: "08:00", start: "2026-11-02", timeGuessed: true };

describe("예약 실행 챗 파트(W8)", () => {
  beforeEach(() => {
    callMock.mockReset();
    callMock.mockResolvedValue({ ok: true });
    useSettingsStore.setState({ uiLang: "ko", activeWorkspaceId: "w1" });
    useAiPresetsStore.setState({ list: [], loaded: true, loadFailed: false });
  });

  it("[예약 만들기] → 프리셋 저장(예약 필드 없음) + 그 프리셋을 참조하는 켜진 질문 답변 역할, 되돌리기 → 역할·프리셋 삭제", async () => {
    callMock.mockImplementation(async (cmd: string) => (cmd === "automation_save" ? { id: "role1" } : { ok: true }));
    render(<RunChip draft={draft} />);
    fireEvent.click(screen.getByTestId("chat-run-create"));
    await waitFor(() => expect(screen.getByTestId("chat-run-done")).toBeTruthy());
    const presetWrite = callMock.mock.calls.find((c) => c[0] === "settings_set")!;
    const saved = (presetWrite[1] as { entries: { ai_action_presets: (AiActionPreset & { schedule?: unknown })[] } }).entries.ai_action_presets;
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ name: draft.name, prompt: draft.prompt, kind: "text", isBuiltin: false });
    expect(saved[0].schedule).toBeUndefined();
    const role = callMock.mock.calls.find((c) => c[0] === "automation_save")![1] as Record<string, unknown>;
    expect(role).toMatchObject({
      workspace_id: "w1",
      kind: "answer",
      trigger_kind: "repeat",
      trigger: { rrule: "FREQ=DAILY", time: "08:00", start: "2026-11-02" },
      config: { preset_id: saved[0].id },
    });
    expect(role).not.toHaveProperty("instruction"); // 글은 프리셋에 — 역할엔 복사하지 않는다
    expect(callMock).toHaveBeenCalledWith("automation_set_enabled", { id: "role1", enabled: true });
    fireEvent.click(screen.getByTestId("chat-run-undo"));
    await waitFor(() => expect(useAiPresetsStore.getState().list).toHaveLength(0));
    expect(callMock).toHaveBeenCalledWith("automation_delete", { id: "role1" });
  });

  it("역할 저장이 실패하면 방금 만든 프리셋을 되돌려 역할 없는 프리셋이 남지 않는다", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "automation_save") throw new Error("VALIDATION");
      return { ok: true };
    });
    render(<RunChip draft={draft} />);
    fireEvent.click(screen.getByTestId("chat-run-create"));
    await waitFor(() => expect(useAiPresetsStore.getState().list).toHaveLength(0));
    expect(screen.queryByTestId("chat-run-done")).toBeNull();
  });

  it("배달 카드 — meta.scheduled 가 파트가 되고, 성공이면 노트 열기·이어 묻기, 실패면 이유", () => {
    const meta = parsePetMessageMeta(JSON.stringify({ scheduled: { preset_id: "p1", name: "아침 정리", note_id: "n1", date: "2026-11-02", status: "ok", reason: null } }));
    const parts = chatParts({ role: "assistant", text: "정리했어요", ...meta }, "정리했어요");
    const card = parts.find((p) => p.kind === "scheduled");
    expect(card).toBeTruthy();
    const open = vi.fn();
    const follow = vi.fn();
    const { unmount } = render(<ScheduledCard scheduled={meta.scheduled!} onOpenNote={open} onFollowup={follow} />);
    fireEvent.click(screen.getByTestId("chat-scheduled-open"));
    fireEvent.click(screen.getByTestId("chat-scheduled-followup"));
    expect(open).toHaveBeenCalledWith("n1");
    expect(follow).toHaveBeenCalledWith("n1", "2026-11-02 아침 정리");
    unmount();
    render(<ScheduledCard scheduled={{ ...meta.scheduled!, status: "failed", note_id: null, reason: "daily_cap" }} onOpenNote={open} />);
    expect(screen.getByTestId("chat-scheduled-failed").textContent).toContain("상한");
    expect(screen.queryByTestId("chat-scheduled-open")).toBeNull();
  });
});
