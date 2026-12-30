import { describe, expect, it, beforeEach, vi } from "vitest";
import { useSettingsStore as settings } from "./settings";
import { loadAppearanceSeed } from "../lib/appearance";

const { send, notice } = vi.hoisted(() => ({ send: vi.fn(), notice: vi.fn() }));
vi.mock("../lib/invoke", () => ({ call: send, callSilent: send, emitNotice: notice }));

beforeEach(() => {
  localStorage.clear();
  send.mockReset().mockResolvedValue({ ok: true });
  notice.mockClear();
  settings.setState({ activeWorkspaceId: "a", contentTint: 10, sheetAlpha: 0.8, emojiFavorites: ["a"] });
});

describe("setting previews", () => {
  it("rolls back the last rejected tint, CSS and boot seed", async () => {
    send.mockRejectedValueOnce(Error("offline"));
    await settings.getState().setContentTint(22);
    expect(settings.getState().contentTint).toBe(10);
    expect(loadAppearanceSeed().contentTint).toBe(10);
    expect(notice).toHaveBeenCalledTimes(1);
  });

  it("previews instantly but persists in order and reverts to the last success", async () => {
    let finish!: () => void;
    send.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ok:true}); }))
      .mockRejectedValueOnce(Error("late"));
    const s = settings.getState();
    const first = s.setSheetAlpha(0.65);
    const second = s.setSheetAlpha(0.45);
    expect(settings.getState().sheetAlpha).toBe(0.45);
    expect(document.documentElement.style.getPropertyValue("--sheet-alpha")).toBe("0.45");
    const writes = send.mock.calls.length;
    finish();
    await Promise.all([first, second]);
    expect(writes).toBe(1);
    expect(settings.getState().sheetAlpha).toBe(0.65);
    expect(loadAppearanceSeed().sheetAlpha).toBe(0.65);
    expect(document.documentElement.style.getPropertyValue("--sheet-alpha")).toBe("0.65");
  });

  it("keeps the last choice when the first save fails, even across a reload", async () => {
    send.mockRejectedValueOnce(Error("first"));
    const s = settings.getState();
    await Promise.all([s.setContentTint(5), s.setContentTint(9)]);
    expect(settings.getState().contentTint).toBe(9);
    expect(notice).not.toHaveBeenCalled();
    expect(send).toHaveBeenLastCalledWith("settings_set", { entries: { content_tint: 9 }, expected_workspace_id: "a" });
    send.mockResolvedValueOnce({ settings: { active_workspace_id: "a", content_tint: 9 } });
    await s.load();
    expect(settings.getState().contentTint).toBe(9);
  });

  it("restores global favorites after a failed toggle", async () => {
    send.mockRejectedValueOnce(Error("offline"));
    await settings.getState().toggleEmojiFavorite("b");
    expect(settings.getState().emojiFavorites).toEqual(["a"]);
    expect(notice).toHaveBeenCalledTimes(1);
  });

  it("loads the new notebook's saved value even when the previous write finishes during load", async () => {
    let finish!: () => void;
    let load!: () => void;
    send.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ ok: true }); }))
      .mockImplementationOnce(() => new Promise(resolve => {
        load = () => resolve({ settings: { active_workspace_id: "b", sheet_alpha: 0.96 } });
      }));
    const save = settings.getState().setSheetAlpha(0.4);
    settings.setState({ activeWorkspaceId: "b" });
    const reading = settings.getState().load();
    finish();
    await save;
    load();
    await reading;
    expect(settings.getState().sheetAlpha).toBe(0.96);
    expect(loadAppearanceSeed().sheetAlpha).toBe(0.96);
  });

  it("does not roll back another notebook or send it a queued slider change", async () => {
    let reject!: (e: Error) => void;
    send.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    const s = settings.getState();
    const first = s.setSheetAlpha(0.4);
    const second = s.setSheetAlpha(0.3);
    settings.setState({ activeWorkspaceId: "b", sheetAlpha: 0.95 });
    reject(Error("old"));
    await Promise.all([first, second]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(settings.getState().sheetAlpha).toBe(0.95);
  });
});
