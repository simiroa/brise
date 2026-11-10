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
  it("모든 구역이 비어도 카드는 자리를 지키고 지난 알림 없음 한 줄을 보인다(고정 칸, G4)", () => {
    silentMock.mockImplementation(() => Promise.resolve({ items: [] }));
    const { container } = render(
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
      />,
    );
    expect(container.querySelector('[data-testid="brf-agenda"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="brf-overdue-empty"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="brf-overdue"]')).toBeNull();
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
          due_today: true,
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
});
