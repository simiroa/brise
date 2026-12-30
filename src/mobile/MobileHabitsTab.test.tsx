import { readFileSync } from "node:fs";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Habit, HabitHistory, HabitWeek, HabitWeekRow } from "../lib/commands.gen";
import type { QueueStatus } from "./syncQueue";

const mocks = vi.hoisted(() => ({
  toggle: vi.fn(async () => {}),
  reload: vi.fn(),
  notifyHabitsChanged: vi.fn(),
  patchDay: vi.fn(),
  histReload: vi.fn(),
  setHabitSkip: vi.fn(async () => {}),
  setHabitArchived: vi.fn(async () => {}),
  call: vi.fn(async () => ({})),
  callSilent: vi.fn(async () => ({ habits: [] as Habit[] })),
  showUndoToast: vi.fn(),
  dismissToast: vi.fn(),
  week: null as HabitWeek | null,
  history: null as HabitHistory | null,
}));

vi.mock("../stores/settings", () => {
  const state = { uiLang: "ko", activeWorkspaceId: "ws1", weekStart: "sunday" };
  const fn = (sel: (s: typeof state) => unknown) => sel(state);
  fn.getState = () => state;
  return { useSettingsStore: fn };
});

vi.mock("../briefing/hooks/useBriefingData", async (orig) => ({
  ...(await orig<typeof import("../briefing/hooks/useBriefingData")>()),
  useNow: () => new Date(2026, 11, 3, 10, 0, 0),
  useHabitWeek: () => ({ status: "ready", week: mocks.week, reload: mocks.reload, toggle: mocks.toggle }),
  useHabitRange: () => ({ status: "ready", history: mocks.history, reload: mocks.histReload, patchDay: mocks.patchDay }),
  notifyHabitsChanged: mocks.notifyHabitsChanged,
}));

vi.mock("../briefing/habitActions", () => ({
  setHabitSkip: mocks.setHabitSkip,
  setHabitArchived: mocks.setHabitArchived,
}));

vi.mock("../lib/invoke", () => ({
  call: mocks.call,
  callSilent: mocks.callSilent,
  emitNotice: vi.fn(),
}));

vi.mock("../lib/undo", () => ({
  showUndoToast: (...a: unknown[]) => { mocks.showUndoToast(...a); return 7; },
  dismissToast: mocks.dismissToast,
}));

import { MobileHabitsTab } from "./MobileHabitsTab";

/** 정의 수정 = 펼침 안 [수정](확정 후보). 잔디 줄을 눌러 펼치고 수정 버튼을 누른다. */
const openEdit = (id: string) => {
  const strip = screen.getByTestId(`habit-strip-${id}`);
  if (strip.getAttribute("aria-expanded") !== "true") fireEvent.click(strip);
  fireEvent.click(screen.getByTestId(`habit-edit-${id}`));
};
const longPress = (id: string) => {
  const hit = screen.getByTestId(`habit-strip-${id}`);
  fireEvent.pointerDown(hit, { clientX: 10, clientY: 10 });
  act(() => { vi.advanceTimersByTime(450); });
  fireEvent.pointerUp(hit);
};
/** 롱프레스 직후 따라오는 click 을 삼키는 플래그(lib/longPress)가 풀리도록 50ms+ 지난 뒤 */
const settle = () => act(() => { vi.advanceTimersByTime(100); });

const ST = (over: Partial<QueueStatus> = {}): QueueStatus => ({
  pending: 0,
  stuck: 0,
  hasConn: true,
  reachable: true,
  running: false,
  lastOkAt: Date.now(),
  lastTryAt: 0,
  lastError: null,
  ...over,
});

const makeHabit = (over: Partial<Habit>): Habit => ({
  id: "h1",
  workspace_id: "ws1",
  title: "독서",
  icon: "📚",
  hue: 190,
  weekday_mask: 0b1111111,
  time_of_day: "any",
  target_per_week: null,
  target_per_month: null,
  ends_on: null,
  starts_on: "2026-10-01",
  remind_at: null,
  remind_days_before: null,
  kind: "habit",
  count_target: null,
  count_dir: null,
  count_unit: null,
  count_period: null,
  position: 0,
  archived_at: null,
  created_at: "2026-10-01T00:00:00Z",
  ...over,
});

const makeRow = (habit: Habit, over: Partial<HabitWeekRow> = {}): HabitWeekRow => ({
  habit,
  days: [{ day: "2026-12-03", scheduled: true, done: false, count: 0 }],
  done_count: 0,
  scheduled_count: 1,
  rate: 0,
  streak: 5,
  lifetime_done: 20,
  lifetime_due: 25,
  lifetime_rate: 0.8,
  goal_done: 0,
  due_today: true,
  skipped_today: false,
  goal_days: [],
  ...over,
});

beforeEach(() => {
  mocks.toggle.mockClear();
  mocks.reload.mockClear();
  mocks.notifyHabitsChanged.mockClear();
  mocks.patchDay.mockClear();
  mocks.setHabitSkip.mockClear();
  mocks.setHabitArchived.mockClear();
  mocks.call.mockClear();
  mocks.callSilent.mockReset();
  mocks.callSilent.mockResolvedValue({
    habits: [makeHabit({ id: "ha1", title: "옛 습관", archived_at: "2026-11-20T00:00:00Z" })],
  });
  mocks.showUndoToast.mockClear();
  mocks.dismissToast.mockClear();

  const h1 = makeHabit({ id: "h1", title: "독서" });
  const h2 = makeHabit({ id: "h2", title: "물 마시기", icon: "💧", count_target: 8, count_dir: "min", count_unit: "잔" });
  const h3 = makeHabit({ id: "h3", title: "운동" });
  const g1 = makeHabit({ id: "g1", title: "자격증 시험", icon: "🎯", kind: "dday", ends_on: "2026-12-20" });

  mocks.week = {
    from: "2026-11-27",
    to: "2026-12-03",
    today: "2026-12-03",
    done_count: 1,
    scheduled_count: 2,
    rate: 0.5,
    rows: [
      makeRow(h1, { days: [{ day: "2026-12-03", scheduled: true, done: true, count: 1 }], due_today: true }),
      makeRow(h2, { days: [{ day: "2026-12-03", scheduled: true, done: false, count: 3 }], due_today: true }),
      // 건너뛴 습관 — due_today=false 이므로 오늘 n/m 분모에서 자동 제외
      makeRow(h3, { days: [{ day: "2026-12-03", scheduled: false, done: false, count: 0 }], due_today: false, skipped_today: true }),
      makeRow(g1, { days: [], due_today: false }),
    ],
  };

  mocks.history = {
    from: "2026-09-13",
    to: "2026-12-03",
    days: [{ day: "2026-12-02", scheduled: 1, done: 0, count: 0 }],
    periods: [],
    streak: 5,
  };
});

describe("MobileHabitsTab", () => {
  it("접힘에는 수정·통계·빠른 액션이 없다 — 이름·잔디 한 줄·완료(수치형은 ±)만, 길게 누르면 값 고치기 모달이 열린다", () => {
    vi.useFakeTimers();
    try {
      render(<MobileHabitsTab status={ST()} />);
      const card = screen.getByTestId("mobile-habit-h1");
      expect(screen.getByTestId("habit-exp-h1").getAttribute("data-open")).toBe("false");
      expect(card.querySelector(".mobile-habit-chips")).toBeNull();
      expect(card.querySelector(".mobile-habit-acts")).toBeNull();
      expect(card.querySelector(".mobile-row-title small")).toBeNull();
      expect(screen.getByTestId("habit-stepper-h2")).toBeTruthy();
      expect(screen.getByTestId("habit-strip-h1").getAttribute("aria-label")).toMatch(/long-press|Long-press|길게/i);
      longPress("h1");
      expect(screen.getByTestId("habit-value-modal")).toBeTruthy();
      settle();
      expect(screen.queryByTestId("mobile-habit-pc-hint")).toBeNull(); // 정의 편집 시트는 아니다
    } finally {
      vi.useRealTimers();
    }
  });

  it("한 번 값 고치기 모달을 열면 힌트 줄은 접힌다(기기별 localStorage)", () => {
    vi.useFakeTimers();
    try {
      localStorage.removeItem("brise_mobile_habit_edit_hint_seen");
      render(<MobileHabitsTab status={ST()} />);
      expect(screen.getByTestId("habits-edit-hint")).toBeTruthy();
      longPress("h1");
      settle();
      expect(screen.queryByTestId("habits-edit-hint")).toBeNull();
      expect(localStorage.getItem("brise_mobile_habit_edit_hint_seen")).toBe("1");
    } finally {
      vi.useRealTimers();
    }
  });

  it("항목(머리 영역)을 누르면 펼침/접힘(aria-expanded)이고 한 번에 하나만 펼친다 — 펼침 안에 큰 격자·통계 칩·수정·건너뛰기", () => {
    render(<MobileHabitsTab status={ST()} />);
    const s1 = screen.getByTestId("habit-strip-h1");
    const s2 = screen.getByTestId("habit-strip-h2");
    fireEvent.click(s1);
    expect(s1.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("habit-exp-h1").getAttribute("data-open")).toBe("true");
    expect(screen.getByTestId("habit-chips-h1").textContent).toMatch(/5/); // 연속
    expect(screen.getByTestId("habit-chips-h1").textContent).toContain("80%"); // 평생
    expect(screen.getByTestId("habit-12w-h1").querySelectorAll("[data-day]")).toHaveLength(42);
    expect(screen.getByTestId("habit-edit-h1")).toBeTruthy();
    expect(screen.getByTestId("habit-skip-h1")).toBeTruthy();
    fireEvent.click(s2);
    expect(s1.getAttribute("aria-expanded")).toBe("false");
    expect(s2.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(s2);
    expect(s2.getAttribute("aria-expanded")).toBe("false");
  });

  it("머리 영역 전체가 하나의 <button>(네이티브 Enter/Space)이고, 완료·± 는 그 안이 아닌 별개 버튼이다(중첩 인터랙티브 없음)", () => {
    render(<MobileHabitsTab status={ST()} />);
    const hit = screen.getByTestId("habit-strip-h1");
    expect(hit.tagName).toBe("BUTTON");
    expect(hit.querySelector("button")).toBeNull();
    expect(hit.contains(screen.getByTestId("habit-check-h1"))).toBe(false);
    expect(hit.contains(screen.getByTestId("habit-stepper-h2"))).toBe(false);
    const css = readFileSync("src/styles/mobileHabits.css", "utf-8");
    expect(css).toMatch(/\.mobile-habit-top \{\s*pointer-events: none;/); // 글자·여백은 눌림을 통과시켜 머리 전체가 펼침 버튼이 된다
    expect(css).toMatch(/\.mobile-habit-top \.mobile-habit-check,\s*\.mobile-habit-top \.mobile-habit-stepper \{[^}]*pointer-events: auto/);
  });

  it("완료·± 를 눌러도 펼침은 토글되지 않는다", () => {
    render(<MobileHabitsTab status={ST()} />);
    fireEvent.click(screen.getByTestId("habit-check-h1"));
    fireEvent.click(screen.getByTestId("habit-stepper-h2").querySelectorAll("button")[1]);
    expect(screen.getByTestId("habit-strip-h1").getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("habit-strip-h2").getAttribute("aria-expanded")).toBe("false");
  });

  it("롱프레스 뒤에 따라오는 click 은 펼침을 토글하지 않는다, 그냥 탭은 토글한다", () => {
    vi.useFakeTimers();
    try {
      render(<MobileHabitsTab status={ST()} />);
      longPress("h1");
      fireEvent.click(screen.getByTestId("habit-strip-h1"));
      expect(screen.getByTestId("habit-strip-h1").getAttribute("aria-expanded")).toBe("false");
      act(() => { vi.advanceTimersByTime(100); });
      fireEvent.click(screen.getByTestId("habit-strip-h1"));
      expect(screen.getByTestId("habit-strip-h1").getAttribute("aria-expanded")).toBe("true");
    } finally {
      vi.useRealTimers();
    }
  });

  it("펼친 뒤 머리 영역을 다시 누르면 접힌다 · 펼침 안 버튼과 큰 격자 칸 탭은 접힘으로 새지 않는다", () => {
    render(<MobileHabitsTab status={ST()} />);
    const hit = screen.getByTestId("habit-strip-h1");
    fireEvent.click(hit);
    fireEvent.click(screen.getByTestId("habit-skip-h1"));
    fireEvent.click(screen.getByTestId("habit-12w-cell-2026-12-02"));
    expect(hit.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(hit);
    expect(hit.getAttribute("aria-expanded")).toBe("false");
  });

  it("오늘 이미 기록된 습관(today_count > 0)은 건너뛰기(habit_skip) 버튼을 비활성화해 서버 검증 오류를 막는다", () => {
    render(<MobileHabitsTab status={ST()} />);
    fireEvent.click(screen.getByTestId("habit-strip-h2"));
    const skipBtn = screen.getByTestId("habit-skip-h2") as HTMLButtonElement;
    expect(skipBtn.disabled).toBe(true);
    fireEvent.click(skipBtn);
    expect(mocks.setHabitSkip).not.toHaveBeenCalled();
  });

  it("큰 격자: 요일 머리글 · 칸의 날짜 숫자 · 오늘 강조 · 미래 구분, 이전/다음 6주로 넘긴다", () => {
    render(<MobileHabitsTab status={ST()} />);
    fireEvent.click(screen.getByTestId("habit-strip-h1"));
    const g = screen.getByTestId("habit-12w-h1");
    expect(g.querySelectorAll(".mobile-month-dow span")).toHaveLength(7);
    expect(screen.getByTestId("habit-12w-cell-2026-12-02").textContent).toContain("2");
    expect(screen.getByTestId("habit-12w-cell-2026-12-03").className).toContain("is-today");
    expect((screen.getByTestId("habit-12w-cell-2026-12-05") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("habit-12w-cell-2026-12-05").className).toContain("is-future");
    expect(g.querySelector(".mobile-month-m")).toBeTruthy(); // 첫 칸 또는 1일에 월 표시
    expect((screen.getByTestId("habit-next-h1") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("habit-prev-h1"));
    expect(screen.queryByTestId("habit-12w-cell-2026-12-02")).toBeNull();
    expect((screen.getByTestId("habit-next-h1") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("habit-next-h1"));
    expect(screen.getByTestId("habit-12w-cell-2026-12-02")).toBeTruthy();
    expect(g.classList.contains("mobile-habit-month")).toBe(true);
    expect(g.classList.contains("mobile-month")).toBe(false);
    const css = readFileSync("src/styles/mobileHabits.css", "utf-8");
    expect(css).not.toMatch(/\.mobile-month\s*\{/);
  });

  it("오른쪽 컨트롤 칸(완료·건너뜀·쉬는 날·− n +)은 한 CSS 변수 폭 · 48px 높이로 고정돼 값·이름이 바뀌어도 폭이 같다", () => {
    const css = readFileSync("src/styles/mobileHabits.css", "utf-8");
    const rule = (sel: string) => css.match(new RegExp(`\n${sel.replace(/[.]/g, "\.")} \{([^}]*)\}`))![1];
    for (const sel of [".mobile-habit-check", ".mobile-habit-stepper"]) {
      expect(rule(sel)).toMatch(/width: var\(--habit-ctl-w\)/);
      expect(rule(sel)).toMatch(/min-height: 48px/);
      expect(rule(sel)).not.toMatch(/min-width:/); // 내용에 따라 늘어나지 않는다
    }
    expect(css).toMatch(/--habit-ctl-w: \d+px/);
    expect(css).toMatch(/\.mobile-habit-stepper b \{[^}]*overflow: hidden/); // 두 자리 값은 칸 안에서 잘린다, 칸이 커지지 않는다
    render(<MobileHabitsTab status={ST()} />);
    // 같은 오른쪽 칸: 수치형은 stepper, 비수치형은 check — 둘 다 .mobile-habit-top 의 마지막 자식이다
    for (const id of ["h1", "h2"]) {
      const top = screen.getByTestId(`mobile-habit-${id}`).querySelector(".mobile-habit-top")!;
      expect(top.lastElementChild!.matches(".mobile-habit-check, .mobile-habit-stepper")).toBe(true);
    }
  });

  it("습관 항목 사이에 구분선(--divider 1px)이 있다", () => {
    const css = readFileSync("src/styles/mobileHabits.css", "utf-8");
    expect(css).toMatch(/\.mobile-box > \.mobile-habit \+ \.mobile-habit \{\s*border-top: 1px solid var\(--divider\)/);
    render(<MobileHabitsTab status={ST()} />);
    expect(screen.getByTestId("habits-list").children.length).toBeGreaterThan(1);
  });

  it("[수정] 은 아이콘만(글자 없음)·aria-label 유지·48px, 액션 줄은 같은 높이·반경, 통계는 3열 카드", () => {
    render(<MobileHabitsTab status={ST()} />);
    fireEvent.click(screen.getByTestId("habit-strip-h1"));
    const edit = screen.getByTestId("habit-edit-h1");
    expect(edit.textContent).toBe("");
    expect(edit.getAttribute("aria-label")).toBeTruthy();
    expect(edit.querySelector("svg")).toBeTruthy();
    // 아이콘으로 표현되는 액션은 전부 글자 없이 아이콘 + aria-label(체크·± · 건너뛰기 · 건너뜀 풀기)
    for (const id of ["habit-check-h1", "habit-skip-h1", "habit-unskip-h3"]) {
      const el = screen.getByTestId(id);
      expect(el.textContent).toBe("");
      expect(el.getAttribute("aria-label")).toBeTruthy();
    }
    for (const b of screen.getByTestId("habit-stepper-h2").querySelectorAll("button")) {
      expect(b.textContent).toBe("");
      expect(b.querySelector("svg")).toBeTruthy();
    }
    // [수정]·[건너뛰기] 는 완료 컨트롤 바로 아래 한 줄(월 이동 줄)에 있다 — 펼침 본문 안에 따로 한 줄을 차지하지 않는다
    expect(edit.closest(".mobile-habit-strip")).toBeTruthy();
    expect(screen.getByTestId("habit-exp-h1").contains(edit)).toBe(false);
    const css = readFileSync("src/styles/mobileHabits.css", "utf8");
    expect(css).toMatch(/\.mobile-habit-chips \{[^}]*grid-template-columns: repeat\(3/);
    expect(css).toMatch(/\.mobile-habit-acts \{[^}]*width: var\(--habit-ctl-w\)/); // 완료·± 와 같은 컨트롤 열 폭
  });

  it("[수정] 버튼은 정의 편집 시트(MobileHabitSheet)를 연다", () => {
    render(<MobileHabitsTab status={ST()} />);
    openEdit("h1");
    expect(screen.getByTestId("mobile-habit-pc-hint")).toBeTruthy();
  });

  it("[오늘 건너뛰기]는 미완료 습관에서 setHabitSkip 한 길로 가고 notifyHabitsChanged 로 갱신한다", async () => {
    mocks.week!.rows[0] = makeRow(mocks.week!.rows[0].habit, {
      days: [{ day: "2026-12-03", scheduled: true, done: false, count: 0 }],
      due_today: true,
    });
    render(<MobileHabitsTab status={ST()} />);
    fireEvent.click(screen.getByTestId("habit-strip-h1"));
    fireEvent.click(screen.getByTestId("habit-skip-h1"));
    await waitFor(() => expect(mocks.setHabitSkip).toHaveBeenCalledWith("h1", "2026-12-03", true));
    expect(mocks.notifyHabitsChanged).toHaveBeenCalledTimes(1);
  });

  it("값 고치기 모달(수치형): 직접 입력한 횟수를 저장하면 habit_check 로 간다", async () => {
    vi.useFakeTimers();
    try {
      render(<MobileHabitsTab status={ST()} />);
      longPress("h2");
      settle();
    } finally {
      vi.useRealTimers();
    }
    fireEvent.change(screen.getByTestId("habit-value-input"), { target: { value: "7" } });
    fireEvent.click(screen.getByTestId("habit-value-save"));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("habit_check", { habit_id: "h2", day: "2026-12-03", done: true, count: 7 }));
    await waitFor(() => expect(screen.queryByTestId("habit-value-modal")).toBeNull());
    expect(mocks.notifyHabitsChanged).toHaveBeenCalled();
  });

  it("값 고치기 모달: 날짜를 바꾸고 0으로 저장 / 비수치형은 완료 토글 / 바꾸지 않으면 저장 호출이 없다", async () => {
    vi.useFakeTimers();
    try {
      render(<MobileHabitsTab status={ST()} />);
      longPress("h2");
      settle();
    } finally {
      vi.useRealTimers();
    }
    fireEvent.click(screen.getByTestId("habit-value-day-2026-12-02"));
    fireEvent.click(screen.getByTestId("habit-value-zero"));
    fireEvent.click(screen.getByTestId("habit-value-save"));
    // 그날 값이 이미 0 이므로 변경 없음 → 호출 없이 닫힌다
    await waitFor(() => expect(screen.queryByTestId("habit-value-modal")).toBeNull());
    expect(mocks.call).not.toHaveBeenCalledWith("habit_check", expect.anything());

    vi.useFakeTimers();
    try { longPress("h1"); settle(); } finally { vi.useRealTimers(); }
    expect(screen.getByTestId("habit-value-state").textContent).toMatch(/완료|Done/);
    fireEvent.click(screen.getByTestId("habit-value-toggle"));
    fireEvent.click(screen.getByTestId("habit-value-save"));
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("habit_check", { habit_id: "h1", day: "2026-12-03", done: false }));
  });

  it("화면에서 나가면(언마운트) 열린 모달·펼침이 남지 않고, prefers-reduced-motion 에서 전환이 꺼진다", () => {
    const { unmount } = render(<MobileHabitsTab status={ST()} />);
    fireEvent.click(screen.getByTestId("habit-strip-h1"));
    unmount();
    expect(document.querySelector("[data-testid=habit-value-modal]")).toBeNull();
    expect(document.querySelector("[data-testid=habit-exp-h1]")).toBeNull();
    const css = readFileSync("src/styles/mobileHabits.css", "utf-8");
    const rm = css.slice(css.indexOf("prefers-reduced-motion"));
    expect(rm).toMatch(/\.mobile-habit-exp[\s\S]*\.mobile-month-cell[\s\S]*transition: none/);
  });

  it("습관이 8개 이상이고 이름이 길어도 접힘 행은 이름 하나 + 완료 버튼 구조를 지킨다", () => {
    const long = "아주 아주 긴 이름의 습관입니다 정말로 길어서 한 줄에 다 들어가지 않아요".repeat(2);
    const rows = Array.from({ length: 9 }, (_, i) => makeRow(makeHabit({ id: `m${i}`, title: i === 0 ? long : `습관${i}` })));
    mocks.week = { ...mocks.week!, rows };
    render(<MobileHabitsTab status={ST()} />);
    expect(screen.getAllByTestId(/^habit-strip-m/)).toHaveLength(9);
    expect(screen.getByTestId("mobile-habit-m0").textContent).toContain(long);
    expect(screen.getByTestId("mobile-habit-m0").querySelector(".mobile-habit-chips")).toBeNull();
    expect(screen.getByTestId("habits-list").querySelectorAll(".mobile-habit-hit")).toHaveLength(9);
  });

  it("습관이 하나도 없으면 빈 상태를 보인다", () => {
    mocks.week = { ...mocks.week!, rows: [] };
    render(<MobileHabitsTab status={ST()} />);
    expect(screen.getByTestId("habits-empty")).toBeTruthy();
  });

  it("머리 줄에 오늘 n/m(건너뛴 습관 제외)을 표시하고 체크·횟수 스테퍼·건너뜀 풀기가 동작한다", async () => {
    render(<MobileHabitsTab status={ST()} />);

    // due_today 인 h1(완료), h2(미완료) 만 세어 1/2
    expect(screen.getByTestId("habits-head-stats").textContent).toContain("1/2");
    // 목표 카드 제목은 .mobile-box 밖에 위치(§44)
    expect(screen.getByTestId("goals-section-title").textContent).toBeTruthy();

    // 체크 토글
    fireEvent.click(screen.getByTestId("habit-check-h1"));
    expect(mocks.toggle).toHaveBeenCalledWith("h1", "2026-12-03", false);

    // 횟수 스테퍼 +1
    const stepper = screen.getByTestId("habit-stepper-h2");
    fireEvent.click(stepper.querySelectorAll("button")[1]);
    expect(mocks.toggle).toHaveBeenCalledWith("h2", "2026-12-03", false, 4);

    // 건너뜀 풀기
    fireEvent.click(screen.getByTestId("habit-unskip-h3"));
    await waitFor(() => expect(mocks.setHabitSkip).toHaveBeenCalledWith("h3", "2026-12-03", false));
  });

  it("펼친 큰 격자의 지난 날 칸을 누르면 그날 기록이 바뀐다(되돌리기 토스트)", async () => {
    render(<MobileHabitsTab status={ST()} />);
    fireEvent.click(screen.getByTestId("habit-strip-h1"));
    expect(screen.getByTestId("habit-12w-h1")).toBeTruthy();

    fireEvent.click(screen.getByTestId("habit-12w-cell-2026-12-02"));
    await waitFor(() =>
      expect(mocks.call).toHaveBeenCalledWith("habit_check", { habit_id: "h1", day: "2026-12-02", done: true }),
    );
    expect(mocks.patchDay).toHaveBeenCalledWith("2026-12-02", true);
    expect(mocks.showUndoToast).toHaveBeenCalled();
  });

  it("격자 칸: 체크형은 탭 = 완료, 롱프레스 = 해제 — 롱프레스 뒤 click 은 완료로 새지 않는다", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.history = { ...mocks.history!, days: [{ day: "2026-12-02", scheduled: 1, done: 1, count: 0 }] };
    render(<MobileHabitsTab status={ST()} />);
    fireEvent.click(screen.getByTestId("habit-strip-h1"));
    const cell = screen.getByTestId("habit-12w-cell-2026-12-02");
    expect(cell.getAttribute("aria-description")).toBe("탭하면 완료, 길게 누르면 해제");
    fireEvent.pointerDown(cell, { clientX: 5, clientY: 5 });
    act(() => { vi.advanceTimersByTime(450); });
    fireEvent.pointerUp(cell);
    fireEvent.click(cell); // 롱프레스 직후 따라오는 click — 삼켜진다
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("habit_check", { habit_id: "h1", day: "2026-12-02", done: false }));
    expect(mocks.call).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("habit-strip-h1").getAttribute("aria-expanded")).toBe("true"); // 접힘 토글로 새지 않음
    vi.useRealTimers();
  });

  it("격자 칸(횟수형): 탭 +1 · 롱프레스 −1 · 0 아래로 안 내려가고 목표 초과도 센다 · 연타는 알림 하나로 합쳐 +N", async () => {
    mocks.history = { ...mocks.history!, days: [{ day: "2026-12-02", scheduled: 1, done: 1, count: 10 }] };
    render(<MobileHabitsTab status={ST()} />);
    fireEvent.click(screen.getByTestId("habit-strip-h2"));
    const cell = screen.getByTestId("habit-12w-cell-2026-12-02");
    expect(cell.querySelector(".mobile-month-v")?.textContent).toBe("10");
    fireEvent.click(cell);
    fireEvent.click(cell);
    fireEvent.click(cell);
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(3));
    expect((mocks.call.mock.calls as unknown as [string, { count: number }][]).map((c) => c[1].count)).toEqual([11, 12, 13]); // 순서대로 쓴다
    expect(mocks.dismissToast).toHaveBeenCalledTimes(2); // 앞 알림은 닫고
    const calls = mocks.showUndoToast.mock.calls as unknown as [string, () => unknown][];
    const last = calls[calls.length - 1];
    expect(last[0]).toContain("+3");
    // 되돌리기 = 연타 전 값(10)
    mocks.call.mockClear();
    await act(async () => { await (last[1] as () => unknown)(); });
    await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("habit_check", { habit_id: "h2", day: "2026-12-02", done: true, count: 10 }));
  });

  it("격자 칸(횟수형): 0 에서 롱프레스해도 음수가 되지 않고, 미래 칸은 눌리지 않으며, 키보드 Backspace 는 −1", async () => {
    mocks.history = { ...mocks.history!, days: [{ day: "2026-12-02", scheduled: 1, done: 0, count: 0 }] };
    render(<MobileHabitsTab status={ST()} />);
    fireEvent.click(screen.getByTestId("habit-strip-h2"));
    const cell = screen.getByTestId("habit-12w-cell-2026-12-02");
    fireEvent.keyDown(cell, { key: "Backspace" });
    expect(mocks.call).not.toHaveBeenCalled();
    fireEvent.click(cell); // 쓰기가 끝나기 전 연속 입력 — 낙관 값(1)에서 −1
    fireEvent.keyDown(cell, { key: "Backspace" });
    fireEvent.keyDown(cell, { key: "Backspace" }); // 0 아래로는 안 간다
    await waitFor(() => expect(mocks.call).toHaveBeenLastCalledWith("habit_check", { habit_id: "h2", day: "2026-12-02", done: false, count: 0 }));
    expect((screen.getByTestId("habit-12w-cell-2026-12-05") as HTMLButtonElement).disabled).toBe(true);
  });

  it("격자 칸: 쓰기가 실패하면 서버 값으로 되돌린다(reload)", async () => {
    render(<MobileHabitsTab status={ST()} />);
    fireEvent.click(screen.getByTestId("habit-strip-h1"));
    mocks.call.mockRejectedValueOnce(new Error("x"));
    fireEvent.click(screen.getByTestId("habit-12w-cell-2026-12-02"));
    await waitFor(() => expect(mocks.histReload).toHaveBeenCalled());
  });

  it("추가 시트에서 습관을 만들고, 편집 시트에서 보관할 수 있다(삭제·초기화는 노출 안 함)", async () => {
    render(<MobileHabitsTab status={ST()} />);

    // 추가 시트
    fireEvent.click(screen.getByTestId("habits-open-add"));
    fireEvent.change(screen.getByTestId("mobile-habit-title"), { target: { value: "명상" } });
    fireEvent.click(screen.getByTestId("mobile-habit-save"));
    await waitFor(() =>
      expect(mocks.call).toHaveBeenCalledWith(
        "habit_create",
        expect.objectContaining({ workspace_id: "ws1", title: "명상" }),
      ),
    );

    // 편집 시트 열기 → PC 전용 안내 확인 + 보관 클릭
    openEdit("h1");
    expect(screen.getByTestId("mobile-habit-pc-hint")).toBeTruthy();
    fireEvent.click(screen.getByTestId("mobile-habit-archive"));
    await waitFor(() => expect(mocks.setHabitArchived).toHaveBeenCalledWith("h1", true));
    expect(mocks.showUndoToast).toHaveBeenCalled();
  });

  it("보관함 하위 화면에서 보관된 습관을 되살린다", async () => {
    render(<MobileHabitsTab status={ST()} />);
    fireEvent.click(screen.getByTestId("habits-open-archive"));
    await waitFor(() => expect(screen.getByTestId("habit-archived-ha1")).toBeTruthy());

    fireEvent.click(screen.getByTestId("habit-restore-ha1"));
    await waitFor(() => expect(mocks.setHabitArchived).toHaveBeenCalledWith("ha1", false));
    expect(mocks.showUndoToast).toHaveBeenCalled();
  });

  it("오프라인이면 이유 안내 문구를 표시한다", () => {
    render(<MobileHabitsTab status={ST({ reachable: false })} />);
    expect(screen.getByTestId("habits-offline")).toBeTruthy();
  });

  it("건너뜀 풀기와 시트 저장·보관은 notifyHabitsChanged 한 길로만 갱신하고 reload 를 중복 호출하지 않는다(결함 7c)", async () => {
    render(<MobileHabitsTab status={ST()} />);

    // 건너뜀 풀기
    fireEvent.click(screen.getByTestId("habit-unskip-h3"));
    await waitFor(() => expect(mocks.notifyHabitsChanged).toHaveBeenCalledTimes(1));
    expect(mocks.reload).not.toHaveBeenCalled();

    // 시트 저장
    fireEvent.click(screen.getByTestId("habits-open-add"));
    fireEvent.change(screen.getByTestId("mobile-habit-title"), { target: { value: "스트레칭" } });
    fireEvent.click(screen.getByTestId("mobile-habit-save"));
    await waitFor(() => expect(mocks.notifyHabitsChanged).toHaveBeenCalledTimes(2));
    expect(mocks.reload).not.toHaveBeenCalled();

    // 편집 시트 보관
    openEdit("h1");
    fireEvent.click(screen.getByTestId("mobile-habit-archive"));
    await waitFor(() => expect(mocks.notifyHabitsChanged).toHaveBeenCalledTimes(3));
    expect(mocks.reload).not.toHaveBeenCalled();
  });
});
