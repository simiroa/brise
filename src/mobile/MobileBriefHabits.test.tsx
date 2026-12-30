import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MobileBriefHabits } from "./MobileBriefHabits";

const h = vi.hoisted(() => ({ toggle: vi.fn(), week: null as unknown }));
vi.mock("../briefing/hooks/useBriefingData", () => ({
  useHabitWeek: () => ({ status: "ready", week: h.week, reload: vi.fn(), toggle: h.toggle }),
  todayHabitStats: () => ({ done: 1, total: 2 }),
}));

const row = (id: string, done: boolean) => ({
  habit: { id, title: "습관" + id, kind: "habit", hue: 10 },
  days: [{ day: "2026-12-05", scheduled: true, done, count: 0 }],
  due_today: false, goal_done: 0, streak: 0, lifetime_rate: null,
});

describe("MobileBriefHabits", () => {
  it("남은 습관만 그리고, 체크는 toggle 로 보낸다", () => {
    h.week = { today: "2026-12-05", rows: [row("a", false), row("b", true)] };
    render(<MobileBriefHabits today="2026-12-05" weekStart="monday" offline={false} />);
    expect(screen.getByTestId("brief-habit-check-a")).toBeTruthy();
    expect(screen.queryByTestId("brief-habit-check-b")).toBeNull();
    fireEvent.click(screen.getByTestId("brief-habit-check-a"));
    expect(h.toggle).toHaveBeenCalledWith("a", "2026-12-05", true);
  });
  it("남은 게 없거나 오프라인이면 카드를 그리지 않는다", () => {
    h.week = { today: "2026-12-05", rows: [row("b", true)] };
    const { container, rerender } = render(<MobileBriefHabits today="2026-12-05" weekStart="monday" offline={false} />);
    expect(container.firstChild).toBeNull();
    h.week = { today: "2026-12-05", rows: [row("a", false)] };
    rerender(<MobileBriefHabits today="2026-12-05" weekStart="monday" offline />);
    expect(container.firstChild).toBeNull();
  });
});
