import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const silentMock = vi.fn();
vi.mock("../../lib/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/invoke")>()),
  call: vi.fn(() => Promise.resolve({})),
  callSilent: (...a: unknown[]) => silentMock(...a),
}));

import { useSettingsStore } from "../../stores/settings";
import type { DueReminder, HabitWeek } from "../../lib/commands.gen";
import type { RecentCollect } from "../hooks/useBriefingData";
import { AgendaCard } from "./AgendaCard";
import { isoLocal } from "../../lib/dateUtils";

const today = isoLocal(new Date());

const mockOverdue = (items: DueReminder[] = []): {
  status: "ready";
  items: DueReminder[];
  reload: () => void;
  dismiss: (r: DueReminder) => Promise<void>;
} => ({
  status: "ready",
  items,
  reload: vi.fn(),
  dismiss: vi.fn(() => Promise.resolve()),
});

const mockCollect = (data: RecentCollect | null = null): {
  status: "ready";
  data: RecentCollect | null;
} => ({
  status: "ready",
  data,
});

beforeEach(() => {
  silentMock.mockReset();
  silentMock.mockImplementation((cmd: string) => {
    if (cmd === "dashboard_calendar") {
      return Promise.resolve({ year: 2026, month: 11, items: [] });
    }
    if (cmd === "timeline_routine_list") {
      return Promise.resolve({ routines: [] });
    }
    return Promise.resolve({});
  });
  useSettingsStore.setState({
    activeWorkspaceId: "w1",
    uiLang: "ko",
  });
});

describe("AgendaCard — 알림·일정 한 카드 (D12, D20)", () => {
  it("모든 구역이 비어도 카드는 자리를 지키고 단일 빈 문구(확인할 것이 없어요)만 보인다(QA2 F3)", () => {
    silentMock.mockImplementation(() => Promise.resolve({ items: [] }));
    const { container } = render(
      <AgendaCard
        todayIso={today}
        mode="morning"
        week={null}
        toggleHabit={vi.fn()}
        overdue={mockOverdue([])}
        collect={mockCollect(null)}
        showUpcoming
        showCollectReview
        notices={{ notices: [], act: vi.fn(), dismiss: vi.fn(), snooze: vi.fn() }}
        onOpenNote={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-testid="brf-agenda"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="brf-agenda-empty"]')?.textContent).toBe("확인할 것이 없어요");
    for (const id of ["brf-notices-empty", "brf-overdue-empty", "brf-upcoming-empty", "brf-collect-review-empty"]) {
      expect(container.querySelector(`[data-testid="${id}"]`)).toBeNull();
    }
    expect(container.querySelector('[data-testid="brf-overdue"]')).toBeNull();
  });

  it("한 구역만 내용이 있으면 다른 구역의 빈 문구와 전체 빈 문구 모두 숨긴다(QA2 F3)", () => {
    silentMock.mockImplementation(() => Promise.resolve({ items: [] }));
    const overdue = mockOverdue([
      { note_id: "n1", title: "하나", fire_at: `${today}T09:00:00Z`, kind: "overdue", related_date_id: "d1" },
    ]);
    const { container } = render(
      <AgendaCard
        todayIso={today}
        mode="morning"
        week={null}
        toggleHabit={vi.fn()}
        overdue={overdue}
        collect={mockCollect({ newCount: 0, items: [], hasSources: true, allHidden: false })}
        showUpcoming
        showCollectReview
        notices={{ notices: [], act: vi.fn(), dismiss: vi.fn(), snooze: vi.fn() }}
        onOpenNote={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-testid="brf-overdue"]')).not.toBeNull();
    for (const id of ["brf-agenda-empty", "brf-notices-empty", "brf-overdue-empty", "brf-upcoming-empty", "brf-collect-review-empty"]) {
      expect(container.querySelector(`[data-testid="${id}"]`)).toBeNull();
    }
  });

  it("앱 알림은 벨과 같은 행으로 맨 위에 — 행동·닫기는 주입된 feed 로, 머리 배지 = 일정 알림 + 앱 알림 (2026-11-26 통합)", () => {
    silentMock.mockImplementation(() => Promise.resolve({ items: [] }));
    const act = vi.fn();
    const dismiss = vi.fn();
    const { container, getByTestId } = render(
      <AgendaCard
        todayIso={today}
        mode="morning"
        week={null}
        toggleHabit={vi.fn()}
        overdue={mockOverdue([])}
        collect={mockCollect(null)}
        showUpcoming={false}
        showCollectReview={false}
        onOpenNote={vi.fn()}
        notices={{ notices: [{ key: "b", kind: "backup", title: "백업 권장", text: "본문", actionLabel: "지금 백업", hasAction: true }], act, dismiss, snooze: vi.fn() }}
      />,
    );
    expect(container.querySelector('[data-testid="brf-notices"] .reminder-notice-title')?.textContent).toBe("백업 권장");
    expect(getByTestId("brf-agenda-count").textContent).toBe("1");
    // 접힌 줄 — 눌러야 설명과 행동이 나온다(QA2 F1).
    expect(container.querySelector('[data-testid="home-notice-action-b"]')).toBeNull();
    fireEvent.click(container.querySelector('[data-notice-toggle="b"]')!);
    fireEvent.click(getByTestId("home-notice-action-b"));
    fireEvent.click(getByTestId("home-notice-dismiss-b"));
    expect(act).toHaveBeenCalledWith("b");
    expect(dismiss).toHaveBeenCalledWith("b");
  });

  it("지난 알림이 있으면 overdue 구역이 나타나고 dismiss 및 onOpenNote 가 동작한다", async () => {
    const overdue = mockOverdue([
      {
        note_id: "n-od-1",
        title: "밀린 작업",
        fire_at: `${today}T09:00:00Z`,
        kind: "overdue",
        related_date_id: "d1",
      },
    ]);
    const onOpen = vi.fn();
    render(
      <AgendaCard
        todayIso={today}
        mode="morning"
        week={null}
        toggleHabit={vi.fn()}
        overdue={overdue}
        collect={mockCollect(null)}
        showUpcoming={false}
        showCollectReview={false}
        onOpenNote={onOpen}
      />,
    );

    const section = await screen.findByTestId("brf-overdue");
    expect(section).toBeTruthy();
    expect(screen.getByText("밀린 작업")).toBeTruthy();

    // 노트 열기 (onOpenNote prop 호출 확인 — requestOpenNoteInMain 직접 import 금지)
    fireEvent.click(screen.getByText("밀린 작업"));
    expect(onOpen).toHaveBeenCalledWith("n-od-1");

    // dismiss
    fireEvent.click(screen.getByTestId("brf-overdue-dismiss"));
    expect(overdue.dismiss).toHaveBeenCalledWith(overdue.items[0]);
  });

  it("다가오는 일정이 있으면 upcoming 구역이 나타나고 onOpenNote 가 연결된다", async () => {
    const at = new Date(Date.now() + 3_600_000);
    const day = isoLocal(at);
    const [y, m, d] = day.split("-").map(Number);
    const hhmm = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
    silentMock.mockImplementation((cmd: string) => {
      if (cmd === "dashboard_calendar") {
        return Promise.resolve({
          year: y,
          month: m,
          items: [
            {
              note_id: "n-up-1",
              folder_id: "f",
              title: "다가오는 미팅",
              kind: "event",
              span_start: day,
              span_end: day,
              year: y,
              month: m,
              day: d,
              end_year: null,
              end_month: null,
              end_day: null,
              start_time: hhmm,
              end_time: null,
              is_occurrence: null,
              remind: false,
              date_id: "d-up",
              position: 0,
              remind_offset_min: null,
              rrule: null,
            },
          ],
        });
      }
      if (cmd === "timeline_routine_list") {
        return Promise.resolve({ routines: [] });
      }
      return Promise.resolve({});
    });

    const onOpen = vi.fn();
    render(
      <AgendaCard
        todayIso={today}
        mode="morning"
        week={null}
        toggleHabit={vi.fn()}
        overdue={mockOverdue([])}
        collect={mockCollect(null)}
        showUpcoming={true}
        showCollectReview={false}
        onOpenNote={onOpen}
      />,
    );

    const section = await screen.findByTestId("brf-upcoming");
    expect(section).toBeTruthy();
    expect(screen.getByText("다가오는 미팅")).toBeTruthy();

    fireEvent.click(screen.getByText("다가오는 미팅"));
    expect(onOpen).toHaveBeenCalledWith("n-up-1");
  });

  it("수집 검토 구역은 새로 수집 N건 줄과 최근 3건 행을 그리고 onOpenNote 를 호출한다", async () => {
    const collectData: RecentCollect = {
      newCount: 4,
      items: [
        { note_id: "c1", title: "수집 노트 1", excerpt: null, source_id: "s1", source_name: "웹", source_kind: "rss", collected_at: new Date().toISOString(), tags: [] },
        { note_id: "c2", title: "수집 노트 2", excerpt: null, source_id: "s1", source_name: "RSS", source_kind: "rss", collected_at: new Date().toISOString(), tags: [] },
        { note_id: "c3", title: "수집 노트 3", excerpt: null, source_id: "s1", source_name: null, source_kind: "rss", collected_at: new Date().toISOString(), tags: [] },
        { note_id: "c4", title: "수집 노트 4", excerpt: null, source_id: "s1", source_name: null, source_kind: "rss", collected_at: new Date().toISOString(), tags: [] },
      ],
      hasSources: true,
      allHidden: false,
    };

    const onOpen = vi.fn();
    render(
      <AgendaCard
        todayIso={today}
        mode="morning"
        week={null}
        toggleHabit={vi.fn()}
        overdue={mockOverdue([])}
        collect={mockCollect(collectData)}
        showUpcoming={false}
        showCollectReview={true}
        onOpenNote={onOpen}
      />,
    );

    const section = await screen.findByTestId("brf-collect-review");
    expect(section).toBeTruthy();
    // 3건만 표시 (c4는 안 보임)
    const rows = screen.getAllByTestId("brf-collect-review-row");
    expect(rows).toHaveLength(3);

    // 상단 리드 버튼 클릭
    fireEvent.click(screen.getByText("새로 수집 4건 →"));
    expect(onOpen).toHaveBeenCalledWith("c1");
  });

  it("저녁(recap) 모드에서는 오늘 정리 구역이 추가된다", async () => {
    const week: HabitWeek = {
      from: today,
      to: today,
      today,
      rows: [
        {
          habit: { id: "h1", workspace_id: "w1", title: "저녁 스트레칭", weekday_mask: 127 } as never,
          days: [{ day: today, scheduled: true, done: false, count: 0 }],
          streak: 1,
          done_count: 0,
          scheduled_count: 1,
          rate: 0,
          lifetime_done: 0,
          lifetime_due: 0,
          lifetime_rate: null,
          goal_done: 0,
          due_today: true, skipped_today: false,
          goal_days: [],
        },
      ],
      done_count: 0,
      scheduled_count: 1,
      rate: 0,
    };

    render(
      <AgendaCard
        todayIso={today}
        mode="recap"
        week={week}
        toggleHabit={vi.fn()}
        overdue={mockOverdue([])}
        collect={mockCollect(null)}
        showUpcoming={false}
        showCollectReview={false}
        onOpenNote={vi.fn()}
      />,
    );

    const recap = await screen.findByTestId("brf-recap");
    expect(recap).toBeTruthy();
    expect(screen.getByText("저녁 스트레칭")).toBeTruthy();
  });

  it("5개 구역이 모두 있으면 확인할 것 → 오늘 정리 → 지난 알림 → 다가오는 일정 → 새로 모은 글 순서로 선다(QA2 F3)", async () => {
    const at = new Date(Date.now() + 3_600_000);
    const day = isoLocal(at);
    const [y, m, d] = day.split("-").map(Number);
    const hhmm = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
    silentMock.mockImplementation((cmd: string) => {
      if (cmd === "dashboard_calendar") {
        return Promise.resolve({
          year: y,
          month: m,
          items: [
            {
              note_id: "n-up-1", folder_id: "f", title: "일정", kind: "event", span_start: day, span_end: day,
              year: y, month: m, day: d, end_year: null, end_month: null, end_day: null, start_time: hhmm,
              end_time: null, is_occurrence: null, remind: false, date_id: "d-up", position: 0, remind_offset_min: null, rrule: null,
            },
          ],
        });
      }
      if (cmd === "timeline_routine_list") return Promise.resolve({ routines: [] });
      return Promise.resolve({});
    });
    const week: HabitWeek = {
      from: today, to: today, today,
      rows: [
        {
          habit: { id: "h1", workspace_id: "w1", title: "스트레칭", weekday_mask: 127 } as never,
          days: [{ day: today, scheduled: true, done: false, count: 0 }],
          streak: 1, done_count: 0, scheduled_count: 1, rate: 0, lifetime_done: 0, lifetime_due: 0,
          lifetime_rate: null, goal_done: 0, due_today: true, skipped_today: false, goal_days: [],
        },
      ],
      done_count: 0, scheduled_count: 1, rate: 0,
    };
    const collectData: RecentCollect = {
      newCount: 1,
      items: [{ note_id: "c1", title: "수집", excerpt: null, source_id: "s1", source_name: "웹", source_kind: "rss", collected_at: new Date().toISOString(), tags: [] }],
      hasSources: true,
      allHidden: false,
    };
    const { container } = render(
      <AgendaCard
        todayIso={today}
        mode="recap"
        week={week}
        toggleHabit={vi.fn()}
        overdue={mockOverdue([{ note_id: "o1", title: "지난 알림", fire_at: `${today}T09:00:00Z`, kind: "overdue", related_date_id: "d1" }])}
        collect={mockCollect(collectData)}
        showUpcoming
        showCollectReview
        notices={{ notices: [{ key: "n1", kind: "backup", title: "백업", text: "설명", hasAction: false }], act: vi.fn(), dismiss: vi.fn(), snooze: vi.fn() }}
        onOpenNote={vi.fn()}
      />,
    );
    await screen.findByTestId("brf-upcoming");
    const ids = [...container.querySelectorAll(".brf-agenda-section")].map((el) => el.getAttribute("data-testid"));
    expect(ids).toEqual(["brf-notices", "brf-recap", "brf-overdue", "brf-upcoming", "brf-collect-review"]);
  });
});

describe("AgendaCard — 오류는 빈 상태가 아니라 다시 시도(AUDIT-11-27 C6)", () => {
  it("지난 알림·다가오는 일정·수집 검토가 실패하면 각 구역에 다시 시도", async () => {
    silentMock.mockImplementation(() => Promise.reject(new Error("down")));
    const overdue = { ...mockOverdue([]), status: "error" as const };
    const collect = { status: "error" as const, data: null, reload: vi.fn() };
    const { queryByTestId } = render(
      <AgendaCard todayIso={today} mode="morning" week={null} toggleHabit={vi.fn()} overdue={overdue} collect={collect} showUpcoming showCollectReview
        onOpenNote={vi.fn()} />,
    );
    expect(queryByTestId("brf-agenda-empty")).toBeNull();
    const retry = async (testid: string) => fireEvent.click((await screen.findByTestId(testid)).querySelector("button")!);
    await retry("brf-overdue-error");
    await retry("brf-collect-review-error");
    await retry("brf-upcoming");
    expect(overdue.reload).toHaveBeenCalled();
    expect(collect.reload).toHaveBeenCalled();
  });
});
