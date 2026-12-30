import { describe, it, expect } from "vitest";
import { rate30, statsParts } from "./HabitStatsLine";
import type { Habit, HabitHistory, HabitWeekRow } from "../../../lib/commands.gen";

const day = (d: string, scheduled: number, done: number) => ({ day: d, scheduled, done, count: done });
const hist = (days: ReturnType<typeof day>[]) => ({ from: days[0].day, to: days[days.length - 1].day, days, periods: [], streak: 0 }) as HabitHistory;
const habit = (over: Partial<Habit> = {}) => ({ id: "h", target_per_week: null, target_per_month: null, count_period: null, ...over }) as Habit;
const row = (streak: number, lifetime_rate: number | null) => ({ streak, lifetime_rate }) as HabitWeekRow;

describe("HabitStatsLine (B2)", () => {
  it("30-day rate counts scheduled days and leaves out an unchecked today", () => {
    const h = hist([day("2026-12-01", 1, 1), day("2026-12-02", 0, 0), day("2026-12-03", 1, 0), day("2026-12-04", 1, 0)]);
    expect(rate30(h, "2026-12-04")).toBe(0.5); // 12-01 함 · 12-02 쉬는 날 · 12-03 놓침 · 오늘(12-04) 아직 = 분모 밖
    expect(rate30(hist([day("2026-12-04", 1, 0)]), "2026-12-04")).toBeNull();
    expect(rate30(null, "2026-12-04")).toBeNull();
  });

  it("parts: streak · 30 days · lifetime; period goals show weeks and skip the 30-day rate", () => {
    expect(statsParts(habit(), row(5, 0.8), 0.9)).toHaveLength(3);
    const weekly = statsParts(habit({ target_per_week: 3 }), row(2, 0.5), 0.4);
    expect(weekly).toHaveLength(2);
    expect(weekly.join(" ")).not.toContain("40%");
    expect(statsParts(habit(), row(0, null), null)).toEqual([]);
  });
});
