import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

const getVersion = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/app", () => ({ getVersion }));
vi.mock("../../lib/env", async (orig) => ({ ...(await orig<typeof import("../../lib/env")>()), isTauri: () => true }));
const probe = vi.hoisted(() => vi.fn());
const install = vi.hoisted(() => vi.fn());
vi.mock("../../lib/updater", () => ({ probeUpdate: vi.fn(), installUpdate: vi.fn() }));

import { useSettingsStore } from "../../stores/settings";
import { useUpdateStatus } from "../../components/settings/updateStatus";
import { UpdateCard } from "./UpdateCard";

const setPending = vi.fn(async (v: string) => {
  useSettingsStore.setState({ releaseNotesPending: v });
});

beforeEach(() => {
  getVersion.mockResolvedValue("0.5.5");
  setPending.mockClear();
  useSettingsStore.setState({ releaseNotesPending: "", updateCheckAuto: false, setReleaseNotesPending: setPending });
  useUpdateStatus.setState({ phase: "idle", version: undefined, notes: null, probe, install });
});
afterEach(cleanup);

describe("UpdateCard", () => {
  it("아무것도 없으면 칸째 없다", async () => {
    const { container } = render(<UpdateCard />);
    await waitFor(() => expect(getVersion).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });

  it("새 버전이 있으면 설치 관문(useUpdateStatus.install)을 부른다", () => {
    useUpdateStatus.setState({ phase: "available", version: "0.6.0" });
    render(<UpdateCard />);
    expect(screen.getByTestId("brf-update-new").textContent).toContain("0.6.0");
    fireEvent.click(screen.getByTestId("brf-update-install"));
    expect(install).toHaveBeenCalledTimes(1);
  });

  it("저장된 버전이 현재 버전과 같으면 변경 로그를 보이고 [확인]이 비운다", async () => {
    useSettingsStore.setState({ releaseNotesPending: JSON.stringify({ version: "0.5.5", notes: "고침 하나" }) });
    render(<UpdateCard />);
    await waitFor(() => expect(screen.getByTestId("brf-update-notes").textContent).toContain("고침 하나"));
    fireEvent.click(screen.getByTestId("brf-update-ack"));
    expect(setPending).toHaveBeenCalledWith("");
    await waitFor(() => expect(screen.queryByTestId("brf-update-notes")).toBeNull());
  });

  it("버전이 다른 낡은 값은 표시 없이 비운다", async () => {
    useSettingsStore.setState({ releaseNotesPending: JSON.stringify({ version: "0.5.4", notes: "옛 로그" }) });
    const { container } = render(<UpdateCard />);
    await waitFor(() => expect(setPending).toHaveBeenCalledWith(""));
    expect(container.firstChild).toBeNull();
  });
});
