import { PRESS_FIRED_MS } from "../../lib/pressFx";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";

vi.mock("../../lib/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/invoke")>()),
  call: vi.fn(),
  callSilent: vi.fn(),
}));
vi.mock("../openSettings", () => ({ openBriefingSettings: vi.fn(() => Promise.resolve()) })); // 습관 추가는 더는 설정 창으로 가지 않는다 — 안 불린다는 걸 아래서 확인
vi.mock("../../lib/openNoteInMain", () => ({ requestOpenNoteInMain: vi.fn(() => Promise.resolve()) }));

import type { DueReminder, HabitWeek } from "../../lib/commands.gen";
import { useSettingsStore } from "../../stores/settings";
import { callSilent } from "../../lib/invoke";
import { invalidate } from "../requestCache";
import { dayAfter } from "../hooks/useBriefingData";
import { t } from "../../i18n/t";
import { openBriefingSettings } from "../openSettings";
import { call } from "../../lib/invoke";
import { isOverlayOpen } from "../../lib/overlayStack";
import { HabitsCard, RemainingHabits } from "./HabitsCard";
import { OverdueCard } from "./OverdueCard";

type Row = HabitWeek["rows"][number];
type Days = { day: string; scheduled: boolean; done: boolean; count?: number }[]; // count 는 row() 가 done 에서 채운다

const TODAY = "2026-10-19";
const row = (id: string, title: string, days: Days, over: Partial<Row> = {}): Row => ({
  habit: { id, workspace_id: "w", title, icon: null, hue: null, weekday_mask: 127, position: 0, archived_at: null, created_at: "", time_of_day: "any", target_per_week: null, target_per_month: null, ends_on: null, remind_at: null, kind: "habit", count_target: null, count_dir: null, count_unit: null, count_period: null, remind_days_before: null, starts_on: null },
  days: days.map((d) => ({ count: d.done ? 1 : 0, ...d })),
  goal_days: [], // 목표 습관만 채운다(이번 주/이번 달 전체)
  // 주 목표 없는 습관: 오늘이 체크할 수 있는 날이면 갚아야 한다
  due_today: days.some((d) => d.day === TODAY && d.scheduled), skipped_today: false,
  goal_done: 0,
  streak: 4,
  done_count: days.filter((d) => d.scheduled && d.done).length,
  scheduled_count: days.filter((d) => d.scheduled).length,
  rate: 0.5,
  lifetime_done: 3,
  lifetime_due: 4,
  lifetime_rate: 0.75,
  ...over,
});
/** 주 N회 목표 습관 — goalDone = 이번 목표 주의 체크 수, dueToday = 오늘 전까지 N 미만(서버 판정). */
const goalRow = (id: string, title: string, n: number, goalDone: number, dueToday: boolean, days: Days, over: Partial<Row> = {}): Row => {
  const r = row(id, title, days, { goal_done: goalDone, due_today: dueToday, streak: 2, ...over });
  return { ...r, habit: { ...r.habit, target_per_week: n } };
};
const weekOf = (...rows: Row[]): HabitWeek => ({ from: "2026-10-13", to: TODAY, today: TODAY, rows, done_count: 1, scheduled_count: 2, rate: 0.5 });
const week = (doneToday: boolean): HabitWeek =>
  weekOf(
    row("h1", "물 마시기", [
      { day: "2026-10-18", scheduled: true, done: true },
      { day: TODAY, scheduled: true, done: doneToday },
    ]),
  );
// 최근 7일 롤링(맨 오른쪽 = 오늘): 완료·놓침·쉬는 날·완료·완료·놓침·오늘 미체크
const SEVEN: Days = [
  { day: "2026-10-13", scheduled: true, done: true },
  { day: "2026-10-14", scheduled: true, done: false },
  { day: "2026-10-15", scheduled: false, done: false },
  { day: "2026-10-16", scheduled: true, done: true },
  { day: "2026-10-17", scheduled: true, done: true },
  { day: "2026-10-18", scheduled: true, done: false },
  { day: TODAY, scheduled: true, done: false },
];
const renderCard = (w: HabitWeek, props: Partial<Parameters<typeof HabitsCard>[0]> = {}) =>
  render(<HabitsCard week={w} status="ready" reload={() => {}} toggle={vi.fn(() => Promise.resolve())} {...props} />);

/** habit_history(한 습관) 응답 — 요청 범위의 날마다 spec[day] = [scheduled, done], 없는 날은 [0, 0](해당 없음). */
const mockHist = (spec: Record<string, [number, number, number?]> = {}) =>
  vi.mocked(callSilent).mockImplementation((async (_cmd: string, args?: { from: string; to: string }) => {
    const days = [];
    for (let d = args!.from; d <= args!.to; d = dayAfter(d, 1)) days.push({ day: d, scheduled: spec[d]?.[0] ?? 0, done: spec[d]?.[1] ?? 0, count: spec[d]?.[2] ?? spec[d]?.[1] ?? 0 });
    return { from: args!.from, to: args!.to, days };
  }) as never);
/** from~to 매일 예정, doneDays 만 완료. */
const everyDay = (from: string, to: string, doneDays: string[] = []): Record<string, [number, number]> => {
  const spec: Record<string, [number, number]> = {};
  for (let d = from; d <= to; d = dayAfter(d, 1)) spec[d] = [1, doneDays.includes(d) ? 1 : 0];
  return spec;
};
const cellOf = (day: string) => screen.getAllByTestId("brf-habit-cell").find((c) => c.dataset.day === day)!;
const histCalls = () => vi.mocked(callSilent).mock.calls.filter((c) => c[0] === "habit_history");

beforeEach(() => {
  invalidate("");
  vi.mocked(callSilent).mockReset();
  mockHist();
  useSettingsStore.setState({ activeWorkspaceId: "w", weekStart: "monday" });
});

describe("HabitsCard — 한 줄 카드", () => {
  it("오늘 할 것이 위, 쉬는 날·오늘 끝낸 것은 아래 — 같은 묶음은 원래 순서(오너 2026-11-09)", () => {
    renderCard(
      weekOf(
        row("a", "끝냄", [{ day: TODAY, scheduled: true, done: true }]),
        row("b", "쉼", [{ day: TODAY, scheduled: false, done: false }], { due_today: false }),
        row("c", "할것1", [{ day: TODAY, scheduled: true, done: false }]),
        row("d", "할것2", [{ day: TODAY, scheduled: true, done: false }]),
      ),
    );
    const titles = screen.getAllByTestId("brf-habit-card").map((c) => c.querySelector(".brf-habit-card-title")?.textContent);
    expect(titles).toEqual(["할것1", "할것2", "쉼", "끝냄"]);
  });

  it("오른쪽 체크 버튼 = toggle(습관, 오늘, 반대값) — 카드의 버튼은 체크 칩 하나뿐이다", () => {
    const toggle = vi.fn(() => Promise.resolve());
    renderCard(week(false), { toggle });
    const main = screen.getByTestId("brf-habit-card-toggle");
    expect(main.getAttribute("aria-pressed")).toBe("false");
    expect(main.textContent).toBe(t("briefing.habit_btn_check"));
    expect(main.querySelector("button")).toBeNull();
    expect(screen.getByTestId("brf-habit-card").querySelectorAll("button")).toHaveLength(1); // 체크 칩 하나뿐 — 펼치기·접기 버튼은 없다
    fireEvent.click(main);
    expect(toggle).toHaveBeenCalledWith("h1", TODAY, true);
    expect(screen.getByTestId("brf-habits").textContent).toContain("0/1");
  });

  it("오늘 끝낸 카드는 눌림 상태(완료)이고, 다시 누르면 해제 요청", () => {
    const toggle = vi.fn(() => Promise.resolve());
    renderCard(week(true), { toggle });
    const main = screen.getByTestId("brf-habit-card-toggle");
    expect(main.getAttribute("aria-pressed")).toBe("true");
    // 완료 버튼은 성과 한 마디를 싣는다 — 일간 습관이 2일 이상 연속이면 "n일 연속", 그 숫자는 아래 줄에서 빠진다(오너 2026-11-09)
    const streak = week(true).rows[0].streak;
    expect(main.textContent).toBe(streak >= 2 ? t("briefing.habit_streak", { n: streak }) : t("briefing.habit_btn_done"));
    if (streak >= 2) expect(screen.queryByTestId("brf-habit-streak")).toBeNull();
    expect(screen.getByTestId("brf-habit-card").className).toContain("is-done");
    fireEvent.click(main);
    expect(toggle).toHaveBeenCalledWith("h1", TODAY, false);
  });

  it("오늘이 쉬는 요일이면 버튼이 \"쉬는 날\" — 눌리지 않고 aria 가 쉬는 날이라 읽힌다", () => {
    const toggle = vi.fn(() => Promise.resolve());
    renderCard(weekOf(row("h1", "수영", [{ day: "2026-10-18", scheduled: true, done: false }, { day: TODAY, scheduled: false, done: false }])), { toggle });
    const main = screen.getByTestId("brf-habit-card-toggle") as HTMLButtonElement;
    expect(main.disabled).toBe(true);
    expect(main.textContent).toBe(t("briefing.habit_btn_rest"));
    expect(main.getAttribute("aria-label")).toBe(t("briefing.habit_rest_aria", { title: "수영" }));
    expect(screen.getByTestId("brf-habit-card").className).toContain("is-rest");
    fireEvent.click(main);
    expect(toggle).not.toHaveBeenCalled();
  });

  it("잔디 = 오늘로 끝나는 최근 30일 롤링 한 줄(30칸) — 완료·놓침·해당 없음·오늘 미체크, 오늘 칸이 맨 오른쪽 고리", async () => {
    mockHist({ "2026-10-13": [1, 1], "2026-10-14": [1, 0], "2026-10-16": [1, 1], "2026-10-17": [1, 1], "2026-10-18": [1, 0], [TODAY]: [1, 0] });
    renderCard(weekOf(row("h1", "물 마시기", SEVEN)));
    await waitFor(() => expect(cellOf("2026-10-13").dataset.state).toBe("done"));
    const cells = screen.getAllByTestId("brf-habit-cell");
    expect(cells).toHaveLength(30);
    expect(cells[0].dataset.day).toBe("2026-09-20");
    expect(cells[29].dataset.day).toBe(TODAY);
    expect(cells.slice(23).map((c) => c.dataset.state)).toEqual(["done", "missed", "off", "done", "done", "missed", "open"]);
    expect(cells[0].dataset.state).toBe("off"); // 기록 없는 날(생성 전 등)
    expect(cellOf(TODAY).className).toContain("is-today");
    expect(cells[0].dataset.tip).toBeTruthy();
    expect(histCalls()[0][1]).toEqual({ workspace_id: "w", from: "2026-09-20", to: TODAY, habit_id: "h1" });
    expect(document.querySelector(".brf-habit-strip")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("연속 일수(🔥)와 평생 달성률은 접힌 줄의 캡션 줄에도 있다 — 툴팁은 분자/분모, 해야 하는 날이 없으면 —", () => {
    const { unmount } = renderCard(week(false));
    expect(screen.getByTestId("brf-habit-streak").textContent).toContain("4");
    const rate = screen.getByTestId("brf-habit-rate");
    expect(rate.textContent).toBe("75%");
    expect(rate.getAttribute("title")).toContain("3");
    expect(rate.getAttribute("title")).toContain("4");
    expect(rate.closest(".brf-habit-expand")).toBeTruthy();
    unmount();
    renderCard(weekOf(row("h1", "새 습관", [{ day: TODAY, scheduled: true, done: false }], { lifetime_done: 0, lifetime_due: 0, lifetime_rate: null })));
    expect(screen.getByTestId("brf-habit-rate").textContent).toBe("—");
  });

  it("아이콘이 있으면 이모지, 없으면 습관 색 점", () => {
    const w = weekOf(row("h1", "독서", [{ day: TODAY, scheduled: true, done: false }]), row("h2", "물", [{ day: TODAY, scheduled: true, done: false }]));
    w.rows[0].habit.icon = "📚";
    renderCard(w);
    const [a, b] = screen.getAllByTestId("brf-habit-card");
    expect(a.querySelector(".brf-habit-glyph")!.textContent).toBe("📚");
    expect(b.querySelector(".brf-habit-glyph.is-dot")).toBeTruthy();
    // 색은 카드가 인라인으로 정한다 — hue 없으면 id 해시 견본색, 있으면 그 hue
    expect((a as HTMLElement).style.getPropertyValue("--habit-color")).toContain("hsl(");
  });

  it("좁은 창에서는 접혀 있고 머리를 누르면 펼친다", () => {
    render(<HabitsCard week={week(false)} status="ready" reload={() => {}} toggle={vi.fn()} collapsible />);
    expect(screen.queryByTestId("brf-habit-card")).toBeNull();
    fireEvent.click(screen.getByTestId("brf-habits-toggle"));
    expect(screen.getByTestId("brf-habit-card")).toBeTruthy();
  });

  it("습관이 0개면 빈 문구 + 추가 버튼(브리핑 안 폼을 연다)", async () => {
    const empty = { ...week(false), rows: [] };
    render(<HabitsCard week={empty} status="ready" reload={() => {}} toggle={vi.fn()} />);
    expect(screen.getByTestId("brf-habits-empty")).toBeTruthy();
    vi.mocked(openBriefingSettings).mockClear();
    fireEvent.click(screen.getByTestId("brf-habit-add"));
    expect(await screen.findByTestId("habit-title-input")).toBeTruthy();
    expect(openBriefingSettings).not.toHaveBeenCalled();
  });

  it("목록 끝의 \"+ 습관 추가\" 줄 = 이 창 안에서 습관 폼(모달)을 연다 — 설정 창으로 안 간다, 제목 칸에 포커스", async () => {
    vi.mocked(openBriefingSettings).mockClear();
    renderCard(week(false));
    const last = screen.getByTestId("brf-habit-grid").lastElementChild!;
    expect(last.className).toContain("brf-habit-add-tile");
    fireEvent.click(last.querySelector("[data-testid='brf-habit-add']")!);
    const title = await screen.findByTestId("habit-title-input");
    expect(screen.getByTestId("modal-shell")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(openBriefingSettings).not.toHaveBeenCalled();
    expect(screen.queryByTestId("brf-habit-add-input")).toBeNull();
  });

  it("저장하면 onHabitSaved(캐시 비우기 + 주간·히스토리 다시 읽기)가 불리고 모달이 닫힌다", async () => {
    const onHabitSaved = vi.fn();
    vi.mocked(call).mockReset();
    vi.mocked(call).mockResolvedValue({} as never);
    renderCard(week(false), { onHabitSaved });
    fireEvent.click(screen.getByTestId("brf-habit-add"));
    fireEvent.change(await screen.findByTestId("habit-title-input"), { target: { value: "스트레칭" } });
    fireEvent.click(screen.getByTestId("habit-icon-btn"));
    fireEvent.change(screen.getByTestId("habit-icon-input"), { target: { value: "🧘" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(call).toHaveBeenCalledWith("habit_create", expect.objectContaining({ title: "스트레칭", icon: "🧘" })));
    await waitFor(() => expect(onHabitSaved).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId("modal-shell")).toBeNull());
  });

  it("행 우클릭 → 같은 폼이 수정 모드로 열리고, 저장하면 같은 reload 길(onHabitSaved)", async () => {
    const onHabitSaved = vi.fn();
    vi.mocked(call).mockReset();
    vi.mocked(call).mockResolvedValue({} as never);
    const w = week(false);
    w.rows[0].habit.icon = "💧";
    renderCard(w, { onHabitSaved });
    fireEvent.contextMenu(screen.getByTestId("brf-habit-card"));
    const title = (await screen.findByTestId("habit-title-input")) as HTMLInputElement;
    expect(title.value).toBe("물 마시기"); // 수정 모드 — 기존 값
    expect(screen.getByTestId("habit-form-delete-btn")).toBeTruthy();
    fireEvent.change(title, { target: { value: "물 2리터" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(call).toHaveBeenCalledWith("habit_update", expect.objectContaining({ id: "h1", title: "물 2리터" })));
    await waitFor(() => expect(onHabitSaved).toHaveBeenCalledTimes(1));
  });

  it("Esc 는 모달만 닫는다 — 창 닫기(AuxWindowChrome)보다 먼저 소비 체인이 먹는다", async () => {
    renderCard(week(false));
    fireEvent.click(screen.getByTestId("brf-habit-add"));
    await screen.findByTestId("habit-title-input");
    expect(isOverlayOpen()).toBe(true); // 창의 [ ] 이동·Esc 닫기가 이걸 보고 비켜 선다
    const notPrevented = fireEvent.keyDown(window, { key: "Escape" });
    expect(notPrevented).toBe(false);
    await waitFor(() => expect(screen.queryByTestId("modal-shell")).toBeNull());
    expect(isOverlayOpen()).toBe(false);
  });

  it("저녁 정리의 남은 습관은 오늘 안 한 것만", () => {
    const { rerender } = render(<RemainingHabits week={week(false)} toggle={vi.fn()} />);
    expect(screen.getByTestId("brf-recap-habits").textContent).toContain("물 마시기");
    rerender(<RemainingHabits week={week(true)} toggle={vi.fn()} />);
    expect(screen.queryByTestId("brf-recap-habits")).toBeNull();
  });
});

// B3(PLAN-2026-12-02): 오늘 건너뛴 습관 — 체크 칸 자리에 점선 "건너뜀 · 풀기", 누르면 habit_skip(false) 뒤 다시 읽는다.
describe("HabitsCard — 오늘 건너뜀(B3)", () => {
  it("a skipped habit shows the unskip chip instead of the check button; pressing it unskips and reloads", async () => {
    vi.mocked(call).mockResolvedValue({ habit_id: "h1", day: TODAY, skipped: false });
    const reload = vi.fn();
    renderCard(weekOf(row("h1", "운동", [{ day: TODAY, scheduled: false, done: false }], { skipped_today: true, due_today: false })), { reload });
    expect(screen.queryByTestId("brf-habit-card-toggle")).toBeNull();
    fireEvent.click(screen.getByTestId("brf-habit-unskip"));
    await waitFor(() => expect(call).toHaveBeenCalledWith("habit_skip", { habit_id: "h1", day: TODAY, skipped: false }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });
});

describe("HabitsCard — 주 N회 목표·기한(H4)", () => {
  const OPEN_TODAY: Days = [
    { day: "2026-10-17", scheduled: true, done: false },
    { day: "2026-10-18", scheduled: true, done: true },
    { day: TODAY, scheduled: true, done: false },
  ];
  const sub = () => screen.queryByTestId("brf-habit-sub");
  const OPEN_HIST = everyDay("2026-10-01", TODAY, ["2026-10-18"]);

  it("목표 습관의 잔디도 롤링 30일 — 안 한 지난 날은 놓침이 아니라 free", async () => {
    const NOW = "2026-10-21";
    mockHist(everyDay("2026-10-01", NOW, ["2026-10-20"]));
    const g = goalRow("g", "운동", 3, 1, true, [{ day: NOW, scheduled: true, done: false }]);
    render(<HabitsCard week={{ ...weekOf(g), today: NOW }} status="ready" reload={() => {}} toggle={vi.fn()} />);
    await waitFor(() => expect(cellOf("2026-10-20").dataset.state).toBe("done"));
    expect(screen.getAllByTestId("brf-habit-cell")).toHaveLength(30);
    expect(cellOf("2026-10-19").dataset.state).toBe("free");
    expect(cellOf(NOW).dataset.state).toBe("open");
  });

  // 2026-11-05 — 기간 목표 습관의 카드 잔디 = 그 기간(이번 주 7칸·이번 달 전체)이고 기록을 따로 읽지 않는다(goal_days 가 그 기간).
  const periodDays = (from: string, n: number, doneDays: string[], today: string): Row["goal_days"] =>
    Array.from({ length: n }, (_, i) => {
      const day = dayAfter(from, i);
      const done = doneDays.includes(day);
      return { day, scheduled: day <= today, done, count: done ? 1 : 0 };
    });
  it("주 N회 목표 = 이번 주 7칸 — 달성 전엔 free, 안 한 날 놓침 없음, 칸 툴팁에 그날까지의 진행", () => {
    const r = goalRow("g", "운동", 3, 1, true, OPEN_TODAY, { goal_days: periodDays("2026-10-19", 7, ["2026-10-19"], "2026-10-21") });
    render(<HabitsCard week={{ ...weekOf(r), today: "2026-10-21" }} status="ready" reload={() => {}} toggle={vi.fn()} />);
    const cells = screen.getAllByTestId("brf-habit-cell");
    expect(cells.map((c) => c.dataset.day)).toEqual(Array.from({ length: 7 }, (_, i) => dayAfter("2026-10-19", i)));
    expect(cells.map((c) => c.dataset.state)).toEqual(["done", "free", "open", "upcoming", "upcoming", "upcoming", "upcoming"]);
    expect(cells[2].getAttribute("data-tip")).toContain(t("briefing.habit_goal_week_upto", { done: 1, n: 3 }));
    expect(cells[5].getAttribute("data-tip")).not.toContain("째"); // 오늘 뒤 칸은 진행 줄 없음
    expect(histCalls()).toHaveLength(0);
  });

  it("목표를 채우면 남은 칸은 spare(흐림) — 놓침 색 없음", () => {
    const r = goalRow("g", "운동", 2, 2, false, OPEN_TODAY, { goal_days: periodDays("2026-10-19", 7, ["2026-10-19", "2026-10-20"], "2026-10-21") });
    render(<HabitsCard week={{ ...weekOf(r), today: "2026-10-21" }} status="ready" reload={() => {}} toggle={vi.fn()} />);
    const states = screen.getAllByTestId("brf-habit-cell").map((c) => c.dataset.state);
    expect(states).toEqual(["done", "done", "spare", "spare", "spare", "spare", "spare"]);
    expect(states).not.toContain("missed");
  });

  it("월 N회 목표 = 이번 달 전체(그 달 일수)", () => {
    const r = goalRow("g", "독서", 5, 1, true, OPEN_TODAY, { goal_days: periodDays("2026-10-01", 31, ["2026-10-03"], "2026-10-21") });
    r.habit.target_per_week = null;
    r.habit.target_per_month = 5;
    render(<HabitsCard week={{ ...weekOf(r), today: "2026-10-21" }} status="ready" reload={() => {}} toggle={vi.fn()} />);
    expect(screen.getAllByTestId("brf-habit-cell")).toHaveLength(31);
    expect(cellOf("2026-10-03").getAttribute("data-tip")).toContain(t("briefing.habit_goal_month_upto", { done: 1, n: 5 }));
  });

  it("기한이 기간의 끝보다 이르면 기존 기한 규칙(기한까지)이 이긴다", async () => {
    mockHist(everyDay("2026-10-10", TODAY));
    const r = goalRow("g", "운동", 3, 1, true, OPEN_TODAY, { goal_days: periodDays("2026-10-19", 7, [], TODAY) });
    r.habit.ends_on = "2026-10-24";
    r.habit.created_at = "2026-10-10T08:00:00Z";
    renderCard(weekOf(r));
    await waitFor(() => expect(screen.getAllByTestId("brf-habit-cell")).toHaveLength(15));
  });

  // 2026-11-05 — 기간 상한형(주/월 N회 이하): 발생마다 count 를 쌓고, 합계 <= N 이면 지킴, 초과하는 순간 경고(서버 판정, 카드는 합계를 그린다).
  const capRow = (n: number, days: Row["goal_days"], over: Partial<Row["habit"]> = {}): Row => {
    const r = row("cap", "담배", [{ day: TODAY, scheduled: true, done: false }], { goal_days: days, goal_done: days.reduce((a, d) => a + d.count, 0), due_today: false });
    return { ...r, habit: { ...r.habit, count_target: n, count_dir: "max", count_period: "week", count_unit: "개", ...over } };
  };
  const capDays = (counts: number[]): Row["goal_days"] =>
    counts.map((count, i) => ({ day: dayAfter("2026-10-13", i), scheduled: dayAfter("2026-10-13", i) <= TODAY, done: count > 0, count }));
  it("기간 상한형: 캡션 '이번 주 합계/한도 이하', 칸 = 그날 발생 횟수의 불투명도(숫자 없음), 스테퍼 값 = 합계/한도, 한도 안이면 달성 채움", () => {
    const cap = capRow(5, capDays([1, 0, 2, 0, 0, 0, 0]));
    render(<HabitsCard week={weekOf(cap)} status="ready" reload={() => {}} toggle={vi.fn()} />);
    expect(screen.getByTestId("brf-habit-goal").textContent).toBe(t("briefing.habit_goal_week_max", { done: 3, n: 5 }));
    expect(screen.getByTestId("brf-habit-goal").dataset.over).toBeUndefined();
    const cells = screen.getAllByTestId("brf-habit-cell");
    expect(cells).toHaveLength(7);
    expect(cells.map((c) => c.dataset.state)).toEqual(["weighted", "free", "weighted", "free", "free", "free", "free"]);
    expect(cells[0].style.getPropertyValue("--fill")).toBe("63"); // 25 + 75 × (1 / 최대 2)
    expect(cells[2].style.getPropertyValue("--fill")).toBe("100");
    expect(cells[0].textContent).toBe(""); // 숫자 없음
    expect(cells[2].getAttribute("data-tip")).toContain(t("briefing.habit_cell_occurred", { count: 2, unit: "개" }));
    expect(cells[2].getAttribute("data-tip")).toContain(t("briefing.habit_goal_week_max", { done: 3, n: 5 }));
    expect(screen.getByTestId("brf-count-value").textContent).toBe("3/5개");
    expect(screen.getByTestId("brf-habit-stepper").className).toContain("is-done");
    expect(screen.getByTestId("brf-habit-stepper").className).not.toContain("is-over");
    expect(histCalls()).toHaveLength(0);
  });

  it("기간 상한형: 합계가 한도를 넘으면 캡션·스테퍼·칸이 경고색(over / weighted_over)", () => {
    const cap = capRow(3, capDays([2, 0, 2, 0, 0, 0, 0]));
    render(<HabitsCard week={weekOf(cap)} status="ready" reload={() => {}} toggle={vi.fn()} />);
    expect(screen.getByTestId("brf-habit-goal").dataset.over).toBe("1");
    expect(screen.getByTestId("brf-habit-stepper").className).toContain("is-over");
    expect(screen.getByTestId("brf-habit-stepper").className).not.toContain("is-done");
    const states = screen.getAllByTestId("brf-habit-cell").map((c) => c.dataset.state);
    expect(states.filter((x) => x === "weighted_over")).toHaveLength(2);
    expect(states).not.toContain("weighted");
  });

  it("기간 상한형: + 는 오늘 발생 +1 (count 절대값, 하루 판정 없이 발생이 있으면 done)", () => {
    const toggle = vi.fn(() => Promise.resolve());
    render(<HabitsCard week={weekOf(capRow(3, capDays([0, 0, 0, 0, 0, 0, 0])))} status="ready" reload={() => {}} toggle={toggle} />);
    fireEvent.click(screen.getByTestId("brf-count-inc"));
    expect(toggle).toHaveBeenCalledWith("cap", TODAY, true, 1);
  });

  it("기한이 있으면 잔디는 기한까지 최대 31일 — 생성일이 더 늦으면 생성일부터", async () => {
    mockHist(everyDay("2026-10-10", TODAY));
    const p = row("p", "독서", OPEN_TODAY);
    p.habit.ends_on = "2026-10-24";
    p.habit.created_at = "2026-10-10T08:00:00Z";
    renderCard(weekOf(p));
    await waitFor(() => expect(screen.getAllByTestId("brf-habit-cell")).toHaveLength(15));
    const cells = screen.getAllByTestId("brf-habit-cell");
    expect(cells[0].dataset.day).toBe("2026-10-10");
    expect(cells[14].dataset.day).toBe("2026-10-24");
    expect(cells[14].dataset.state).toBe("upcoming");
  });

  it("기한이 먼 미래면 아직 부를 기록이 없다 — 오늘 하루만 요청하고 칸은 전부 upcoming", async () => {
    const p = row("p", "독서", OPEN_TODAY);
    p.habit.ends_on = "2026-12-31";
    renderCard(weekOf(p));
    const cells = screen.getAllByTestId("brf-habit-cell");
    expect(cells).toHaveLength(31);
    expect(cells[0].dataset.day).toBe("2026-12-01");
    expect(cells.every((c) => c.dataset.state === "upcoming")).toBe(true);
    await waitFor(() => expect(histCalls().length).toBeGreaterThan(0));
    expect(histCalls()[0][1]).toMatchObject({ from: TODAY, to: TODAY });
  });

  it("캡션: 목표 습관은 \"이번 주 done/N\", 채우면 met 표시", () => {
    renderCard(weekOf(goalRow("g", "운동", 3, 2, true, OPEN_TODAY)));
    expect(screen.getByTestId("brf-habit-goal").textContent).toBe(t("briefing.habit_goal_week", { done: 2, n: 3 }));
    expect(screen.getByTestId("brf-habit-goal").dataset.met).toBeUndefined();
  });

  it("목표를 채우면(goal_done ≥ N) met 스타일", () => {
    renderCard(weekOf(goalRow("g", "운동", 3, 3, false, OPEN_TODAY)));
    expect(screen.getByTestId("brf-habit-goal").dataset.met).toBe("1");
  });

  it("캡션: 기한은 D-n(마지막 날은 D-0 쪽 문구), 목표와 함께면 \" · \" 로 잇는다", () => {
    const ends = dayAfter(TODAY, 12);
    const withEnds = goalRow("g", "운동", 3, 1, true, OPEN_TODAY);
    withEnds.habit.ends_on = ends;
    const { unmount } = renderCard(weekOf(withEnds));
    expect(screen.getByTestId("brf-habit-deadline").textContent).toBe(t("briefing.habit_deadline", { n: 12 }));
    expect(sub()!.textContent).toContain(t("briefing.habit_goal_week", { done: 1, n: 3 }) + " · " + t("briefing.habit_deadline", { n: 12 }));
    unmount();
    // 기한만 있는 일반 습관, 마지막 날
    const plain = row("p", "독서", OPEN_TODAY);
    plain.habit.ends_on = TODAY;
    renderCard(weekOf(plain));
    expect(sub()!.textContent).toContain(t("briefing.habit_deadline_today"));
    expect(screen.queryByTestId("brf-habit-goal")).toBeNull();
  });

  it("목표도 기한도 없으면 캡션에는 연속·달성률만 있다", () => {
    renderCard(weekOf(row("p", "독서", OPEN_TODAY)));
    expect(screen.queryByTestId("brf-habit-goal")).toBeNull();
    expect(screen.queryByTestId("brf-habit-deadline")).toBeNull();
    expect(sub()!.textContent).toBe("4 · 75%");
  });

  it("목표 습관의 칸: 안 한 지난 날은 놓침이 아니라 free, 오늘은 갚아야 하면 open", async () => {
    mockHist(OPEN_HIST);
    renderCard(weekOf(goalRow("g", "운동", 3, 1, true, OPEN_TODAY)));
    await waitFor(() => expect(cellOf("2026-10-18").dataset.state).toBe("done"));
    expect(cellOf("2026-10-17").dataset.state).toBe("free");
    expect(cellOf(TODAY).dataset.state).toBe("open");
  });

  it("목표를 채운 뒤에도 오늘이 체크할 수 있는 날이면 흐리지 않고 눌린다(덤 체크) — 칸은 free", async () => {
    mockHist(OPEN_HIST);
    const toggle = vi.fn(() => Promise.resolve());
    renderCard(weekOf(goalRow("g", "운동", 2, 2, false, OPEN_TODAY)), { toggle });
    const main = screen.getByTestId("brf-habit-card-toggle") as HTMLButtonElement;
    expect(main.disabled).toBe(false);
    expect(screen.getByTestId("brf-habit-card").className).not.toContain("is-rest");
    await waitFor(() => expect(cellOf("2026-10-18").dataset.state).toBe("done"));
    expect(cellOf(TODAY).dataset.state).toBe("free");
    fireEvent.click(main);
    expect(toggle).toHaveBeenCalledWith("g", TODAY, true);
  });

  it("n/m 머리는 갚아야 하는 습관만 센다 — 채운 목표 습관은 빠지고, 덤 체크는 숫자를 안 바꾼다", () => {
    const plainDone = row("p", "독서", [{ day: TODAY, scheduled: true, done: true }]);
    const metBefore = goalRow("g", "운동", 2, 2, false, [{ day: TODAY, scheduled: true, done: false }]);
    const { rerender } = renderCard(weekOf(plainDone, metBefore));
    expect(screen.getByTestId("brf-habits").textContent).toContain("1/1");
    const metAfter = goalRow("g", "운동", 2, 3, false, [{ day: TODAY, scheduled: true, done: true }]);
    rerender(<HabitsCard week={weekOf(plainDone, metAfter)} status="ready" reload={() => {}} toggle={vi.fn()} />);
    expect(screen.getByTestId("brf-habits").textContent).toContain("1/1");
  });

  it("저녁 정리의 남은 습관도 같은 판정 — 채운 목표 습관은 안 뜬다", () => {
    const owed = goalRow("g1", "달리기", 3, 1, true, [{ day: TODAY, scheduled: true, done: false }]);
    const met = goalRow("g2", "수영", 1, 1, false, [{ day: TODAY, scheduled: true, done: false }]);
    const { rerender } = render(<RemainingHabits week={weekOf(owed, met)} toggle={vi.fn()} />);
    const list = screen.getByTestId("brf-recap-habits");
    expect(list.textContent).toContain("달리기");
    expect(list.textContent).not.toContain("수영");
    // 갚을 것을 다 하면 목록이 사라진다 — 축하 문구는 두지 않는다
    const done = goalRow("g1", "달리기", 3, 2, true, [{ day: TODAY, scheduled: true, done: true }]);
    rerender(<RemainingHabits week={weekOf(done, met)} toggle={vi.fn()} />);
    expect(screen.queryByTestId("brf-recap-habits")).toBeNull();
    expect(document.body.textContent).toBe("");
  });
});

describe("HabitsCard — 행 길게 누르기 = 편집 모달", () => {
  const card = () => screen.getByTestId("brf-habit-card");
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("행 배경을 250ms 누르고 있으면 그 습관의 편집 모달이 열린다 — 확장·접기 버튼·달력은 없다", async () => {
    renderCard(week(false));
    expect(screen.queryByTestId("brf-habit-expand")).toBeNull();
    expect(screen.queryByTestId("brf-habit-collapse")).toBeNull();
    fireEvent.pointerDown(card(), { button: 0, clientX: 10, clientY: 10 });
    act(() => void vi.advanceTimersByTime(249));
    expect(screen.queryByTestId("modal-shell")).toBeNull();
    act(() => void vi.advanceTimersByTime(2));
    vi.useRealTimers();
    const title = (await screen.findByTestId("habit-title-input")) as HTMLInputElement;
    expect(title.value).toBe("물 마시기");
    expect(screen.queryByTestId("brf-habit-detail")).toBeNull();
  });

  it("누르는 동안 data-pressing 이 서고, 떼거나 움직여 취소하면 내려가고, 발동하면 내려가며 data-fired 가 선다", () => {
    renderCard(week(false));
    expect(card().getAttribute("data-pressing")).toBeNull();
    fireEvent.pointerDown(card(), { button: 0, clientX: 10, clientY: 10 });
    expect(card().getAttribute("data-pressing")).toBe("1");
    expect(card().style.getPropertyValue("--press-ms")).toBe("250ms"); // CSS 방사 길이 = 롱프레스 시간
    fireEvent.pointerUp(card());
    expect(card().getAttribute("data-pressing")).toBeNull();
    fireEvent.pointerDown(card(), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(card(), { clientX: 10, clientY: 30 });
    expect(card().getAttribute("data-pressing")).toBeNull();
    fireEvent.pointerDown(card(), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerOut(card());
    expect(card().getAttribute("data-pressing")).toBeNull();
    fireEvent.pointerDown(card(), { button: 0, clientX: 10, clientY: 10 });
    act(() => void vi.advanceTimersByTime(250));
    expect(card().getAttribute("data-pressing")).toBeNull();
    expect(card().getAttribute("data-fired")).toBe("1");
    act(() => void vi.advanceTimersByTime(PRESS_FIRED_MS));
    expect(card().getAttribute("data-fired")).toBeNull();
  });

  it("칩에서 시작한 누름은 data-pressing 도 세우지 않는다", () => {
    renderCard(week(false));
    fireEvent.pointerDown(screen.getByTestId("brf-habit-card-toggle"), { button: 0, clientX: 10, clientY: 10 });
    expect(card().getAttribute("data-pressing")).toBeNull();
  });

  it("발동 뒤 이어지는 click 은 삼킨다", () => {
    const toggle = vi.fn(() => Promise.resolve());
    renderCard(week(false), { toggle });
    fireEvent.pointerDown(card(), { button: 0, clientX: 10, clientY: 10 });
    act(() => void vi.advanceTimersByTime(250));
    const stopped = vi.fn();
    card().addEventListener("click", stopped);
    fireEvent.click(card());
    expect(stopped).not.toHaveBeenCalled(); // 캡처 단계에서 멈췄다
  });

  it("6px 넘게 움직이거나 일찍 떼거나 취소되면 열리지 않는다", () => {
    renderCard(week(false));
    fireEvent.pointerDown(card(), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(card(), { clientX: 10, clientY: 17 });
    act(() => void vi.advanceTimersByTime(300));
    expect(screen.queryByTestId("modal-shell")).toBeNull();
    fireEvent.pointerDown(card(), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(card(), { clientX: 13, clientY: 12 }); // 떨림은 허용
    act(() => void vi.advanceTimersByTime(100));
    fireEvent.pointerUp(card());
    act(() => void vi.advanceTimersByTime(300));
    expect(screen.queryByTestId("modal-shell")).toBeNull();
    fireEvent.pointerDown(card(), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerCancel(card());
    act(() => void vi.advanceTimersByTime(300));
    expect(screen.queryByTestId("modal-shell")).toBeNull();
  });

  it("체크 칩에서 시작한 누름은 편집을 열지 않는다 — 칩 클릭은 그대로 toggle", () => {
    const toggle = vi.fn(() => Promise.resolve());
    renderCard(week(false), { toggle });
    const chip = screen.getByTestId("brf-habit-card-toggle");
    fireEvent.pointerDown(chip, { button: 0, clientX: 10, clientY: 10 });
    act(() => void vi.advanceTimersByTime(800));
    expect(screen.queryByTestId("modal-shell")).toBeNull();
    fireEvent.click(chip);
    expect(toggle).toHaveBeenCalledWith("h1", TODAY, true);
  });

  it("잔디 칸 호버(포인터 이동)는 편집을 건드리지 않는다", () => {
    renderCard(week(false));
    fireEvent.pointerMove(screen.getAllByTestId("brf-habit-cell")[3], { clientX: 50, clientY: 50 });
    act(() => void vi.advanceTimersByTime(800));
    expect(screen.queryByTestId("modal-shell")).toBeNull();
  });

  it("우클릭·Enter(행에 포커스)도 같은 모달 — 행은 힌트가 붙은 포커스 가능한 그룹", async () => {
    vi.useRealTimers();
    const { unmount } = renderCard(week(false));
    expect(card().getAttribute("role")).toBe("group");
    expect(card().tabIndex).toBe(0);
    expect(card().getAttribute("aria-label")).toContain(t("briefing.habit_longpress_hint"));
    fireEvent.keyDown(screen.getByTestId("brf-habit-card-toggle"), { key: "Enter" }); // 칩의 Enter 는 칩 몫
    expect(screen.queryByTestId("modal-shell")).toBeNull();
    fireEvent.keyDown(card(), { key: "Enter" });
    expect(await screen.findByTestId("habit-title-input")).toBeTruthy();
    unmount();
    renderCard(week(false));
    fireEvent.contextMenu(card());
    expect(await screen.findByTestId("habit-title-input")).toBeTruthy();
  });
});

describe("HabitsCard — D-day 줄", () => {
  /** kind='dday' 행 — 서버가 주는 중립 행(체크·집계 없음). */
  const dday = (id: string, title: string, endsOn: string): Row => {
    const r = row(id, title, [{ day: TODAY, scheduled: false, done: false }], { due_today: false, streak: 0, lifetime_done: 0, lifetime_due: 0, lifetime_rate: null });
    return { ...r, habit: { ...r.habit, kind: "dday", ends_on: endsOn, icon: "📝" } };
  };

  it("체크 칩·잔디 없이 오른쪽 배지(D-n)와 왼쪽 목표일(M/D)을 그린다", () => {
    renderCard(weekOf(dday("d1", "시험", dayAfter(TODAY, 12))));
    expect(screen.getByTestId("brf-dday-badge").textContent).toBe(t("briefing.habit_deadline", { n: 12 }));
    expect(screen.queryByTestId("brf-habit-card-toggle")).toBeNull();
    expect(screen.queryAllByTestId("brf-habit-cell")).toHaveLength(0);
    expect(screen.getByTestId("brf-habit-sub").textContent).toMatch(/[0-9]+[/][0-9]+/);
  });

  it("당일 D-day · 지난 뒤 7일까지 D+m · 그 뒤 흐린 지남", () => {
    const { unmount } = renderCard(weekOf(dday("d1", "시험", TODAY)));
    expect(screen.getByTestId("brf-dday-badge").textContent).toBe(t("briefing.habit_dday_today"));
    unmount();
    const r3 = renderCard(weekOf(dday("d1", "시험", dayAfter(TODAY, -3))));
    expect(screen.getByTestId("brf-dday-badge").textContent).toBe(t("briefing.habit_dday_plus", { n: 3 }));
    r3.unmount();
    renderCard(weekOf(dday("d1", "시험", dayAfter(TODAY, -8))));
    expect(screen.getByTestId("brf-dday-badge").textContent).toBe(t("briefing.habit_dday_past"));
    expect(screen.getByTestId("brf-dday-badge").className).toContain("is-past");
  });

  it("D-day 는 n/m 머리에 안 센다 — 격려 문구(넛지)는 없다", () => {
    renderCard(weekOf(row("p", "독서", [{ day: TODAY, scheduled: true, done: true }]), dday("d1", "시험", dayAfter(TODAY, 3))));
    expect(screen.getByTestId("brf-habits").textContent).toContain("1/1");
    expect(screen.queryByTestId("brf-habit-nudge")).toBeNull();
  });

  it("D-day 만 있으면 n/m 머리가 없다", () => {
    renderCard(weekOf(dday("d1", "시험", dayAfter(TODAY, 3))));
    expect(screen.getByTestId("brf-habits").textContent).not.toMatch(/[0-9][/][0-9] (완료|done)/);
  });

  /** 시작일을 정한 D-day — 진행 띠 기준(D7). */
  const ddayFrom = (id: string, title: string, startsOn: string | null, endsOn: string, createdAt?: string): Row => {
    const r = dday(id, title, endsOn);
    return { ...r, habit: { ...r.habit, starts_on: startsOn, ...(createdAt ? { created_at: createdAt } : null) } };
  };

  it("시작일이 있으면 시작→목표일 진행 띠를 습관 띠와 같은 칸 모양으로 그린다(지난 날 = done, 남은 날 = upcoming)", () => {
    renderCard(weekOf(ddayFrom("d1", "여행", dayAfter(TODAY, -4), dayAfter(TODAY, 5))));
    const cells = screen.getAllByTestId("brf-habit-cell");
    expect(cells).toHaveLength(10); // 시작~목표일 양끝 포함 하루 한 칸
    expect(cells.filter((c) => c.getAttribute("data-state") === "done")).toHaveLength(5); // 시작~오늘
    expect(cells.filter((c) => c.getAttribute("data-state") === "upcoming")).toHaveLength(5);
    expect(cells[0].getAttribute("data-day")).toBe(dayAfter(TODAY, -4));
    expect(cells[9].getAttribute("data-day")).toBe(dayAfter(TODAY, 5));
    expect(screen.queryByTestId("brf-habit-card-toggle")).toBeNull(); // 체크 칩은 여전히 없다
  });

  it("시작일이 없으면 만든 날부터 그린다(D15) — 만든 날이 곧 시작", () => {
    const created = new Date(`${dayAfter(TODAY, -2)}T12:00:00`).toISOString();
    renderCard(weekOf(ddayFrom("d1", "마감", null, dayAfter(TODAY, 3), created)));
    const cells = screen.getAllByTestId("brf-habit-cell");
    expect(cells).toHaveLength(6);
    expect(cells[0].getAttribute("data-day")).toBe(dayAfter(TODAY, -2));
  });

  it("기간이 하루도 안 되면(오늘 만들고 목표일이 오늘) 띠가 없다", () => {
    const created = new Date(`${TODAY}T09:00:00`).toISOString();
    renderCard(weekOf(ddayFrom("d1", "오늘 마감", null, TODAY, created)));
    expect(screen.queryAllByTestId("brf-habit-cell")).toHaveLength(0);
  });

  it("목표(D-day)가 있으면 한 카드 안에 '목표' 구역과 '습관' 구역이 나뉜다 — D-day 는 목표 격자에, 습관은 습관 격자에", () => {
    renderCard(weekOf(dday("d1", "시험", dayAfter(TODAY, 3)), row("p", "독서", [{ day: TODAY, scheduled: true, done: false }])));
    const goals = screen.getByTestId("brf-goals-section");
    expect(goals.textContent).toContain(t("briefing.goals_section"));
    expect(goals.contains(screen.getByTestId("brf-dday-card"))).toBe(true);
    const habits = screen.getByTestId("brf-habits-section");
    expect(habits.textContent).toContain(t("briefing.habits_section"));
    expect(habits.contains(screen.getByTestId("brf-habit-card"))).toBe(true);
    expect(screen.getByTestId("brf-habit-grid").contains(screen.getByTestId("brf-dday-card"))).toBe(false);
    // 목표 구역이 습관 구역보다 위
    expect(goals.compareDocumentPosition(habits) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 둘 다 한 카드(프레임) 안
    expect(screen.getByTestId("brf-habits").contains(goals)).toBe(true);
    expect(screen.getByTestId("brf-habits").contains(habits)).toBe(true);
  });

  it("목표가 없으면 구역 제목 없이 예전 그대로(습관만)", () => {
    renderCard(weekOf(row("p", "독서", [{ day: TODAY, scheduled: true, done: false }])));
    expect(screen.queryByTestId("brf-goals-section")).toBeNull();
    expect(screen.getByTestId("brf-habits-section").textContent).not.toContain(t("briefing.habits_section"));
  });

  it("길게 누르기·우클릭으로 편집 모달이 열린다", async () => {
    renderCard(weekOf(dday("d1", "시험", dayAfter(TODAY, 3))));
    fireEvent.contextMenu(screen.getByTestId("brf-dday-card"));
    const title = (await screen.findByTestId("habit-title-input")) as HTMLInputElement;
    expect(title.value).toBe("시험");
  });
});

describe("HabitsCard — 횟수형(하루 N회 이상/이하)", () => {
  /** 횟수형 행 — 오늘 횟수 count, 목표 target·dir·unit. done = 서버가 준 달성 여부. */
  const counting = (id: string, title: string, dir: "min" | "max", target: number, count: number, done: boolean, unit = "잔"): Row => {
    const r = row(id, title, [{ day: TODAY, scheduled: true, done, count }]);
    return { ...r, habit: { ...r.habit, count_target: target, count_dir: dir, count_unit: unit } };
  };
  const value = () => screen.getByTestId("brf-count-value").textContent;

  it("체크 칩 대신 [−] 5/8잔 [+] 스테퍼 — 0 에서는 − 가 막히고, 칩은 없다", () => {
    renderCard(weekOf(counting("w", "물", "min", 8, 5, false)));
    expect(value()).toBe("5/8잔");
    expect(screen.queryByTestId("brf-habit-card-toggle")).toBeNull();
    expect((screen.getByTestId("brf-count-dec") as HTMLButtonElement).disabled).toBe(false);
  });

  it("0 이면 − 비활성", () => {
    renderCard(weekOf(counting("w", "물", "min", 8, 0, false)));
    expect((screen.getByTestId("brf-count-dec") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("brf-count-inc") as HTMLButtonElement).disabled).toBe(false);
  });

  it("+ / − 는 같은 toggle 길로 count 절대값을 보낸다(done = 달성 여부 거울)", () => {
    const toggle = vi.fn(() => Promise.resolve());
    renderCard(weekOf(counting("w", "물", "min", 8, 7, false)), { toggle });
    fireEvent.click(screen.getByTestId("brf-count-inc"));
    expect(toggle).toHaveBeenLastCalledWith("w", TODAY, true, 8);
    fireEvent.click(screen.getByTestId("brf-count-dec"));
    expect(toggle).toHaveBeenLastCalledWith("w", TODAY, false, 6);
  });

  it("이하: 목표를 넘으면 위험색 클래스, 넘기 전엔 아님", () => {
    const { unmount } = renderCard(weekOf(counting("c", "커피", "max", 3, 3, true)));
    expect(screen.getByTestId("brf-habit-stepper").className).not.toContain("is-over");
    unmount();
    renderCard(weekOf(counting("c", "커피", "max", 3, 4, false)));
    expect(screen.getByTestId("brf-habit-stepper").className).toContain("is-over");
    expect(value()).toBe("4/3잔");
  });

  it("캡션: 목표 글자 + 오늘 진행, 이상을 채우면 met", () => {
    const { unmount } = renderCard(weekOf(counting("w", "물", "min", 8, 5, false)));
    expect(screen.getByTestId("brf-habit-goal").textContent).toBe(`${t("briefing.habit_count_goal_min", { n: 8, unit: "잔" })} · ${t("briefing.habit_count_today", { progress: "5/8잔" })}`);
    expect(screen.getByTestId("brf-habit-goal").dataset.met).toBeUndefined();
    unmount();
    renderCard(weekOf(counting("w", "물", "min", 8, 8, true)));
    expect(screen.getByTestId("brf-habit-goal").dataset.met).toBe("1");
  });

  it("낙관적 갱신 — + 로 목표를 채우면 오늘 칸이 바로 done, 서버가 아직이라고 하면 재조회로 되돌아온다", async () => {
    mockHist({ [TODAY]: [1, 0, 7] });
    const toggle = vi.fn(() => Promise.resolve());
    renderCard(weekOf(counting("w", "물", "min", 8, 7, false)), { toggle });
    await waitFor(() => expect(cellOf(TODAY).dataset.state).toBe("partial"));
    fireEvent.click(screen.getByTestId("brf-count-inc"));
    expect(cellOf(TODAY).dataset.state).toBe("done"); // 낙관적
    await waitFor(() => expect(cellOf(TODAY).dataset.state).toBe("partial")); // 서버(목)는 여전히 7
  });

  it("잔디: 이상 = 달성 done · 일부 partial(--fill 25~99) · 못한 날 missed, 이하 = 달성 done · 초과 over · 툴팁 둘째 줄", async () => {
    const d17 = "2026-10-17";
    const d18 = "2026-10-18";
    mockHist({ [d17]: [1, 1, 8], [d18]: [1, 0, 5], [TODAY]: [1, 0, 0] });
    const { unmount } = renderCard(weekOf(counting("w", "물", "min", 8, 0, false)));
    await waitFor(() => expect(cellOf(d17).dataset.state).toBe("done"));
    expect(cellOf(d18).dataset.state).toBe("partial");
    expect(cellOf(d18).style.getPropertyValue("--fill")).toBe(String(Math.round(25 + (75 * 5) / 8)));
    expect(cellOf(d18).dataset.tip).toContain(t("briefing.habit_count_tip_min", { count: 5, n: 8, unit: "잔" }));
    expect(cellOf(TODAY).dataset.state).toBe("open");
    unmount();
    mockHist({ [d17]: [1, 0, 4], [d18]: [1, 1, 0], [TODAY]: [1, 1, 2] });
    renderCard(weekOf(counting("c", "커피", "max", 3, 2, true)));
    await waitFor(() => expect(cellOf(d17).dataset.state).toBe("over"));
    expect(cellOf(d17).dataset.tip).toContain(t("briefing.habit_count_tip_over", { count: 4, n: 3, unit: "잔" }));
    expect(cellOf(d18).dataset.state).toBe("done");
    expect(cellOf(TODAY).dataset.state).toBe("done");
  });

  it("스테퍼에서 시작한 누름은 행 길게 누르기를 세지 않는다(체크형 칩과 같다)", () => {
    vi.useFakeTimers();
    renderCard(weekOf(counting("w", "물", "min", 8, 5, false)));
    fireEvent.pointerDown(screen.getByTestId("brf-count-value"), { button: 0, clientX: 10, clientY: 10 });
    expect(screen.getByTestId("brf-habit-card").getAttribute("data-pressing")).toBeNull();
    act(() => void vi.advanceTimersByTime(800));
    expect(screen.queryByTestId("modal-shell")).toBeNull();
    vi.useRealTimers();
  });

  it("n/m 머리: 이상 못 채우면 0/1, 이하는 초과하지 않으면 달성으로 센다", () => {
    const { unmount } = renderCard(weekOf(counting("w", "물", "min", 8, 5, false)));
    expect(screen.getByTestId("brf-habits").textContent).toContain("0/1");
    unmount();
    renderCard(weekOf(counting("c", "커피", "max", 3, 1, true)));
    expect(screen.getByTestId("brf-habits").textContent).toContain("1/1");
  });

  it("저녁 정리의 남은 습관: 이하는 갚을 몫이 아니라 안 뜨고, 이상은 뜨며 네모를 누르면 +1", () => {
    const toggle = vi.fn(() => Promise.resolve());
    render(<RemainingHabits week={weekOf(counting("w", "물", "min", 8, 5, false), counting("c", "커피", "max", 3, 5, false))} toggle={toggle} />);
    const list = screen.getByTestId("brf-recap-habits");
    expect(list.textContent).toContain("물");
    expect(list.textContent).not.toContain("커피");
    fireEvent.click(screen.getByTestId("brf-habit-today"));
    expect(toggle).toHaveBeenCalledWith("w", TODAY, false, 6);
  });
});

describe("OverdueCard", () => {
  const item: DueReminder = {
    note_id: "n1",
    title: "서류 제출",
    kind: "overdue",
    fire_at: "2026-10-18T09:00:00",
    related_date_id: null,
  };

  it("0건이면 칸 자체가 없다(로딩 중 포함)", () => {
    const { container } = render(<OverdueCard status="loading" items={[]} reload={() => {}} dismiss={vi.fn()} />);
    expect(container.innerHTML).toBe("");
  });

  it("✓ 는 그 알림을 끈다", () => {
    const dismiss = vi.fn(() => Promise.resolve());
    render(<OverdueCard status="ready" items={[item]} reload={() => {}} dismiss={dismiss} />);
    fireEvent.click(screen.getByTestId("brf-overdue-dismiss"));
    expect(dismiss).toHaveBeenCalledWith(item);
  });
});
