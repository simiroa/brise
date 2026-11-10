import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";

const scheduleMock = vi.fn();
vi.mock("../hooks/useBriefingData", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../hooks/useBriefingData")>()),
  useDaySchedule: (day: string) => scheduleMock(day),
}));
vi.mock("../../lib/openNoteInMain", () => ({ requestOpenNoteInMain: vi.fn(() => Promise.resolve()) }));

import type { DueReminder } from "../../lib/commands.gen";
import { requestOpenNoteInMain } from "../../lib/openNoteInMain";
import { useSettingsStore } from "../../stores/settings";
import { t } from "../../i18n/t";
import { resetNowStores } from "../hooks/useNow";
import type { DayEntry } from "../hooks/useBriefingData";
import { UpcomingCard, upcomingItems } from "./UpcomingCard";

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

describe("upcomingItems — 지금부터 24시간", () => {
  it("오늘 남은 것 + 내일 아침(자정을 넘어서)을 이른 순으로, 이미 지난 것·24시간 뒤는 뺀다", () => {
    const today = [entry("past", "09:00"), entry("soon", "14:30"), entry("late", "23:30")];
    const tomorrow = [entry("morning", "09:00"), entry("edge", "15:00"), entry("beyond", "15:01")];
    const out = upcomingItems(today, tomorrow, at(15, 0), none);
    expect(out.map((i) => i.key)).toEqual(["late", "morning", "edge"]); // 14:30 은 이미 지났다
    expect(out.map((i) => [i.tomorrow, i.time])).toEqual([[false, "23:30"], [true, "09:00"], [true, "15:00"]]);
    expect(out[0].inMin).toBe(8 * 60 + 30);
    expect(out[2].inMin).toBe(1440); // 정확히 24시간 = 포함
  });

  it("반복 일정 띠·시각 없는 종일 일정·지난 알림 카드가 보여 주는 노트는 뺀다, 최대 5개", () => {
    const today = [
      entry("routine", "16:00", { kind: "routine", noteId: null }),
      entry("allday", null),
      entry("overdue-note", "16:30", { noteId: "dup" }),
      ...["a", "b", "c", "d", "e", "f"].map((k, i) => entry(k, `1${7 + i}:00`)),
    ];
    const out = upcomingItems(today, [], at(15, 0), new Set(["dup"]));
    expect(out.map((i) => i.key)).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("UpcomingCard", () => {
  const ready = (entries: DayEntry[]) => ({ status: "ready", entries, reload: vi.fn() });
  const card = (overdue: DueReminder[] = []) => render(<UpcomingCard todayIso="2026-11-04" overdue={overdue} />);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(at(15, 0));
    resetNowStores();
    useSettingsStore.setState({ uiLang: "en" } as never);
    scheduleMock.mockReset();
    vi.mocked(requestOpenNoteInMain).mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    resetNowStores();
  });

  it("행: 시각(내일이면 \"내일 09:00\" 꼴) · 제목 · 상대 시각, 누르면 본 창에서 노트를 연다", () => {
    scheduleMock.mockImplementation((day: string) => (day === "2026-11-04" ? ready([entry("회의", "17:00")]) : ready([entry("조깅", "09:00")])));
    card();
    const rows = screen.getAllByTestId("brf-upcoming-row");
    expect(rows).toHaveLength(2);
    expect(screen.getAllByTestId("brf-upcoming-time").map((x) => x.textContent)).toEqual(["17:00", t("briefing.upcoming_tomorrow_at", { time: "09:00" })]);
    expect(rows[0].textContent).toContain("회의");
    expect(screen.getAllByTestId("brf-upcoming-rel")[0].textContent).toBe("in 2 hours");
    fireEvent.click(rows[0].querySelector("button")!);
    expect(requestOpenNoteInMain).toHaveBeenCalledWith("n-회의");
  });

  it("상대 시각은 분 단위로 다시 그려진다", () => {
    scheduleMock.mockImplementation((day: string) => (day === "2026-11-04" ? ready([entry("회의", "17:00")]) : ready([])));
    card();
    expect(screen.getByTestId("brf-upcoming-rel").textContent).toBe("in 2 hours");
    vi.setSystemTime(at(16, 30));
    act(() => void vi.advanceTimersByTime(61_000));
    expect(screen.getByTestId("brf-upcoming-rel").textContent).toMatch(/30 minutes|31 minutes|in 29 minutes/);
  });

  it("같은 노트가 지난 알림에 있으면 반복하지 않는다", () => {
    scheduleMock.mockImplementation((day: string) => (day === "2026-11-04" ? ready([entry("회의", "17:00"), entry("저녁", "19:00")]) : ready([])));
    card([{ note_id: "n-회의", related_date_id: null, kind: "overdue", fire_at: "2026-11-04T10:00", title: "회의" } as unknown as DueReminder]);
    expect(screen.getAllByTestId("brf-upcoming-row")).toHaveLength(1);
    expect(screen.getByTestId("brf-upcoming-row").textContent).toContain("저녁");
  });

  it("0건이면 칸이 없다 · 오류면 오류 한 줄", () => {
    scheduleMock.mockImplementation(() => ready([]));
    const { unmount } = card();
    expect(screen.queryByTestId("brf-upcoming")).toBeNull();
    unmount();
    scheduleMock.mockImplementation(() => ({ status: "error", entries: [], reload: vi.fn() }));
    card();
    expect(screen.getByTestId("brf-upcoming").textContent).toContain(t("briefing.load_failed"));
  });
});
