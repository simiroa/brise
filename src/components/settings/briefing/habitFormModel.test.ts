import { describe, expect, it } from "vitest";
import type { Habit } from "../../../lib/commands.gen";
import {
  ALL_DAYS,
  DEFAULT_ICON,
  NEW_FORM,
  addMonthsIso,
  asTimeOfDay,
  buildHabitSaveFields,
  clampN,
  formFromHabit,
  maxN,
  parseDeadline,
  parseStartDay,
  popcount,
  toPayload,
  type FormState,
} from "./habitFormModel";

const baseHabit = (over: Partial<Habit> = {}): Habit => ({
  id: "h1",
  workspace_id: "ws1",
  title: "독서",
  icon: "📚",
  hue: 180,
  weekday_mask: ALL_DAYS,
  time_of_day: "any",
  target_per_week: null,
  target_per_month: null,
  ends_on: null,
  starts_on: null,
  remind_at: null,
  remind_days_before: null,
  kind: "habit",
  count_target: null,
  count_dir: null,
  count_unit: null,
  count_period: null,
  position: 0,
  archived_at: null,
  created_at: "2026-11-01T00:00:00Z",
  ...over,
});

describe("habitFormModel — 순수 판정·검증·페이로드", () => {
  it("maxN·clampN 은 주간/월간 이상 상한(요일 수 · min(31, 요일×4))과 횟수형 99 상한을 지킨다", () => {
    const monWedFri = (1 << 0) | (1 << 2) | (1 << 4);
    expect(popcount(monWedFri)).toBe(3);

    const weekMin: FormState = { ...NEW_FORM, cycle: "week", dir: "min", weekdayMask: monWedFri, n: 5 };
    expect(maxN(weekMin)).toBe(3);
    expect(clampN(weekMin)).toBe(3);

    const monthMinAll: FormState = { ...NEW_FORM, cycle: "month", dir: "min", weekdayMask: ALL_DAYS, n: 50 };
    expect(maxN(monthMinAll)).toBe(28); // 7 * 4 = 28 <= 31
    expect(clampN(monthMinAll)).toBe(28);

    const monthMin3: FormState = { ...NEW_FORM, cycle: "month", dir: "min", weekdayMask: monWedFri, n: 20 };
    expect(maxN(monthMin3)).toBe(12);
    expect(clampN(monthMin3)).toBe(12);

    const dailyCount: FormState = { ...NEW_FORM, cycle: "daily", dir: "min", n: 120, wasCount: true };
    expect(maxN(dailyCount)).toBe(99);
    expect(clampN(dailyCount)).toBe(99);

    const weekMax: FormState = { ...NEW_FORM, cycle: "week", dir: "max", weekdayMask: monWedFri, n: 10 };
    expect(maxN(weekMax)).toBe(99);
    expect(clampN(weekMax)).toBe(10);
  });

  it("toPayload 는 다섯 모양(일반·일간 횟수·주/월 이상·주/월 이하·D-day)을 정확히 변환한다", () => {
    // 1. 일반 일간 요일 반복
    const weekdays = 0b0011111;
    expect(toPayload({ ...NEW_FORM, weekdayMask: weekdays })).toEqual({
      weekday_mask: weekdays,
      target_per_week: undefined,
      target_per_month: undefined,
      count_target: undefined,
      count_dir: undefined,
      count_unit: undefined,
      count_period: undefined,
    });

    // 2. 일간 횟수형 → weekday_mask ALL_DAYS 강제
    expect(toPayload({ ...NEW_FORM, weekdayMask: weekdays, n: 8, unit: " 잔 ", wasCount: true })).toEqual({
      weekday_mask: ALL_DAYS,
      target_per_week: undefined,
      target_per_month: undefined,
      count_target: 8,
      count_dir: "min",
      count_unit: "잔",
      count_period: undefined,
    });

    // 3. 주간 N회 이상
    expect(toPayload({ ...NEW_FORM, cycle: "week", dir: "min", n: 3, weekdayMask: weekdays })).toEqual({
      weekday_mask: weekdays,
      target_per_week: 3,
      target_per_month: undefined,
      count_target: undefined,
      count_dir: undefined,
      count_unit: undefined,
      count_period: undefined,
    });

    // 4. 월간 N회 이하(상한)
    expect(toPayload({ ...NEW_FORM, cycle: "month", dir: "max", n: 4, unit: "회", weekdayMask: weekdays })).toEqual({
      weekday_mask: ALL_DAYS,
      target_per_week: undefined,
      target_per_month: undefined,
      count_target: 4,
      count_dir: "max",
      count_unit: "회",
      count_period: "month",
    });

    // 5. D-day — remindAt 있으면 내림차순 중복 제거, 없으면 undefined
    expect(toPayload({ ...NEW_FORM, kind: "dday", remindAt: "09:00", remindDays: [0, 3, 1, 3] })).toEqual({
      weekday_mask: ALL_DAYS,
      remind_days_before: "3,1,0",
    });
    expect(toPayload({ ...NEW_FORM, kind: "dday", remindAt: "", remindDays: [0, 1] })).toEqual({
      weekday_mask: ALL_DAYS,
      remind_days_before: undefined,
    });
  });

  it("formFromHabit ↔ toPayload 왕복이 기존 습관 속성을 보존한다", () => {
    const h = baseHabit({
      count_target: 1,
      count_dir: "min",
      count_unit: "잔",
      time_of_day: "morning",
    });
    const form = formFromHabit(h);
    expect(form.wasCount).toBe(true);
    expect(toPayload(form)).toMatchObject({
      weekday_mask: ALL_DAYS,
      count_target: 1,
      count_dir: "min",
      count_unit: "잔",
    });
  });

  it("parseDeadline · parseStartDay 는 형식·존재하지 않는 날·과거/유지 규칙을 검증한다", () => {
    expect(parseDeadline("2026-12-25", "2026-12-03", "")).toEqual({ iso: "2026-12-25" });
    expect(parseDeadline("2026.12.5", "2026-12-03", "")).toEqual({ iso: "2026-12-05" });
    expect(parseDeadline("20261231", "2026-12-03", "")).toEqual({ iso: "2026-12-31" });
    expect(parseDeadline("2026-02-30", "2026-12-03", "")).toEqual({ error: "invalid" });
    expect(parseDeadline("not-a-date", "2026-12-03", "")).toEqual({ error: "invalid" });
    // 과거 기한은 거부하되 기존 저장 기한(keep)과 같으면 통과
    expect(parseDeadline("2026-11-01", "2026-12-03", "")).toEqual({ error: "past" });
    expect(parseDeadline("2026-11-01", "2026-12-03", "2026-11-01")).toEqual({ iso: "2026-11-01" });

    // 시작일은 과거도 허용, 존재하지 않는 날만 거부
    expect(parseStartDay("2025-01-05")).toEqual({ iso: "2025-01-05" });
    expect(parseStartDay("2025.1.5")).toEqual({ iso: "2025-01-05" });
    expect(parseStartDay("20250105")).toEqual({ iso: "2025-01-05" });
    expect(parseStartDay("2026-02-29")).toEqual({ error: "invalid" });

    expect(addMonthsIso("2026-01-31", 1)).toBe("2026-02-28");
    expect(asTimeOfDay("evening")).toBe("evening");
    expect(asTimeOfDay("unknown")).toBe("any");
    expect(asTimeOfDay(null)).toBe("any");
  });

  it("buildHabitSaveFields 는 기본 아이콘·kind 전환·페이로드를 일관되게 채운다", () => {
    const ddayInitial = formFromHabit(baseHabit({ kind: "dday", ends_on: "2026-12-20" }));
    const switchedToHabit: FormState = { ...ddayInitial, kind: "check", icon: "" };
    const fields = buildHabitSaveFields(switchedToHabit, ddayInitial, { title: "전환 습관", endsOn: "", startsOn: undefined });
    expect(fields.icon).toBe(DEFAULT_ICON.check);
    expect(fields.kind).toBe("habit");
    expect(fields.ends_on).toBeUndefined();
  });
});
