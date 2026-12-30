import { describe, it, expect } from "vitest";
import { t } from "../../i18n/t";
import type { DayEntry } from "../hooks/useBriefingData";
import { upcomingItems, upcomingLabel } from "./UpcomingCard";

const entry = (key: string, start: string | null, over: Partial<DayEntry> = {}): DayEntry => ({
  key,
  title: key,
  start,
  end: null,
  kind: "event",
  noteId: `n-${key}`,
  hue: null,
  ...over,
});
const at = (h: number, m = 0) => new Date(2026, 10, 4, h, m, 0); // 2026-11-04 로컬
const none = new Set<string>();

describe("upcomingItems — 지금부터 설정 범위", () => {
  it("24시간: 오늘 남은 것 + 내일 아침을 이른 순으로, 이미 지난 것·24시간 뒤는 뺀다", () => {
    const today = [entry("past", "09:00"), entry("soon", "14:30"), entry("late", "23:30")];
    const tomorrow = [entry("morning", "09:00"), entry("edge", "15:00"), entry("beyond", "15:01")];
    const out = upcomingItems([today, tomorrow], at(15, 0), none);
    expect(out.map((i) => i.key)).toEqual(["late", "morning", "edge"]);
    expect(out.map((i) => [i.dayOffset, i.time])).toEqual([[0, "23:30"], [1, "09:00"], [1, "15:00"]]);
    expect(out[2].inMin).toBe(1440); // 정확히 24시간 = 포함
  });

  it("종일 일정은 그 날 0시로 든다(오늘 종일 = 맨 앞, 상대 시각 없음) · 여러 날 걸친 일정은 한 번만", () => {
    const span = entry("trip", null);
    const out = upcomingItems([[span, entry("meet", "16:00")], [span]], at(15, 0), none);
    expect(out.map((i) => i.key)).toEqual(["trip", "meet"]);
    expect(out[0].atMs).toBeNull();
  });

  it("3일 범위는 모레 이후도 들고, 최대 8개 · 반복 일정 띠·지난 알림 노트는 뺀다", () => {
    const days = [
      [entry("routine", "16:00", { kind: "routine", noteId: null }), entry("dup", "16:30", { noteId: "dup" })],
      [],
      ["a", "b", "c", "d", "e", "f", "g", "h", "i"].map((k, i) => entry(k, `1${i}:00`)),
      [entry("far", "16:00")], // 3일 + 1시간 뒤 = 범위 밖
    ];
    const out = upcomingItems(days, at(15, 0), new Set(["dup"]), 72);
    expect(out.map((i) => i.key)).toEqual(["a", "b", "c", "d", "e", "f", "g", "h"]);
    expect(upcomingItems(days, at(15, 0), none, 24)).toHaveLength(0 + 1); // 24시간이면 dup 하나뿐(skip 안 함)
  });

  it("글자: 오늘 시각/종일, 내일 '내일 …', 그 뒤는 날짜", () => {
    const base = { key: "k", noteId: null, title: "x", inMin: 0, atMs: null };
    expect(upcomingLabel({ ...base, time: null, dayOffset: 0 }, "2026-11-04", "ko")).toBe(t("briefing.upcoming_all_day"));
    expect(upcomingLabel({ ...base, time: "09:00", dayOffset: 1 }, "2026-11-04", "ko")).toBe(t("briefing.upcoming_tomorrow_at", { time: "09:00" }));
    expect(upcomingLabel({ ...base, time: "09:00", dayOffset: 3 }, "2026-11-04", "ko")).toContain("09:00");
  });
});
