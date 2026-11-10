import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";

vi.mock("../../lib/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/invoke")>()),
  call: vi.fn(),
  callSilent: vi.fn(),
}));
vi.mock("../../lib/openNoteInMain", () => ({ requestOpenNoteInMain: vi.fn(() => Promise.resolve()) }));

import type { RecentWorkNote } from "../../lib/commands.gen";
import { call } from "../../lib/invoke";
import { BriefReadOnlyContext } from "../openNote";
import { requestOpenNoteInMain } from "../../lib/openNoteInMain";
import { t } from "../../i18n/t";
import { useSettingsStore } from "../../stores/settings";
import { RecentNotesCard } from "./RecentNotesCard";

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const items: RecentWorkNote[] = [
  { note_id: "n1", title: "회의록", folder_name: "업무", last_at: ago(12 * 60_000) },
  { note_id: "n2", title: "Untitled Note", folder_name: null, last_at: ago(3 * 3_600_000) },
];

describe("RecentNotesCard", () => {
  beforeEach(() => {
    vi.mocked(requestOpenNoteInMain).mockClear();
    useSettingsStore.setState({ uiLang: "en" });
  });

  it("제목 · 폴더(있으면) · 상대 시각을 그리고, 센티널 제목은 '제목 없음'으로", () => {
    render(<RecentNotesCard status="ready" items={items} reload={() => {}} />);
    const rows = screen.getAllByTestId("brf-recent-note-row");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("회의록");
    expect(rows[0].textContent).toContain("업무");
    expect(rows[0].textContent).toContain("12 minutes ago");
    expect(rows[1].textContent).toContain(t("note.untitled_note"));
    expect(rows[1].querySelector(".brf-recent-folder")).toBeNull();
    expect(rows[1].textContent).toContain("3 hours ago");
  });

  it("행을 누르면 본 창에서 그 노트를 연다", () => {
    render(<RecentNotesCard status="ready" items={items} reload={() => {}} />);
    fireEvent.click(screen.getAllByRole("button")[0]);
    expect(requestOpenNoteInMain).toHaveBeenCalledWith("n1");
  });

  it("0건이면 빈 상태 문구, 로딩·오류는 공통 상태 줄(오류는 재시도)", () => {
    const { rerender } = render(<RecentNotesCard status="ready" items={[]} reload={() => {}} />);
    expect(screen.getByTestId("brf-recent-notes").textContent).toContain(t("briefing.recent_notes_empty"));
    rerender(<RecentNotesCard status="loading" items={[]} reload={() => {}} />);
    expect(screen.getByRole("status")).toBeTruthy();
    const reload = vi.fn();
    rerender(<RecentNotesCard status="error" items={[]} reload={reload} />);
    fireEvent.click(screen.getByRole("button", { name: t("briefing.retry") }));
    expect(reload).toHaveBeenCalled();
  });

  it("loading 을 거쳐 ready 가 된 카드만 data-reveal — 처음부터 ready 면 없다", () => {
    const { rerender } = render(<RecentNotesCard status="ready" items={items} reload={() => {}} />);
    expect(screen.getByTestId("brf-recent-notes").hasAttribute("data-reveal")).toBe(false);
    rerender(<RecentNotesCard status="loading" items={[]} reload={() => {}} />);
    expect(screen.getByTestId("brf-recent-notes").hasAttribute("data-reveal")).toBe(false);
    rerender(<RecentNotesCard status="ready" items={items} reload={() => {}} />);
    expect(screen.getByTestId("brf-recent-notes").hasAttribute("data-reveal")).toBe(true);
  });

  describe("빠른 노트", () => {
    const input = () => screen.getByTestId("brf-quick-note") as HTMLTextAreaElement;
    const type = (v: string) => fireEvent.change(input(), { target: { value: v } });
    beforeEach(() => vi.mocked(call).mockReset().mockResolvedValue({ note_id: "n9", title: "x" }));

    it("Enter = 첫 줄 제목으로 만들고, 입력을 비우고 목록을 다시 읽는다(노트는 열지 않는다)", async () => {
      const reload = vi.fn();
      render(<RecentNotesCard status="ready" items={items} reload={reload} />);
      type("  장보기 ");
      fireEvent.keyDown(input(), { key: "Enter" });
      await waitFor(() => expect(reload).toHaveBeenCalled());
      expect(call).toHaveBeenCalledWith("pet_note_create", { text: "장보기", title: "장보기" });
      expect(input().value).toBe("");
      expect(requestOpenNoteInMain).not.toHaveBeenCalled();
    });

    it("저장되면 '저장됨' 확인이 뜨고 잠시 뒤 사라진다", async () => {
      render(<RecentNotesCard status="ready" items={items} reload={() => {}} />);
      type("메모");
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        fireEvent.keyDown(input(), { key: "Enter" });
        await waitFor(() => expect(screen.getByText(t("briefing.quick_note_saved"))).toBeTruthy());
        await act(async () => { vi.advanceTimersByTime(1700); });
        expect(screen.queryByText(t("briefing.quick_note_saved"))).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it("저장이 실패하면 확인은 뜨지 않는다", async () => {
      vi.mocked(call).mockImplementation(((cmd: string) => (cmd === "pet_note_create" ? Promise.reject(new Error("x")) : Promise.resolve(undefined))) as never);
      render(<RecentNotesCard status="ready" items={items} reload={() => {}} />);
      type("메모");
      fireEvent.keyDown(input(), { key: "Enter" });
      await waitFor(() => expect(call).toHaveBeenCalled());
      await Promise.resolve();
      expect(screen.queryByText(t("briefing.quick_note_saved"))).toBeNull();
    });

    it("여러 줄(Shift+Enter) = 첫 줄은 제목, 전체는 본문", async () => {
      render(<RecentNotesCard status="ready" items={items} reload={() => {}} />);
      type("제목\n둘째 줄\n셋째");
      fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
      expect(call).not.toHaveBeenCalled();
      fireEvent.keyDown(input(), { key: "Enter" });
      await waitFor(() => expect(call).toHaveBeenCalledWith("pet_note_create", { text: "제목\n둘째 줄\n셋째", title: "제목" }));
    });

    it("빈 입력·공백만이면 아무 일도 없다", () => {
      render(<RecentNotesCard status="ready" items={items} reload={() => {}} />);
      type("   \n ");
      fireEvent.keyDown(input(), { key: "Enter" });
      expect(call).not.toHaveBeenCalled();
    });

    it("IME 조합 중 Enter 는 저장하지 않는다", () => {
      render(<RecentNotesCard status="ready" items={items} reload={() => {}} />);
      type("한글");
      fireEvent.keyDown(input(), { key: "Enter", isComposing: true });
      expect(call).not.toHaveBeenCalled();
    });

    it("읽기 전용이면 입력이 없다", () => {
      render(
        <BriefReadOnlyContext.Provider value={true}>
          <RecentNotesCard status="ready" items={items} reload={() => {}} />
        </BriefReadOnlyContext.Provider>,
      );
      expect(screen.queryByTestId("brf-quick-note")).toBeNull();
    });

    it("실패하면 쓴 글을 지키고 목록을 다시 읽지 않는다", async () => {
      vi.mocked(call).mockImplementation(async (cmd: string) => { if (cmd === "pet_note_create") throw new Error("boom"); return undefined as never; });
      const reload = vi.fn();
      render(<RecentNotesCard status="ready" items={items} reload={reload} />);
      type("지키기");
      fireEvent.keyDown(input(), { key: "Enter" });
      await waitFor(() => expect(call).toHaveBeenCalled());
      await waitFor(() => expect(document.activeElement).toBe(input()));
      expect(input().value).toBe("지키기");
      expect(reload).not.toHaveBeenCalled();
    });
  });
});
