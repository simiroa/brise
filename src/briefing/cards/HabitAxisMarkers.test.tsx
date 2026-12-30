import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type { HabitWeek } from "../../lib/commands.gen";
import { t } from "../../i18n/t";
import { HabitAxisMarkers, habitAxisMarkers } from "./HabitAxisMarkers";

const TODAY = "2026-10-19";
type Row = HabitWeek["rows"][number];
const row = (id: string, title: string, over: { remind?: string | null; done?: boolean; due?: boolean; icon?: string | null } = {}): Row => ({
  habit: {
    id, workspace_id: "w", title, icon: over.icon ?? null, hue: null, weekday_mask: 127, position: 0, archived_at: null, created_at: "", time_of_day: "any",
    target_per_week: null, target_per_month: null, ends_on: null, remind_at: over.remind === undefined ? "21:30" : over.remind, kind: "habit", count_target: null, count_dir: null, count_unit: null, count_period: null, remind_days_before: null, starts_on: null,
  },
  days: [{ day: TODAY, scheduled: true, done: over.done ?? false, count: over.done ? 1 : 0 }],
  goal_days: [],
  due_today: over.due ?? true, skipped_today: false,
  goal_done: 0,
  streak: 0,
  done_count: 0,
  scheduled_count: 1,
  rate: 0,
  lifetime_done: 0,
  lifetime_due: 0,
  lifetime_rate: null,
});
const weekOf = (...rows: Row[]): HabitWeek => ({ from: TODAY, to: TODAY, today: TODAY, rows, done_count: 0, scheduled_count: rows.length, rate: 0 });

describe("habitAxisMarkers — 어떤 습관이 축에 뜨나", () => {
  it("오늘을 볼 때만, remind_at 이 있는 것만, 시각순", () => {
    const w = weekOf(row("b", "독서", { remind: "21:30" }), row("a", "약", { remind: "08:05" }), row("c", "물", { remind: null }));
    expect(habitAxisMarkers(w, TODAY).map((m) => [m.id, m.min])).toEqual([["a", 8 * 60 + 5], ["b", 21 * 60 + 30]]);
    expect(habitAxisMarkers(w, "2026-10-20")).toEqual([]); // 다른 날은 아무것도
    expect(habitAxisMarkers(null, TODAY)).toEqual([]);
  });

  it("갚아야 하고 안 한 것(owed)과 체크한 것(done)만 — 갚을 필요 없고 안 한 것(목표 채움·쉬는 요일)은 없다", () => {
    const w = weekOf(
      row("owed", "a", { due: true, done: false }),
      row("done", "b", { due: true, done: true }),
      row("extra", "c", { due: false, done: true }), // 덤 체크
      row("met", "d", { due: false, done: false }),
    );
    const m = habitAxisMarkers(w, TODAY);
    expect(m.map((x) => [x.id, x.done])).toEqual([["owed", false], ["done", true], ["extra", true]]);
  });
});

describe("habitAxisMarkers — 횟수형", () => {
  const counting = (id: string, dir: "min" | "max", count: number, done: boolean): Row => {
    const r = row(id, id, { remind: "09:00", done, due: true });
    return { ...r, habit: { ...r.habit, count_target: 3, count_dir: dir, count_unit: "잔" }, days: [{ day: TODAY, scheduled: true, done, count }] };
  };

  it("이상은 못 채운 동안만 뜨고(채우면 사라진다), 이하는 뜨지 않는다", () => {
    const w = weekOf(counting("min-owed", "min", 1, false), counting("min-done", "min", 3, true), counting("max", "max", 0, true));
    expect(habitAxisMarkers(w, TODAY).map((m) => [m.id, m.count])).toEqual([["min-owed", 1]]);
  });

  it("표지를 누르면 횟수를 1 늘린다(달성 여부는 거울 판정)", () => {
    const toggle = vi.fn(() => Promise.resolve());
    const markers = habitAxisMarkers(weekOf(counting("min-owed", "min", 2, false)), TODAY);
    render(<HabitAxisMarkers markers={markers} pxPerMin={1} today={TODAY} toggle={toggle} />);
    fireEvent.click(screen.getByTestId("brf-axis-habit"));
    expect(toggle).toHaveBeenCalledWith("min-owed", TODAY, true, 3);
  });
});

describe("HabitAxisMarkers — 표지", () => {
  it("분 × pxPerMin 자리, 진짜 버튼 + aria, 눌러 오늘 토글(owed→true, done→false)", () => {
    const toggle = vi.fn(() => Promise.resolve());
    const markers = habitAxisMarkers(weekOf(row("a", "약", { remind: "08:00", icon: "💊" }), row("b", "독서", { remind: "21:00", done: true })), TODAY);
    render(<HabitAxisMarkers markers={markers} pxPerMin={2} today={TODAY} toggle={toggle} />);
    const [a, b] = screen.getAllByTestId("brf-axis-habit") as HTMLButtonElement[];
    expect(a.tagName).toBe("BUTTON");
    expect(a.style.top).toBe("960px"); // 480분 × 2
    expect(a.getAttribute("aria-label")).toBe(t("briefing.habit_check_today_aria", { title: "약" }));
    expect(a.getAttribute("aria-pressed")).toBe("false");
    expect(a.textContent).toContain("💊");
    expect(b.getAttribute("aria-pressed")).toBe("true");
    expect(b.className).toContain("is-done");
    fireEvent.click(a);
    expect(toggle).toHaveBeenLastCalledWith("a", TODAY, true);
    fireEvent.click(b);
    expect(toggle).toHaveBeenLastCalledWith("b", TODAY, false);
  });

  it("같은 시각대 마커는 겹치지 않게 아래로 민다, pointerdown 은 축으로 번지지 않는다", () => {
    const markers = habitAxisMarkers(weekOf(row("a", "가", { remind: "09:00" }), row("b", "나", { remind: "09:00" })), TODAY);
    const onDown = vi.fn();
    render(
      <div onPointerDown={onDown}>
        <HabitAxisMarkers markers={markers} pxPerMin={1} today={TODAY} toggle={vi.fn()} />
      </div>,
    );
    const [a, b] = screen.getAllByTestId("brf-axis-habit");
    expect(parseFloat(b.style.top) - parseFloat(a.style.top)).toBeGreaterThanOrEqual(20);
    fireEvent.pointerDown(a);
    expect(onDown).not.toHaveBeenCalled();
  });

  it("칩과 겹치는 시각의 마커만 compact(칩 우선), 빈 시각은 그대로", () => {
    const markers = habitAxisMarkers(weekOf(row("a", "가", { remind: "09:15" }), row("b", "나", { remind: "15:00" })), TODAY);
    render(<HabitAxisMarkers markers={markers} pxPerMin={1} today={TODAY} toggle={vi.fn()} busy={[{ startMin: 540, endMin: 600 }]} />);
    const [a, b] = screen.getAllByTestId("brf-axis-habit");
    expect(a.className).toContain("is-compact");
    expect(b.className).not.toContain("is-compact");
  });
});
