import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BrainProposal, BrainSummary } from "../lib/commands.gen";
import type { QueueStatus } from "./syncQueue";

const mocks = vi.hoisted(() => ({
  daySheetOpen: vi.fn(),
  markReviewDone: vi.fn(async () => true),
  resolveMetaOverwrite: vi.fn(),
  resolveTrial: vi.fn(async () => true),
  reloadProposals: vi.fn(),
  dismissOverdue: vi.fn(async () => {}),
  monthCalEnabled: vi.fn(),
  overdueEnabled: vi.fn(),
  scheduleDaysEnabled: vi.fn(),
  proposalsEnabled: vi.fn(),
  now: new Date(2026, 11, 3, 10, 0, 0),
  workspaceId: "ws1",
  proposals: [] as BrainProposal[],
  brainEnabled: true,
  summary: { material: 2, record: 1, topics: 0, links: 1, pending: 0, needs_review: 1, unverified: 0 } as BrainSummary | null,
  byDay: {} as Record<string, Array<{ key: string; title: string; start: string | null; end: string | null; kind: "event" | "routine"; noteId: string | null; hue: number | null }>>,
  scheduleDays: [[], []] as Array<Array<{ key: string; title: string; start: string | null; end: string | null; kind: "event" | "routine"; noteId: string | null; hue: number | null }>>,
  overdueItems: [] as Array<{ note_id: string; title: string; kind: string; fire_at: string | null; related_date_id: string | null }>,
  regionReady: true,
  weatherData: {
    now: { tempC: 14, weatherCode: 0, windMs: 2, precipMm: 0 },
    daily: { time: ["2026-12-03"], tempMaxC: [17], tempMinC: [6], weatherCode: [0] },
    hourly: null,
  } as unknown,
  callSilent: vi.fn(async (cmd: string) => {
    if (cmd === "brain_runs_list") return { runs: [{ id: "run1", started_at: "2026-12-02T23:00:00Z", notes_scanned: 5, applied_count: 3, skipped_count: 1, report: { summary: "정돈 완료" } }] };
    if (cmd === "brain_run_get") return { id: "run1", started_at: "2026-12-02T23:00:00Z", notes_scanned: 5, applied_count: 3, skipped_count: 1, report: { summary: "정돈 완료" } };
    return {};
  }),
}));

vi.mock("../stores/settings", () => {
  const state = {
    uiLang: "ko",
    get activeWorkspaceId() {
      return mocks.workspaceId;
    },
    weekStart: "sunday",
    holidayRegion: "KR",
  };
  const fn = (sel: (s: typeof state) => unknown) => sel(state);
  fn.getState = () => state;
  return { useSettingsStore: fn };
});

vi.mock("../briefing/hooks/useBriefingData", async (orig) => ({
  ...(await orig<typeof import("../briefing/hooks/useBriefingData")>()),
  useNow: () => mocks.now,
  useHabitWeek: () => ({ status: "ready", week: null, reload: vi.fn(), toggle: vi.fn() }), // 오늘 습관 카드 — 이 시험의 일이 아님
  useBriefingWeather: () => ({ status: "ready", data: mocks.weatherData, reload: vi.fn() }),
  useScheduleDays: (_start: string, _n: number, enabled = true) => {
    mocks.scheduleDaysEnabled(enabled);
    return { status: "ready", days: enabled ? mocks.scheduleDays : [], reload: vi.fn() };
  },
  useBrainProposals: (enabled = true) => {
    mocks.proposalsEnabled(enabled);
    return {
      status: "ready",
      data: enabled ? { enabled: mocks.brainEnabled, items: mocks.proposals } : null,
      reload: mocks.reloadProposals,
    };
  },
  resolveBriefingLocation: () => ({ lat: 37.5, lng: 127.0 }),
}));

vi.mock("../briefing/hooks/useMonthCalendar", () => ({
  useMonthCalendar: (_days: string[], enabled = true) => {
    mocks.monthCalEnabled(enabled);
    return { status: "ready", byDay: enabled ? mocks.byDay : {}, holidays: {}, reload: vi.fn() };
  },
}));

vi.mock("../briefing/hooks/useOverdue", () => ({
  useOverdue: (enabled = true) => {
    mocks.overdueEnabled(enabled);
    return { status: "ready", items: enabled ? mocks.overdueItems : [], reload: vi.fn(), dismiss: mocks.dismissOverdue };
  },
}));

vi.mock("../briefing/hooks/useRegionReady", () => ({
  useRegionReady: () => mocks.regionReady,
}));

vi.mock("../components/home/usePlaceName", () => ({
  usePlaceName: () => "서울 마포구",
}));

vi.mock("../lib/calendarDay", async (orig) => ({
  ...(await orig<typeof import("../lib/calendarDay")>()),
  useHolidayMap: () => new Map([["2026-12-25", "성탄절"]]),
}));

vi.mock("../lib/useBrainSummary", () => ({
  useBrainSummary: () => mocks.summary,
}));

vi.mock("../lib/brainProposalActions", () => ({
  markReviewDone: mocks.markReviewDone,
  resolveMetaOverwrite: mocks.resolveMetaOverwrite,
  resolveTrial: mocks.resolveTrial,
}));

vi.mock("../lib/invoke", () => ({
  callSilent: mocks.callSilent,
  call: vi.fn(),
  emitNotice: vi.fn(),
}));

vi.mock("./lazyTabSheets", () => ({
  MobileDaySheet: ({ day, autoDraft, onClose }: { day: string; autoDraft?: boolean; onClose: () => void }) => {
    mocks.daySheetOpen(day, autoDraft);
    return (
      <div data-testid="mock-day-sheet">
        <span>{day}</span>
        <span>{autoDraft ? "draft" : "view"}</span>
        <button type="button" onClick={onClose}>close</button>
      </div>
    );
  },
}));

import { MobileBriefTab } from "./MobileBriefTab";

const ST = (over: Partial<QueueStatus> = {}): QueueStatus => ({
  pending: 0,
  stuck: 0,
  hasConn: true,
  reachable: true,
  running: false,
  lastOkAt: Date.now(),
  lastTryAt: 0,
  lastError: null,
  ...over,
});

beforeEach(() => {
  sessionStorage.clear();
  mocks.daySheetOpen.mockClear();
  mocks.markReviewDone.mockClear();
  mocks.resolveMetaOverwrite.mockReset();
  mocks.reloadProposals.mockClear();
  mocks.callSilent.mockClear();
  mocks.monthCalEnabled.mockClear();
  mocks.overdueEnabled.mockClear();
  mocks.scheduleDaysEnabled.mockClear();
  mocks.proposalsEnabled.mockClear();
  mocks.now = new Date(2026, 11, 3, 10, 0, 0);
  mocks.workspaceId = "ws1";
  mocks.regionReady = true;
  mocks.brainEnabled = true;
  mocks.byDay = {
    "2026-12-03": [{ key: "e:1", title: "오늘 회의", start: "14:00", end: "15:00", kind: "event", noteId: "n1", hue: null }],
    "2026-12-04": [{ key: "e:2", title: "내일 미팅", start: "11:00", end: "12:00", kind: "event", noteId: "n2", hue: null }],
  };
  mocks.scheduleDays = [
    mocks.byDay["2026-12-03"],
    mocks.byDay["2026-12-04"],
  ];
  mocks.overdueItems = [];
  mocks.proposals = [
    { kind: "review", id: "r1", title: "분류 확인할 노트", note_id: "n10", keep_id: null, keep_title: null, drop_id: null, drop_title: null, folder_id: null, reason: null, line: null, key: null },
    { kind: "merge", id: "m1", title: "", note_id: null, keep_id: "n20", keep_title: "주제 A", drop_id: "n21", drop_title: "주제 A2", folder_id: null, reason: null, line: null, key: null },
  ];
});

describe("MobileBriefTab", () => {
  it("부분 처리 뒤 남은 지역만 다시 보내고 마지막 확인은 별도로 처리한다", async () => {
    mocks.proposals[0].meta_overwrite = [
      { suggestion_id: "date", field: "date", current: "2025", proposed: "2026" },
      { suggestion_id: "region", field: "region", current: "서울", proposed: "부산" },
    ];
    mocks.resolveMetaOverwrite
      .mockResolvedValueOnce({ completed: ["date"], failed: ["region"], unattempted: [], reviewDone: false })
      .mockResolvedValueOnce({ completed: ["region"], failed: [], unattempted: [], reviewDone: false });
    render(<MobileBriefTab status={ST()} onOpenNote={vi.fn()} />);
    fireEvent.click(screen.getByTestId("brief-seg-review"));
    fireEvent.click(screen.getByTestId("brief-deck-opt-accept"));
    await waitFor(() => expect(mocks.reloadProposals).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId("brief-deck-opt-accept"));
    await waitFor(() => expect(mocks.resolveMetaOverwrite).toHaveBeenLastCalledWith("n10", ["region"], "accepted"));
    fireEvent.click(await screen.findByTestId("brief-deck-opt-done"));
    expect(mocks.markReviewDone).toHaveBeenCalledWith("n10");
    expect(mocks.resolveMetaOverwrite).toHaveBeenCalledTimes(2);
  });

  it("날씨·달력·고른 날 일정·다가오는 일정(고른 날 중복 제외)을 표시하고 하루 시트를 연다", async () => {
    const onOpenNote = vi.fn();
    render(<MobileBriefTab status={ST()} onOpenNote={onOpenNote} />);

    expect(screen.getByTestId("brief-weather").textContent).toContain("14°");
    expect(screen.getByTestId("brief-weather").textContent).toContain("서울 마포구");

    // 오늘 일정은 달력 아래 목록에 보이고, 다가오는 일정 카드엔 내일 일정만(오늘 중복 제외)
    expect(screen.getByTestId("brief-day-list").textContent).toContain("오늘 회의");
    expect(screen.getByTestId("brief-agenda-card").textContent).toContain("내일 미팅");
    expect(screen.getByTestId("brief-agenda-card").textContent).not.toContain("오늘 회의");

    // 일정 탭 → 노트 열기
    fireEvent.click(screen.getByText("오늘 회의"));
    expect(onOpenNote).toHaveBeenCalledWith("n1");

    // 날짜 선택 → 12월 4일
    fireEvent.click(screen.getByTestId("brief-cal-day-2026-12-04"));
    expect(screen.getByTestId("brief-day-list").textContent).toContain("내일 미팅");

    // [＋] → 하루 시트가 autoDraft=true 로 열린다
    fireEvent.click(screen.getByTestId("brief-add-event"));
    await waitFor(() => expect(screen.getByTestId("mock-day-sheet")).toBeTruthy());
    expect(mocks.daySheetOpen).toHaveBeenCalledWith("2026-12-04", true);
  });

  it("검토 칸: 확인 처리 · 나중에 보류 · 보류한 항목 다시 꺼내 검토 · PC 전용 안내", async () => {
    const onOpenNote = vi.fn();
    render(<MobileBriefTab status={ST()} onOpenNote={onOpenNote} />);

    fireEvent.click(screen.getByTestId("brief-seg-review"));
    expect(screen.getByTestId("brief-deck-card").textContent).toContain("분류 확인할 노트");

    // 첫 카드를 보류("나중에") → 두 번째 카드(merge, PC 전용)가 올라온다
    fireEvent.click(screen.getByTestId("brief-deck-later"));
    expect(screen.getByTestId("brief-deck-card").textContent).toContain("주제 A ← 주제 A2");
    expect(screen.getByTestId("brief-deck-pc-only")).toBeTruthy();

    // 두 번째 카드도 보류 → 빈 상태 + [보류한 항목 다시 보기] 버튼 노출
    fireEvent.click(screen.getByTestId("brief-deck-later"));
    expect(screen.getByTestId("brief-review-empty")).toBeTruthy();
    fireEvent.click(screen.getByTestId("brief-revisit-postponed"));

    // 검토 목록 시트의 보류 탭에서 첫 카드를 누르면 덱 맨 앞으로 복귀
    fireEvent.click(screen.getByTestId("brief-list-item-r1"));
    expect(screen.getByTestId("brief-deck-card").textContent).toContain("분류 확인할 노트");

    // 확인 처리 → markReviewDone 호출
    fireEvent.click(screen.getByTestId("brief-deck-opt-done"));
    await waitFor(() => expect(mocks.markReviewDone).toHaveBeenCalledWith("n10"));
  });

  it("정돈 보고 타일을 누르면 brain_runs_list/brain_run_get 보고 시트가 열린다", async () => {
    render(<MobileBriefTab status={ST()} onOpenNote={vi.fn()} />);
    fireEvent.click(screen.getByTestId("brief-seg-review"));
    fireEvent.click(screen.getByTestId("brief-tile-report"));
    await waitFor(() => expect(screen.getByTestId("mobile-brain-report").textContent).toContain("정돈 완료"));
    expect(mocks.callSilent).toHaveBeenCalledWith("brain_runs_list", { workspace_id: "ws1", limit: 10 });
  });

  it("오프라인이면 일정 카드와 검토 칸에 거짓 빈 상태 대신 offline_brief_hint 를 보여 주고 원격 조회를 막는다", () => {
    mocks.byDay = {};
    mocks.proposals = [];
    mocks.brainEnabled = false;
    render(<MobileBriefTab status={ST({ reachable: false })} onOpenNote={vi.fn()} />);

    // 일정 칸: 거짓 "이날 일정이 없어요" 없이 오프라인 안내 표시
    expect(screen.getByTestId("brief-offline")).toBeTruthy();
    expect(screen.queryByTestId("brief-day-empty")).toBeNull();
    expect(mocks.monthCalEnabled).toHaveBeenLastCalledWith(false);
    expect(mocks.overdueEnabled).toHaveBeenLastCalledWith(false);
    expect(mocks.scheduleDaysEnabled).toHaveBeenLastCalledWith(false);
    expect(mocks.proposalsEnabled).toHaveBeenLastCalledWith(false);

    // 검토 칸: 거짓 "세컨드 브레인 꺼짐/비어 있음" 없이 오프라인 안내 표시
    fireEvent.click(screen.getByTestId("brief-seg-review"));
    expect(screen.getByTestId("brief-review-offline")).toBeTruthy();
    expect(screen.queryByTestId("brief-review-off")).toBeNull();
    expect(screen.queryByTestId("brief-review-empty")).toBeNull();
  });

  it("검토 덱 '나중에' 보류 상태는 [일정|검토] 전환과 언마운트 뒤에도 노트북(workspace)별로 유지된다", () => {
    const { unmount } = render(<MobileBriefTab status={ST()} onOpenNote={vi.fn()} />);

    fireEvent.click(screen.getByTestId("brief-seg-review"));
    expect(screen.getByTestId("brief-deck-card").textContent).toContain("분류 확인할 노트");

    // 첫 카드 보류 → 두 번째 카드가 올라옴
    fireEvent.click(screen.getByTestId("brief-deck-later"));
    expect(screen.getByTestId("brief-deck-card").textContent).toContain("주제 A ← 주제 A2");

    // [일정] → [검토] 왕복 뒤에도 보류 유지
    fireEvent.click(screen.getByTestId("brief-seg-plan"));
    fireEvent.click(screen.getByTestId("brief-seg-review"));
    expect(screen.getByTestId("brief-deck-card").textContent).toContain("주제 A ← 주제 A2");

    // 탭 전환(언마운트) 후 재마운트해도 ws1 보류 유지
    unmount();
    const view2 = render(<MobileBriefTab status={ST()} onOpenNote={vi.fn()} />);
    fireEvent.click(screen.getByTestId("brief-seg-review"));
    expect(screen.getByTestId("brief-deck-card").textContent).toContain("주제 A ← 주제 A2");

    // 다른 노트북(ws2)으로 바뀌면 독립된 보류 상태
    mocks.workspaceId = "ws2";
    view2.rerender(<MobileBriefTab status={ST()} onOpenNote={vi.fn()} />);
    expect(screen.getByTestId("brief-deck-card").textContent).toContain("분류 확인할 노트");
  });

  it("자정이 지나 오늘 날짜가 바뀌면 이전 오늘을 보던 달력이 새 오늘을 따라가고, 다른 날 선택은 유지한다", () => {
    mocks.now = new Date(2026, 11, 3, 23, 59, 0);
    const { rerender } = render(<MobileBriefTab status={ST()} onOpenNote={vi.fn()} />);
    expect(screen.getByTestId("brief-cal-day-2026-12-03").getAttribute("aria-pressed")).toBe("true");

    // 자정 경과: 12월 3일 → 12월 4일 → 이전 오늘을 보고 있었으므로 따라감
    mocks.now = new Date(2026, 11, 4, 0, 1, 0);
    rerender(<MobileBriefTab status={ST()} onOpenNote={vi.fn()} />);
    expect(screen.getByTestId("brief-cal-day-2026-12-04").getAttribute("aria-pressed")).toBe("true");

    // 사용자가 12월 10일을 직접 선택 → 다음 자정이 지나도 12월 10일 유지
    fireEvent.click(screen.getByTestId("brief-cal-day-2026-12-10"));
    expect(screen.getByTestId("brief-cal-day-2026-12-10").getAttribute("aria-pressed")).toBe("true");
    mocks.now = new Date(2026, 11, 5, 0, 1, 0);
    rerender(<MobileBriefTab status={ST()} onOpenNote={vi.fn()} />);
    expect(screen.getByTestId("brief-cal-day-2026-12-10").getAttribute("aria-pressed")).toBe("true");
  });
});
