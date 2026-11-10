/**
 * 날짜 상세 패널 (W7 이후: 시간축 없음 — 브리핑 + 노트 목록 + 인라인 할 일).
 * 시간축 상호작용 회귀는 DayAxis.interactions.test.tsx(LegacyAxisHost) 와 src/briefing/TodayAxisPane.test.tsx 에 있다.
 *
 * (아래는 시간축 시절의 머리말 — 폭 결정만 여전히 유효하다.) Day detail panel — schedule W5-5 time axis (docs/PLAN-schedule-system.md §6.2).
 *
 * The acceptance criterion the owner fixed on 2026-08-09 is a WIDTH: the aside stays a fixed
 * width so the month grid never gets narrower. That, the vertical-stacking overlap treatment it
 * forces (owner revision, same day — QA), and the "the axis scrolls inside itself, not the page"
 * rule are what this file pins — the packing math itself lives in calendarLayout.test.ts.
 *
 * Owner consistency fix: the width is now the shared `--dashboard-side-panel-w` token
 * (src/styles/dashboardList.css), same as the graph/map right panels, instead of a locally
 * hardcoded 280 — see that file for the measured value.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, fireEvent, act } from "@testing-library/react";
import type { CalendarItem } from "../../../lib/commands.gen";
import type { DailyForecast } from "../../../lib/weather";
import { DayDetailPanel, DayDetailBody } from "./DayDetailPanel";
import { useUiStore } from "../../../stores/ui";
import { useSearchStore } from "../../../stores/search";
import { useSettingsStore } from "../../../stores/settings";

const callMock = vi.fn();
const bumpMock = vi.fn();
/** W9 ①: 되돌리기 토스트. 실물 undo.ts 의 나머지(Ctrl+Z 슬롯·지연 삭제)는 그대로 두고
 *  showUndoToast 하나만 가로챈다 — 이 트리의 다른 모듈도 같은 파일을 쓴다. */
const undoToastMock = vi.fn();

vi.mock("../../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  registerFlush: () => () => {},
  flushAll: async () => {},
  emitNotice: () => {},
}));

// PLAN-2026-09-10 D5: 카드에서의 "+ 이 날짜 추가"도 달력이 구독하는 축을 무효화해야 한다
// (NoteDatesList 가 안 지나는 경로). 실물은 250ms 코얼레싱 타이머라 불렸는지만 본다.
vi.mock("../../../lib/noteQuery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/noteQuery")>()),
  bumpNoteQueryVersion: (...args: unknown[]) => bumpMock(...args),
}));

vi.mock("../../../lib/undo", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/undo")>()),
  showUndoToast: (...args: unknown[]) => undoToastMock(...args),
}));

beforeEach(() => {
  // 이 파일의 기하 단정은 "당일만" 축 기준이다 — 익일 구간(기본 3시간)은 전용 describe 가 켠다.
  useSettingsStore.setState({ calendarAxisTailHours: 0 });
  callMock.mockReset();
  // 포커스된 카드가 NoteDatesList 를 마운트한다 — 그 목록의 note_dates_list 는 어느
  // 테스트에서든 불릴 수 있으므로 기본 목에 응답을 둔다.
  callMock.mockImplementation(async (cmd: string) => {
    if (cmd === "note_dates_list") return { dates: [] };
    throw { code: "IO", message: "test" };
  });
  bumpMock.mockReset();
  undoToastMock.mockReset();
});

const DAY = "2026-08-09";

function item(p: Partial<CalendarItem> & Pick<CalendarItem, "note_id" | "kind">): CalendarItem {
  // 행 트리플 기본값은 span 에서 유도한다 — 서버 모양 그대로(시작 트리플 = span_start, 여러 날이면
  // 종료 트리플 = span_end). 축·손잡이 판정이 span 이 아니라 이 트리플(startsOnDay·rowIsSameDay)을
  // 읽으므로, 여러 날 span 인데 종료 트리플이 비어 있으면 실데이터에 없는 "하루짜리"가 된다.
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

function renderPanel(
  items: CalendarItem[],
  day: string | null = DAY,
  focusedNoteId?: string,
  extra?: { forecast?: DailyForecast | null; holidayName?: string | null },
) {
  return render(
    <DayDetailPanel
      selectedDay={day}
      monthLabel="2026년 8월"
      detailNotes={items}
      onOpen={() => {}}
      focusedNoteId={focusedNoteId ?? null}
      forecast={extra?.forecast ?? null}
      holidayName={extra?.holidayName ?? null}
    />,
  );
}

describe("DetailNoteCard — 일정 요약과 펼침(D5)", () => {
  // 2026-09-10 아침엔 알림이 켜진 카드를 항상 펼쳐 뒀으나 같은 날 오너가 번복했다 —
  // 시각은 시간축이 이미 말하므로 접힘이 다시 기본이다. 접힘 = 메타 줄 + 벨 배지.
  it("알림이 켜져 있어도 포커스 전엔 접힘 — 메타 줄과 벨 배지가 그대로다", () => {
    const { getByTestId, queryByTestId } = renderPanel(
      [
        item({
          note_id: "a",
          kind: "event",
          span_start: "2026-08-01",
          span_end: "2026-08-12",
          start_time: "09:00",
          remind: true,
          remind_offset_min: 10,
        }),
      ],
      null,
    );
    const card = getByTestId("cal-detail-note-a");
    expect(card.textContent ?? "").toContain("09:00");
    expect(card.querySelector('[data-testid="cal-remind-badge-a"]')).not.toBeNull();
    expect(queryByTestId("cal-detail-expand-a")).toBeNull();
  });

  it("벨 꺼짐이고 포커스도 아니면 메타 줄이 그대로 — 벨 없이 시각만", () => {
    const { getByTestId } = renderPanel(
      [item({ note_id: "a", kind: "event", span_start: "2026-08-01", span_end: "2026-08-12", start_time: "09:00" })],
      null,
    );
    const card = getByTestId("cal-detail-note-a");
    expect(card.textContent ?? "").toContain("09:00");
    expect(card.querySelector('[data-testid="cal-remind-badge-a"]')).toBeNull();
  });

  // 월 모드에서만 둘째 줄이 남는다 — 헤더가 "2026년 8월"까지만 말하므로 항목별 날짜가 유일한 단서.
  it("월 모드에서는 둘째 줄(날짜/일정 메타)이 남는다 — 요약이 빈 줄이면 안 된다", () => {
    const { getByTestId } = renderPanel([item({ note_id: "a", kind: "event" })], null);
    expect(getByTestId("cal-detail-note-a").textContent).toContain("2026.08.09");
  });

  // 오너 결정 2026-09-10: 날짜가 선택되면 헤더가 이미 그 날을 말한다 → 카드는 한 줄.
  it("날짜가 선택되면 카드는 한 줄 — 둘째 줄의 날짜 메타가 사라진다", () => {
    const { getByTestId } = renderPanel([item({ note_id: "a", kind: "event" })], DAY);
    const card = getByTestId("cal-detail-note-a");
    expect(card.textContent).toContain("a");
    expect(card.textContent ?? "").not.toContain("2026.08.09");
  });

  // W7 — 날짜 목록은 세로 카드다(가로 필·설정 아이콘은 브리프 축의 종일 스트립에만 남았다). 포커스된 카드는 그 자리에서
  // 일정 행 + "+ 이 날짜 추가" + 발췌로 펼쳐지고, 포커스 아닌 카드는 접힌 한 줄이다.
  it("포커스된 카드만 박스 안에 펼쳐진다 — 일정 행 · 추가 버튼 · 발췌", async () => {
    const { getByTestId, queryByTestId } = renderPanel(
      [item({ note_id: "on", kind: "event", remind: true }), item({ note_id: "f", kind: "event" })],
      DAY,
      "f",
    );
    await waitFor(() => expect(getByTestId("cal-detail-expand-f")).toBeDefined());
    expect(queryByTestId("cal-detail-expand-on")).toBeNull();
    expect(getByTestId("cal-detail-add-date-f")).toBeDefined();
  });

  // 같은 노트의 칸이 그날 둘(대표 + 관련)이어도 목록은 하나만 마운트돼야 한다 — W14 부터는 그걸
  // 첫 칸 규칙(isFirstOfNote)이 아니라 **패널이 스트립에 하나뿐**이라는 구조가 보장한다.
  it("같은 노트의 칸이 둘이어도 마운트되는 목록은 하나뿐", async () => {
    const { getAllByTestId, queryAllByTestId } = renderPanel(
      [
        item({ note_id: "n", date_id: "d-n-0", kind: "span", span_start: "2026-08-07", span_end: "2026-08-09", is_occurrence: true, remind: true }),
        item({ note_id: "n", date_id: "d-n-1", position: 1, kind: "span", span_start: "2026-08-09", span_end: "2026-08-11", is_occurrence: true, remind: true }),
      ],
      DAY,
      "n",
    );
    expect(getAllByTestId("cal-detail-note-n")).toHaveLength(2);
    await waitFor(() => expect(getAllByTestId("cal-detail-expand-n")).toHaveLength(1));
    expect(queryAllByTestId("note-dates-list")).toHaveLength(1);
  });

  // 오너 결정 2026-09-10: 링은 박스 안쪽. 밖으로 나간 링(offset 2 + 2px)이 우측 스크롤 경계에서
  // 잘렸다 — W14 의 가로 스트립은 자기가 가로 스크롤러라 첫 칸/마지막 칸에서 같은 일이 난다.
  it("선택 링은 카드 안쪽에 그린다 (outlineOffset -2) — 박스는 인라인이 아니라 .cal-month-card 가 갖는다", () => {
    const card = renderPanel([item({ note_id: "a", kind: "event" })], DAY, "a");
    const c = card.getByTestId("cal-detail-card-a") as HTMLElement;
    expect(c.style.outlineOffset).toBe("-2px");
    expect(c.className).toContain("cal-month-card");
  });

  it("'+ 이 날짜 추가'가 선택된 날로 note_date_add 를 부르고 달력 축을 bump 한다", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "note_dates_list") return { dates: [] };
      if (cmd === "note_date_add") return { id: "new1" };
      throw { code: "IO", message: "test" };
    });
    const { getByTestId } = renderPanel([item({ note_id: "a", kind: "event" })], DAY, "a");
    await waitFor(() => expect(getByTestId("cal-detail-add-date-a")).toBeDefined());
    getByTestId("cal-detail-add-date-a").click();
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith("note_date_add", {
        note_id: "a",
        year: 2026,
        month: 8,
        day: 9,
      }),
    );
    expect(bumpMock).toHaveBeenCalled();
  });

  it("발췌는 첫 text 섹션 본문의 앞 두 줄 — 추가 IPC 없이 인라인 할 일과 같은 note_get_many 에서 온다", async () => {
    callMock.mockImplementation(async (cmd: string) => {
      if (cmd === "note_get_many") {
        return {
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
        };
      }
      if (cmd === "note_dates_list") return { dates: [] };
      throw { code: "IO", message: "test" };
    });
    const { getByTestId } = renderPanel([item({ note_id: "a", kind: "event" })], DAY, "a");
    await waitFor(() =>
      expect(getByTestId("cal-detail-excerpt-a").textContent).toBe("다음 주 스케일링 예약\n둘째 줄"),
    );
  });
});


describe("DayBriefing — 그 날의 브리핑 (W4 ②)", () => {
  const forecast: DailyForecast = {
    time: ["2026-08-08", DAY],
    weatherCode: [3, 0],
    tempMaxC: [28, 31.4],
    tempMinC: [20, 22.6],
    fetchedAt: 0,
  };

  it("연월 · 일 · 요일 · 요약을 함께 낸다", () => {
    const { getByTestId } = renderPanel([item({ note_id: "a", kind: "event", start_time: "09:00" })]);
    const brief = getByTestId("cal-day-briefing");
    expect(brief.textContent).toContain("August 2026");
    expect(getByTestId("cal-briefing-day").textContent).toBe("9");
    expect(brief.textContent).toContain("Sunday");
    expect(brief.textContent).toContain("1 events · 1 notes");
  });

  it("히어로는 굵기가 아니라 크기다 — 일 숫자만 --text-clock", () => {
    const { getByTestId } = renderPanel([]);
    const day = getByTestId("cal-briefing-day") as HTMLElement;
    expect(day.style.fontSize).toBe("var(--text-clock)");
    // 굵기 사다리는 400/600 두 단뿐이라 위계를 굵기로 주지 않는다(docs/DESIGN.md).
    // 날씨가 히어로 줄 오른쪽으로 올라오면서(2026-09-10) 날짜는 한 겹 더 안쪽에 있다 —
    // 굵기를 들고 있는 건 여전히 줄 자체(h3)다.
    expect((day.closest("h3") as HTMLElement).style.fontWeight).toBe("400");
  });

  // 2026-09-10 오너 실기: 날씨는 히어로 줄 **오른쪽**으로 올라갔고, 글자 라벨("맑음")은 그 줄에서
  // 빠져 title 툴팁으로 갔다 — 아이콘이 이미 그 말을 하고 있어 한 줄에 조각이 여섯이 됐다.
  // 월 그리드가 이미 같은 규칙이다(MonthGrid 의 weatherTitle).
  it("날씨: 아이콘 · 최고/최저는 그 날 항목에서, 라벨은 툴팁에서 온다", () => {
    const { getByTestId } = renderPanel([], DAY, undefined, { forecast });
    const w = getByTestId("cal-briefing-weather");
    expect(w.querySelector("svg")).not.toBeNull();
    expect(w.textContent).toContain("31°");
    expect(w.textContent).toContain("23°");
    expect(w.textContent).not.toContain("Clear");
    expect(w.getAttribute("title")).toContain("Clear"); // WMO 0 → home.weather_clear
    // 날짜와 같은 줄에 산다 — 날씨만 따로 한 줄을 쓰지 않는다.
    expect(w.closest("h3")).not.toBeNull();
  });

  it("forecast 가 없으면 날씨 자리만 조용히 빈다 — 나머지는 그대로", () => {
    const { getByTestId, queryByTestId } = renderPanel([], DAY, undefined, { forecast: null });
    expect(queryByTestId("cal-briefing-weather")).toBeNull();
    expect(getByTestId("cal-briefing-day").textContent).toBe("9");
  });

  it("예보 창 밖의 날(그 날짜가 forecast.time 에 없음)도 같은 방식으로 빈다", () => {
    const { queryByTestId } = renderPanel([], "2026-08-20", undefined, { forecast });
    expect(queryByTestId("cal-briefing-weather")).toBeNull();
  });

  it("공휴일 이름이 있으면 낸다", () => {
    const withHoliday = renderPanel([], DAY, undefined, { holidayName: "광복절" });
    expect(withHoliday.getByTestId("cal-briefing-holiday").textContent).toBe("광복절");
    withHoliday.unmount();

    const plain = renderPanel([], DAY);
    expect(plain.queryByTestId("cal-briefing-holiday")).toBeNull();
    expect(plain.queryByTestId("cal-day-briefing")).not.toBeNull();
  });

  it("월 모드에는 브리핑이 없다 — 기존 월 헤더 그대로", () => {
    const { queryByTestId, getByTestId } = renderPanel([item({ note_id: "a", kind: "event" })], null);
    expect(queryByTestId("cal-day-briefing")).toBeNull();
    expect(getByTestId("cal-detail").textContent).toContain("2026년 8월");
  });
});

/**
 * 그릴 2026-09-13 W3 + 후속 — 축 배경 루틴("출퇴근" 등, 노트에 안 묶임). 요일이 맞으면 축에
 * 배경 띠로 그려지고, skip_holidays 를 켠 루틴은 그 날이 공휴일이면(holidayName prop, 부모의
 * useHolidayMap 기준) 빠진다. weekday_mask 는 127(전 요일)을 써서 DAY 상수의 실제 요일과
 * 무관하게 항상 걸리게 한다.
 */

describe("DayDetailBody compact (D5)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function renderCompact(items: CalendarItem[], extra?: { forecast?: DailyForecast | null; holidayName?: string | null }) {
    return render(
      <DayDetailBody
        selectedDay={DAY}
        monthLabel="2026년 8월"
        detailNotes={items}
        onOpen={() => {}}
        forecast={extra?.forecast ?? null}
        holidayName={extra?.holidayName ?? null}
        compact
      />,
    );
  }

  it("대시보드(compact 없음)는 큰 브리핑·구분선 그대로, 한 줄 시계는 없다", () => {
    const view = renderPanel([]);
    expect(view.getByTestId("cal-day-briefing").getAttribute("data-variant")).toBeNull();
    expect(view.getByTestId("cal-briefing-divider")).toBeTruthy();
    expect(view.queryByTestId("cal-briefing-now")).toBeNull();
  });

  it("compact: 날짜·날씨·현재 시각이 한 줄, 구분선과 안내 줄이 없고 안내는 축 도구 줄로", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 7, 9, 10, 30, 0));
    const forecast: DailyForecast = {
      time: [DAY],
      weatherCode: [0],
      tempMaxC: [26],
      tempMinC: [12],
      fetchedAt: 0,
    };
    const view = renderCompact([item({ note_id: "a", kind: "event" })], { forecast, holidayName: "광복절" });
    const header = view.getByTestId("cal-day-briefing");
    expect(header.getAttribute("data-variant")).toBe("compact");
    expect(view.getByTestId("cal-briefing-day").textContent).toBe("9");
    expect(header.contains(view.getByTestId("cal-briefing-weather"))).toBe(true);
    expect(view.getByTestId("cal-briefing-weather").textContent).toContain("26°");
    expect(header.contains(view.getByTestId("cal-briefing-holiday"))).toBe(true);
    expect(view.getByTestId("cal-briefing-now").textContent).toBe("10:30");
    expect(view.queryByTestId("cal-briefing-divider")).toBeNull();
    // 시간축이 없다(W7) — 축 도구 줄도, 축 안내도 없다.
    expect(view.queryByTestId("cal-time-axis")).toBeNull();
    expect(view.queryByTestId("cal-time-axis-empty")).toBeNull();
  });

  it("U-8: 오늘이 아닌 날을 골랐으면 현재 시각을 붙이지 않는다", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 7, 10, 10, 30, 0)); // DAY 의 다음 날
    const view = renderCompact([]);
    expect(view.queryByTestId("cal-briefing-now")).toBeNull();
  });

  it("U-8: 대시보드 없이도 자정을 넘기면 1분 틱이 todayIso 를 올린다", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date(2026, 7, 9, 23, 59, 30));
    useUiStore.getState().setTodayIso("2026-08-09");
    renderCompact([]);
    act(() => {
      vi.setSystemTime(new Date(2026, 7, 10, 0, 0, 30));
      vi.advanceTimersByTime(60_000);
    });
    expect(useUiStore.getState().todayIso).toBe("2026-08-10");
  });
});

describe("DayDetailPanel — 시간축 없는 날짜 상세 (W7)", () => {
  it("keeps the aside at the shared dashboard side-panel width (month grid must not get narrower)", () => {
    const { getByTestId } = renderPanel([item({ note_id: "a", kind: "event", start_time: "09:00" })]);
    expect((getByTestId("cal-detail") as HTMLElement).style.width).toBe("var(--dashboard-side-panel-w)");
  });

  it("시간축·종일 스트립·축 도구는 없다 — 시각 있는 항목도 목록의 카드다", () => {
    const { queryByTestId, getByTestId } = renderPanel([
      item({ note_id: "meeting", kind: "event", start_time: "09:00", end_time: "10:00" }),
      item({ note_id: "trip", kind: "span", span_start: "2026-08-01", span_end: "2026-08-12" }),
    ]);
    expect(queryByTestId("cal-time-axis")).toBeNull();
    expect(queryByTestId("cal-time-axis-empty")).toBeNull();
    expect(queryByTestId("cal-axis-fit-day")).toBeNull();
    expect(getByTestId("cal-detail-note-meeting")).toBeDefined();
    expect(getByTestId("cal-detail-note-trip")).toBeDefined();
    // 세로 목록이다 — 가로 스트립(row)이 아니다.
    expect((getByTestId("cal-detail-allday") as HTMLElement).style.flexDirection).toBe("column");
  });

  it("시각 있는 항목이 먼저, 시각 순으로 — 앞에 HH:MM 라벨이 붙고 시각 없는 항목엔 없다", () => {
    const { getByTestId, queryByTestId, container } = renderPanel([
      item({ note_id: "memo", kind: "event" }),
      item({ note_id: "late", kind: "event", start_time: "15:30", end_time: "16:00" }),
      item({ note_id: "early", kind: "event", start_time: "09:00", end_time: "10:00" }),
    ]);
    const order = Array.from(container.querySelectorAll('[data-testid^="cal-detail-note-"]')).map((el) => el.getAttribute("data-testid"));
    expect(order).toEqual(["cal-detail-note-early", "cal-detail-note-late", "cal-detail-note-memo"]);
    expect(getByTestId("cal-detail-time-early").textContent).toBe("09:00");
    expect(getByTestId("cal-detail-time-late").textContent).toBe("15:30");
    expect(queryByTestId("cal-detail-time-memo")).toBeNull();
  });

  it("노트가 아예 없는 날은 빈 문구 한 줄뿐이다", () => {
    const { getByTestId } = renderPanel([]);
    expect(getByTestId("cal-detail").textContent).toContain("No notes on this day");
  });

  it("스크롤은 aside 가 맡는다 — 축이 없으니 hidden 이 아니다", () => {
    const { getByTestId } = renderPanel([item({ note_id: "a", kind: "event", start_time: "09:00" })]);
    expect((getByTestId("cal-detail") as HTMLElement).style.overflowY).toBe("auto");
  });

  // 오너 결정 2026-09-10: 날짜가 선택되면 헤더가 그날의 **일정 수**(시각 있는 항목)를 노트 수와 나란히 말한다. 월 모드엔 노트 수만.
  it("헤더 요약: 날짜를 고르면 일정 수 · 노트 수, 월 모드에선 노트 수만", () => {
    const items = [
      item({ note_id: "meeting", kind: "event", start_time: "09:00" }),
      item({ note_id: "trip", kind: "span", span_start: "2026-08-01", span_end: "2026-08-12" }),
    ];
    // 테스트 스토어의 uiLang 은 en — 문구는 en/home.json 것이다.
    const day = renderPanel(items, DAY);
    expect(day.getByTestId("cal-detail").textContent).toContain("1 events · 2 notes");
    day.unmount();

    const month = renderPanel(items, null);
    const header = month.getByTestId("cal-detail").textContent ?? "";
    expect(header).toContain("2 notes");
    expect(header).not.toContain("1 events");
  });

  it("월 모드: 시각 있는 항목도 카드이고 둘째 줄(일정 메타)이 남는다", () => {
    const monthView = renderPanel([item({ note_id: "a", kind: "event", start_time: "09:00" })], null);
    expect(monthView.queryByTestId("cal-time-axis")).toBeNull();
    expect(monthView.getByTestId("cal-detail-note-a").textContent).toContain("09:00"); // 둘째 줄 메타(월 모드)
    expect(monthView.queryByTestId("cal-detail-time-a")).toBeNull(); // HH:MM 라벨은 날짜 목록 전용
  });

  it("collapses overlapping occurrences of one repeat row to one, preferring the one starting that day", () => {
    // Q11: 같은 날짜 행의 회차가 그 날 여럿 겹치면 하나만 남기고 그 날 시작하는 회차 우선
    const { getAllByTestId } = renderPanel([
      item({
        note_id: "n",
        kind: "span",
        span_start: "2026-08-07",
        span_end: "2026-08-09",
        is_occurrence: true,
      }),
      item({
        note_id: "n",
        kind: "span",
        span_start: "2026-08-09",
        span_end: "2026-08-11",
        is_occurrence: true,
      }),
    ]);
    expect(getAllByTestId("cal-detail-note-n")).toHaveLength(1);
  });


  // 2026-09-07 오너 결정(specs/commands/notes.yaml::note_date_add): 라벨 제거 — 관련 날짜도
  // 다른 항목과 마찬가지로 노트 제목으로만 표시된다("라벨 — 제목"이 아니다). 2026-09-10 (§D4):
  // 관련 날짜는 더 이상 자기 kind 를 갖지 않는다 — position !== 0 이 그 사실을 말한다.
  it("shows a related date (position != 0) by its note title alone, with no label prefix", () => {
    const { getByTestId } = renderPanel([
      item({ note_id: "launch", kind: "event", position: 1, title: "발표" }),
    ]);
    expect(getByTestId("cal-detail-note-launch").textContent).toContain("발표");
    expect(getByTestId("cal-detail-note-launch").textContent).not.toContain("—");
  });


  describe("inline checklist tasks", () => {
    it("renders inline tasks for the selected day", () => {
      const inlineTasks = [
        {
          id: "task-1",
          noteId: "note-a",
          noteTitle: "Note A",
          lineIndex: 0,
          text: "2026-08-09 할 일 A",
          rawText: "- [ ] 2026-08-09 할 일 A",
          completed: false,
          date: DAY,
        },
        {
          id: "task-2",
          noteId: "note-b",
          noteTitle: "Note B",
          lineIndex: 1,
          text: "2026-08-10 다른 날짜 일",
          rawText: "- [ ] 2026-08-10 다른 날짜 일",
          completed: false,
          date: "2026-08-10",
        },
      ];

      const { getByTestId, queryByTestId } = render(
        <DayDetailPanel
              selectedDay={DAY}
          monthLabel="2026년 8월"
          detailNotes={[]}
          onOpen={() => {}}
          inlineTasks={inlineTasks}
        />,
      );

      expect(getByTestId("cal-inline-tasks")).toBeDefined();
      expect(getByTestId("cal-inline-task-task-1")).toBeDefined();
      expect(queryByTestId("cal-inline-task-task-2")).toBeNull();
    });

    it("triggers onToggleInlineTask when task checkbox is clicked", () => {
      const onToggle = vi.fn();
      const task = {
        id: "task-1",
        noteId: "note-a",
        noteTitle: "Note A",
        lineIndex: 0,
        text: "할 일",
        rawText: "- [ ] @2026-08-09 할 일",
        completed: false,
        date: DAY,
      };

      const { getByTestId } = render(
        <DayDetailPanel
              selectedDay={DAY}
          monthLabel="2026년 8월"
          detailNotes={[]}
          onOpen={() => {}}
          inlineTasks={[task]}
          onToggleInlineTask={onToggle}
        />,
      );

      const checkbox = getByTestId("cal-inline-task-checkbox-task-1") as HTMLInputElement;
      checkbox.click();
      expect(onToggle).toHaveBeenCalledWith(task);
    });

    it("opens note on double clicking inline task", () => {
      const onOpen = vi.fn();
      const task = {
        id: "task-1",
        noteId: "note-a",
        noteTitle: "Note A",
        lineIndex: 0,
        text: "할 일",
        rawText: "- [ ] 2026-08-09 할 일",
        completed: false,
        date: DAY,
      };

      const { getByText } = render(
        <DayDetailPanel
              selectedDay={DAY}
          monthLabel="2026년 8월"
          detailNotes={[]}
          onOpen={onOpen}
          inlineTasks={[task]}
        />,
      );

      const taskEl = getByText("할 일");
      taskEl.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      expect(onOpen).toHaveBeenCalledWith("note-a");
    });
  });
  describe("폴더 필터 — 숨기고 안내한다 (W6 이월)", () => {
    const notes = () => [
      item({ note_id: "in1", kind: "event", folder_id: "f1" }),
      item({ note_id: "out1", kind: "event", folder_id: "f2" }),
      item({ note_id: "out2", kind: "event", folder_id: "f2", start_time: "08:00" }),
    ];
    const renderFiltered = (folderFilter: string | null, day: string | null = DAY) =>
      render(<DayDetailPanel selectedDay={day} monthLabel="2026년 8월" detailNotes={notes()} onOpen={() => {}} folderScope={folderFilter ? new Set([folderFilter]) : null} />);

    it("필터 밖 노트는 목록에서 빠지고 '필터로 숨겨진 노트 N개'가 뜬다", () => {
      const v = renderFiltered("f1");
      expect(v.getByTestId("cal-detail-note-in1")).toBeDefined();
      expect(v.queryByTestId("cal-detail-note-out1")).toBeNull();
      expect(v.queryByTestId("cal-detail-note-out2")).toBeNull();
      expect(v.getByTestId("cal-filter-hidden").textContent).toContain("2 notes hidden by the filter");
    });

    it("[필터 지우기]는 폴더 필터를 풀고 숨겨진 노트가 돌아온다", () => {
      useSearchStore.setState({ folderFilter: "f1" } as never);
      const v = renderFiltered("f1");
      fireEvent.click(v.getByTestId("cal-filter-hidden-clear"));
      expect(useSearchStore.getState().folderFilter).toBeNull();
    });

    it("필터가 없으면 안내도 없다", () => {
      const v = renderFiltered(null);
      expect(v.queryByTestId("cal-filter-hidden")).toBeNull();
      expect(v.getByTestId("cal-detail-note-out1")).toBeDefined();
    });

    it("필터에 맞는 노트가 하나도 없어도 '이날 노트 없음'이 아니라 숨김 안내가 뜬다", () => {
      const v = renderFiltered("nope");
      expect(v.getByTestId("cal-filter-hidden").textContent).toContain("3 notes hidden");
    });

    it("월 모드는 숨기지 않는다 — 예전처럼 흐리게만", () => {
      const v = renderFiltered("f1", null);
      expect(v.queryByTestId("cal-filter-hidden")).toBeNull();
      expect(v.getByTestId("cal-detail-note-out1").getAttribute("data-search-dim")).toBe("true");
    });
  });
});
