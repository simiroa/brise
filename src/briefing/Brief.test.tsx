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
    briefingHiddenBlocks: ["upcoming"],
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

});

describe("Brief — 변경 검토 줄 · 레일 배치 (W5 → QA2 F2)", () => {
  const withProposals = (p: unknown) => {
    const base = silentMock.getMockImplementation()!;
    silentMock.mockImplementation((cmd: string, args?: unknown) => (cmd === "brain_proposals" ? Promise.resolve(p) : base(cmd, args)));
  };

  it("세컨드 브레인이 켜져 있고 처리할 제안이 있으면 알림·일정 카드 안의 한 줄로 뜬다 — 따로 덱 카드는 없다", async () => {
    withProposals({
      enabled: true,
      items: [{ kind: "review", id: "n1", title: "확인할 노트", note_id: "n1", keep_id: null, keep_title: null, drop_id: null, drop_title: null, folder_id: null, reason: null, line: null, key: null }],
    });
    render(<Brief host="tab" />);
    const row = await screen.findByTestId("home-review-review:n1");
    const agenda = screen.getByTestId("brf-agenda");
    expect(agenda.contains(row)).toBe(true);
    expect(screen.queryByTestId("brf-deck")).toBeNull();
    const recent = screen.getByTestId("brf-recent-notes");
    expect(agenda.closest(".brf-rail")).not.toBeNull();
    expect(recent.closest(".brf-rail")).toBe(agenda.closest(".brf-rail"));
    expect(agenda.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("brf-habits").closest(".brf-left")).not.toBeNull(); // 목표·습관은 왼쪽
    expect(row.textContent).toContain("확인할 노트");
    // 머리 숫자에도 센다(벨 배지와 같은 기준).
    expect(screen.getByTestId("brf-agenda-count").textContent).toBe("1");
  });

  it("세컨드 브레인이 꺼져 있거나 블록 표에서 숨기면 덱이 없고 오른쪽 레일 다른 카드가 그대로 올라온다", async () => {
    withProposals({ enabled: false, items: [] });
    const { unmount } = render(<Brief host="tab" />);
    const recent = await screen.findByTestId("brf-recent-notes");
    expect(recent.closest(".brf-rail")).not.toBeNull();
    await waitFor(() => expect(silentMock).toHaveBeenCalledWith("brain_proposals", expect.anything()));
    expect(screen.queryByTestId("brf-deck")).toBeNull();
    expect(document.querySelector('[data-testid^="home-review-"]')).toBeNull();
    unmount();
    useSettingsStore.setState({ briefingHiddenBlocks: ["proposals"] } as never);
    withProposals({
      enabled: true,
      items: [{ kind: "review", id: "n1", title: "확인할 노트", note_id: "n1", keep_id: null, keep_title: null, drop_id: null, drop_title: null, folder_id: null, reason: null, line: null, key: null }],
    });
    render(<Brief host="tab" />);
    await screen.findByTestId("brf-recent-notes");
    expect(screen.queryByTestId("brf-deck")).toBeNull();
    expect(document.querySelector('[data-testid^="home-review-"]')).toBeNull(); // 이 줄만 빠진다
    useSettingsStore.setState({ briefingHiddenBlocks: [] } as never);
  });

  it("시간축·습관을 모두 숨기면 왼쪽 열이 빠지고 레일이 넓어진다(Q3)", async () => {
    useSettingsStore.setState({ briefingHiddenBlocks: ["axis", "habits"] } as never);
    render(<Brief host="tab" />);
    await screen.findByTestId("brf-recent-notes");
    expect(screen.getByTestId("briefing-root").getAttribute("data-noleft")).toBe("1");
    expect(document.querySelector(".brf-cols")).toBeNull();
    useSettingsStore.setState({ briefingHiddenBlocks: [] } as never);
  });

  it("검토 줄의 \"이 노트 열기\" 는 Brief 의 노트 열기 통로(onOpenNote)로 연다", async () => {
    withProposals({
      enabled: true,
      items: [{ kind: "review", id: "n1", title: "확인할 노트", note_id: "n1", keep_id: null, keep_title: null, drop_id: null, drop_title: null, folder_id: null, reason: null, line: null, key: null }],
    });
    const onOpen = vi.fn();
    render(<Brief host="tab" onOpenNote={onOpen} />);
    fireEvent.click((await screen.findByTestId("home-review-review:n1")).querySelector("[data-notice-toggle]")!);
    fireEvent.click(await screen.findByTestId("home-review-open-review:n1"));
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

describe("Brief — 탭 호스트의 축·습관·노트 열기", () => {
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

  it("축·습관 추가 버튼이 있다", async () => {
    withHabit();
    render(<Brief host="tab" />);
    expect(await screen.findByTestId("brf-habit-add")).toBeTruthy();
    expect(screen.getByTestId("axis-stub")).toBeTruthy();
  });

  it("최근 노트 열기는 주입된 onOpenNote 로 간다", async () => {
    const base = silentMock.getMockImplementation()!;
    silentMock.mockImplementation((cmd: string, args?: unknown) =>
      cmd === "briefing_recent_notes"
        ? Promise.resolve({ items: [{ note_id: "m-note", title: "최근 것", folder_name: null, last_at: new Date().toISOString(), kind: "edit" }] })
        : base(cmd, args),
    );
    const onOpenNote = vi.fn();
    render(<Brief host="tab" isActiveKeyGate={false} onOpenNote={onOpenNote} />);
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

