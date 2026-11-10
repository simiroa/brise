import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

// 지식 봉투 K5 — 파일로도 보관: 토글 하나, 켜면 문서 폴더 기본 위치, 끄기 = 빈 문자열.
const callMock = vi.fn();
vi.mock("../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
  flushAll: vi.fn(async () => {}),
  registerFlush: () => () => {},
}));
vi.mock("@tauri-apps/api/path", () => ({
  documentDir: async () => "C:\\Docs",
  join: async (...p: string[]) => p.join("\\"),
}));

import { OkfMirrorCard, mirrorFolderName } from "./OkfMirrorCard";
import { useSettingsStore } from "../../stores/settings";

const respond = (path: string) =>
  callMock.mockImplementation(async (cmd: string) => {
    if (cmd === "settings_get_all") return { settings: { okf_mirror_path: path } };
    if (cmd === "workspace_list") return { workspaces: [{ id: "abcdefgh-1234", name: "테스트 DB" }], active_id: "abcdefgh-1234" };
    return {};
  });

beforeEach(() => {
  callMock.mockReset();
  useSettingsStore.setState({ uiLang: "ko" } as never);
});

describe("OkfMirrorCard", () => {
  it("켜면 폴더를 묻지 않고 문서/Brise/<노트북> 에 저장한다", async () => {
    respond("");
    render(<OkfMirrorCard />);
    fireEvent.click(screen.getByTestId("okf-mirror-toggle"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("settings_set", { entries: { okf_mirror_path: "C:\\Docs\\Brise\\테스트 DB-abcdefgh" } }));
    expect((await screen.findByTestId("okf-mirror-path")).textContent).toContain("테스트 DB-abcdefgh");
  });

  it("끄면 빈 문자열을 저장하고 경로 줄이 사라진다", async () => {
    respond("D:\\mirror");
    render(<OkfMirrorCard />);
    expect((await screen.findByTestId("okf-mirror-path")).textContent).toBe("D:\\mirror");
    fireEvent.click(screen.getByTestId("okf-mirror-toggle"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("settings_set", { entries: { okf_mirror_path: "" } }));
    await waitFor(() => expect(screen.queryByTestId("okf-mirror-path")).toBeNull());
  });

  it("폴더 이름 — 금지 문자를 빼고, 이름이 같은 노트북이 겹치지 않게 id 를 붙인다", () => {
    expect(mirrorFolderName('a/b:c?"', "12345678-x")).toBe("a_b_c__-12345678");
    expect(mirrorFolderName("끝점. ", "12345678-x")).toBe("끝점-12345678");
    expect(mirrorFolderName("", "12345678-x")).toBe("12345678");
  });
});
