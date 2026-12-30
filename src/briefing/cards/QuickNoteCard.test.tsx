import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";

vi.mock("../../lib/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/invoke")>()),
  call: vi.fn(),
  callSilent: vi.fn(),
}));

import { call, callSilent } from "../../lib/invoke";
import { t } from "../../i18n/t";
import { useSettingsStore } from "../../stores/settings";
import { QuickNoteCard, quickNoteDefaultTitle } from "./QuickNoteCard";

const body = () => screen.getByTestId("brf-quick-note") as HTMLTextAreaElement;
const title = () => screen.getByTestId("brf-quick-title") as HTMLInputElement;
const type = (el: HTMLElement, v: string) => fireEvent.change(el, { target: { value: v } });

describe("QuickNoteCard", () => {
  beforeEach(() => {
    useSettingsStore.setState({ uiLang: "en", quickNoteFolderId: "", setQuickNoteFolderId: vi.fn(async () => {}) });
    vi.mocked(call).mockReset().mockResolvedValue({ note_id: "n9", title: "x" });
    vi.mocked(callSilent).mockReset().mockImplementation((async (cmd: string) => {
      if (cmd === "folder_list_meta") return { folders: [{ id: "f1", name: "업무" }], notes_by_folder: {} };
      return undefined;
    }) as never);
  });

  it("제목을 비우면 고스트(지금 날짜·시각)가 제목이 된다 — 위치·상태는 기본이면 안 보낸다, 저장 뒤 비우고 onSaved", async () => {
    const onSaved = vi.fn();
    render(<QuickNoteCard onSaved={onSaved} />);
    expect(title().placeholder).toBe(`Auto title: ${quickNoteDefaultTitle(new Date(), "en")}`);
    type(body(), "  장보기 ");
    fireEvent.keyDown(body(), { key: "Enter" });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const args = vi.mocked(call).mock.calls[0][1] as Record<string, unknown>;
    expect(args.text).toBe("장보기");
    expect(typeof args.title).toBe("string");
    expect(args).not.toHaveProperty("folder_id");
    expect(args).not.toHaveProperty("status");
    expect(body().value).toBe("");
  });

  it("제목·위치(기억한 폴더)를 그대로 보낸다 — 제목 칸 Enter 는 내용으로 넘어갈 뿐 저장하지 않는다", async () => {
    useSettingsStore.setState({ quickNoteFolderId: "f1" });
    render(<QuickNoteCard onSaved={() => {}} />);
    await waitFor(() => expect(callSilent).toHaveBeenCalledWith("folder_list_meta", {}));
    type(title(), "회의");
    fireEvent.keyDown(title(), { key: "Enter" });
    expect(call).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(body());
    expect(screen.queryByTestId("brf-quick-status")).toBeNull(); // 상태 칩은 없다(오너 2026-11-26)
    expect(screen.getByTestId("brf-quick-folder").querySelector("svg")).toBeTruthy(); // 위치 칩에 폴더 아이콘
    type(body(), "안건\n둘째 줄");
    fireEvent.click(screen.getByTestId("brf-quick-submit"));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("pet_note_create", { text: "안건\n둘째 줄", title: "회의", folder_id: "f1" }),
    );
  });

  it("기억한 폴더가 목록에 없으면(지워짐) 인박스로 보낸다", async () => {
    useSettingsStore.setState({ quickNoteFolderId: "gone" });
    render(<QuickNoteCard onSaved={() => {}} />);
    await act(async () => {}); // 목록 도착
    type(body(), "메모");
    fireEvent.keyDown(body(), { key: "Enter" });
    await waitFor(() => expect(call).toHaveBeenCalled());
    expect(vi.mocked(call).mock.calls[0][1]).not.toHaveProperty("folder_id");
  });

  it("빈 내용·Shift+Enter·IME 조합 중 Enter 는 저장하지 않는다", () => {
    render(<QuickNoteCard onSaved={() => {}} />);
    type(body(), "   ");
    fireEvent.keyDown(body(), { key: "Enter" });
    type(body(), "한글");
    fireEvent.keyDown(body(), { key: "Enter", shiftKey: true });
    fireEvent.keyDown(body(), { key: "Enter", isComposing: true });
    expect(call).not.toHaveBeenCalled();
  });

  it("저장되면 '저장됨'이 잠시 뜨고, 실패하면 뜨지 않으며 쓴 글을 지킨다", async () => {
    const { unmount } = render(<QuickNoteCard onSaved={() => {}} />);
    type(body(), "메모");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.keyDown(body(), { key: "Enter" });
      await waitFor(() => expect(screen.getByText(t("briefing.quick_note_saved"))).toBeTruthy());
      await act(async () => { vi.advanceTimersByTime(1700); });
      expect(screen.queryByText(t("briefing.quick_note_saved"))).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    unmount();
    vi.mocked(call).mockReset().mockRejectedValue(new Error("boom"));
    const onSaved = vi.fn();
    render(<QuickNoteCard onSaved={onSaved} />);
    type(body(), "지키기");
    fireEvent.keyDown(body(), { key: "Enter" });
    await waitFor(() => expect(call).toHaveBeenCalled());
    await waitFor(() => expect(document.activeElement).toBe(body()));
    expect(body().value).toBe("지키기");
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.queryByText(t("briefing.quick_note_saved"))).toBeNull();
  });
});
