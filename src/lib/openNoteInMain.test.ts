import { describe, it, expect, vi, beforeEach } from "vitest";

const { emit, callSilent } = vi.hoisted(() => ({ emit: vi.fn(async () => {}), callSilent: vi.fn(async () => ({ ok: true })) }));
vi.mock("@tauri-apps/api/event", () => ({ emit }));
vi.mock("./invoke", () => ({ callSilent }));

import { requestOpenNoteInMain } from "./openNoteInMain";

describe("requestOpenNoteInMain", () => {
  beforeEach(() => {
    emit.mockClear();
    callSilent.mockClear();
    callSilent.mockResolvedValue({ ok: true });
  });

  it("pet_open_main 으로 본 창을 앞으로 가져오며 note_id 를 넘긴다(숨은 본 창도 보인다)", async () => {
    await requestOpenNoteInMain("n1");
    expect(callSilent).toHaveBeenCalledWith("pet_open_main", { note_id: "n1" });
    expect(emit).not.toHaveBeenCalled();
  });

  it("커맨드가 실패하면 pet-open-note 이벤트로 폴백한다", async () => {
    callSilent.mockRejectedValueOnce(new Error("boom"));
    await requestOpenNoteInMain("n1");
    expect(emit).toHaveBeenCalledWith("pet-open-note", { note_id: "n1" });
  });
});
