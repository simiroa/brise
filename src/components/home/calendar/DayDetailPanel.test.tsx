/**
 * 날짜 상세 패널 — 하루 = 날짜 칩 + 하루 타임라인(브리프와 같은 DayTimeline), 월 = 세로 카드 목록(PLAN-2026-11-25 E5~E9).
 * 축의 상호작용은 DayAxis.interactions.test.tsx, 데이터·신호는 DayTimeline.test.tsx, 칩은 DayWeatherChip.test.tsx 가 지킨다.
 *
 * The acceptance criterion the owner fixed on 2026-08-09 is a WIDTH: the aside stays a fixed
 * width so the month grid never gets narrower. The width is the shared `--dashboard-side-panel-w` token
 * (src/styles/dashboardList.css), same as the graph/map right panels.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor, fireEvent } from "@testing-library/react";
import type { CalendarItem } from "../../../lib/commands.gen";
import { DayDetailPanel } from "./DayDetailPanel";
import { useSettingsStore } from "../../../stores/settings";
import { resetScheduleCache } from "../../../briefing/scheduleCache";

const callMock = vi.fn();
const bumpMock = vi.fn();

vi.mock("../../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  registerFlush: () => () => {},
  flushAll: async () => {},
  emitNotice: () => {},
}));

// PLAN-2026-09-10 D5: "+ 이 날짜 추가"도 달력이 구독하는 축을 무효화해야 한다. 실물은 250ms 코얼레싱 타이머라 불렸는지만 본다.
vi.mock("../../../lib/noteQuery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/noteQuery")>()),
  bumpNoteQueryVersion: (...args: unknown[]) => bumpMock(...args),
}));

const DAY = "2026-08-09";
/** dashboard_calendar 가 돌려줄 그 달 항목. */
let world: CalendarItem[] = [];

function mockWorld(extra: (cmd: string, args?: unknown) => unknown = () => undefined) {
  callMock.mockImplementation(async (cmd: string, args?: unknown) => {
    const r = extra(cmd, args);
    if (r !== undefined) return r;
    if (cmd === "dashboard_calendar") return { year: 2026, month: 8, items: world };
    if (cmd === "timeline_routine_list") return { routines: [] };
    if (cmd === "note_get_many") return { notes: [] };
    if (cmd === "note_dates_list") return { dates: [] };
    throw { code: "IO", message: "test" };
  });
}

beforeEach(() => {
  resetScheduleCache();
  world = [];
  useSettingsStore.setState({ calendarAxisTailHours: 0, activeWorkspaceId: "ws1", uiLang: "en", aiEnabled: true } as never);
  callMock.mockReset();
  mockWorld();
  bumpMock.mockReset();
});

function item(p: Partial<CalendarItem> & Pick<CalendarItem, "note_id" | "kind">): CalendarItem {
  // 행 트리플 기본값은 span 에서 유도한다 — 서버 모양 그대로(시작 트리플 = span_start, 여러 날이면 종료 트리플 = span_end).
  const spanStart = p.span_start ?? DAY;
  const spanEnd = p.span_end ?? spanStart;
  const [sy, sm, sd] = spanStart.split("-").map(Number);
  const [ey, em, ed] = spanEnd.split("-").map(Number);
  const multi = spanEnd !== spanStart;
  return {
    folder_id: "f",
    title: p.note_id,
    span_start: spanStart,
    span_end: spanEnd,
    year: sy,
    month: sm,
    day: sd,
    end_year: multi ? ey : null,
    end_month: multi ? em : null,
    end_day: multi ? ed : null,
    start_time: null,
    end_time: null,
    is_occurrence: null,
    remind: false,
    date_id: `d-${p.note_id}`,
    position: 0,
    remind_offset_min: null,
    rrule: null,
    ...p,
  };
}

/** 월 모드 — 목록은 부모(CalendarTab)가 준다. */
function renderMonth(items: CalendarItem[], focusedNoteId?: string, folderScope: ReadonlySet<string> | null = null) {
  return render(
    <DayDetailPanel selectedDay={null} monthLabel="2026년 8월" monthNotes={items} onOpen={() => {}} focusedNoteId={focusedNoteId ?? null} folderScope={folderScope} />,
  );
}

/** 하루 모드 — 타임라인이 스스로 읽는다(dashboard_calendar 목). */
function renderDay(items: CalendarItem[], extra: { focusedNoteId?: string; folderScope?: ReadonlySet<string> | null; searchHits?: Set<string> | null; onOpen?: (id: string) => void } = {}) {
  world = items;
  return render(
    <DayDetailPanel
      selectedDay={DAY}
      onOpen={extra.onOpen ?? (() => {})}
      focusedNoteId={extra.focusedNoteId ?? null}
      folderScope={extra.folderScope ?? null}
      searchHits={extra.searchHits ?? null}
    />,
  );
}

describe("DetailNoteCard — 일정 요약과 펼침(D5)", () => {
  // 2026-09-10 아침엔 알림이 켜진 카드를 항상 펼쳐 뒀으나 같은 날 오너가 번복했다 —
  // 시각은 시간축이 이미 말하므로 접힘이 다시 기본이다. 접힘 = 메타 줄 + 벨 배지.
  it("알림이 켜져 있어도 포커스 전엔 접힘 — 메타 줄과 벨 배지가 그대로다", () => {
    const { getByTestId, queryByTestId } = renderMonth([
      item({ note_id: "a", kind: "event", span_start: "2026-08-01", span_end: "2026-08-12", start_time: "09:00", remind: true, remind_offset_min: 10 }),
    ]);
    const card = getByTestId("cal-detail-note-a");
    expect(card.textContent ?? "").toContain("09:00");
    expect(card.querySelector('[data-testid="cal-remind-badge-a"]')).not.toBeNull();
    expect(queryByTestId("cal-detail-expand-a")).toBeNull();
  });

  it("벨 꺼짐이고 포커스도 아니면 메타 줄이 그대로 — 벨 없이 시각만", () => {
    const { getByTestId } = renderMonth([
      item({ note_id: "a", kind: "event", span_start: "2026-08-01", span_end: "2026-08-12", start_time: "09:00" }),
    ]);
    const card = getByTestId("cal-detail-note-a");
    expect(card.textContent ?? "").toContain("09:00");
    expect(card.querySelector('[data-testid="cal-remind-badge-a"]')).toBeNull();
  });

  // 월 모드에서만 둘째 줄이 남는다 — 헤더가 "2026년 8월"까지만 말하므로 항목별 날짜가 유일한 단서.
  it("월 모드에서는 둘째 줄(날짜/일정 메타)이 남는다 — 요약이 빈 줄이면 안 된다", () => {
    const { getByTestId } = renderMonth([item({ note_id: "a", kind: "event" })]);
    expect(getByTestId("cal-detail-note-a").textContent).toContain("2026.08.09");
  });

  // 오너 결정 2026-09-10: 날짜가 선택되면 칩이 이미 그 날을 말한다 → 종일 칸은 한 줄(메타는 툴팁).
  it("날짜가 선택되면 카드는 한 줄 — 둘째 줄의 날짜 메타가 사라진다", async () => {
    const { findByTestId } = renderDay([item({ note_id: "a", kind: "event" })]);
    const card = await findByTestId("cal-detail-note-a");
    expect(card.textContent).toContain("a");
    expect(card.textContent ?? "").not.toContain("2026.08.09");
  });

  it("월 모드: 포커스된 카드만 박스 안에 펼쳐진다 — 일정 행", async () => {
    const { getByTestId, queryByTestId } = renderMonth([item({ note_id: "on", kind: "event", remind: true }), item({ note_id: "f", kind: "event" })], "f");
    await waitFor(() => expect(getByTestId("cal-detail-expand-f")).toBeDefined());
    expect(queryByTestId("cal-detail-expand-on")).toBeNull();
    // 고른 날이 없으니 "이 날짜 추가"도 없다.
    expect(queryByTestId("cal-detail-add-date-f")).toBeNull();
  });

  // 같은 노트의 칸이 둘(대표 + 관련)이어도 목록은 하나만 마운트돼야 한다.
  it("같은 노트의 칸이 둘이어도 마운트되는 목록은 하나뿐", async () => {
    const { getAllByTestId, queryAllByTestId } = renderMonth(
      [
        item({ note_id: "n", date_id: "d-n-0", kind: "span", span_start: "2026-08-07", span_end: "2026-08-09", is_occurrence: true, remind: true }),
        item({ note_id: "n", date_id: "d-n-1", position: 1, kind: "span", span_start: "2026-08-09", span_end: "2026-08-11", is_occurrence: true, remind: true }),
      ],
      "n",
    );
    expect(getAllByTestId("cal-detail-note-n")).toHaveLength(2);
    await waitFor(() => expect(getAllByTestId("cal-detail-expand-n")).toHaveLength(1));
    expect(queryAllByTestId("note-dates-list")).toHaveLength(1);
  });

  // 오너 결정 2026-09-10: 링은 박스 안쪽. 밖으로 나간 링(offset 2 + 2px)이 우측 스크롤 경계에서 잘렸다.
  it("선택 링은 카드 안쪽에 그린다 (outlineOffset -2) — 박스는 인라인이 아니라 .cal-month-card 가 갖는다", () => {
    const c = renderMonth([item({ note_id: "a", kind: "event" })], "a").getByTestId("cal-detail-card-a") as HTMLElement;
    expect(c.style.outlineOffset).toBe("-2px");
    expect(c.className).toContain("cal-month-card");
  });

  it("'+ 이 날짜 추가'가 선택된 날로 note_date_add 를 부르고 달력 축을 bump 한다", async () => {
    mockWorld((cmd) => (cmd === "note_date_add" ? { id: "new1" } : undefined));
    const { findByTestId } = renderDay([item({ note_id: "a", kind: "event" })]);
    fireEvent.click(await findByTestId("cal-detail-settings-a"));
    fireEvent.click(await findByTestId("cal-detail-add-date-a"));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith("note_date_add", { note_id: "a", year: 2026, month: 8, day: 9 }),
    );
    await waitFor(() => expect(bumpMock).toHaveBeenCalled());
  });

  it("발췌는 첫 text 섹션 본문의 앞 두 줄 — 추가 IPC 없이 인라인 할 일과 같은 note_get_many 에서 온다", async () => {
    mockWorld((cmd) =>
      cmd === "note_get_many"
        ? {
            notes: [
              {
                note: { id: "a", title: "치과" },
                sections: [
                  { id: "s0", name: "", body_md: "무시", position: 0, kind: "diagram" },
                  { id: "s1", name: "", body_md: "다음 주 스케일링 예약\n\n둘째 줄\n셋째 줄", position: 1, kind: "text" },
                ],
                sources: [],
                attachments: [],
              },
            ],
          }
        : undefined,
    );
    const { findByTestId, getByTestId } = renderDay([item({ note_id: "a", kind: "event" })]);
    fireEvent.click(await findByTestId("cal-detail-settings-a"));
    await waitFor(() => expect(getByTestId("cal-detail-excerpt-a").textContent).toBe("다음 주 스케일링 예약\n둘째 줄"));
    expect(callMock.mock.calls.filter((c) => c[0] === "note_get_many")).toHaveLength(1);
  });
});

describe("DayDetailPanel — 하루 = 칩 + 타임라인 (PLAN-2026-11-25 E8)", () => {
  it("keeps the aside at the shared dashboard side-panel width (month grid must not get narrower)", () => {
    expect((renderDay([]).getByTestId("cal-detail") as HTMLElement).style.width).toBe("var(--dashboard-side-panel-w)");
  });

  it("시각 있는 항목은 축의 칩, 나머지는 위쪽 종일 가로 줄 — 세로 목록은 없다", async () => {
    const { findByTestId, getByTestId, queryByTestId } = renderDay([
      item({ note_id: "meeting", kind: "event", start_time: "09:00", end_time: "10:00" }),
      item({ note_id: "trip", kind: "span", span_start: "2026-08-01", span_end: "2026-08-12" }),
    ]);
    expect(await findByTestId("cal-time-event-meeting")).toBeDefined();
    expect(queryByTestId("cal-detail-note-meeting")).toBeNull();
    expect(getByTestId("cal-detail-note-trip")).toBeDefined();
    expect((getByTestId("cal-detail-allday") as HTMLElement).style.flexDirection).toBe("row");
  });

  it("칸이 낮으면 aside 가 구른다 — 하루 본문은 줄어들지 않고(1 0 auto) 축은 바닥을 지킨다", () => {
    const { getByTestId } = renderDay([]);
    const aside = getByTestId("cal-detail") as HTMLElement;
    expect(aside.style.overflowY).toBe("auto");
    expect((aside.firstElementChild as HTMLElement).style.flex).toBe("1 0 auto");
  });

  it("[시간표로 열기]는 없다(E7) · 챗에 추가는 칩 옆 아이콘 버튼", () => {
    const { queryByTestId, getByTestId } = renderDay([]);
    expect(queryByTestId("cal-open-brief")).toBeNull();
    const chat = getByTestId("cal-add-chat");
    expect(chat.className).toContain("icon-btn");
    expect(chat.textContent).toBe("");
    expect(chat.getAttribute("title")).toBe("Add to chat");
    expect(chat.getAttribute("aria-label")).toBe("Add to chat");
    expect(chat.parentElement).toBe(getByTestId("cal-day-briefing").parentElement);
  });

  it("월 모드: 시각 있는 항목도 카드이고 둘째 줄(일정 메타)이 남는다", () => {
    const month = renderMonth([item({ note_id: "a", kind: "event", start_time: "09:00" })]);
    expect(month.queryByTestId("day-timeline")).toBeNull();
    expect(month.getByTestId("cal-detail-note-a").textContent).toContain("09:00");
  });

  it("월 모드: 머리는 월 라벨 + 노트 수, 칩은 없고 조회도 하지 않는다", () => {
    const month = renderMonth([item({ note_id: "a", kind: "event" })]);
    expect(month.getByTestId("cal-detail").textContent).toContain("2026년 8월");
    expect(month.getByTestId("cal-detail").textContent).toContain("1 notes");
    expect(month.queryByTestId("cal-day-briefing")).toBeNull();
    expect(callMock.mock.calls.some((c) => c[0] === "dashboard_calendar")).toBe(false);
  });

  describe("폴더 필터·검색 — 숨기지 않고 흐리게(MonthGrid 와 같은 규칙)", () => {
    const notes = () => [
      item({ note_id: "in1", kind: "event", folder_id: "f1" }),
      item({ note_id: "out1", kind: "event", folder_id: "f2" }),
      item({ note_id: "out2", kind: "event", folder_id: "f2", start_time: "08:00" }),
    ];
    const dim = (el: HTMLElement) => el.getAttribute("data-search-dim");

    it("필터 밖 일정은 축·종일 줄에 남고 흐려진다 — 숨김 안내는 없다", async () => {
      const v = renderDay(notes(), { folderScope: new Set(["f1"]) });
      expect(dim(await v.findByTestId("cal-time-event-out2"))).toBe("true");
      expect(dim(v.getByTestId("cal-detail-note-out1"))).toBe("true");
      expect(dim(v.getByTestId("cal-detail-note-in1"))).toBeNull();
      expect(v.queryByTestId("cal-filter-hidden")).toBeNull();
    });

    it("검색 일치 밖도 같은 규칙", async () => {
      const v = renderDay(notes(), { searchHits: new Set(["in1"]) });
      expect(dim(await v.findByTestId("cal-time-event-out2"))).toBe("true");
      expect(dim(v.getByTestId("cal-detail-note-in1"))).toBeNull();
    });

    it("월 모드도 숨기지 않는다 — 흐리게만", () => {
      const v = renderMonth(notes(), undefined, new Set(["f1"]));
      expect(dim(v.getByTestId("cal-detail-note-out1"))).toBe("true");
    });
  });
});
