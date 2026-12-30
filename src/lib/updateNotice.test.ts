import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/app", () => ({ getVersion: () => Promise.resolve("0.6.1") }));
vi.mock("./env", () => ({ isBrowser: () => false }));
const openSettingsMock = vi.fn();
vi.mock("./openSettings", () => ({ openSettings: (...a: unknown[]) => openSettingsMock(...a) }));
vi.mock("./undo", () => ({ showToastOnly: vi.fn(() => 1), dismissToast: vi.fn() }));

import { installUpdateNotices } from "./updateNotice";
import { dismissNotice, resetFrameNoticesForTests, runNoticeAction, useFrameNotices } from "./frameNotices";
import { useUpdateStatus } from "../components/settings/updateStatus";
import { useSettingsStore } from "../stores/settings";

const notices = () => useFrameNotices.getState().notices;

describe("updateNotice — 업데이트는 앱 알림 행으로(대화상자 없음)", () => {
  const install = vi.fn(() => Promise.resolve());
  const setReleaseNotesPending = vi.fn((v: string) => {
    useSettingsStore.setState({ releaseNotesPending: v } as never);
    return Promise.resolve();
  });
  beforeEach(() => {
    resetFrameNoticesForTests();
    install.mockClear();
    setReleaseNotesPending.mockClear();
    useSettingsStore.setState({ noticeSnoozes: {}, releaseNotesPending: "", setReleaseNotesPending } as never);
    useUpdateStatus.setState({ phase: "idle", version: undefined, install } as never);
  });

  it("새 버전 → [설치]·[다음에 알림(7일)] 행, 설치 중엔 잠기고 최신이 되면 사라진다", () => {
    const off = installUpdateNotices();
    useUpdateStatus.setState({ phase: "available", version: "0.7.0" });
    expect(notices().map((n) => [n.key, n.snoozeDays, n.busy])).toEqual([["update:0.7.0", 7, false]]);
    runNoticeAction("update:0.7.0");
    expect(install).toHaveBeenCalledTimes(1);
    useUpdateStatus.setState({ phase: "installing" });
    expect(notices()[0].busy).toBe(true);
    useUpdateStatus.setState({ phase: "error" });
    expect(notices()[0].busy).toBe(false);
    useUpdateStatus.setState({ phase: "latest", version: undefined });
    expect(notices()).toEqual([]);
    off();
  });

  it("설치 뒤 첫 실행 → '업데이트했어요' 행, [변경 사항 보기] = 설정 앵커, 닫으면 보관값을 비운다 · 낡은 값은 조용히 비운다", async () => {
    useSettingsStore.setState({ releaseNotesPending: JSON.stringify({ version: "0.6.1", notes: "\n고친 것\n새 것" }) } as never);
    installUpdateNotices();
    await vi.waitFor(() => expect(notices().map((n) => n.key)).toEqual(["update-notes:0.6.1"]));
    expect(notices()[0].text).toBe("고친 것");
    runNoticeAction("update-notes:0.6.1");
    expect(openSettingsMock).toHaveBeenCalledWith("update_notes");
    dismissNotice("update-notes:0.6.1");
    expect(setReleaseNotesPending).toHaveBeenCalledWith("");

    resetFrameNoticesForTests();
    setReleaseNotesPending.mockClear();
    useSettingsStore.setState({ releaseNotesPending: JSON.stringify({ version: "0.5.0", notes: "옛" }) } as never);
    installUpdateNotices();
    await vi.waitFor(() => expect(setReleaseNotesPending).toHaveBeenCalledWith(""));
    expect(notices()).toEqual([]);
  });
});
