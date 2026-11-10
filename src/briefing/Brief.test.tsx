import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";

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

const mockListenDataReplaced = vi.fn(() => () => {});
vi.mock("../lib/remoteNoteWrite", () => ({
  listenDataReplaced: () => mockListenDataReplaced(),
}));

const mockRequestOpenNoteInMain = vi.fn((_id?: string) => Promise.resolve());
vi.mock("../lib/openNoteInMain", () => ({
  requestOpenNoteInMain: (id: string) => mockRequestOpenNoteInMain(id),
}));

// 축 스텁
vi.mock("../components/home/calendar/DayAxis", () => ({
  TimeAxis: (p: { day: string | null }) => <div data-testid="axis-stub" data-day={p.day ?? ""} />,
}));

import { useSettingsStore } from "../stores/settings";
import { Brief } from "./Brief";
import { TAB_STAMP_DWELL_MS } from "./hooks/useBriefingData";
import { isoLocal } from "../lib/dateUtils";

const today = () => isoLocal(new Date());

const habitWeek = (day: string) => ({
  from: day,
  to: day,
  today: day,
  rows: [],
  done_count: 0,
  scheduled_count: 0,
  rate: 0,
});

beforeEach(() => {
  mockListenDataReplaced.mockClear();
  mockRequestOpenNoteInMain.mockClear();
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
        return Promise.resolve({
          items: [{ note_id: "c-note-1", title: "수집 노트 1", origin_source_id: "s1", collected_at: new Date().toISOString() }],
          new_count: 1,
        });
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
    weekStart: "monday",
    briefingShowUpcoming: false,
    briefingShowCollectReview: true,
  });
});

describe("Brief — 호스트 주입점 분기 (W1 단계 1)", () => {
  it("window 호스트는 listenDataReplaced 를 등록한다", () => {
    render(<Brief host="window" />);
    expect(mockListenDataReplaced).toHaveBeenCalledTimes(1);
  });

  it("tab 호스트는 listenDataReplaced 를 등록하지 않는다(App.tsx 중복 방지)", () => {
    render(<Brief host="tab" />);
    expect(mockListenDataReplaced).not.toHaveBeenCalled();
  });

  it("mobile 호스트는 listenDataReplaced 를 등록하지 않는다", () => {
    render(<Brief host="mobile" />);
    expect(mockListenDataReplaced).not.toHaveBeenCalled();
  });

  it("isActiveKeyGate 가 false 일 때 [ / ] 키다운이 무시된다", () => {
    render(<Brief host="tab" isActiveKeyGate={false} />);
    const stub = screen.getByTestId("axis-stub");
    expect(stub.dataset.day).toBe(today());
    fireEvent.keyDown(window, { key: "]" });
    expect(stub.dataset.day).toBe(today());
  });

  it("isActiveKeyGate 가 true(기본값)일 때 [ / ] 키다운으로 하루 이동한다", () => {
    render(<Brief host="window" />);
    const stub = screen.getByTestId("axis-stub");
    expect(stub.dataset.day).toBe(today());
    fireEvent.keyDown(window, { key: "]" });
    expect(stub.dataset.day).not.toBe(today());
  });

  it("수집 바닥 줄 클릭 시 onOpenNote 가 제공되면 그것을 호출한다", async () => {
    const onOpen = vi.fn();
    render(<Brief host="tab" onOpenNote={onOpen} />);
    const btn = await screen.findByTestId("brf-collect-line");
    fireEvent.click(btn);
    expect(onOpen).toHaveBeenCalledWith("c-note-1");
    expect(mockRequestOpenNoteInMain).not.toHaveBeenCalled();
  });

  it("onOpenNote 가 없으면 window 호스트는 requestOpenNoteInMain 을 호출한다", async () => {
    render(<Brief host="window" />);
    const btn = await screen.findByTestId("brf-collect-line");
    fireEvent.click(btn);
    await waitFor(() => expect(mockRequestOpenNoteInMain).toHaveBeenCalledWith("c-note-1"));
  });

  it("mobile 호스트에서 onStampLastSeen 콜백이 호출된다(세션 도장 시점을 호스트가 정한다)", async () => {
    const onStamp = vi.fn();
    render(<Brief host="mobile" onStampLastSeen={onStamp} />);
    await screen.findByTestId("brf-collect-line");
    await waitFor(() => expect(onStamp).toHaveBeenCalled());
  });
});

describe("Brief — 제안 덱 · 레일 배치 (W5)", () => {
  const withProposals = (p: unknown) => {
    const base = silentMock.getMockImplementation()!;
    silentMock.mockImplementation((cmd: string, args?: unknown) => (cmd === "brain_proposals" ? Promise.resolve(p) : base(cmd, args)));
  };

  it("세컨드 브레인이 켜져 있고 처리할 제안이 있으면 오른쪽 레일에 변경 검토 덱이 뜬다 — 알림·일정 다음, 최근 노트 앞", async () => {
    withProposals({
      enabled: true,
      items: [{ kind: "review", id: "n1", title: "확인할 노트", note_id: "n1", keep_id: null, keep_title: null, drop_id: null, drop_title: null, folder_id: null, reason: null, line: null, key: null }],
    });
    render(<Brief host="tab" />);
    const deck = await screen.findByTestId("brf-deck");
    const recent = screen.getByTestId("brf-recent-notes");
    expect(deck.closest(".brf-rail")).not.toBeNull();
    expect(recent.closest(".brf-rail")).toBe(deck.closest(".brf-rail"));
    expect(deck.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("brf-habits").closest(".brf-left")).not.toBeNull(); // 목표·습관은 왼쪽
    expect(deck.textContent).toContain("확인할 노트");
  });

  it("세컨드 브레인이 꺼져 있으면(enabled:false) 덱이 없다", async () => {
    withProposals({ enabled: false, items: [] });
    render(<Brief host="tab" />);
    await screen.findByTestId("brf-recent-notes");
    expect(screen.queryByTestId("brf-deck")).toBeNull();
  });

  it("덱의 제목을 누르면 Brief 의 노트 열기 통로(onOpenNote)로 연다", async () => {
    withProposals({
      enabled: true,
      items: [{ kind: "review", id: "n1", title: "확인할 노트", note_id: "n1", keep_id: null, keep_title: null, drop_id: null, drop_title: null, folder_id: null, reason: null, line: null, key: null }],
    });
    const onOpen = vi.fn();
    render(<Brief host="tab" onOpenNote={onOpen} />);
    fireEvent.click(await screen.findByTestId("brf-deck-open"));
    expect(onOpen).toHaveBeenCalledWith("n1");
    expect(mockRequestOpenNoteInMain).not.toHaveBeenCalled();
  });
});

describe("Brief — 대시보드 탭 호스트 (W2)", () => {
  describe("도장은 체류 뒤에만 (W12 리뷰 10)", () => {
    afterEach(() => vi.useRealTimers());

    it("tab 호스트는 마운트·로드 직후에는 briefing_last_seen 을 찍지 않고, 보이는 채 10초 머문 뒤 한 번 찍는다", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const setLastSeen = vi.fn().mockResolvedValue(undefined);
      useSettingsStore.setState({ briefingLastSeen: "", setBriefingLastSeen: setLastSeen });
      render(<Brief host="tab" />);
      await screen.findByTestId("brf-collect-line");
      expect(setLastSeen).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(TAB_STAMP_DWELL_MS - 500); });
      expect(setLastSeen).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(setLastSeen).toHaveBeenCalledTimes(1);
    });

    it("스치기만 하면(숨김·언마운트) 찍지 않는다 — 새 수집 표시가 남는다", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const setLastSeen = vi.fn().mockResolvedValue(undefined);
      useSettingsStore.setState({ briefingLastSeen: "", setBriefingLastSeen: setLastSeen });
      const { rerender, unmount } = render(<Brief host="tab" />);
      await screen.findByTestId("brf-collect-line");
      rerender(<Brief host="tab" active={false} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(TAB_STAMP_DWELL_MS * 3); });
      expect(setLastSeen).not.toHaveBeenCalled();
      unmount();
      await act(async () => { await vi.advanceTimersByTimeAsync(TAB_STAMP_DWELL_MS * 3); });
      expect(setLastSeen).not.toHaveBeenCalled();
    });

    it("같은 부팅에 아침 자동 표시(독립 창)가 먼저 도장을 찍어도 탭의 새 수집은 0건이 되지 않는다", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const setLastSeen = vi.fn(async (iso: string) => { useSettingsStore.setState({ briefingLastSeen: iso }); });
      useSettingsStore.setState({ briefingLastSeen: "2026-01-01T00:00:00.000Z", setBriefingLastSeen: setLastSeen });
      const tab = render(<Brief host="tab" />);
      await screen.findByTestId("brf-collect-line"); // 탭이 옛 도장 기준으로 먼저 고정됐다
      const win = render(<Brief host="window" />); // 아침 자동 표시 — 독립 창은 첫 성공 뒤 바로 찍는다
      await waitFor(() => expect(setLastSeen).toHaveBeenCalledTimes(1));
      win.unmount();
      expect(tab.getByTestId("brf-collect-line").textContent).toContain("1"); // 탭은 여전히 새 수집 1건
      await act(async () => { await vi.advanceTimersByTimeAsync(TAB_STAMP_DWELL_MS + 500); });
      expect(tab.getByTestId("brf-collect-line").textContent).toContain("1");
    });
  });

  it("어느 호스트도 content-canvas(ㄱ자 프레임)를 두르지 않는다 — 창 바탕 위에 카드만 뜬다(W3)", () => {
    const { container, unmount } = render(<Brief host="tab" />);
    expect(container.querySelector(".content-canvas")).toBeNull();
    expect(container.querySelector(".brf-canvas")).not.toBeNull();
    unmount();
    const w = render(<Brief host="window" />);
    expect(w.container.querySelector(".content-canvas")).toBeNull();
    expect(w.container.querySelector(".brf-canvas")).not.toBeNull();
  });

  it("카드(최근 노트)도 주입된 onOpenNote 로 연다 — emit(requestOpenNoteInMain) 우회가 없다", async () => {
    const base = silentMock.getMockImplementation()!;
    silentMock.mockImplementation((cmd: string, args?: unknown) =>
      cmd === "briefing_recent_notes"
        ? Promise.resolve({
            items: [{ note_id: "r-note-1", title: "최근 노트", folder_name: null, last_at: new Date().toISOString(), kind: "edit" }],
          })
        : base(cmd, args),
    );
    const onOpen = vi.fn();
    render(<Brief host="tab" onOpenNote={onOpen} />);
    const row = await screen.findByTestId("brf-recent-note-row");
    fireEvent.click(row.querySelector("button")!);
    expect(onOpen).toHaveBeenCalledWith("r-note-1");
    expect(mockRequestOpenNoteInMain).not.toHaveBeenCalled();
  });

  it("onOpenNote 주입이 없으면(컨텍스트 기본값) 카드는 본 창으로 요청한다 — window 호스트의 기존 동작", async () => {
    const base = silentMock.getMockImplementation()!;
    silentMock.mockImplementation((cmd: string, args?: unknown) =>
      cmd === "briefing_recent_notes"
        ? Promise.resolve({
            items: [{ note_id: "r-note-2", title: "최근 노트", folder_name: null, last_at: new Date().toISOString(), kind: "edit" }],
          })
        : base(cmd, args),
    );
    render(<Brief host="window" />);
    const row = await screen.findByTestId("brf-recent-note-row");
    fireEvent.click(row.querySelector("button")!);
    await waitFor(() => expect(mockRequestOpenNoteInMain).toHaveBeenCalledWith("r-note-2"));
  });
});

describe("Brief — 폰(mobile) 호스트는 보기·습관 체크만 (W8, D22)", () => {
  const withHabit = () => {
    const base = silentMock.getMockImplementation()!;
    silentMock.mockImplementation((cmd: string, args?: { day?: string }) =>
      cmd === "habit_week"
        ? Promise.resolve({
            ...habitWeek(args?.day ?? today()),
            rows: [{ habit: { id: "h1", title: "물 마시기", kind: "habit", icon: null, hue: null, weekday_mask: 127, time_of_day: "any", target_per_week: null, target_per_month: null, remind_at: null, ends_on: null, starts_on: null, count_target: null, count_dir: null, archived: false, position: 0, workspace_id: "w1" }, days: [], done_count: 0, scheduled_count: 1, streak: 0 }],
          })
        : base(cmd, args),
    );
  };

  it("시간축·날짜 이동이 없다 — 시간 블록을 만들거나 옮길 길이 없다", async () => {
    withHabit();
    render(<Brief host="mobile" isActiveKeyGate={false} />);
    await screen.findByTestId("brf-habits");
    expect(screen.queryByTestId("brf-today")).toBeNull();
    expect(screen.queryByTestId("axis-stub")).toBeNull();
    expect(screen.queryByTestId("brf-add")).toBeNull();
  });

  it("습관은 보이고 추가 버튼·설정 톱니는 없다", async () => {
    withHabit();
    render(<Brief host="mobile" isActiveKeyGate={false} />);
    await screen.findByTestId("brf-habits");
    expect(screen.queryByTestId("brf-habit-add")).toBeNull();
    expect(screen.queryByTestId("brf-gear-habits_list")).toBeNull();
  });

  it("tab 호스트는 그대로다 — 축·추가 버튼이 있다", async () => {
    withHabit();
    render(<Brief host="tab" />);
    expect(await screen.findByTestId("brf-habit-add")).toBeTruthy();
    expect(screen.getByTestId("axis-stub")).toBeTruthy();
  });

  it("노트 열기는 주입된 onOpenNote(라우팅)로 간다", async () => {
    const base = silentMock.getMockImplementation()!;
    silentMock.mockImplementation((cmd: string, args?: unknown) =>
      cmd === "briefing_recent_notes"
        ? Promise.resolve({ items: [{ note_id: "m-note", title: "폰에서", folder_name: null, last_at: new Date().toISOString(), kind: "edit" }] })
        : base(cmd, args),
    );
    const onOpenNote = vi.fn();
    render(<Brief host="mobile" isActiveKeyGate={false} onOpenNote={onOpenNote} />);
    const row = await screen.findByTestId("brf-recent-note-row");
    fireEvent.click(row.querySelector("button")!);
    await waitFor(() => expect(onOpenNote).toHaveBeenCalledWith("m-note"));
    expect(mockRequestOpenNoteInMain).not.toHaveBeenCalled();
  });
});

describe("Brief — 숨은 브리프 동결 (W11 N1)", () => {
  const calls = (cmd: string) => silentMock.mock.calls.filter((c) => c[0] === cmd).length;

  it("active=false 면 조회하지 않고, 보이게 되면 한 번 읽는다", async () => {
    const { rerender } = render(<Brief host="tab" active={false} />);
    await new Promise((r) => setTimeout(r, 150));
    expect(calls("habit_week")).toBe(0);
    expect(calls("briefing_recent_notes")).toBe(0);
    expect(calls("brain_proposals")).toBe(0);
    rerender(<Brief host="tab" active />);
    await waitFor(() => expect(calls("habit_week")).toBe(1));
    expect(calls("briefing_recent_notes")).toBe(1);
  });

  it("숨은 동안 창 포커스가 와도 다시 읽지 않는다", async () => {
    const { rerender } = render(<Brief host="tab" active />);
    await waitFor(() => expect(calls("habit_week")).toBeGreaterThan(0));
    rerender(<Brief host="tab" active={false} />);
    const before = calls("habit_week");
    fireEvent.focus(window);
    await new Promise((r) => setTimeout(r, 150));
    expect(calls("habit_week")).toBe(before);
  });
});

describe("Brief — 폰 호스트: 습관 행 제스처 없음 (W11)", () => {
  it("readOnly 에서는 습관 행이 길게 누르기·키보드 편집 표적(role=group, tabindex)이 아니다", async () => {
    const base = silentMock.getMockImplementation()!;
    const d = today();
    const habit = { id: "h1", workspace_id: "w1", title: "물 마시기", icon: null, hue: 120, weekday_mask: 127, position: 0, archived_at: null, created_at: "2026-01-01T00:00:00Z", time_of_day: "any", target_per_week: null, target_per_month: null, ends_on: null, remind_at: null, kind: "check", count_target: null, count_dir: null, count_unit: null, count_period: null, remind_days_before: null, starts_on: null };
    const row = { habit, days: [{ day: d, scheduled: true, done: false, count: 0 }], done_count: 0, scheduled_count: 1, rate: 0, streak: 0, lifetime_done: 0, lifetime_due: 1, lifetime_rate: 0, goal_done: 0, due_today: true, goal_days: [] };
    silentMock.mockImplementation((cmd: string, args?: unknown) => (cmd === "habit_week" ? Promise.resolve({ from: d, to: d, today: d, rows: [row], done_count: 0, scheduled_count: 1, rate: 0 }) : base(cmd, args)));
    render(<Brief host="mobile" isActiveKeyGate={false} />);
    const card = (await screen.findAllByTestId("brf-habit-card"))[0];
    expect(card.getAttribute("role")).toBeNull();
    expect(card.getAttribute("tabindex")).toBeNull();
    expect(card.querySelector(".brf-habit-expand")?.getAttribute("title") ?? "").toBe("");
  });
});

describe("Brief — 바깥에서 온 날짜 신호 (W12 D1)", () => {
  const stubDay = () => screen.getByTestId("axis-stub").dataset.day;
  it("마운트 때 이미 있는 신호는 첫 날로 쓰고 소비를 알린다(HomeTab 이 브리프를 막 마운트하는 경우)", async () => {
    const consumed = vi.fn();
    render(<Brief host="tab" pickRequest={{ day: "2031-03-04", seq: 1 }} onPickConsumed={consumed} />);
    expect(stubDay()).toBe("2031-03-04");
    await waitFor(() => expect(consumed).toHaveBeenCalledTimes(1));
  });

  it("떠 있는 브리프는 새 신호(seq)를 받아 그 날로 간다 — 같은 날 연속 요청도 다시 받는다", async () => {
    const consumed = vi.fn();
    const { rerender } = render(<Brief host="tab" pickRequest={null} onPickConsumed={consumed} />);
    expect(stubDay()).toBe(today());
    rerender(<Brief host="tab" pickRequest={{ day: "2031-03-04", seq: 1 }} onPickConsumed={consumed} />);
    await waitFor(() => expect(stubDay()).toBe("2031-03-04"));
    fireEvent.keyDown(window, { key: "]" });
    expect(stubDay()).toBe("2031-03-05");
    rerender(<Brief host="tab" pickRequest={{ day: "2031-03-04", seq: 2 }} onPickConsumed={consumed} />);
    await waitFor(() => expect(stubDay()).toBe("2031-03-04"));
    expect(consumed).toHaveBeenCalledTimes(2);
  });

  it("숨은 동안(호스트가 신호를 안 넘김) 받지 않다가 보이게 되면 받는다", async () => {
    const consumed = vi.fn();
    const sig = { day: "2031-03-04", seq: 1 };
    const { rerender } = render(<Brief host="tab" active={false} pickRequest={null} onPickConsumed={consumed} />);
    expect(consumed).not.toHaveBeenCalled();
    rerender(<Brief host="tab" active pickRequest={sig} onPickConsumed={consumed} />);
    await waitFor(() => expect(stubDay()).toBe("2031-03-04"));
    expect(consumed).toHaveBeenCalledTimes(1);
  });
});

