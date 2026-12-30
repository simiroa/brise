import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Habit } from "../lib/commands.gen";

/**
 * PC(`HabitForm`)와 모바일(`MobileHabitSheet`)이 같은 입력에 대해 동일한 `habit_create`/`habit_update` 페이로드를 만드는지 못박는 동치 테스트(W9 2단계).
 * 유일한 의도적 차이인 모바일 `habit_create` 의 `workspace_id` 를 제외하고 모든 필드가 완벽히 일치해야 한다.
 */
const mocks = vi.hoisted(() => ({
  call: vi.fn(async (_cmd: string, _args?: unknown) => ({})),
  callSilent: vi.fn(async () => ({})),
}));

vi.mock("../stores/settings", () => {
  const state = {
    uiLang: "ko",
    activeWorkspaceId: "ws1",
    weekStart: "sunday" as const,
    systemNotif: true,
    briefingHabitRemind: true,
  };
  const fn = (sel: (s: typeof state) => unknown) => sel(state);
  fn.getState = () => state;
  return { useSettingsStore: fn };
});

vi.mock("../lib/invoke", async (orig) => ({
  ...(await orig<typeof import("../lib/invoke")>()),
  call: mocks.call,
  callSilent: mocks.callSilent,
  emitNotice: vi.fn(),
}));

vi.mock("../lib/dateUtils", async (orig) => ({
  ...(await orig<typeof import("../lib/dateUtils")>()),
  todayIso: () => "2026-12-03",
}));

vi.mock("../briefing/hooks/useBriefingData", async (orig) => ({
  ...(await orig<typeof import("../briefing/hooks/useBriefingData")>()),
  notifyHabitsChanged: vi.fn(),
  useHabitRange: () => ({ status: "ready", history: null, reload: vi.fn(), patchDay: vi.fn() }),
  useHabitPeriods: () => ({ periods: [], streak: 0, reload: vi.fn() }),
}));

vi.mock("../components/settings/briefing/HabitHistoryCalendar", () => ({
  HabitHistoryCalendar: () => null,
}));

vi.mock("../components/settings/briefing/HabitStatsLine", () => ({
  HabitStatsLine: () => null,
}));

import { HabitForm } from "../components/settings/briefing/HabitForm";
import { MobileHabitSheet } from "./MobileHabitSheet";

const makeHabit = (over: Partial<Habit> = {}): Habit => ({
  id: "h-existing",
  workspace_id: "ws1",
  title: "물 마시기",
  icon: "💧",
  hue: 210,
  weekday_mask: 0b1111111,
  time_of_day: "morning",
  target_per_week: null,
  target_per_month: null,
  ends_on: "2026-12-31",
  starts_on: "2026-12-01",
  remind_at: "08:30",
  remind_days_before: null,
  kind: "habit",
  count_target: 8,
  count_dir: "min",
  count_unit: "잔",
  count_period: null,
  position: 0,
  archived_at: null,
  created_at: "2026-12-01T00:00:00Z",
  ...over,
});

beforeEach(() => {
  mocks.call.mockReset();
  mocks.call.mockResolvedValue({});
  mocks.callSilent.mockReset();
  mocks.callSilent.mockResolvedValue({});
});

describe("PC HabitForm ↔ 모바일 MobileHabitSheet 저장 페이로드 동치", () => {
  it("새 일반 습관 생성(habit_create): 제목·시간대 입력 시 PC 와 모바일이 workspace_id 외 동일한 페이로드를 보낸다", async () => {
    const pc = render(<HabitForm habit={null} onClose={vi.fn()} onSaved={async () => {}} />);
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "명상 10분" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    const [pcCmd, pcArgs] = mocks.call.mock.calls[0] as [string, Record<string, unknown>];
    pc.unmount();

    mocks.call.mockClear();

    const mob = render(<MobileHabitSheet habit={null} today="2026-12-03" onClose={vi.fn()} />);
    fireEvent.change(screen.getByTestId("mobile-habit-title"), { target: { value: "명상 10분" } });
    fireEvent.click(screen.getByTestId("mobile-habit-save"));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    const [mobCmd, mobArgs] = mocks.call.mock.calls[0] as [string, Record<string, unknown>];
    mob.unmount();

    expect(mobCmd).toBe(pcCmd);
    expect(mobArgs.workspace_id).toBe("ws1");
    const { workspace_id: _ws, ...mobWithoutWs } = mobArgs;
    expect(mobWithoutWs).toEqual(pcArgs);
  });

  it("기존 횟수형 습관 수정(habit_update): 동일한 기존 습관을 그대로 저장하면 PC 와 모바일이 완전히 같은 페이로드를 보낸다", async () => {
    const habit = makeHabit();

    const pc = render(<HabitForm habit={habit} onClose={vi.fn()} onSaved={async () => {}} />);
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    const [pcCmd, pcArgs] = mocks.call.mock.calls[0] as [string, Record<string, unknown>];
    pc.unmount();

    mocks.call.mockClear();

    const mob = render(<MobileHabitSheet habit={habit} today="2026-12-03" onClose={vi.fn()} />);
    fireEvent.click(screen.getByTestId("mobile-habit-save"));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    const [mobCmd, mobArgs] = mocks.call.mock.calls[0] as [string, Record<string, unknown>];
    mob.unmount();

    expect(mobCmd).toBe("habit_update");
    expect(pcCmd).toBe("habit_update");
    expect(mobArgs).toEqual(pcArgs);
  });

  it("D-day 목표 수정(habit_update): 목표일·시작일·알림일 설정이 PC 와 모바일에서 같은 페이로드를 만든다", async () => {
    const ddayHabit = makeHabit({
      id: "h-dday",
      title: "시험",
      icon: "🎯",
      kind: "dday",
      count_target: null,
      count_dir: null,
      count_unit: null,
      ends_on: "2026-12-25",
      starts_on: "2026-12-01",
      remind_at: "09:00",
      remind_days_before: "2,1,0",
    });

    const pc = render(<HabitForm habit={ddayHabit} onClose={vi.fn()} onSaved={async () => {}} />);
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    const [pcCmd, pcArgs] = mocks.call.mock.calls[0] as [string, Record<string, unknown>];
    pc.unmount();

    mocks.call.mockClear();

    const mob = render(<MobileHabitSheet habit={ddayHabit} today="2026-12-03" onClose={vi.fn()} />);
    fireEvent.click(screen.getByTestId("mobile-habit-save"));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
    const [mobCmd, mobArgs] = mocks.call.mock.calls[0] as [string, Record<string, unknown>];
    mob.unmount();

    expect(mobCmd).toBe(pcCmd);
    expect(mobArgs).toEqual(pcArgs);
  });

  it("주간 N회 이상 · 월간 N회 이하 상한 습관 수정도 PC 와 모바일이 동일한 페이로드를 만든다", async () => {
    const cases: Habit[] = [
      makeHabit({
        id: "h-week",
        title: "러닝",
        count_target: null,
        count_dir: null,
        count_unit: null,
        target_per_week: 3,
        weekday_mask: 0b0011111,
        ends_on: null,
        starts_on: null,
        remind_at: null,
      }),
      makeHabit({
        id: "h-month-max",
        title: "야식 줄이기",
        count_target: 4,
        count_dir: "max",
        count_unit: "회",
        count_period: "month",
        ends_on: null,
        starts_on: null,
        remind_at: null,
      }),
    ];

    for (const h of cases) {
      mocks.call.mockClear();
      const pc = render(<HabitForm habit={h} onClose={vi.fn()} onSaved={async () => {}} />);
      fireEvent.click(screen.getByTestId("habit-form-save-btn"));
      await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
      const [, pcArgs] = mocks.call.mock.calls[0] as [string, Record<string, unknown>];
      pc.unmount();

      mocks.call.mockClear();
      const mob = render(<MobileHabitSheet habit={h} today="2026-12-03" onClose={vi.fn()} />);
      fireEvent.click(screen.getByTestId("mobile-habit-save"));
      await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1));
      const [, mobArgs] = mocks.call.mock.calls[0] as [string, Record<string, unknown>];
      mob.unmount();

      expect(mobArgs).toEqual(pcArgs);
    }
  });
});
