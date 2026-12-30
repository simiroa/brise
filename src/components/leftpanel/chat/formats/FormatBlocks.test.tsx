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
import { ChatTurnContext } from "./turnContext";
import { t } from "../../../../i18n/t";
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

  it("compare (chat-answer-ui W1): one card per item in order, ± lines, and a sheet chip built from the attributes", async () => {
    md("```compare\n# 클라우드\n가격: 월 5천원\n+ 자동\n# 외장 디스크\n가격: 15만원\n- 수동\n```\n");
    const cards = screen.getAllByTestId("chat-fmt-compare-item");
    expect(cards.map((c) => c.querySelector(".chat-cmp__name")?.textContent)).toEqual(["클라우드", "외장 디스크"]);
    expect(cards[1].textContent).toContain("수동");
    fireEvent.click(screen.getByTestId("chat-fmt-table-sheet"));
    await waitFor(() => expect(insertMock).toHaveBeenCalledWith(expect.any(String), expect.any(String), "n1", "sheet"));
  });

  it("compare: a broken block falls back to the readable code block and is reported", () => {
    md("```compare\n가격: 5천원\n```\n");
    expect(screen.queryByTestId("chat-fmt-compare")).toBeNull();
    expect(reportMock).toHaveBeenCalledWith("chat", "format_invalid", "compare");
  });

  it("notes (chat-answer-ui W2): only this turn's notes become live cards filled from the tree cache; the rest are dropped and logged", async () => {
    const summary = { id: "n-1", title: "회의록", folder_id: "f1", status: null, year: 2026, month: 11, day: 3 };
    useNotesStore.setState({ folders: [{ id: "f1", name: "업무" }], ensureNoteSummaries: async (ids: string[]) => new Map(ids.filter((i) => i === "n-1").map((i) => [i, summary])) } as never);
    const open = vi.fn();
    render(
      <ChatTurnContext.Provider value={{ notes: [{ id: "n-1", title: "회의록" }, { id: "n-2", title: "지운 노트" }], onOpenNote: open }}>
        <ChatMarkdown text={"```notes\nn-1 | 지난주 결정\n지운 노트\n남의 노트\n```\n"} formats />
      </ChatTurnContext.Provider>,
    );
    const cards = screen.getAllByTestId("chat-fmt-note");
    expect(cards).toHaveLength(2);
    await waitFor(() => expect(cards[0].textContent).toContain("업무 · 2026-11-03"));
    expect(cards[0].textContent).toContain("지난주 결정");
    expect(cards[1].textContent).toContain(t("search.chat_fmt_note_gone"));
    expect(reportMock).toHaveBeenCalledWith("chat", "note_ref_dropped", "1");
    fireEvent.click(cards[0]);
    expect(open).toHaveBeenCalledWith("n-1");
  });

  it("notes: with no turn context nothing resolves — the raw block stays readable", () => {
    md("```notes\nn-1\n```\n");
    expect(screen.queryByTestId("chat-fmt-notes")).toBeNull();
    expect(reportMock).toHaveBeenCalledWith("chat", "format_invalid", "notes");
  });

  // chat-answer-ui W5
  it("compare W5: more than six items fold behind a notice that opens them, and a lead-in line is kept", () => {
    md("```compare\n아래는 비교예요\n" + Array.from({ length: 8 }, (_, i) => `# 항목${i}\n+ x${i}`).join("\n") + "\n```\n");
    expect(screen.getByTestId("chat-fmt-compare-intro").textContent).toBe("아래는 비교예요");
    expect(screen.getAllByTestId("chat-fmt-compare-item")).toHaveLength(6);
    const more = screen.getByTestId("chat-fmt-compare-more");
    expect(more.textContent).toBe(t("search.chat_fmt_compare_more", { n: 2 }));
    fireEvent.click(more);
    expect(screen.getAllByTestId("chat-fmt-compare-item")).toHaveLength(8);
  });

  it("compare W5: a pros/cons-only comparison also offers the sheet chip", async () => {
    md("```compare\n# 재택\n+ 편하다\n- 외롭다\n```\n");
    fireEvent.click(screen.getByTestId("chat-fmt-table-sheet"));
    await waitFor(() => expect(insertMock).toHaveBeenCalled());
    expect(insertMock.mock.calls[0][1]).toContain("외롭다");
  });

  it("compare W5: inline markdown and tables inside a card are drawn, not shown raw — and no raw html gets in", () => {
    md("```compare\n# **A** 안\n가격: **80만원** <img src=x onerror=alert(1)>\n+ `빠름`\n| a | b |\n|---|---|\n| 1 | 2 |\n```\n");
    const card = screen.getByTestId("chat-fmt-compare-item");
    expect(card.textContent).not.toMatch(/\*\*|\|---|`/);
    expect(card.querySelector("dd strong")?.textContent).toBe("80만원");
    expect(card.querySelector("code")?.textContent).toBe("빠름");
    expect(card.querySelectorAll("td")).toHaveLength(2);
    expect(card.querySelector("img,[onerror]")).toBeNull();
  });

  it("notes W5: tells the message which notes it can open, and takes it back when the block goes away", async () => {
    useNotesStore.setState({ folders: [], ensureNoteSummaries: async () => new Map([["n-1", { id: "n-1", title: "회의록", folder_id: "f", status: null, year: 0 }]]) } as never);
    const back = vi.fn();
    const onNotesShown = vi.fn((_ids: string[]) => back);
    const { unmount } = render(
      <ChatTurnContext.Provider value={{ notes: [{ id: "n-1", title: "회의록" }, { id: "n-2", title: "지운 노트" }], onNotesShown }}>
        <ChatMarkdown text={"```notes\nn-1\nn-2\n```\n"} formats />
      </ChatTurnContext.Provider>,
    );
    await waitFor(() => expect(onNotesShown).toHaveBeenCalledWith(["n-1"], true)); // 못 여는 노트(n-2)는 알리지 않는다 — 근거가 남아야 한다.
    unmount();
    expect(back).toHaveBeenCalledTimes(1);
  });

  // chat-answer-ui W6 — 나란히 놓였을 때 같은 속성이 같은 줄에 오도록 항목마다 칸 순서·수가 같다.
  it("compare W6: every item has the same rows in the same order; gaps are marked, not skipped", () => {
    md("```compare\n# A\n가격: 1\n+ 좋다\n# B\n무게: 2\n- 나쁘다\n```\n");
    const rows = screen.getAllByTestId("chat-fmt-compare-item").map((c) => [...c.querySelector(".chat-cmp__body")!.children].map((x) => [x.querySelector("dt")?.textContent ?? x.className, x.hasAttribute("data-empty")]));
    expect(rows[0].map((r) => r[0])).toEqual(["가격", "무게", "chat-cmp__pc", "chat-cmp__pc"]);
    expect(rows[1].map((r) => r[0])).toEqual(rows[0].map((r) => r[0]));
    expect(rows[0].map((r) => r[1])).toEqual([false, true, false, true]);
    expect(rows[1].map((r) => r[1])).toEqual([true, false, true, false]);
  });

  it("W6: the block's action lives in the card's bottom row and the done state replaces it there", async () => {
    md("```diagram\n바닥줄\n  고객\n  가격\n```\n");
    const foot = screen.getByTestId("chat-fmt-diagram").querySelector(".chat-card__foot")!;
    expect(foot.querySelector("[data-testid=chat-fmt-diagram-save]")).toBeTruthy();
    fireEvent.click(screen.getByTestId("chat-fmt-diagram-save"));
    await waitFor(() => expect(foot.querySelector("[data-testid=chat-fmt-diagram-save-done]")).toBeTruthy());
  });
});
