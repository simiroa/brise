import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const callMock = vi.fn();
const callSilentMock = vi.fn();
const noticeMock = vi.fn();
const reportMock = vi.fn();
const insertMock = vi.fn();
vi.mock("../../../../lib/invoke", async (orig) => ({
  ...(await orig<object>()),
  call: (...a: unknown[]) => callMock(...a),
  callSilent: (...a: unknown[]) => callSilentMock(...a),
  emitNotice: (...a: unknown[]) => noticeMock(...a),
}));
vi.mock("../../../../lib/diag", () => ({ reportFallback: (...a: unknown[]) => reportMock(...a) }));
vi.mock("../../../../lib/aiSectionBridge", () => ({ insertAiSection: (...a: unknown[]) => insertMock(...a) }));
vi.mock("../../../../lazySurfaces", () => ({ LazyChatPlacesMap: () => <div data-testid="map-stub" /> }));
const deleteNoteMock = vi.fn();
vi.mock("../../../../lib/noteActions", () => ({
  createInboxMemo: (text: string, title?: string) => callMock("pet_note_create", { text, title }),
  deleteNote: (...a: unknown[]) => deleteNoteMock(...a),
}));
vi.mock("../../../../lib/urls", () => ({ openExternalUrl: vi.fn() }));

import { ChatMarkdown } from "../ChatMarkdown";
import { useNotesStore } from "../../../../stores/notes";

const md = (text: string) => render(<ChatMarkdown text={text} formats />);

describe("answer format blocks (W8)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useNotesStore.setState({ activeNote: { note: { id: "n1", title: "t" }, sections: [] }, bumpAttachmentRevision: vi.fn() } as never);
    insertMock.mockResolvedValue({ id: "sec1" });
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "note_regions_list") return { regions: [{ position: 0 }] };
      if (cmd === "pet_note_create") return { note_id: "n9", title: "할 일" };
      if (cmd === "note_dates_list") return { dates: [{ id: "p0", position: 0 }] };
      return {};
    });
  });

  it("diagram block renders a static svg and its save chip inserts a diagram section into the open note", async () => {
    md("관계예요\n\n```diagram\n사업\n  고객\n  가격\n```\n");
    expect(screen.getByTestId("chat-fmt-diagram").querySelector("svg")).toBeTruthy();
    fireEvent.click(screen.getByTestId("chat-fmt-diagram-save"));
    await waitFor(() => expect(insertMock).toHaveBeenCalledWith(expect.any(String), expect.any(String), "n1", "diagram"));
  });

  it("a broken block stays a code block and is reported, never silent", () => {
    md("```dates\n내일 | 치과\n```\n");
    expect(screen.queryByTestId("chat-fmt-dates")).toBeNull();
    expect(document.querySelector("pre code")?.textContent).toContain("내일");
    expect(reportMock).toHaveBeenCalledWith("chat", "format_invalid", "dates");
  });

  it("places: nothing leaves the app until \"show on map\" is pressed; then the chip adds only the found as waypoints", async () => {
    callSilentMock.mockImplementation(async (_c: string, args: { query: string }) =>
      args.query === "우도" ? { results: [{ label: "우도", lat: 33.5, lng: 126.9 }] } : { results: [] },
    );
    md("```places\n우도 | 자전거\n없는섬\n```\n");
    await Promise.resolve();
    expect(callSilentMock).not.toHaveBeenCalled(); // 클릭 전엔 지명이 외부로 나가지 않는다.
    expect(screen.queryByTestId("chat-fmt-places-add")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-fmt-places-show"));
    await waitFor(() => expect(screen.getByTestId("map-stub")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("chat-fmt-places-list").textContent).toMatch(/찾지 못함|못 찾음|not found|introuvable/));
    expect(callSilentMock).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByTestId("chat-fmt-places-add"));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith("note_region_add", { note_id: "n1", name: "우도", lat: 33.5, lng: 126.9, position: 1 }),
    );
    expect(callMock.mock.calls.filter((c) => c[0] === "note_region_add")).toHaveLength(1);
  });

  it("places: a failure halfway rolls back the regions already added", async () => {
    callSilentMock.mockImplementation(async (c: string, args: { query?: string }) =>
      c === "geocode_search" ? { results: [{ label: args.query, lat: 1, lng: 2 }] } : {},
    );
    let n = 0;
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "note_regions_list") return { regions: [] };
      if (cmd === "note_region_add") {
        if (++n === 2) throw new Error("boom");
        return { id: "r1" };
      }
      return {};
    });
    md("```places\n롤백하나\n롤백둘\n```\n");
    fireEvent.click(screen.getByTestId("chat-fmt-places-show"));
    await waitFor(() => expect(screen.getByTestId("chat-fmt-places-add")).toBeTruthy());
    fireEvent.click(screen.getByTestId("chat-fmt-places-add"));
    await waitFor(() => expect(callSilentMock).toHaveBeenCalledWith("note_region_remove", { id: "r1" }));
    expect(screen.queryByTestId("chat-fmt-places-add-done")).toBeNull();
  });

  it("a write chip runs once on a fast double click, then shows done + undo, and undo restores the chip", async () => {
    md("```diagram\n더블\n  클릭\n```\n");
    const chip = screen.getByTestId("chat-fmt-diagram-save");
    fireEvent.click(chip);
    fireEvent.click(chip);
    await waitFor(() => expect(screen.getByTestId("chat-fmt-diagram-save-done")).toBeTruthy());
    expect(insertMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("chat-fmt-diagram-save")).toBeNull(); // 재삽입 막힘
    fireEvent.click(screen.getByTestId("chat-fmt-diagram-save-undo"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("section_delete", { id: "sec1" }));
    await waitFor(() => expect(screen.getByTestId("chat-fmt-diagram-save")).toBeTruthy());
  });

  it("dates: a failure halfway removes the dates already added (no partial insert left behind)", async () => {
    let n = 0;
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "note_date_add") {
        if (++n === 2) throw new Error("boom");
        return { id: "d1" };
      }
      return {};
    });
    md("```dates\n2027-01-01 | 하나\n2027-01-02 | 둘\n```\n");
    fireEvent.click(screen.getByTestId("chat-fmt-dates-add"));
    await waitFor(() => expect(callSilentMock).toHaveBeenCalledWith("note_date_remove", { id: "d1" }));
    expect(screen.queryByTestId("chat-fmt-dates-add-done")).toBeNull();
  });

  it("dates: chips list the dates and the add chip writes each as a note date", async () => {
    md("```dates\n2026-11-05 | 치과\n```\n");
    expect(screen.getAllByTestId("chat-fmt-date")[0].textContent).toContain("2026-11-05");
    fireEvent.click(screen.getByTestId("chat-fmt-dates-add"));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith("note_date_add", { note_id: "n1", year: 2026, month: 11, day: 5, label: "치과", remind: false }),
    );
  });

  it("dates: time, recurrence and reminder columns reach the note date; no open note → one new inbox note holds every row, undo deletes the note", async () => {
    useNotesStore.setState({ activeNote: null, bumpAttachmentRevision: vi.fn() } as never);
    md("```dates\n2026-11-09 10:00-11:00 | 팀 회의 | 매주 월 | 알림\n2026-11-16 | 후속\n```\n");
    fireEvent.click(screen.getByTestId("chat-fmt-dates-add"));
    await waitFor(() => expect(screen.getByTestId("chat-fmt-dates-add-done")).toBeTruthy());
    expect(callMock).toHaveBeenCalledWith("pet_note_create", { text: "팀 회의", title: "팀 회의" });
    // 첫 행 = 새 메모의 대표 날짜(오늘로 만들어진 행을 일정으로 고친다), 나머지 행 = 관련 날짜.
    expect(callMock).toHaveBeenCalledWith("note_date_update", expect.objectContaining({
      id: "p0", year: 2026, month: 11, day: 9, start_time: "10:00", end_time: "11:00", rrule: "FREQ=WEEKLY;BYDAY=MO", label: null, remind: true,
    }));
    expect(callMock).toHaveBeenCalledWith("note_date_add", expect.objectContaining({ note_id: "n9", day: 16, remind: false }));
    expect(callMock.mock.calls.filter((c) => c[0] === "pet_note_create")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("chat-fmt-dates-add-undo"));
    await waitFor(() => expect(deleteNoteMock).toHaveBeenCalledWith("n9"));
  });

  it("table gets a make-a-sheet chip (sheet section); checklist gets a to-do-note chip (pet_note_create)", async () => {
    md("| a | b |\n|---|---|\n| 1 | 2 |\n\n- [ ] 우유\n- [x] 빵\n");
    fireEvent.click(screen.getByTestId("chat-fmt-table-sheet"));
    await waitFor(() => expect(insertMock).toHaveBeenCalledWith(expect.any(String), expect.any(String), "n1", "sheet"));
    fireEvent.click(screen.getByTestId("chat-fmt-todo-note"));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith("pet_note_create", expect.objectContaining({ text: "- [ ] 우유\n- [x] 빵" })),
    );
  });

  it("without `formats` (reports, pet mirror) nothing gets chips", () => {
    render(<ChatMarkdown text={"```dates\n2026-11-05\n```\n\n- [ ] a\n"} />);
    expect(screen.queryByTestId("chat-fmt-dates")).toBeNull();
    expect(screen.queryByTestId("chat-fmt-checklist")).toBeNull();
  });

  it("no open note: the chip tells the user instead of silently doing nothing", async () => {
    useNotesStore.setState({ activeNote: null } as never);
    md("```diagram\na\n  b\n```\n");
    fireEvent.click(screen.getByTestId("chat-fmt-diagram-save"));
    await waitFor(() => expect(noticeMock).toHaveBeenCalled());
    expect(insertMock).not.toHaveBeenCalled();
  });
});
