import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, waitFor, act, within } from "@testing-library/react";
import { StrictMode } from "react";
import { BoardPane } from "./BoardPane";
import { bumpNoteQueryVersion } from "../../lib/noteQuery";
import { useSettingsStore } from "../../stores/settings";
import { useUiStore } from "../../stores/ui";
import { useSearchStore } from "../../stores/search";
import { useTaxonomyStore } from "../../stores/taxonomy";
import { t } from "../../i18n/t";
import type { BoardResult } from "../../lib/commands.gen";
import { startNoteDrag, type NoteDropHandler } from "../../lib/noteDrag";
import { pushOverlay } from "../../lib/overlayStack";

const callMock = vi.fn();
const selectNoteMock = vi.fn(async () => {});
const dropHandlers = new Set<NoteDropHandler>();

vi.mock("../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
  registerFlush: () => () => {},
  flushAll: async () => {},
}));


// Cover thumbnail resolves through attachmentsBase — stub it so a resolved rel_path turns
// into a deterministic <img src> the tests can assert on (real hook is exercised elsewhere).
vi.mock("../../lib/attachmentsBase", () => ({
  useAttachmentsBase: () => ({
    baseDir: "C:/atts",
    convert: (p: string) => `asset://${p}`,
  }),
}));

// jsdom has no IntersectionObserver — a counting stand-in so the test below can prove cards no
// longer create one each (the removed lazy cover thumbnail did, GRILL-2026-11-10 Q1).
class MockIntersectionObserver {
  static instances: MockIntersectionObserver[] = [];
  elements: Element[] = [];
  constructor(_cb: IntersectionObserverCallback) {
    MockIntersectionObserver.instances.push(this);
  }
  observe(el: Element) {
    this.elements.push(el);
  }
  unobserve() {}
  disconnect() {}
}

vi.mock("../../lib/noteDrag", async () => {
  const actual = await vi.importActual<typeof import("../../lib/noteDrag")>(
    "../../lib/noteDrag",
  );
  return {
    ...actual,
    registerNoteDropHandler: (h: NoteDropHandler) => {
      dropHandlers.add(h);
      return () => {
        dropHandlers.delete(h);
      };
    },
    // No-op drag start in unit tests (threshold / ghost not needed).
    startNoteDrag: vi.fn(),
  };
});

const patchNoteSummaryMock = vi.fn();
const newNoteMock = vi.fn(async () => {});
const setStatusMock = vi.fn(async () => {});
// Mutable so tests can populate folder_id per note (BoardNote itself carries no folder_id — the
// real BoardPane resolves it through this same noteIndex, see BoardPane.tsx). Reset in beforeEach.
let mockNoteIndex = new Map<string, { folder_id: string }>();
let mockFolders: Array<{ id: string; parent_id: string | null }> = []; // useFolderFilter 가 읽는 폴더 목록 — 낡은 id 는 필터 없음

vi.mock("../../stores/notes", () => ({
  // BoardCard 가 카드 제목을 이것으로 그린다 — notesActive.displayTitle 과 같은 판정(GalleryExpanded.test 관례).
  displayTitle: (t: string) => (t.trim() && t !== "Untitled Note" ? t : "Untitled Note"),
  useNotesStore: Object.assign(
    (sel: (s: {
      selectNote: typeof selectNoteMock;
      activeNote: null;
      noteIndex: Map<string, { folder_id: string }>;
      patchNoteSummary: typeof patchNoteSummaryMock;
      folders: typeof mockFolders;
    }) => unknown) =>
      sel({
        selectNote: selectNoteMock,
        activeNote: null,
        noteIndex: mockNoteIndex,
        patchNoteSummary: patchNoteSummaryMock,
        folders: mockFolders,
      }),
    {
      getState: () => ({
        selectNote: selectNoteMock,
        activeNote: null,
        noteIndex: mockNoteIndex,
        patchNoteSummary: patchNoteSummaryMock,
        newNote: newNoteMock,
        setStatus: setStatusMock,
      }),
    },
  ),
}));

function boardFixture(overrides?: Partial<BoardResult>): BoardResult {
  return {
    columns: [
      {
        status: null,
        status_label: null,
        notes: [
          {
            id: "n-none",
            title: "Loose note",
            year: 2020,
            month: null,
            day: null,
            end_year: null,
            end_month: null,
            end_day: null,
            remind: false,
            updated_at: "2026-07-30T00:00:00Z",
            unchecked_count: 0,
            items: [],
          },
        ],
      },
      {
        status: "in_progress",
        status_label: "in_progress",
        notes: [
          {
            id: "n-ip",
            title: "Urgent walk",
            year: 2026,
            month: 7,
            day: 1,
            // Past + remind=true relative to the fake "now" set in beforeEach (2026-07-31) —
            // pin dot renders (Dashboard Wave 3, 2026-08-01).
            end_year: 2026,
            end_month: 7,
            end_day: 30,
            remind: true,
            updated_at: "2026-07-29T00:00:00Z",
            unchecked_count: 2,
            items: [
              {
                section_id: "s1",
                line_index: 0,
                text: "pack bag",
                checked: false,
              },
              {
                section_id: "s1",
                line_index: 1,
                text: "buy water",
                checked: false,
              },
            ],
          },
        ],
      },
      {
        status: "exported",
        status_label: "exported",
        notes: [],
      },
      {
        status: "done",
        status_label: "done",
        notes: [],
      },
    ],
    total_matched: 2,
    cap: 1000,
    capped: false,
    ...overrides,
  };
}

// Fixture with 3 notes in one column, deliberately ordered so server order (schedule),
// updated_at desc (recent) and title asc all disagree — pins each sort mode unambiguously.
function sortFixture(): BoardResult {
  return {
    columns: [
      { status: null, status_label: null, notes: [] },
      {
        status: "in_progress",
        status_label: "in_progress",
        notes: [
          {
            id: "n-ip",
            title: "Urgent walk",
            year: 2026,
            month: null,
            day: null,
            end_year: null,
            end_month: null,
            end_day: null,
            remind: false,
            updated_at: "2026-07-29T00:00:00Z",
            unchecked_count: 0,
            items: [],
          },
          {
            id: "n-b",
            title: "Banana",
            year: 2026,
            month: null,
            day: null,
            end_year: null,
            end_month: null,
            end_day: null,
            remind: false,
            updated_at: "2026-07-28T00:00:00Z",
            unchecked_count: 0,
            items: [],
          },
          {
            id: "n-a",
            title: "Apple",
            year: 2026,
            month: null,
            day: null,
            end_year: null,
            end_month: null,
            end_day: null,
            remind: false,
            updated_at: "2026-07-31T00:00:00Z",
            unchecked_count: 0,
            items: [],
          },
        ],
      },
      { status: "exported", status_label: "exported", notes: [] },
      { status: "done", status_label: "done", notes: [] },
    ],
    total_matched: 3,
    cap: 1000,
    capped: false,
  };
}

describe("BoardPane (Wave 4)", () => {
  beforeEach(() => {
    // The pin predicate (board/status.ts::isPinned) is relative to "now" — pin only Date (not
    // setTimeout/setInterval, which `waitFor` below relies on) so fixtures with a fixed end
    // date (e.g. 2026-07-30) are deterministically in the past regardless of when the test
    // suite actually runs.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 6, 31, 12, 0, 0)); // 2026-07-31 local
    callMock.mockReset();
    selectNoteMock.mockReset();
    patchNoteSummaryMock.mockReset();
    newNoteMock.mockReset();
    setStatusMock.mockReset();
    dropHandlers.clear();
    MockIntersectionObserver.instances = [];
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    useSettingsStore.setState({ activeWorkspaceId: "ws1" });
    useUiStore.setState({ ctxOpen: null });
    useSearchStore.setState({ folderFilter: null } as never);
    // Module-level singleton shared with the dashboard search box — reset so a query left over
    // from another test in this file never leaks into an unrelated one.
    useSearchStore.setState({ query: "", searchResults: [] });
    mockNoteIndex = new Map();
    mockFolders = [];
    callMock.mockImplementation((cmd: string) => {
      if (cmd === "dashboard_board") {
        return Promise.resolve(boardFixture());
      }
      if (cmd === "note_set_status") {
        return Promise.resolve({
          id: "n-ip",
          folder_id: "f1",
          title: "Urgent walk",
          year: null,
          is_favorite: false,
          exported_at: null,
          has_image: false,
          tag_names: [],
          region: null,
          status: "done",
          icon: null,
          lat: null,
          lng: null,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-07-31T12:00:00Z",
          month: null,
          day: null,
        });
      }
      return Promise.resolve({});
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("loads dashboard_board for the active workspace and renders columns × cards", async () => {
    const { getByTestId, getAllByTestId } = render(<BoardPane />);

    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith("dashboard_board", {
        workspace_id: "ws1",
      });
    });

    await waitFor(() => {
      expect(getByTestId("board-columns")).toBeDefined();
    });

    const cols = getAllByTestId("board-column");
    expect(cols.length).toBe(4);
    expect(cols[0].getAttribute("data-status")).toBe("__none__");
    expect(cols[1].getAttribute("data-status")).toBe("in_progress");

    const cards = getAllByTestId("board-card");
    expect(cards.length).toBe(2);
    expect(cards.map((c) => c.getAttribute("data-note-id")).sort()).toEqual([
      "n-ip",
      "n-none",
    ]);

    // Unchecked count collapsed on card with todos
    const badge = getAllByTestId("board-unchecked-badge")[0];
    expect(badge.textContent).toContain("2");

    // Neutral date-range text always shows on every card (Dashboard Wave 3, 2026-08-01).
    expect(getAllByTestId("board-date-range").length).toBe(2);
    // Pin dot only on the remind-flagged, past-end card.
    expect(getAllByTestId("board-pin-dot").length).toBe(1);

    // capped/total_matched are server-side fields only — no UI banner.
    expect(() => getByTestId("board-capped-banner")).toThrow();

    // 접힌 카드 높이 하나(2026-11-10): 메타 줄은 할 일 배지 유무와 무관하게 같은 고정 높이, 배지는 font 축약형으로
    // 본문 크기를 물려받지 않는다(예전엔 그래서 할 일 있는 카드만 한 줄 높았다).
    const metas = getAllByTestId("board-card-meta");
    expect(metas.length).toBe(2);
    expect(metas.every((m) => m.style.height === "16px")).toBe(true);
    expect(badge.style.font).toBe("");
    expect(badge.style.fontSize).toBe("var(--text-2xs)");
    // 헤더: 정렬이 앞, 검색이 오른쪽 끝 — 정렬 라벨 폭이 바뀌어도 검색 아이콘 자리가 그대로.
    const headerBtns = Array.from(cols[1].querySelectorAll("header button")).map((b) => b.getAttribute("data-testid"));
    expect(headerBtns.slice(-2)).toEqual(["board-column-sort-toggle", "board-column-filter-toggle"]);
  });

  // 2026-10-28 W3b: 설정 › 대시보드 › 칸반 — 완료 카드 자동 숨김(화면에서만, 데이터는 그대로).
  it("완료 카드 자동 숨김: 기준일보다 오래된 완료 카드만 안 그린다 (fake now = 2026-07-31)", async () => {
    const mk = (id: string, updated_at: string) => ({
      id, title: id, year: 2026, month: 7, day: 1, end_year: null, end_month: null, end_day: null,
      remind: false, updated_at, unchecked_count: 0, items: [],
    });
    callMock.mockImplementation((cmd: string) =>
      Promise.resolve(
        cmd === "dashboard_board"
          ? {
              columns: [
                { status: "done", status_label: "done", notes: [mk("old-done", "2026-06-01T00:00:00Z"), mk("fresh-done", "2026-07-29T00:00:00Z")] },
                { status: "in_progress", status_label: "in_progress", notes: [mk("old-ip", "2026-06-01T00:00:00Z")] },
              ],
              total_matched: 3, cap: 500, capped: false,
            }
          : {},
      ),
    );
    useSettingsStore.setState({ boardDoneAutohide: "7d" } as never);
    const { getAllByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBeGreaterThan(0));
    const ids = getAllByTestId("board-card").map((c) => c.getAttribute("data-note-id")).sort();
    // 완료 열의 old-done 만 빠진다 — 같은 날짜여도 진행 중 열의 old-ip 는 남는다.
    expect(ids).toEqual(["fresh-done", "old-ip"]);
    useSettingsStore.setState({ boardDoneAutohide: "off" } as never);
  });

  it("new-status slot sits at the far right of the column row; + → input → Enter adds the status (2026-09-08)", async () => {
    const addStatusMock = vi.fn().mockResolvedValue(undefined);
    useTaxonomyStore.setState({ addStatus: addStatusMock } as never);
    const { getByTestId, queryByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getByTestId("board-columns")).toBeDefined());

    const columns = getByTestId("board-columns");
    expect(columns.lastElementChild).toBe(getByTestId("board-add-status-slot"));

    fireEvent.click(getByTestId("board-add-status-btn"));
    const input = getByTestId("board-add-status-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "  검토  " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(addStatusMock).toHaveBeenCalledWith("검토");
    // Back to the "+" after commit; Escape on an empty draft adds nothing.
    fireEvent.click(getByTestId("board-add-status-btn"));
    fireEvent.keyDown(getByTestId("board-add-status-input"), { key: "Escape" });
    expect(addStatusMock).toHaveBeenCalledTimes(1);
    expect(queryByTestId("board-add-status-input")).toBeNull();

    // status_add_locked hides the slot entirely.
    act(() => useSettingsStore.setState({ statusAddLocked: true }));
    expect(queryByTestId("board-add-status-slot")).toBeNull();
    act(() => useSettingsStore.setState({ statusAddLocked: false }));
  });

  it("dashboard-wide folder filter (stores/ui.ts) narrows board cards to the matching folder, AND'd with existing state", async () => {
    // BoardNote carries no folder_id — BoardPane resolves it per-card through noteIndex (the
    // same store loadTree() already populates for the whole workspace).
    mockNoteIndex = new Map([
      ["n-none", { folder_id: "f1" }],
      ["n-ip", { folder_id: "f2" }],
    ]);

    const { getAllByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(2));

    act(() => {
      mockFolders = [{ id: "f1", parent_id: null }, { id: "f2", parent_id: null }]; // 폴더 필터는 실제 폴더에만 걸린다(useFolderFilter)
      useSearchStore.getState().toggleFolderFilter("f2");
    });

    await waitFor(() => {
      const cards = getAllByTestId("board-card");
      expect(cards.length).toBe(1);
      expect(cards[0].getAttribute("data-note-id")).toBe("n-ip");
    });

    // Toggling the same id again clears the filter — server order/columns are otherwise unchanged.
    act(() => {
      useSearchStore.getState().toggleFolderFilter("f2");
    });

    await waitFor(() => {
      expect(getAllByTestId("board-card").length).toBe(2);
    });
  });

  it("stale dashboard_board response for a switched-away notebook never overwrites the new one's board (dashboard audit P1 #1)", async () => {
    let resolveWs1: (v: BoardResult) => void = () => {};
    const ws1Promise = new Promise<BoardResult>((resolve) => {
      resolveWs1 = resolve;
    });
    callMock.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "dashboard_board") {
        if (args?.workspace_id === "ws1") return ws1Promise;
        return Promise.resolve({
          columns: [
            { status: null, status_label: null, notes: [] },
            {
              status: "in_progress",
              status_label: "in_progress",
              notes: [
                {
                  id: "n-ws2",
                  title: "Other notebook note",
                  year: 2026,
                  month: null,
                  day: null,
                  end_year: null,
                  end_month: null,
                  end_day: null,
                  remind: false,
                  updated_at: "2026-07-30T00:00:00Z",
                  unchecked_count: 0,
                  items: [],
                },
              ],
            },
            { status: "exported", status_label: "exported", notes: [] },
            { status: "done", status_label: "done", notes: [] },
          ],
          total_matched: 1,
          cap: 1000,
          capped: false,
        } satisfies BoardResult);
      }
      return Promise.resolve({});
    });

    const { getAllByTestId } = render(<BoardPane />);

    // Switch notebooks before ws1's dashboard_board resolves.
    act(() => {
      useSettingsStore.setState({ activeWorkspaceId: "ws2" });
    });
    await waitFor(() =>
      expect(getAllByTestId("board-card").map((c) => c.getAttribute("data-note-id"))).toEqual([
        "n-ws2",
      ]),
    );

    // The stale ws1 response lands late — must not clobber ws2's board.
    await act(async () => {
      resolveWs1(boardFixture());
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getAllByTestId("board-card").map((c) => c.getAttribute("data-note-id"))).toEqual([
      "n-ws2",
    ]);
  });

  it("card double-click opens the note tab via selectNote", async () => {
    const { getAllByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(2));

    fireEvent.dblClick(getAllByTestId("board-card").find((c) => c.getAttribute("data-note-id") === "n-ip")!);
    expect(selectNoteMock).toHaveBeenCalledWith("n-ip");
  });

  it("a single card click selects it in place instead of opening it; empty space clears it", async () => {
    const { getAllByTestId, getByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(2));

    const card = getAllByTestId("board-card").find((c) => c.getAttribute("data-note-id") === "n-ip")!;
    fireEvent.click(card);
    expect(selectNoteMock).not.toHaveBeenCalled();
    expect(card.getAttribute("data-selected")).toBe("true");

    fireEvent.click(getByTestId("board-columns"));
    expect(card.getAttribute("data-selected")).toBeNull();
  });

  it("empty columns show quiet empty copy; all-empty workspace shows banner", async () => {
    callMock.mockImplementation((cmd: string) => {
      if (cmd === "dashboard_board") {
        return Promise.resolve({
          columns: [
            { status: null, status_label: null, notes: [] },
            { status: "in_progress", status_label: "in_progress", notes: [] },
          ],
          total_matched: 0,
          cap: 1000,
          capped: false,
        } satisfies BoardResult);
      }
      return Promise.resolve({});
    });

    const { getByTestId, getAllByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getByTestId("board-workspace-empty")).toBeDefined());
    expect(getAllByTestId("board-column-empty").length).toBe(2);
  });

  it("empty column ghost add button invokes newNote and setStatus with column status", async () => {
    callMock.mockImplementation((cmd: string) => {
      if (cmd === "dashboard_board") {
        return Promise.resolve({
          columns: [
            { status: "in_progress", status_label: "in_progress", notes: [] },
          ],
          total_matched: 0,
          cap: 1000,
          capped: false,
        } satisfies BoardResult);
      }
      return Promise.resolve({});
    });

    const { getByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getByTestId("board-column-empty-add")).toBeDefined());

    fireEvent.click(getByTestId("board-column-empty-add"));
    await waitFor(() => expect(newNoteMock).toHaveBeenCalled());
    expect(setStatusMock).toHaveBeenCalledWith("in_progress");
  });

  it("no workspace id → quiet empty state, no IPC", async () => {
    useSettingsStore.setState({ activeWorkspaceId: null });
    const { getByTestId } = render(<BoardPane />);
    await act(async () => {});
    expect(getByTestId("board-pane").textContent).toBeTruthy();
    expect(callMock).not.toHaveBeenCalledWith(
      "dashboard_board",
      expect.anything(),
    );
  });

  it("keeps server column/note order (no client re-sort)", async () => {
    callMock.mockImplementation((cmd: string) => {
      if (cmd === "dashboard_board") {
        return Promise.resolve({
          columns: [
            {
              status: "done",
              status_label: "done",
              notes: [
                {
                  id: "a",
                  title: "first",
                  year: 2026,
                  month: null,
                  day: null,
                  end_year: null,
                  end_month: null,
                  end_day: null,
                  remind: false,
                  updated_at: "2026-01-01T00:00:00Z",
                  unchecked_count: 0,
                  items: [],
                },
                {
                  id: "b",
                  title: "second",
                  year: 2026,
                  month: null,
                  day: null,
                  end_year: null,
                  end_month: null,
                  end_day: null,
                  remind: false,
                  updated_at: "2026-01-02T00:00:00Z",
                  unchecked_count: 0,
                  items: [],
                },
              ],
            },
          ],
          total_matched: 2,
          cap: 1000,
          capped: false,
        } satisfies BoardResult);
      }
      return Promise.resolve({});
    });

    const { getAllByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(2));
    const ids = getAllByTestId("board-card").map((c) => c.getAttribute("data-note-id"));
    expect(ids).toEqual(["a", "b"]);
  });

  it("unchecked badge expands checklist; toggle calls todo_toggle and patches locally", async () => {
    callMock.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "dashboard_board") return Promise.resolve(boardFixture());
      if (cmd === "todo_toggle") {
        return Promise.resolve({
          note_id: args?.note_id,
          section_id: args?.section_id,
          line_index: args?.line_index,
          checked: true,
          updated_at: "2026-07-31T12:00:00Z",
        });
      }
      return Promise.resolve({});
    });

    const { getAllByTestId, queryByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(2));

    expect(queryByTestId("board-todo-list")).toBeNull();
    // 펼치기 전에도 달성률 선이 있다(0/2).
    expect(
      (getAllByTestId("board-card").find((c) => c.getAttribute("data-note-id") === "n-ip")!
        .querySelector("[data-testid=board-todo-progress] > span") as HTMLElement).style.width,
    ).toBe("0%");

    fireEvent.click(getAllByTestId("board-unchecked-badge")[0]);
    await waitFor(() => expect(queryByTestId("board-todo-list")).toBeTruthy());

    const card = getAllByTestId("board-card").find(
      (c) => c.getAttribute("data-note-id") === "n-ip",
    )!;
    expect(card.getAttribute("data-expanded")).toBe("true");

    const items = getAllByTestId("board-todo-item");
    expect(items.length).toBe(2);

    const checkbox = items[0].querySelector("input[type=checkbox]") as HTMLInputElement;
    await act(async () => {
      fireEvent.click(checkbox);
    });

    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith(
        "todo_toggle",
        expect.objectContaining({
          note_id: "n-ip",
          section_id: "s1",
          line_index: 0,
          expected_checked: false,
        }),
      );
    });

    await waitFor(() => {
      expect(items[0].getAttribute("data-checked")).toBe("true");
    });
    // Unchecked count dropped from 2 → 1 without full refresh
    expect(getAllByTestId("board-unchecked-badge")[0].textContent).toContain("1");
    // 달성률 선도 같이 움직인다(2개 중 1개 = 50%).
    const bar = card.querySelector("[data-testid=board-todo-progress] > span") as HTMLElement;
    expect(bar.style.width).toBe("50%");
  });

  it("CONFLICT on todo_toggle reloads the board", async () => {
    let boardLoads = 0;
    callMock.mockImplementation((cmd: string) => {
      if (cmd === "dashboard_board") {
        boardLoads += 1;
        return Promise.resolve(boardFixture());
      }
      if (cmd === "todo_toggle") {
        return Promise.reject({ code: "CONFLICT", message: "stale" });
      }
      return Promise.resolve({});
    });

    const { getAllByTestId, queryByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(2));
    expect(boardLoads).toBe(1);

    fireEvent.click(getAllByTestId("board-unchecked-badge")[0]);
    await waitFor(() => expect(queryByTestId("board-todo-list")).toBeTruthy());

    const checkbox = getAllByTestId("board-todo-item")[0].querySelector(
      "input[type=checkbox]",
    ) as HTMLInputElement;
    await act(async () => {
      fireEvent.click(checkbox);
    });

    await waitFor(() => expect(boardLoads).toBe(2));
  });

  it("columns expose board-status drop targets; drop moves card optimistically", async () => {
    const { getAllByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(2));

    const doneCol = getAllByTestId("board-column").find(
      (c) => c.getAttribute("data-status") === "done",
    )!;
    expect(doneCol.getAttribute("data-note-drop-target")).toBe("board-status:done");

    // Card starts in in_progress
    expect(
      getAllByTestId("board-card")
        .find((c) => c.getAttribute("data-note-id") === "n-ip")!
        .getAttribute("data-status"),
    ).toBe("in_progress");

    expect(dropHandlers.size).toBeGreaterThan(0);
    await act(async () => {
      for (const h of dropHandlers) h("n-ip", "board-status:done", 0, 0);
    });

    await waitFor(() => {
      const card = getAllByTestId("board-card").find(
        (c) => c.getAttribute("data-note-id") === "n-ip",
      )!;
      expect(card.getAttribute("data-status")).toBe("done");
    });

    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith(
        "note_set_status",
        expect.objectContaining({ id: "n-ip", status: "done" }),
      );
    });
  });

  it("a drop sends note_set_status exactly once even under StrictMode (no side effects in the updater)", async () => {
    callMock.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "dashboard_board") return Promise.resolve(boardFixture());
      if (cmd === "note_set_status") return Promise.resolve({ id: args?.id, status: args?.status });
      return Promise.resolve({});
    });
    const { getAllByTestId } = render(
      <StrictMode>
        <BoardPane />
      </StrictMode>,
    );
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(2));
    await act(async () => {
      for (const h of dropHandlers) h("n-ip", "board-status:done", 0, 0);
    });
    await waitFor(() =>
      expect(callMock.mock.calls.filter((c) => c[0] === "note_set_status")).toHaveLength(1),
    );
  });

  it("re-reads the board on a note write elsewhere only while visible (GRILL-2026-11-10 B2)", async () => {
    callMock.mockImplementation((cmd: string) =>
      cmd === "dashboard_board" ? Promise.resolve(boardFixture()) : Promise.resolve({}),
    );
    const boardCalls = () => callMock.mock.calls.filter((c) => c[0] === "dashboard_board").length;
    const { rerender, getAllByTestId } = render(<BoardPane active={false} />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(2));
    const initial = boardCalls();

    act(() => bumpNoteQueryVersion());
    await new Promise((r) => setTimeout(r, 300)); // past the 250ms coalescing window
    expect(boardCalls()).toBe(initial); // hidden → no refetch

    rerender(<BoardPane active />); // shown again → picks up the write made while hidden
    await waitFor(() => expect(boardCalls()).toBe(initial + 1));

    act(() => bumpNoteQueryVersion());
    await waitFor(() => expect(boardCalls()).toBe(initial + 2));
  });

  it("failed note_set_status rolls the card back to its previous column", async () => {
    let rejectStatus: (e: unknown) => void = () => {};
    const statusPromise = new Promise((_, reject) => {
      rejectStatus = reject;
    });

    callMock.mockImplementation((cmd: string) => {
      if (cmd === "dashboard_board") return Promise.resolve(boardFixture());
      if (cmd === "note_set_status") return statusPromise;
      return Promise.resolve({});
    });

    const { getAllByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(2));

    await act(async () => {
      for (const h of dropHandlers) h("n-ip", "board-status:done", 0, 0);
    });

    // Optimistic move visible while the write is in flight
    await waitFor(() => {
      expect(
        getAllByTestId("board-card")
          .find((c) => c.getAttribute("data-note-id") === "n-ip")!
          .getAttribute("data-status"),
      ).toBe("done");
    });

    await act(async () => {
      rejectStatus({ code: "DB", message: "boom" });
      // Flush microtasks so the catch path runs
      await Promise.resolve().catch(() => {});
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(
        getAllByTestId("board-card")
          .find((c) => c.getAttribute("data-note-id") === "n-ip")!
          .getAttribute("data-status"),
      ).toBe("in_progress");
    });
  });

  it("rapid double-drag: final column matches the last drop; stale failure does not undo it", async () => {
    type Deferred = {
      resolve: (v: { id: string; status: string | null }) => void;
      reject: (e: unknown) => void;
    };
    const pending: Deferred[] = [];

    callMock.mockImplementation((cmd: string) => {
      if (cmd === "dashboard_board") return Promise.resolve(boardFixture());
      if (cmd === "note_set_status") {
        return new Promise((resolve, reject) => {
          pending.push({ resolve: resolve as Deferred["resolve"], reject });
        });
      }
      return Promise.resolve({});
    });

    const { getAllByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(2));

    // Drag 1: in_progress → done (left in-flight). Fixture columns: null / in_progress / exported / done.
    await act(async () => {
      for (const h of dropHandlers) h("n-ip", "board-status:done", 0, 0);
    });
    await waitFor(() => {
      expect(
        getAllByTestId("board-card")
          .find((c) => c.getAttribute("data-note-id") === "n-ip")!
          .getAttribute("data-status"),
      ).toBe("done");
    });
    expect(pending.length).toBe(1);

    // Drag 2: done → exported (while 1 still in-flight)
    await act(async () => {
      for (const h of dropHandlers) h("n-ip", "board-status:exported", 0, 0);
    });
    await waitFor(() => {
      expect(
        getAllByTestId("board-card")
          .find((c) => c.getAttribute("data-note-id") === "n-ip")!
          .getAttribute("data-status"),
      ).toBe("exported");
    });
    expect(pending.length).toBe(2);

    // Stale drag-1 fails — must NOT roll the card back to in_progress (would undo drag-2).
    await act(async () => {
      pending[0].reject({ code: "DB", message: "stale boom" });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      getAllByTestId("board-card")
        .find((c) => c.getAttribute("data-note-id") === "n-ip")!
        .getAttribute("data-status"),
    ).toBe("exported");

    // Drag-2 succeeds — final state stays exported; summary patch is the last write.
    patchNoteSummaryMock.mockClear();
    await act(async () => {
      pending[1].resolve({ id: "n-ip", status: "exported" });
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(
        getAllByTestId("board-card")
          .find((c) => c.getAttribute("data-note-id") === "n-ip")!
          .getAttribute("data-status"),
      ).toBe("exported");
    });
    expect(patchNoteSummaryMock).toHaveBeenCalledWith(
      "n-ip",
      expect.objectContaining({ status: "exported" }),
    );
  });

  describe("펼친 카드의 접힘 — 누르기가 아니라 클릭·실제 드래그 (2026-11-25)", () => {
    afterEach(() => vi.mocked(startNoteDrag).mockReset());
    async function expandedCard() {
      // 이 묶음은 실제 드래그 상태기계가 필요하다 — 파일 기본값(no-op 목)을 진짜로 갈아 끼운다.
      const actual = await vi.importActual<typeof import("../../lib/noteDrag")>("../../lib/noteDrag");
      vi.mocked(startNoteDrag).mockImplementation(actual.startNoteDrag);
      (document as unknown as { elementFromPoint: unknown }).elementFromPoint = () => null;
      const r = render(<BoardPane />);
      await waitFor(() => expect(r.getAllByTestId("board-card").length).toBe(2));
      fireEvent.click(r.getAllByTestId("board-unchecked-badge")[0]);
      await waitFor(() => expect(r.queryByTestId("board-todo-list")).toBeTruthy());
      const card = r.getAllByTestId("board-card").find((c) => c.getAttribute("data-note-id") === "n-ip")!;
      expect(card.getAttribute("data-expanded")).toBe("true");
      return { ...r, card };
    }

    it("pointer-down alone does not collapse; the click that follows does", async () => {
      const { card } = await expandedCard();
      fireEvent.pointerDown(card, { button: 0, clientX: 10, clientY: 10 });
      expect(card.getAttribute("data-expanded")).toBe("true");
      fireEvent.pointerUp(card, { clientX: 10, clientY: 10 });
      expect(card.getAttribute("data-expanded")).toBe("true");
      fireEvent.click(card);
      await waitFor(() => expect(card.getAttribute("data-expanded")).toBe("false"));
    });

    it("collapses once a real drag starts, and the click after an in-place drop does not re-expand", async () => {
      const { card, queryByTestId } = await expandedCard();
      fireEvent.pointerDown(card, { button: 0, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(window, { clientX: 10, clientY: 10 }); // 임계값 안 — 아직 드래그 아님
      expect(card.getAttribute("data-expanded")).toBe("true");
      fireEvent.pointerMove(window, { clientX: 40, clientY: 40 });
      await waitFor(() => expect(card.getAttribute("data-expanded")).toBe("false"));
      expect(queryByTestId("board-todo-list")).toBeNull();
      fireEvent.pointerUp(window, { clientX: 40, clientY: 40 });
      fireEvent.click(card); // 제자리 드롭의 뒤따르는 click — 삼켜져야 한다
      expect(card.getAttribute("data-expanded")).toBe("false");
    });

    it("the second click of a double-click does not toggle", async () => {
      const { card } = await expandedCard();
      fireEvent.click(card, { detail: 1 });
      await waitFor(() => expect(card.getAttribute("data-expanded")).toBe("false"));
      fireEvent.click(card, { detail: 2 });
      expect(card.getAttribute("data-expanded")).toBe("false");
    });
  });

  it("right-click opens the shared note context menu (status change keyboard alt)", async () => {
    const { getAllByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(2));

    const card = getAllByTestId("board-card").find(
      (c) => c.getAttribute("data-note-id") === "n-ip",
    )!;
    fireEvent.contextMenu(card, { clientX: 40, clientY: 50 });

    expect(useUiStore.getState().ctxOpen).toEqual({
      noteId: "n-ip",
      x: 40,
      y: 50,
    });
  });

  describe("selection — one column, marquee, multi menu, multi drag (2026-11-10)", () => {
    const useSortBoard = () =>
      callMock.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
        if (cmd === "dashboard_board") return Promise.resolve(sortFixture());
        if (cmd === "note_set_status") return Promise.resolve({ id: args?.id, status: args?.status });
        return Promise.resolve({});
      });
    const selectedIds = (cards: HTMLElement[]) =>
      cards.filter((c) => c.getAttribute("data-selected") === "true").map((c) => c.getAttribute("data-note-id"));
    const byId = (cards: HTMLElement[], id: string) => cards.find((c) => c.getAttribute("data-note-id") === id)!;

    it("Ctrl+click toggles, Shift+click ranges in the column's visible order, Esc clears", async () => {
      useSortBoard();
      const { getAllByTestId } = render(<BoardPane />);
      await waitFor(() => expect(getAllByTestId("board-card").length).toBe(3));
      const cards = () => getAllByTestId("board-card");

      fireEvent.click(byId(cards(), "n-ip"));
      fireEvent.click(byId(cards(), "n-a"), { shiftKey: true });
      expect(selectedIds(cards())).toEqual(["n-ip", "n-b", "n-a"]);
      fireEvent.click(byId(cards(), "n-b"), { ctrlKey: true });
      expect(selectedIds(cards())).toEqual(["n-ip", "n-a"]);
      fireEvent.click(byId(cards(), "n-b"), { ctrlKey: true });
      expect(selectedIds(cards())).toEqual(["n-ip", "n-b", "n-a"]);
      expect(selectNoteMock).not.toHaveBeenCalled();

      fireEvent.keyDown(window, { key: "Escape" });
      expect(selectedIds(cards())).toEqual([]);
    });

    it("Esc goes through the Escape chain: a menu/dialog opened on top closes first, the selection stays", async () => {
      useSortBoard();
      const { getAllByTestId } = render(<BoardPane />);
      await waitFor(() => expect(getAllByTestId("board-card").length).toBe(3));
      fireEvent.click(byId(getAllByTestId("board-card"), "n-ip"));
      const closeMenu = vi.fn();
      const pop = pushOverlay(closeMenu); // 선택 뒤에 열린 우클릭 메뉴·대화상자 자리

      fireEvent.keyDown(window, { key: "Escape" });
      expect(closeMenu).toHaveBeenCalledTimes(1);
      expect(selectedIds(getAllByTestId("board-card"))).toEqual(["n-ip"]);

      fireEvent.keyDown(window, { key: "Escape" });
      expect(selectedIds(getAllByTestId("board-card"))).toEqual([]);
      pop();
    });

    it("a column scrolled past one screen shows 'back to top' at its bottom; clicking scrolls the list up", async () => {
      useSortBoard();
      const { getAllByTestId, queryAllByTestId } = render(<BoardPane />);
      await waitFor(() => expect(getAllByTestId("board-card").length).toBe(3));
      const list = getAllByTestId("board-column-list").find((l) =>
        l.closest("[data-testid=board-column]")!.getAttribute("data-status") === "in_progress",
      )!;
      Object.defineProperty(list, "clientHeight", { configurable: true, value: 300 });
      list.scrollTo = vi.fn() as never;

      list.scrollTop = 200;
      fireEvent.scroll(list);
      expect(queryAllByTestId("board-column-to-top")).toHaveLength(0);

      list.scrollTop = 450;
      fireEvent.scroll(list);
      fireEvent.click(getAllByTestId("board-column-to-top")[0]);
      expect(list.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
    });

    it("2+ selected: the column header says how many and its × clears; 1 selected shows nothing", async () => {
      useSortBoard();
      const { getAllByTestId, queryByTestId, getByTestId } = render(<BoardPane />);
      await waitFor(() => expect(getAllByTestId("board-card").length).toBe(3));
      fireEvent.click(byId(getAllByTestId("board-card"), "n-ip"));
      expect(queryByTestId("board-column-selection")).toBeNull();
      fireEvent.click(byId(getAllByTestId("board-card"), "n-a"), { shiftKey: true });
      expect(getByTestId("board-column-selection").textContent).toContain(t("selection.n_selected", { n: 3 }));
      fireEvent.click(getByTestId("board-column-selection-clear"));
      expect(selectedIds(getAllByTestId("board-card"))).toEqual([]);
      expect(queryByTestId("board-column-selection")).toBeNull();
    });

    it("column search hides cards → they leave the selection (only visible cards are acted on); clearing doesn't bring them back", async () => {
      useSortBoard();
      const { getAllByTestId, getByTestId, queryByTestId } = render(<BoardPane />);
      await waitFor(() => expect(getAllByTestId("board-card").length).toBe(3));
      fireEvent.click(byId(getAllByTestId("board-card"), "n-ip"));
      fireEvent.click(byId(getAllByTestId("board-card"), "n-a"), { shiftKey: true });
      expect(selectedIds(getAllByTestId("board-card"))).toEqual(["n-ip", "n-b", "n-a"]);

      const ipCol = getAllByTestId("board-column").find((c) => c.getAttribute("data-status") === "in_progress")!;
      fireEvent.click(within(ipCol).getByTestId("board-column-filter-toggle"));
      fireEvent.change(getByTestId("board-column-filter-input"), { target: { value: "a" } }); // Banana, Apple, Urgent walk 모두 'a'
      fireEvent.change(getByTestId("board-column-filter-input"), { target: { value: "an" } }); // Banana 만
      expect(getAllByTestId("board-card").filter((c) => c.closest("[data-status=in_progress]")).map((c) => c.getAttribute("data-note-id"))).toEqual(["n-b"]);
      expect(selectedIds(getAllByTestId("board-card"))).toEqual(["n-b"]);
      expect(queryByTestId("board-column-selection")).toBeNull(); // 1장 — 머리 표시 없음

      // 여러 장 메뉴도 보이는 것만: 남은 1장 우클릭은 한 장 메뉴.
      fireEvent.contextMenu(byId(getAllByTestId("board-card"), "n-b"), { clientX: 1, clientY: 2 });
      expect(useUiStore.getState().ctxOpen).toEqual({ noteId: "n-b", x: 1, y: 2 });

      fireEvent.change(getByTestId("board-column-filter-input"), { target: { value: "" } });
      expect(selectedIds(getAllByTestId("board-card"))).toEqual(["n-b"]);
    });

    it("a click in another column starts the selection over there", async () => {
      const { getAllByTestId } = render(<BoardPane />);
      await waitFor(() => expect(getAllByTestId("board-card").length).toBe(2));
      fireEvent.click(byId(getAllByTestId("board-card"), "n-none"));
      fireEvent.click(byId(getAllByTestId("board-card"), "n-ip"), { ctrlKey: true });
      expect(selectedIds(getAllByTestId("board-card"))).toEqual(["n-ip"]);
    });

    it("dragging on empty column space selects the cards the box touches; its trailing click doesn't clear", async () => {
      useSortBoard();
      const { getAllByTestId, queryByTestId } = render(<BoardPane />);
      await waitFor(() => expect(getAllByTestId("board-card").length).toBe(3));
      // jsdom has no layout — stack the three cards 50px apart.
      ["n-ip", "n-b", "n-a"].forEach((id, i) => {
        byId(getAllByTestId("board-card"), id).getBoundingClientRect = () =>
          ({ left: 0, right: 200, top: i * 50, bottom: i * 50 + 40, width: 200, height: 40, x: 0, y: i * 50 }) as DOMRect;
      });
      const list = getAllByTestId("board-column-list").find((l) =>
        l.closest("[data-testid=board-column]")!.getAttribute("data-status") === "in_progress",
      )!;

      const down = new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 200 });
      act(() => {
        list.dispatchEvent(down);
      });
      // 누름 자체는 취소하지 않는다 — 취소하면 mousedown·포커스 이동(바깥 클릭 닫기 등)까지 죽는다.
      expect(down.defaultPrevented).toBe(false);
      act(() => {
        window.dispatchEvent(new MouseEvent("pointermove", { clientX: 100, clientY: 60 }));
      });
      expect(queryByTestId("board-marquee")).not.toBeNull();
      expect(selectedIds(getAllByTestId("board-card"))).toEqual(["n-b", "n-a"]);

      act(() => {
        window.dispatchEvent(new MouseEvent("pointerup", {}));
      });
      fireEvent.click(list);
      expect(queryByTestId("board-marquee")).toBeNull();
      expect(selectedIds(getAllByTestId("board-card"))).toEqual(["n-b", "n-a"]);
    });

    it("right-click on a selected card (2+) opens the multi menu; outside the selection picks just that card", async () => {
      useSortBoard();
      const { getAllByTestId } = render(<BoardPane />);
      await waitFor(() => expect(getAllByTestId("board-card").length).toBe(3));
      fireEvent.click(byId(getAllByTestId("board-card"), "n-ip"));
      fireEvent.click(byId(getAllByTestId("board-card"), "n-b"), { ctrlKey: true });

      fireEvent.contextMenu(byId(getAllByTestId("board-card"), "n-b"), { clientX: 10, clientY: 20 });
      expect(useUiStore.getState().ctxOpen).toEqual({ noteId: "n-b", x: 10, y: 20, ids: ["n-ip", "n-b"] });

      fireEvent.contextMenu(byId(getAllByTestId("board-card"), "n-a"), { clientX: 30, clientY: 40 });
      expect(useUiStore.getState().ctxOpen).toEqual({ noteId: "n-a", x: 30, y: 40 });
      expect(selectedIds(getAllByTestId("board-card"))).toEqual(["n-a"]);
    });

    it("dropping one card of a multi selection moves them all; the rest stay; one re-read at the end", async () => {
      // 서버 흉내: 쓴 상태를 기억했다가 다음 dashboard_board 에 반영한다.
      const written = new Map<string, string>();
      callMock.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
        if (cmd === "dashboard_board") {
          const fx = sortFixture();
          const all = fx.columns.flatMap((c) => c.notes);
          fx.columns = fx.columns.map((c) => ({
            ...c,
            notes: all.filter((n) => (written.get(n.id) ?? "in_progress") === (c.status ?? "")),
          }));
          return Promise.resolve(fx);
        }
        if (cmd === "note_set_status") {
          written.set(args?.id as string, args?.status as string);
          return Promise.resolve({ id: args?.id, status: args?.status });
        }
        return Promise.resolve({});
      });
      const { getAllByTestId } = render(<BoardPane />);
      await waitFor(() => expect(getAllByTestId("board-card").length).toBe(3));
      fireEvent.click(byId(getAllByTestId("board-card"), "n-ip"));
      fireEvent.click(byId(getAllByTestId("board-card"), "n-b"), { ctrlKey: true });

      await act(async () => {
        for (const h of dropHandlers) h("n-b", "board-status:done", 0, 0);
      });
      const status = (id: string) => byId(getAllByTestId("board-card"), id).getAttribute("data-status");
      await waitFor(() => expect(status("n-ip")).toBe("done"));
      expect(status("n-b")).toBe("done");
      expect(status("n-a")).toBe("in_progress");
      await waitFor(() =>
        expect(callMock.mock.calls.filter(([c]) => c === "note_set_status").map(([, a]) => (a as { id: string }).id)).toEqual(["n-ip", "n-b"]),
      );
      await waitFor(() => expect(callMock.mock.calls.filter(([c]) => c === "dashboard_board").length).toBe(2));
      await waitFor(() => expect(status("n-ip")).toBe("done"));
      expect(status("n-a")).toBe("in_progress");
      // 선택이 카드를 따라간다 — 옮긴 묶음은 완료 열에서 여전히 선택돼 있다.
      expect(selectedIds(getAllByTestId("board-card")).sort()).toEqual(["n-b", "n-ip"]);
    });
  });

  it("column find filters cards by title substring, client-side", async () => {
    callMock.mockImplementation((cmd: string) => {
      if (cmd === "dashboard_board") return Promise.resolve(sortFixture());
      return Promise.resolve({});
    });

    const { getAllByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(3));

    const ipCol = getAllByTestId("board-column").find(
      (c) => c.getAttribute("data-status") === "in_progress",
    )!;

    fireEvent.click(within(ipCol).getByTestId("board-column-filter-toggle"));
    fireEvent.change(within(ipCol).getByTestId("board-column-filter-input"), {
      // Partial, case-insensitive: matches "Banana" only.
      target: { value: "AN" },
    });

    await waitFor(() => {
      const ids = within(ipCol)
        .getAllByTestId("board-card")
        .map((c) => c.getAttribute("data-note-id"));
      expect(ids).toEqual(["n-b"]);
    });

    // Other columns untouched.
    expect(getAllByTestId("board-card").length).toBe(1);
  });

  it("column sort cycles schedule (server order) → recent → title, independently per column", async () => {
    callMock.mockImplementation((cmd: string) => {
      if (cmd === "dashboard_board") return Promise.resolve(sortFixture());
      return Promise.resolve({});
    });

    const { getAllByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(3));

    const ipCol = getAllByTestId("board-column").find(
      (c) => c.getAttribute("data-status") === "in_progress",
    )!;
    const idsIn = (col: HTMLElement) =>
      within(col)
        .getAllByTestId("board-card")
        .map((c) => c.getAttribute("data-note-id"));

    // Default is schedule — server order as sent, no client re-sort.
    expect(idsIn(ipCol)).toEqual(["n-ip", "n-b", "n-a"]);

    const sortToggle = within(ipCol).getByTestId("board-column-sort-toggle");
    // Sort mode is now shown as inline text on the button, not just icon+tooltip.
    expect(sortToggle.textContent).toContain(t("home.board.sort_schedule"));

    fireEvent.click(sortToggle);
    expect(sortToggle.getAttribute("data-sort-mode")).toBe("recent");
    expect(sortToggle.textContent).toContain(t("home.board.sort_recent"));
    await waitFor(() => expect(idsIn(ipCol)).toEqual(["n-a", "n-ip", "n-b"]));

    fireEvent.click(sortToggle);
    expect(sortToggle.getAttribute("data-sort-mode")).toBe("title");
    expect(sortToggle.textContent).toContain(t("home.board.sort_title"));
    await waitFor(() => expect(idsIn(ipCol)).toEqual(["n-a", "n-b", "n-ip"]));

    fireEvent.click(sortToggle);
    expect(sortToggle.getAttribute("data-sort-mode")).toBe("schedule");
    expect(sortToggle.textContent).toContain(t("home.board.sort_schedule"));
    await waitFor(() => expect(idsIn(ipCol)).toEqual(["n-ip", "n-b", "n-a"]));
  });

  it("pin dot renders on a remind-flagged past-end card but not in the done column; date text always shows", async () => {
    callMock.mockImplementation((cmd: string) => {
      if (cmd === "dashboard_board") {
        return Promise.resolve({
          columns: [
            { status: null, status_label: null, notes: [] },
            {
              status: "in_progress",
              status_label: "in_progress",
              notes: [
                {
                  id: "n-overdue",
                  title: "Overdue in-progress",
                  year: 2026,
                  month: 7,
                  day: 1,
                  // Past + remind=true relative to fake "now" 2026-07-31 — pins.
                  end_year: 2026,
                  end_month: 7,
                  end_day: 30,
                  remind: true,
                  updated_at: "2026-07-29T00:00:00Z",
                  unchecked_count: 0,
                  items: [],
                },
              ],
            },
            { status: "exported", status_label: "exported", notes: [] },
            {
              status: "done",
              status_label: "done",
              notes: [
                {
                  id: "n-overdue-done",
                  title: "Overdue but done",
                  year: 2026,
                  month: 7,
                  day: 1,
                  end_year: 2026,
                  end_month: 7,
                  end_day: 30,
                  // Same shape as n-overdue, but the done column exempts it — never pins.
                  remind: true,
                  updated_at: "2026-07-29T00:00:00Z",
                  unchecked_count: 0,
                  items: [],
                },
              ],
            },
          ],
          total_matched: 2,
          cap: 1000,
          capped: false,
        } satisfies BoardResult);
      }
      return Promise.resolve({});
    });

    const { getAllByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(2));

    // Both notes show the neutral date text regardless of pin state.
    expect(getAllByTestId("board-date-range").length).toBe(2);

    // Only the non-done column's card gets the red pin dot.
    const dots = getAllByTestId("board-pin-dot");
    expect(dots.length).toBe(1);
    const dotCard = dots[0].closest('[data-testid="board-card"]');
    expect(dotCard?.getAttribute("data-note-id")).toBe("n-overdue");
  });

  it("card face has no cover thumbnail — no per-card observer, no note_cover_images IPC", async () => {
    callMock.mockImplementation((cmd: string) => {
      if (cmd === "dashboard_board") return Promise.resolve(boardFixture());
      return Promise.resolve({});
    });
    const { getAllByTestId, queryByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(2));
    expect(queryByTestId("board-card-thumb")).toBeNull();
    expect(MockIntersectionObserver.instances).toHaveLength(0);
    expect(callMock.mock.calls.some((c) => String(c[0]).startsWith("note_cover_image"))).toBe(false);
  });

  it("dashboard search dims non-matching cards in place and shows a per-column match-count badge", async () => {
    const { getAllByTestId, queryAllByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(2));

    // No query yet — nothing dimmed, no badge.
    expect(queryAllByTestId("board-column-match-count").length).toBe(0);
    for (const card of getAllByTestId("board-card")) {
      expect(card.getAttribute("data-search-dim")).toBeNull();
    }

    act(() => {
      useSearchStore.setState({
        query: "urgent",
        searchResults: [
          { id: "n-ip", folder_id: "f1", title: "Urgent walk", year: 2026, is_favorite: false, exported_at: null, has_image: false, tag_names: [], region: null, status: null, icon: null, lat: null, lng: null, created_at: "", updated_at: "", month: null, day: null },
        ],
      });
    });

    await waitFor(() => {
      const card = getAllByTestId("board-card").find((c) => c.getAttribute("data-note-id") === "n-none")!;
      expect(card.getAttribute("data-search-dim")).toBe("true");
    });
    const matchCard = getAllByTestId("board-card").find((c) => c.getAttribute("data-note-id") === "n-ip")!;
    expect(matchCard.getAttribute("data-search-dim")).toBeNull();

    // Column badge counts over the column's full note set (1 of 1 in in_progress).
    const ipCol = getAllByTestId("board-column").find((c) => c.getAttribute("data-status") === "in_progress")!;
    expect(within(ipCol).getByTestId("board-column-match-count").textContent).toContain("1");
    // The unmatched column (__none__) shows a zero-match badge, not no badge — a query is active.
    const noneCol = getAllByTestId("board-column").find((c) => c.getAttribute("data-status") === "__none__")!;
    expect(within(noneCol).getByTestId("board-column-match-count").textContent).toContain("0");
  });

  it("handles dashboardReveal signal by focusing the card and scrolling into view", async () => {
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    useUiStore.setState({ homeInnerTab: "board", dashboardReveal: null });
    const { getAllByTestId } = render(<BoardPane />);
    await waitFor(() => expect(getAllByTestId("board-card").length).toBe(2));

    act(() => {
      useUiStore.getState().triggerDashboardReveal("n-ip");
    });

    await waitFor(() => {
      const matchCard = getAllByTestId("board-card").find((c) => c.getAttribute("data-note-id") === "n-ip")!;
      expect(matchCard.getAttribute("data-selected")).toBe("true");
    });
  });

  describe("horizontal scroll overflow edge fade (Wave KANBAN)", () => {
    function setDimensions(
      el: HTMLElement,
      { clientWidth, scrollWidth, scrollLeft }: { clientWidth: number; scrollWidth: number; scrollLeft: number },
    ) {
      Object.defineProperty(el, "clientWidth", { value: clientWidth, configurable: true, writable: true });
      Object.defineProperty(el, "scrollWidth", { value: scrollWidth, configurable: true, writable: true });
      Object.defineProperty(el, "scrollLeft", { value: scrollLeft, configurable: true, writable: true });
    }

    it("does not set fade data attributes when columns fit without overflowing", async () => {
      const { getByTestId } = render(<BoardPane />);
      const columns = await waitFor(() => getByTestId("board-columns"));

      setDimensions(columns, { clientWidth: 1000, scrollWidth: 1000, scrollLeft: 0 });
      fireEvent.scroll(columns);

      await waitFor(() => {
        expect(columns.hasAttribute("data-fade-left")).toBe(false);
        expect(columns.hasAttribute("data-fade-right")).toBe(false);
      });
    });

    it("sets only data-fade-right when overflowing and scrolled at the start", async () => {
      const { getByTestId } = render(<BoardPane />);
      const columns = await waitFor(() => getByTestId("board-columns"));

      setDimensions(columns, { clientWidth: 600, scrollWidth: 1200, scrollLeft: 0 });
      fireEvent.scroll(columns);

      await waitFor(() => {
        expect(columns.hasAttribute("data-fade-left")).toBe(false);
        expect(columns.getAttribute("data-fade-right")).toBe("true");
      });
    });

    it("sets both data-fade-left and data-fade-right when scrolled to the middle", async () => {
      const { getByTestId } = render(<BoardPane />);
      const columns = await waitFor(() => getByTestId("board-columns"));

      setDimensions(columns, { clientWidth: 600, scrollWidth: 1200, scrollLeft: 300 });
      fireEvent.scroll(columns);

      await waitFor(() => {
        expect(columns.getAttribute("data-fade-left")).toBe("true");
        expect(columns.getAttribute("data-fade-right")).toBe("true");
      });
    });

    it("sets only data-fade-left when scrolled to the end", async () => {
      const { getByTestId } = render(<BoardPane />);
      const columns = await waitFor(() => getByTestId("board-columns"));

      setDimensions(columns, { clientWidth: 600, scrollWidth: 1200, scrollLeft: 600 });
      fireEvent.scroll(columns);

      await waitFor(() => {
        expect(columns.getAttribute("data-fade-left")).toBe("true");
        expect(columns.hasAttribute("data-fade-right")).toBe(false);
      });
    });

    it("updates fade attributes when ResizeObserver triggers container size change", async () => {
      let roCallback: ResizeObserverCallback | null = null;
      class TestResizeObserver {
        constructor(cb: ResizeObserverCallback) {
          roCallback = cb;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
      vi.stubGlobal("ResizeObserver", TestResizeObserver);

      const { getByTestId } = render(<BoardPane />);
      const columns = await waitFor(() => getByTestId("board-columns"));

      // Initially fits
      setDimensions(columns, { clientWidth: 1000, scrollWidth: 1000, scrollLeft: 0 });
      expect(columns.hasAttribute("data-fade-left")).toBe(false);
      expect(columns.hasAttribute("data-fade-right")).toBe(false);

      // Container narrows -> now overflows
      setDimensions(columns, { clientWidth: 600, scrollWidth: 1000, scrollLeft: 0 });
      act(() => {
        roCallback?.([], {} as ResizeObserver);
      });

      await waitFor(() => {
        expect(columns.getAttribute("data-fade-right")).toBe("true");
      });

      vi.unstubAllGlobals();
    });
  });
});


