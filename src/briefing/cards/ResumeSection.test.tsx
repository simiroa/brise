import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("../../lib/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/invoke")>()),
  call: vi.fn(),
  callSilent: vi.fn(),
}));
vi.mock("../../lib/openNoteInMain", () => ({ requestOpenNoteInMain: vi.fn(() => Promise.resolve()) }));

import type { ResumeRow } from "../../lib/commands.gen";
import { callSilent } from "../../lib/invoke";
import { requestOpenNoteInMain } from "../../lib/openNoteInMain";
import { t } from "../../i18n/t";
import { useSettingsStore } from "../../stores/settings";
import { ResumeSection } from "./ResumeSection";

const rows = (first: ResumeRow["kind"]): ResumeRow[] => [
  { kind: first, note_id: "n1", section_id: null, title: "큐 테스트", text: null, at: new Date(Date.now() - 6 * 86_400_000).toISOString() },
  { kind: "decision", note_id: "n2", section_id: "s2", title: "큐에 저장", text: null, at: null },
  { kind: "open_item", note_id: "n3", section_id: "s3", title: "점검 노트", text: "중복 전송 확인", at: null },
];

function mockCmds(resume: ResumeRow[], folders = [{ id: "f1", name: "모바일" }]) {
  vi.mocked(callSilent).mockImplementation((cmd: string) =>
    Promise.resolve(cmd === "folder_list_meta" ? { folders, notes_by_folder: {} } : cmd === "briefing_resume" ? { rows: resume } : {}) as never,
  );
}

describe("ResumeSection", () => {
  beforeEach(() => {
    vi.mocked(callSilent).mockReset();
    vi.mocked(requestOpenNoteInMain).mockClear();
    localStorage.clear();
    useSettingsStore.setState({ uiLang: "en", activeWorkspaceId: "w1" });
  });

  it("고른 폴더의 줄을 라벨과 함께 그리고, 누르면 그 노트를 연다", async () => {
    localStorage.setItem("brise.resumeFolder:w1", "f1");
    mockCmds(rows("last_work"));
    render(<ResumeSection />);
    const last = await screen.findByTestId("brf-resume-last_work");
    expect(last.textContent).toContain(`${t("briefing.resume_last_work")} · 큐 테스트`);
    expect(screen.getByTestId("brf-resume-decision").textContent).toContain(t("briefing.resume_decision"));
    const open = screen.getByTestId("brf-resume-open_item");
    expect(open.textContent).toContain(`${t("briefing.resume_open_item")} · 중복 전송 확인`);
    fireEvent.click(open.querySelector("button")!);
    expect(requestOpenNoteInMain).toHaveBeenCalledWith("n3");
    expect(callSilent).toHaveBeenCalledWith("briefing_resume", { workspace_id: "w1", folder_id: "f1" });
  });

  it("7일 밖이면 '최근 변경' 라벨 — '마지막 작업'이라 쓰지 않는다", async () => {
    localStorage.setItem("brise.resumeFolder:w1", "f1");
    mockCmds(rows("recent_change"));
    render(<ResumeSection />);
    const row = await screen.findByTestId("brf-resume-recent_change");
    expect(row.textContent).toContain(t("briefing.resume_recent_change"));
    expect(screen.queryByTestId("brf-resume-last_work")).toBeNull();
  });

  it("폴더를 고르면 저장하고 그 폴더를 읽는다", async () => {
    mockCmds(rows("last_work"));
    render(<ResumeSection />);
    fireEvent.click(await screen.findByTestId("brf-resume-folder"));
    fireEvent.click(await screen.findByText("모바일"));
    await waitFor(() => expect(callSilent).toHaveBeenCalledWith("briefing_resume", { workspace_id: "w1", folder_id: "f1" }));
    expect(localStorage.getItem("brise.resumeFolder:w1")).toBe("f1");
  });

  it("줄이 없으면 선택 칸만, 폴더가 없으면 아무것도 그리지 않는다", async () => {
    localStorage.setItem("brise.resumeFolder:w1", "f1");
    mockCmds([]);
    const { unmount } = render(<ResumeSection />);
    await screen.findByTestId("brf-resume-folder");
    expect(screen.queryByTestId("brf-resume-last_work")).toBeNull();
    unmount();
    mockCmds([], []);
    const { container } = render(<ResumeSection />);
    await waitFor(() => expect(callSilent).toHaveBeenCalledWith("folder_list_meta", {}));
    expect(container.innerHTML).toBe("");
  });
});
