import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

const silentMock = vi.fn();
vi.mock("../lib/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/invoke")>()),
  call: vi.fn(() => Promise.resolve({})),
  callSilent: (...a: unknown[]) => silentMock(...a),
}));
vi.mock("../lib/diag", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/diag")>()),
  reportFallback: vi.fn(),
}));
vi.mock("../lib/openNoteInMain", () => ({ requestOpenNoteInMain: vi.fn(() => Promise.resolve()) }));
// 창 크롬(설정 로드·아크릴·Esc 닫기)은 이 테스트의 관심이 아니다.
vi.mock("../components/AuxWindowChrome", () => ({
  AuxWindowChrome: ({ children, controls }: { children: ReactNode; controls?: ReactNode }) => (
    <div data-testid="chrome">
      {controls}
      {children}
    </div>
  ),
}));
// 축은 "지금 어느 날을 그리나"만 드러내는 껍데기 — 축 동작은 DayDetailPanel.test.tsx 가 지킨다.
vi.mock("../components/home/calendar/DayAxis", () => ({
  TimeAxis: (p: { day: string | null }) => <div data-testid="axis-stub" data-day={p.day ?? ""} />,
}));

// listenMany 가 거는 Tauri 이벤트 구독을 붙잡아 테스트가 직접 쏜다.
const handlers: Record<string, (e: { payload: unknown }) => void> = {};
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, h: (e: { payload: unknown }) => void) => {
    handlers[name] = h;
    return Promise.resolve(() => {});
  },
  emit: vi.fn(() => Promise.resolve()),
}));

import { useSettingsStore } from "../stores/settings";
import { bumpNoteQueryVersion } from "../lib/noteQuery";
import { dayAfter } from "./hooks/useBriefingData";
import { call } from "../lib/invoke";
import { invalidate } from "./requestCache";
import { resetScheduleVersion } from "./scheduleVersion";
import { BriefingWindowApp, NARROW_QUERY } from "./BriefingWindowApp";
import { t } from "../i18n/t";
import { isoLocal } from "../lib/dateUtils";

const today = () => isoLocal(new Date());
const axisDay = () => screen.getByTestId("axis-stub").dataset.day;

const habitWeek = (day: string) => ({
  from: day,
  to: day,
  today: day,
  rows: [
    {
      habit: { id: "h1", workspace_id: "w1", title: "물 마시기", icon: null, hue: null, weekday_mask: 127, position: 0, archived_at: null, created_at: "", time_of_day: "any", target_per_week: null, target_per_month: null, ends_on: null },
      days: [{ day, scheduled: true, done: false }],
      goal_days: [],
      streak: 3,
      done_count: 0,
      scheduled_count: 1,
      rate: 0,
      lifetime_done: 0,
      lifetime_due: 0,
      lifetime_rate: null,
      goal_done: 0,
      due_today: true,
    },
  ],
  done_count: 0,
  scheduled_count: 1,
  rate: 0,
});

beforeEach(() => {
  resetScheduleVersion();
  silentMock.mockReset();
  silentMock.mockImplementation((cmd: string, args?: { day?: string; from?: string; to?: string }) => {
    switch (cmd) {
      case "dashboard_calendar":
        return Promise.resolve({ year: 2026, month: 10, items: [] });
      case "timeline_routine_list":
        return Promise.resolve({ routines: [] });
      case "habit_week":
        return Promise.resolve(habitWeek(args?.day ?? today()));
      case "schedule_today":
        return Promise.resolve({ items: [] });
      case "briefing_recent_collected":
        return Promise.resolve({ items: [], new_count: 0 });
      case "collect_source_list":
        return Promise.resolve({ sources: [] });
      case "briefing_note_quote":
        return Promise.resolve({ quote: null });
      case "briefing_recent_notes":
        return Promise.resolve({ items: [] });
      case "habit_history":
        return Promise.resolve({ from: args?.from, to: args?.to, days: [] });
      default:
        return Promise.resolve({});
    }
  });
  useSettingsStore.setState({
    activeWorkspaceId: "w1",
    loaded: true,
    regionEnabled: false,
    aiEnabled: false,
    phrasePackId: "off",
    holidayRegion: "none",
    weekStart: "monday",
  });
});

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("BriefingWindowApp — 날짜 이동", () => {
  it("축은 오늘로 열리고, ] / [ 로 하루씩 넘긴다", async () => {
    render(<BriefingWindowApp />);
    expect(axisDay()).toBe(today());
    fireEvent.keyDown(window, { key: "]" });
    expect(axisDay()).toBe(dayAfter(today(), 1));
    fireEvent.keyDown(window, { key: "[" });
    fireEvent.keyDown(window, { key: "[" });
    expect(axisDay()).toBe(dayAfter(today(), -1));
    // 달력 팝오버의 [오늘]이 되돌린다
    fireEvent.click(screen.getByTestId("brf-day-pick"));
    fireEvent.click(await screen.findByTestId("brf-day-today"));
    expect(axisDay()).toBe(today());
  });

  it("글자를 치는 중이거나 수식키가 있으면 [ ] 는 날짜를 바꾸지 않는다", () => {
    render(<BriefingWindowApp />);
    fireEvent.keyDown(window, { key: "]", ctrlKey: true });
    const field = document.createElement("input");
    document.body.appendChild(field);
    fireEvent.keyDown(field, { key: "]" });
    field.remove();
    expect(axisDay()).toBe(today());
  });

  it("날짜 라벨을 누르면 달력 팝오버가 열리고, 날짜를 고르면 축이 그 날로 가며 팝오버가 닫힌다 (D11)", async () => {
    render(<BriefingWindowApp />);
    const t = today();
    const target = `${t.slice(0, 8)}${t.slice(8) === "15" ? "16" : "15"}`;
    expect(screen.queryByTestId("brf-mini-cal")).toBeNull(); // 상시 달력 카드는 없다
    fireEvent.click(await screen.findByTestId("brf-day-pick"));
    fireEvent.click(await screen.findByTestId(`brf-cal-day-${target}`));
    expect(axisDay()).toBe(target);
    expect(screen.queryByTestId("brf-cal-pop")).toBeNull();
  });

});

describe("BriefingWindowApp — 오른쪽 열 구성", () => {
  it("작은 달력 카드는 없다 — 오른쪽 열은 습관 카드뿐, 내일 칸·[오늘|내일] 탭도 없다", async () => {
    render(<BriefingWindowApp />);
    await screen.findByTestId("brf-habits");
    expect(screen.queryByTestId("brf-mini-cal")).toBeNull();
    expect(screen.queryByTestId("brf-tomorrow")).toBeNull();
  });

  it("레이아웃 C — 목표·습관은 왼쪽 열, 최근 작업 노트는 오른쪽 레일(습관 다음)", async () => {
    render(<BriefingWindowApp />);
    const habits = await screen.findByTestId("brf-habits");
    const recent = await screen.findByTestId("brf-recent-notes");
    expect(habits.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(habits.closest(".brf-left")).not.toBeNull();
    const rail = recent.closest(".brf-rail");
    expect(rail).not.toBeNull();
    expect(rail!.contains(habits)).toBe(false);
    await waitFor(() => expect(recent.textContent).toContain("7"));
  });

  it("좁은 창(<640px)에서도 [오늘|내일] 탭은 없고 달력 카드도 없다", async () => {
    const orig = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      matches: q === NARROW_QUERY,
      media: q,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try {
      render(<BriefingWindowApp />);
      expect(screen.getByTestId("briefing-root").dataset.narrow).toBe("1");
      expect(screen.queryByTestId("brf-mini-cal")).toBeNull();
      expect(screen.queryByRole("tablist")).toBeNull();
    } finally {
      window.matchMedia = orig;
    }
  });
});

describe("BriefingWindowApp — 저녁 모드", () => {
  it("?mode=recap 이면 축은 내일(D12)이고, 오른쪽에 '오늘 정리'가 붙는다(남은 습관 체크 가능)", async () => {
    window.history.replaceState(null, "", "/?mode=recap");
    render(<BriefingWindowApp />);
    expect(axisDay()).toBe(dayAfter(today(), 1));
    const recap = await screen.findByTestId("brf-recap");
    await waitFor(() => expect(recap.textContent).toContain("물 마시기"));
    expect(screen.getByTestId("briefing-recap")).toBeTruthy();
  });

  it("아침에는 '오늘 정리'가 없다", async () => {
    render(<BriefingWindowApp />);
    await screen.findByTestId("brf-habits");
    expect(screen.queryByTestId("brf-recap")).toBeNull();
  });

  it("습관 카드 7칸은 최근 7일 롤링 — 설정의 주 시작 요일은 목표 주 경계(goal_week_start)로만 간다", async () => {
    render(<BriefingWindowApp />);
    await waitFor(() =>
      expect(silentMock).toHaveBeenCalledWith("habit_week", expect.objectContaining({ week_start: null, goal_week_start: "monday" })),
    );
    expect(silentMock).not.toHaveBeenCalledWith("habit_week", expect.objectContaining({ week_start: "monday" }));
  });
});

describe("BriefingWindowApp — 습관 카드 체크", () => {
  const weekCalls = () => silentMock.mock.calls.filter((c) => c[0] === "habit_week").length;
  beforeEach(() => invalidate("")); // 창 단위 요청 캐시는 모듈 수명 — 앞 테스트의 응답을 재사용하지 않게

  it("합산 12주 히트맵은 더는 없다 — 습관마다 한 줄 잔디만", async () => {
    render(<BriefingWindowApp />);
    await screen.findByTestId("brf-habit-card");
    expect(screen.queryByTestId("brf-heatmap")).toBeNull();
    // 12주 합산은 없다 — 합산 조회는 작은 월 달력의 이 달 농도 하나(한 달 안, 오너 2026-11-05)뿐이다.
    const agg = silentMock.mock.calls.filter((c) => c[0] === "habit_history" && !(c[1] as { habit_id?: string }).habit_id).map((c) => c[1] as { from: string; to: string });
    for (const a of agg) expect(a.from.slice(0, 7) === a.to.slice(0, 7) || a.from.slice(0, 7) < a.to.slice(0, 7)).toBe(true);
    for (const a of agg) expect((Date.parse(a.to) - Date.parse(a.from)) / 86400000).toBeLessThan(31);
  });

  it("오늘 칸 체크 뒤 주간(평생 달성률)을 다시 읽는다", async () => {
    render(<BriefingWindowApp />);
    const weekBefore = weekCalls();
    fireEvent.click(await screen.findByTestId("brf-habit-card-toggle"));
    await waitFor(() => expect(weekCalls()).toBeGreaterThan(weekBefore));
  });
});

describe("BriefingWindowApp — 카드의 습관 추가 폼(이 창 안 모달)", () => {
  const weekCalls = () => silentMock.mock.calls.filter((c) => c[0] === "habit_week").length;
  beforeEach(() => invalidate(""));

  it("\"+\" → 폼 → 저장하면 주간을 바로 다시 읽는다, 폼 안 [ ] 입력은 날짜를 안 넘긴다", async () => {
    render(<BriefingWindowApp />);
    fireEvent.click(await screen.findByTestId("brf-habit-add"));
    const title = await screen.findByTestId("habit-title-input");
    fireEvent.keyDown(title, { key: "]" });
    expect(axisDay()).toBe(today()); // 모달이 열려 있는 동안 [ ] 이동은 비켜 선다
    fireEvent.change(title, { target: { value: "스트레칭" } });
    fireEvent.click(screen.getByTestId("habit-icon-btn"));
    fireEvent.change(screen.getByTestId("habit-icon-input"), { target: { value: "🧘" } });
    const w0 = weekCalls();
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(vi.mocked(call)).toHaveBeenCalledWith("habit_create", expect.objectContaining({ title: "스트레칭" })));
    await waitFor(() => expect(weekCalls()).toBeGreaterThan(w0));
  });
});

describe("BriefingWindowApp — 오른쪽 열 선택 카드(다가오는 일정 · 검토할 수집분)", () => {
  /** 지금 + 1시간에 시작하는 일정 하나 + 새 수집 노트 하나를 내는 mock — 일정은 그 날짜의 달 조회로 온다(dashboard_calendar). */
  const withData = () => {
    const at = new Date(Date.now() + 3_600_000);
    const day = isoLocal(at);
    const hhmm = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
    const base = silentMock.getMockImplementation()!;
    silentMock.mockImplementation((cmd: string, args?: { day?: string; from?: string; to?: string }) => {
      if (cmd === "dashboard_calendar") {
        const [y, m, d] = day.split("-").map(Number);
        return Promise.resolve({
          year: y,
          month: m,
          items: [{ note_id: "n-up", folder_id: "f", title: "곧 있는 회의", kind: "event", span_start: day, span_end: day, year: y, month: m, day: d, end_year: null, end_month: null, end_day: null, start_time: hhmm, end_time: null, is_occurrence: null, remind: false, date_id: "d-up", position: 0, remind_offset_min: null, rrule: null }],
        });
      }
      if (cmd === "briefing_recent_collected") {
        return Promise.resolve({ items: [{ note_id: "n-col", title: "새 수집 글", excerpt: null, source_id: "s1", source_name: "블로그", source_kind: "rss", collected_at: new Date().toISOString(), tags: [] }], new_count: 1 });
      }
      if (cmd === "briefing_recent_notes") {
        return Promise.resolve({ items: [{ note_id: "n-rec", title: "최근 노트", folder_name: null, last_at: new Date().toISOString() }] });
      }
      return base(cmd, args);
    });
  };
  beforeEach(() => invalidate(""));

  it("오늘의 목표 및 습관 → 알림·일정 카드(다가오는 일정, 검토할 수집분) → 최근 작업 노트 순서로 그린다", async () => {
    withData();
    render(<BriefingWindowApp />);
    await screen.findByTestId("brf-agenda");
    await screen.findByTestId("brf-upcoming");
    await screen.findByTestId("brf-collect-review");
    await screen.findByTestId("brf-recent-notes");
    const order = ["brf-habits", "brf-upcoming", "brf-collect-review", "brf-recent-notes"].map((id) => screen.getByTestId(id));
    for (let i = 0; i < order.length - 1; i++) {
      expect(order[i].compareDocumentPosition(order[i + 1]) & Node.DOCUMENT_POSITION_FOLLOWING, `${i}`).toBeTruthy();
    }
    expect(screen.getByTestId("brf-upcoming").textContent).toContain("곧 있는 회의");
    expect(screen.getByTestId("brf-collect-review").textContent).toContain("새 수집 글");
    expect(screen.getByTestId("brf-collect-line")).toBeTruthy(); // 수집 구역의 "새로 수집 N건" 줄 — 바닥 줄은 W11 에서 걷었다(중복)
  });

  it("설정에서 끄면 그 카드만 사라진다", async () => {
    withData();
    useSettingsStore.setState({ briefingHiddenBlocks: ["upcoming"] });
    const { unmount } = render(<BriefingWindowApp />);
    await screen.findByTestId("brf-collect-review");
    expect(screen.queryByTestId("brf-upcoming")).toBeNull();
    unmount();
    useSettingsStore.setState({ briefingHiddenBlocks: ["collect_review"] });
    render(<BriefingWindowApp />);
    await screen.findByTestId("brf-upcoming");
    expect(screen.queryByTestId("brf-collect-review")).toBeNull();
    expect(screen.queryByTestId("brf-collect-line")).toBeNull(); // 바닥 줄은 없다 — 끄면 수집 안내도 없다(W11 N5b)
    useSettingsStore.setState({ briefingHiddenBlocks: [] });
  });

  it("저녁(recap) 모드에서도 다가오는 일정이 나온다", async () => {
    withData();
    window.history.replaceState(null, "", "/?mode=recap");
    render(<BriefingWindowApp />);
    expect(await screen.findByTestId("brf-upcoming")).toBeTruthy();
  });
});

describe("BriefingWindowApp — 쓰기 반영", () => {
  const calCalls = () => silentMock.mock.calls.filter((c) => c[0] === "dashboard_calendar").length;

  it("remote-note-write(출처 무관)가 오면 일정을 다시 읽는다", async () => {
    render(<BriefingWindowApp />);
    await waitFor(() => expect(calCalls()).toBeGreaterThan(0));
    await waitFor(() => expect(handlers["remote-note-write"]).toBeTruthy());
    const before = calCalls();
    handlers["remote-note-write"]({ payload: { note_id: "n1", created: false, origin: "local" } });
    await waitFor(() => expect(calCalls()).toBeGreaterThan(before), { timeout: 1500 });
  });

  it("이 창의 달력 쓰기(bumpNoteQueryVersion)도 같은 길로 다시 읽는다", async () => {
    render(<BriefingWindowApp />);
    await waitFor(() => expect(calCalls()).toBeGreaterThan(0));
    const before = calCalls();
    bumpNoteQueryVersion();
    await waitFor(() => expect(calCalls()).toBeGreaterThan(before), { timeout: 1500 });
  });

  it("remote-note-write 가 오면 최근 작업 노트도 다시 읽는다(캐시 우회)", async () => {
    const rnCalls = () => silentMock.mock.calls.filter((c) => c[0] === "briefing_recent_notes").length;
    render(<BriefingWindowApp />);
    await waitFor(() => expect(rnCalls()).toBeGreaterThan(0));
    await waitFor(() => expect(handlers["remote-note-write"]).toBeTruthy());
    const before = rnCalls();
    handlers["remote-note-write"]({ payload: { note_id: "n1", created: false, origin: "local" } });
    await waitFor(() => expect(rnCalls()).toBeGreaterThan(before), { timeout: 1500 });
  });

  it("AuxWindowChrome에 핀·최소화·최대화 창 컨트롤을 제공하고 닫기는 chrome이 처리하도록 showClose={false}를 넘긴다", () => {
    render(<BriefingWindowApp />);
    expect(screen.getByTitle(t("window.always_on_top"))).toBeTruthy();
    expect(screen.getByTitle(t("window.minimize"))).toBeTruthy();
    expect(screen.getByTitle(t("window.maximize"))).toBeTruthy();
    expect(screen.queryByTitle(t("window.close"))).toBeNull();
  });
});
