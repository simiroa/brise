import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { useSettingsStore } from "../../../stores/settings";
import { folderColorCss } from "../../../lib/ui";
import { dayAfter, monthBounds } from "../../../briefing/hooks/useBriefingData";
import { invalidate } from "../../../briefing/requestCache";
import { emitNotice } from "../../../lib/invoke";
import { HabitsEditor } from "./HabitsEditor";
import { formFromHabit, toPayload } from "./HabitForm";
import { BriefBlocksSection, blockForAnchor } from "./BriefBlocksSection";
import { SettingsAnchorContext, anchorId } from "../settingsAnchor";
import { ScheduleWhenSection } from "./ScheduleWhenSection";
import { isoLocal } from "../../../lib/dateUtils";

const callMock = vi.fn();
vi.mock("../../../lazySurfaces", async (orig) => ({
  ...(await orig<typeof import("../../../lazySurfaces")>()),
  EmojiGrid: ({ onPick }: { onPick: (g: string) => void }) => <button data-testid="emoji-pick-stub" onClick={() => onPick("📚")} />,
}));
vi.mock("../../../lib/invoke", () => ({
  call: (...args: unknown[]) => callMock(...args),
  callSilent: (...args: unknown[]) => callMock(...args),
  emitNotice: vi.fn(),
  registerFlush: vi.fn(),
  flushAll: vi.fn().mockResolvedValue(undefined),
}));

const habit = (id: string, title: string, mask = 127) => ({
  id, workspace_id: "w1", title, icon: null, hue: null, weekday_mask: mask, position: 0, archived_at: null, created_at: "", time_of_day: "any", target_per_week: null as number | null, target_per_month: null as number | null, ends_on: null as string | null, remind_at: null as string | null, kind: "habit",
});

function mockHabits(habits: unknown[], overrides: Record<string, () => Promise<unknown>> = {}) {
  callMock.mockReset().mockImplementation((cmd: string) => {
    if (overrides[cmd]) return overrides[cmd]();
    if (cmd === "habit_list") return Promise.resolve({ habits });
    return Promise.resolve({ ok: true });
  });
}

/** 아이콘 입력은 아이콘 버튼의 팝오버 안에 있다 — 닫혀 있으면 먼저 연다. */
const setIcon = (value: string) => {
  if (!screen.queryByTestId("habit-icon-input")) fireEvent.click(screen.getByTestId("habit-icon-btn"));
  fireEvent.change(screen.getByTestId("habit-icon-input"), { target: { value } });
};

/** 폼의 묶음 컨트롤 — 유형·주기·기간은 세그먼트, 이상/이하는 토글 칩이다(드롭다운이 아니다). 옛 openSelect 호출 이름을 그대로 받는다. */
const pressed = (id: string) => { const e = screen.getByTestId(id); return e.getAttribute("aria-pressed") === "true" || e.getAttribute("aria-checked") === "true"; };
const openSelect = (testid: string, name: string) => {
  const click = (id: string) => fireEvent.click(screen.getByTestId(id));
  if (testid === "habit-kind") return click(name === "D-day" ? "habit-kind-dday" : "habit-kind-check");
  if (testid === "habit-goal-mode") return click(name === "Weekly" ? "habit-cycle-week" : name === "Monthly" ? "habit-cycle-month" : "habit-cycle-daily");
  if (testid === "habit-period") return click(name === "Set period" ? "habit-period-set" : "habit-period-none");
  if (testid === "habit-dir") {
    if (pressed("habit-dir") !== (name === "At most")) click("habit-dir");
    return;
  }
  fireEvent.click(screen.getByTestId(testid));
  fireEvent.click(screen.getByRole("option", { name }));
};
/** 두 줄 폼의 컨트롤 도우미 — 유형(체크|D-day) · 주기(일간/주간/월간) · 조건(이상/이하) · 기간(무기한/기간 설정). */
const setPeriod = (name: "Set period" | "No end") => openSelect("habit-period", name);
const openQuick = () => fireEvent.click(screen.getByTestId("habit-ends-quick"));
/** 옛 합친 값 이름으로 고른다 — D-day 는 유형, "N× a day …" 는 일간 + 이상/이하 + N=8(횟수형), 나머지는 체크(주기). */
const pickType = (name: string) => {
  if (name === "D-day") return openSelect("habit-kind", "D-day");
  if (!pressed("habit-kind-check")) openSelect("habit-kind", "Check");
  if (name.startsWith("N× a day")) {
    openSelect("habit-goal-mode", "Daily");
    openSelect("habit-dir", name.endsWith("more") ? "At least" : "At most");
    return fireEvent.change(screen.getByTestId("habit-count-n"), { target: { value: "8" } });
  }
  if (name === "Weekdays") {
    openSelect("habit-goal-mode", "Daily");
    return fireEvent.click(screen.getByTestId("habit-weekdays-btn"));
  }
  return openSelect("habit-goal-mode", name === "Every day" ? "Daily" : name === "N× per week" ? "Weekly" : "Monthly");
};

describe("HabitsEditor", () => {
  // 주기 Select — 옛 이름(Weekdays/N× per week/N× per month)을 새 주기로 옮긴다(요일 반복은 일간 옆 팝오버).
  const pickMode = (name: string) => {
    const cycle = name === "N× per week" ? "Weekly" : name === "N× per month" ? "Monthly" : "Daily";
    openSelect("habit-goal-mode", cycle);
    if (name === "Weekdays") fireEvent.click(screen.getByTestId("habit-weekdays-btn"));
  };
  const lastCreate = () => callMock.mock.calls.filter((c) => c[0] === "habit_create").pop()![1];
  beforeEach(() => useSettingsStore.setState({ uiLang: "en" } as any));

  it("rejects an empty title without calling habit_create", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    expect(await screen.findByTestId("habit-form-error")).toBeTruthy();
    expect(callMock).not.toHaveBeenCalledWith("habit_create", expect.anything());
  });

  it("creates a habit with the chosen weekday mask", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "운동" } });
    setIcon({ target: { value: "⭐" } }.target.value);
    pickMode("Weekdays"); // 요일 칩은 일간 옆 팝오버 안에 있다
    fireEvent.click(screen.getByTestId("habit-weekday-6")); // 일 해제
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith("habit_create", { title: "운동", icon: "⭐", weekday_mask: 0b0111111, time_of_day: "any" }),
    );
  });

  // B2(PLAN-2026-12-02): 시간대는 이제 고친다 — 기본 '언제나', 고르면 그 값을 보낸다.
  it("the time-of-day row sends the picked value (default 'any')", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    expect(pressed("habit-time-any")).toBe(true);
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "스트레칭" } });
    fireEvent.click(screen.getByTestId("habit-time-morning"));
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ title: "스트레칭", time_of_day: "morning" })));
  });

  // B2: 보관 = 확인창 없이 habit_set_archived + 되돌리기 토스트, 보관함 줄의 [되살리기] = 같은 명령 false.
  it("archive from the edit form, then restore from the archive list", async () => {
    const stored = { ...habit("h1", "독서"), icon: "📚" };
    const old = { ...habit("h2", "영어"), archived_at: "2026-11-01T00:00:00Z" };
    mockHabits([stored], { habit_list_archived: () => Promise.resolve({ habits: [old] }) });
    render(<HabitsEditor />);
    expect(await screen.findByTestId("habit-archived-row-h2")).toBeTruthy();
    fireEvent.click(screen.getByTestId("habit-edit-h1"));
    fireEvent.click(screen.getByTestId("habit-archive-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_set_archived", { id: "h1", archived: true }));
    await waitFor(() => expect(screen.queryByTestId("habit-form-save-btn")).toBeNull());
    fireEvent.click(screen.getByTestId("habit-restore-h2"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_set_archived", { id: "h2", archived: false }));
  });

  // B3: [오늘 건너뛰기]는 날마다 하는 습관의 고치기 모달에만, 누르면 habit_skip(오늘, true) 후 닫힌다.
  it("skip today: daily habits only, sends habit_skip for today", async () => {
    const daily = { ...habit("h1", "독서"), icon: "📚" };
    const weekly = { ...habit("h2", "운동"), icon: "🏃", target_per_week: 3 };
    mockHabits([daily, weekly]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-edit-h2"));
    expect(screen.queryByTestId("habit-skip-btn")).toBeNull();
    fireEvent.click(screen.getByTestId("modal-close-btn"));
    fireEvent.click(await screen.findByTestId("habit-edit-h1"));
    fireEvent.click(screen.getByTestId("habit-skip-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_skip", { habit_id: "h1", day: isoLocal(new Date()), skipped: true }));
    await waitFor(() => expect(screen.queryByTestId("habit-form-save-btn")).toBeNull());
  });

  it("has no time-of-day control (create sends 'any'); weekday chips live in the popover next to the daily cycle; the period is its own row", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    expect(screen.queryByTestId("habit-time-select")).toBeNull();
    expect(screen.queryByTestId("habit-weekday-0")).toBeNull(); // 기본 — 칩은 팝오버 안(닫힘)
    expect(screen.getByTestId("habit-row-identity").contains(screen.getByTestId("habit-icon-btn"))).toBe(true);
    expect(screen.getByTestId("habit-row-identity").contains(screen.getByTestId("habit-title-input"))).toBe(true);
    expect(screen.getByTestId("habit-row-identity").contains(screen.getByTestId("habit-remind-btn"))).toBe(false); // 알림은 자기 줄(ReminderField)
    expect(screen.getByTestId("habit-row-remind").contains(screen.getByTestId("habit-remind-btn"))).toBe(true);
    expect(screen.getByTestId("habit-row-ends").contains(screen.getByTestId("habit-period-none"))).toBe(true);
    // 그룹: [유형][주기][요일 버튼] / [− N + 회 이상|이하] / [기간][🔔] — 각각 한 줄 컨테이너
    const typeRow = screen.getByTestId("habit-row-type");
    for (const id of ["habit-kind-check", "habit-cycle-daily", "habit-weekdays-btn"]) expect(typeRow.contains(screen.getByTestId(id))).toBe(true);
    const goalRow = screen.getByTestId("habit-row-goal");
    for (const id of ["habit-dir", "habit-count-n", "habit-n-dec", "habit-n-inc"]) expect(goalRow.contains(screen.getByTestId(id))).toBe(true);
    for (const r of [typeRow, goalRow, screen.getByTestId("habit-row-ends")]) expect(r.className).toContain("form-row");
    fireEvent.click(screen.getByTestId("habit-weekdays-btn"));
    expect(screen.getByTestId("habit-weekday-0").parentElement!.children).toHaveLength(7);
    const actions = screen.getByTestId("habit-row-actions");
    expect(actions.contains(screen.getByTestId("habit-period-none"))).toBe(false);
    expect(screen.queryByTestId("habit-form-save-more-btn")).toBeNull(); // "저장하고 하나 더"는 없앴다
    expect(actions.contains(screen.getByTestId("habit-form-save-btn"))).toBe(true);
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "명상" } });
    setIcon("🧘");
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ title: "명상", icon: "🧘", weekday_mask: 127, time_of_day: "any" })),
    );
  });

  it("the bell chip: off by default, on = default 21:00 + a time input; sends remind_at; click the bell to turn it off (omitted)", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "약" } });
    setIcon("💊");
    // 🔔 + 시각은 한 덩어리 — 꺼져 있으면 🔔만, 켜면 시각 칸이 붙는다
    expect(screen.queryByTestId("habit-remind-input")).toBeNull();
    fireEvent.click(screen.getByTestId("habit-remind-btn"));
    const time = screen.getByTestId("habit-remind-input") as HTMLInputElement;
    expect(screen.getByTestId("habit-row-remind").contains(time)).toBe(true);
    expect(time.value).toBe("21:00");
    fireEvent.change(time, { target: { value: "08:30" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ title: "약", remind_at: "08:30" })));
    callMock.mockClear();
    fireEvent.click(screen.getByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "물" } });
    setIcon("💧");
    fireEvent.click(screen.getByTestId("habit-remind-btn")); // 켰다가
    fireEvent.click(screen.getByTestId("habit-remind-btn")); // 벨을 눌러 끈다
    expect(screen.queryByTestId("habit-remind-input")).toBeNull();
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.anything()));
    expect(lastCreate().remind_at).toBeUndefined();
  });

  it("the icon popover sets icon and color (hue) together", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "그림" } });
    expect(screen.queryByTestId("habit-icon-input")).toBeNull(); // 팝오버는 닫혀 있다
    fireEvent.click(screen.getByTestId("habit-icon-btn"));
    fireEvent.change(screen.getByTestId("habit-icon-input"), { target: { value: "🎨" } });
    fireEvent.click(screen.getByTestId("habit-color-280"));
    expect(screen.getByTestId("habit-icon-btn").textContent).toContain("🎨");
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ icon: "🎨", hue: 280 })));
  });

  it("sends the trimmed icon and the chosen color swatch on create", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "독서" } });
    setIcon({ target: { value: "⭐" } }.target.value);
    setIcon({ target: { value: " 📚 " } }.target.value);
    expect(screen.getByTestId("habit-color-auto").getAttribute("aria-checked")).toBe("true"); // 기본 = 자동
    fireEvent.click(screen.getByTestId("habit-color-190"));
    expect(screen.getByTestId("habit-color-190").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("habit-color-auto").getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith("habit_create", { title: "독서", weekday_mask: 127, icon: "📚", hue: 190, time_of_day: "any" }),
    );
  });

  it("no icon picked: no warning — the kind's default glyph is shown and sent; picking overrides; changing the kind swaps the default", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "걷기" } });
    expect(screen.getByTestId("habit-icon-glyph").textContent).toBe("✅"); // 체크
    pickType("N× a day or more");
    expect(screen.getByTestId("habit-icon-glyph").textContent).toBe("🔢"); // 횟수
    pickType("D-day");
    expect(screen.getByTestId("habit-icon-glyph").textContent).toBe("📅"); // D-day
    pickType("Every day");
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ title: "걷기", icon: "✅" })));
    expect(screen.queryByTestId("habit-form-error")).toBeNull();
  });

  it("each kind sends its default icon when none was picked; a picked icon wins over a later kind change", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    const lastIcon = () => callMock.mock.calls.filter((c) => c[0] === "habit_create").pop()![1].icon;
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "횟수" } });
    pickType("N× a day or fewer");
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(lastIcon()).toBe("🔢"));
    callMock.mockClear();
    fireEvent.click(screen.getByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "시험" } });
    pickType("D-day");
    fireEvent.change(screen.getByTestId("habit-ends-input"), { target: { value: "2099-01-01" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(lastIcon()).toBe("📅"));
    callMock.mockClear();
    fireEvent.click(screen.getByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "책" } });
    setIcon("📚");
    pickType("D-day");
    expect(screen.getByTestId("habit-icon-glyph").textContent).toBe("📚");
    pickType("Every day");
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(lastIcon()).toBe("📚"));
  });

  it("auto color sends no hue", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "걷기" } });
    setIcon({ target: { value: "🚶" } }.target.value);
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.anything()));
    const args = callMock.mock.calls.find((c) => c[0] === "habit_create")![1];
    expect(args.icon).toBe("🚶");
    expect(args.hue).toBeUndefined();
  });


  it("goal mode 'N× a week': N select offers 1..(selected weekdays); sends target_per_week (+ ends_on), month stays empty", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "달리기" } });
    setIcon({ target: { value: "🏃" } }.target.value);
    expect(pressed("habit-cycle-daily")).toBe(true); // 기본 = 일간
    pickMode("N× per week");
    fireEvent.change(screen.getByTestId("habit-count-n"), { target: { value: "9" } });
    expect((screen.getByTestId("habit-count-n") as HTMLInputElement).value).toBe("7"); // 상한 = 고른 요일 수(7)
    expect((screen.getByTestId("habit-n-inc") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("habit-count-n"), { target: { value: "3" } });
    setPeriod("Set period");
    fireEvent.change(screen.getByTestId("habit-ends-input"), { target: { value: "2026-12-31" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.anything()));
    expect(lastCreate()).toMatchObject({ title: "달리기", icon: "🏃", weekday_mask: 127, target_per_week: 3, ends_on: "2026-12-31" });
    expect(lastCreate().target_per_month).toBeUndefined();
  });

  it("goal mode 'N× a month': N is 1..31 and sends target_per_month only; switching back clears it", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "독서" } });
    setIcon({ target: { value: "📚" } }.target.value);
    pickMode("N× per month");
    fireEvent.change(screen.getByTestId("habit-count-n"), { target: { value: "40" } });
    expect((screen.getByTestId("habit-count-n") as HTMLInputElement).value).toBe("28"); // min(31, 7일 × 4)
    fireEvent.change(screen.getByTestId("habit-count-n"), { target: { value: "12" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.anything()));
    expect(lastCreate().target_per_month).toBe(12);
    expect(lastCreate().target_per_week).toBeUndefined();
    // 방식을 바꾸면 다른 쪽 필드는 안 간다: 주 → 요일 지정
    callMock.mockClear();
    fireEvent.click(screen.getByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "걷기" } });
    setIcon({ target: { value: "🚶" } }.target.value);
    pickMode("N× per week");
    pickMode("Every day");
    expect(pressed("habit-cycle-daily")).toBe(true);
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.anything()));
    expect(lastCreate().target_per_week).toBeUndefined();
    expect(lastCreate().target_per_month).toBeUndefined();
  });

  it("the deadline can be cleared; no deadline sends no ends_on", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "걷기" } });
    setIcon({ target: { value: "🚶" } }.target.value);
    setPeriod("Set period"); // 기간 설정 → 날짜 입력
    fireEvent.change(screen.getByTestId("habit-ends-input"), { target: { value: "2026-12-31" } });
    setPeriod("No end");
    expect(screen.queryByTestId("habit-ends-input")).toBeNull(); // 다시 무기한
    expect(pressed("habit-period-none")).toBe(true);
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.anything()));
    expect(lastCreate().ends_on).toBeUndefined();
  });

  it("weekly N is clamped to the selected-day count carried over from the 'Weekdays' type", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "수영" } });
    setIcon({ target: { value: "🏊" } }.target.value);
    pickMode("Weekdays");
    for (const bit of [6, 5, 4]) fireEvent.click(screen.getByTestId("habit-weekday-" + bit)); // 7일 → 4일
    pickMode("N× per week");
    expect(screen.queryByTestId("habit-weekdays-btn")).toBeNull(); // 주 N회에서는 요일 버튼을 숨긴다(저장된 요일은 그대로 지닌다)
    fireEvent.change(screen.getByTestId("habit-count-n"), { target: { value: "9" } });
    expect((screen.getByTestId("habit-count-n") as HTMLInputElement).value).toBe("4"); // 고른 요일 수가 상한
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ weekday_mask: 0b0001111, target_per_week: 4 })));
  });

  it("monthly N is capped at min(31, weekdays × 4)", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "독서" } });
    setIcon("📚");
    pickMode("Weekdays");
    for (const bit of [3, 4, 5, 6]) fireEvent.click(screen.getByTestId("habit-weekday-" + bit)); // 3일 → 상한 12
    pickMode("N× per month");
    fireEvent.change(screen.getByTestId("habit-count-n"), { target: { value: "40" } });
    expect((screen.getByTestId("habit-count-n") as HTMLInputElement).value).toBe("12"); // 3일 → 상한 12
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ weekday_mask: 0b0000111, target_per_month: 12 })));
  });

  it("retro note: only when editing and the goal mode / N / weekdays differ from the saved values", async () => {
    mockHabits([{ ...habit("h1", "달리기"), icon: "🏃", target_per_week: 3 }]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-edit-h1"));
    expect(screen.queryByTestId("habit-retro-note")).toBeNull();
    pickMode("N× per month"); // 방식 변경
    expect(screen.getByTestId("habit-retro-note").textContent).toContain("recalculates");
    pickMode("N× per week"); // 되돌리면 사라진다
    expect(screen.queryByTestId("habit-retro-note")).toBeNull();
    pickMode("Every day");
    expect(screen.getByTestId("habit-retro-note")).toBeTruthy();
  });

  it("retro note never shows on the add form", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    pickMode("N× per week");
    pickMode("Weekdays");
    fireEvent.click(screen.getByTestId("habit-weekday-6"));
    expect(screen.queryByTestId("habit-retro-note")).toBeNull();
  });

  describe("deadline field (text input — no native date picker)", () => {
    const openAdd = async () => {
      mockHabits([]);
      render(<HabitsEditor />);
      fireEvent.click(await screen.findByTestId("habit-add-btn"));
      fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "달리기" } });
      setIcon("🏃");
      setPeriod("Set period");
      return screen.getByTestId("habit-ends-input") as HTMLInputElement;
    };
    afterEach(() => vi.useRealTimers());

    it("no native date input anywhere in the briefing settings form", async () => {
      await openAdd();
      expect(document.querySelector('input[type="date"]')).toBeNull();
    });

    it.each([
      ["2999-03-05", "2999-03-05"],
      ["2999.3.5", "2999-03-05"],
      ["29990305", "2999-03-05"],
    ])("typed %s is normalised to %s and saved as ends_on (decided on blur)", async (typed, iso) => {
      const input = await openAdd();
      fireEvent.change(input, { target: { value: typed } });
      expect(input.getAttribute("aria-invalid")).toBeNull(); // 타이핑 중에는 검사하지 않는다
      fireEvent.blur(input);
      expect(input.value).toBe(iso);
      fireEvent.click(screen.getByTestId("habit-form-save-btn"));
      await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ ends_on: iso })));
    });

    it("an invalid calendar date or a past date blocks saving, keeps the input and shows a message", async () => {
      const input = await openAdd();
      fireEvent.change(input, { target: { value: "2999-02-30" } });
      fireEvent.keyDown(input, { key: "Enter" }); // Enter 로도 확정
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(screen.getByTestId("habit-ends-error").textContent).toContain("YYYY-MM-DD");
      fireEvent.click(screen.getByTestId("habit-form-save-btn"));
      expect(callMock).not.toHaveBeenCalledWith("habit_create", expect.anything());
      expect(input.value).toBe("2999-02-30");
      fireEvent.change(input, { target: { value: "2000-01-01" } });
      fireEvent.blur(input);
      expect(screen.getByTestId("habit-ends-error").textContent).toContain("later");
      fireEvent.click(screen.getByTestId("habit-form-save-btn")); // 블러 없이 바로 저장해도 막힌다
      expect(callMock).not.toHaveBeenCalledWith("habit_create", expect.anything());
      fireEvent.change(input, { target: { value: "2999-01-01" } });
      expect(screen.queryByTestId("habit-ends-error")).toBeNull();
    });

    it("quick chips fill dates relative to the local today (month end clamped)", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 0, 31, 12, 0, 0)); // 2026-01-31 로컬
      const input = await openAdd();
      openQuick();
      fireEvent.click(screen.getByTestId("habit-ends-quick-1w"));
      expect(input.value).toBe("2026-02-07");
      openQuick();
      fireEvent.click(screen.getByTestId("habit-ends-quick-1m"));
      expect(input.value).toBe("2026-02-28");
      openQuick();
      fireEvent.click(screen.getByTestId("habit-ends-quick-3m"));
      expect(input.value).toBe("2026-04-30");
      fireEvent.click(screen.getByTestId("habit-form-save-btn"));
      await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ ends_on: "2026-04-30" })));
    });

    it("clear removes ends_on (nothing sent)", async () => {
      const input = await openAdd();
      fireEvent.change(input, { target: { value: "2999-03-05" } });
      fireEvent.blur(input);
      setPeriod("No end");
      expect(screen.queryByTestId("habit-ends-input")).toBeNull();
      fireEvent.click(screen.getByTestId("habit-form-save-btn"));
      await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.anything()));
      expect(callMock.mock.calls.find((c) => c[0] === "habit_create")![1].ends_on).toBeUndefined();
    });

    it("an already-ended habit shows its past deadline as-is and saves untouched", async () => {
      mockHabits([{ ...habit("h1", "독서"), icon: "📚", ends_on: "2000-01-05" }]);
      render(<HabitsEditor />);
      fireEvent.click(await screen.findByTestId("habit-edit-h1"));
      expect((screen.getByTestId("habit-ends-input") as HTMLInputElement).value).toBe("2000-01-05");
      fireEvent.click(screen.getByTestId("habit-form-save-btn"));
      await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_update", expect.objectContaining({ id: "h1", ends_on: "2000-01-05" })));
    });
  });

  it("Enter in the title saves; Enter during IME composition does not", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    const title = screen.getByTestId("habit-title-input");
    fireEvent.change(title, { target: { value: "물" } });
    setIcon("💧");
    fireEvent.keyDown(title, { key: "Enter", isComposing: true });
    fireEvent.keyDown(title, { key: "Enter", keyCode: 229 });
    expect(callMock).not.toHaveBeenCalledWith("habit_create", expect.anything());
    fireEvent.keyDown(title, { key: "Enter" });
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ title: "물", icon: "💧" })));
  });

  it("the app-notifications-off hint is the bell's tooltip (title + aria-description), only when the bell is on and notifications are off — no line that pushes the layout", async () => {
    mockHabits([]);
    useSettingsStore.setState({ notificationsEnabled: false } as any);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    const bell = () => screen.getByTestId("habit-remind-btn");
    expect(screen.queryByTestId("habit-remind-hint")).toBeNull(); // 보이는 줄은 없다
    expect(bell().getAttribute("title")).not.toContain("off"); // 벨 꺼짐 — 안내 없음
    const before = bell().parentElement!.parentElement!.children.length;
    fireEvent.click(bell());
    expect(bell().getAttribute("title")).toContain("notifications are off");
    expect(bell().getAttribute("aria-description")).toContain("notifications are off");
    expect(screen.queryByTestId("habit-remind-hint")).toBeNull();
    expect(bell().parentElement!.parentElement!.children.length).toBe(before); // 켜도 줄의 자식 수가 같다
    useSettingsStore.setState({ notificationsEnabled: true } as any);
    await waitFor(() => expect(bell().getAttribute("aria-description")).toBeNull());
  });

  it("the emoji picker sets the icon (manual input stays)", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.click(screen.getByTestId("habit-icon-btn"));
    fireEvent.click(await screen.findByTestId("emoji-pick-stub")); // 전체 이모지 격자(노트와 같은 EmojiGrid) 를 스텁으로 대체
    expect(screen.getByTestId("habit-icon-btn").textContent).toContain("📚");
    expect((screen.getByTestId("habit-icon-input") as HTMLInputElement).value).toBe("📚");
  });

  it("edit modal delete: asks for confirmation, then habit_delete and closes (add form has no delete)", async () => {
    mockHabits([{ ...habit("h1", "독서"), icon: "📚" }]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    expect(screen.queryByTestId("habit-form-delete-btn")).toBeNull();
    fireEvent.click(screen.getByTestId("modal-close-btn"));
    fireEvent.click(await screen.findByTestId("habit-edit-h1"));
    fireEvent.click(screen.getByTestId("habit-form-delete-btn"));
    expect(callMock).not.toHaveBeenCalledWith("habit_delete", expect.anything()); // 확인 전엔 안 지운다
    const dlg = (await screen.findAllByRole("dialog")).pop()!;
    fireEvent.click(within(dlg).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_delete", { id: "h1" }));
    await waitFor(() => expect(screen.queryByTestId("habit-form-save-btn")).toBeNull());
  });

  it("a live preview card tops the form and follows title, goal and deadline", async () => {
    mockHabits([]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    const preview = screen.getByTestId("habit-preview");
    expect(preview.getAttribute("aria-hidden")).toBeNull(); // 라벨은 읽히고
    expect(preview.querySelector("[aria-hidden]")).toBeTruthy(); // 카드 본체는 안 읽힌다
    expect(screen.getByTestId("habit-preview-title").textContent).toBe("Title"); // 비었을 땐 자리표시
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "스트레칭" } });
    expect(screen.getByTestId("habit-preview-title").textContent).toBe("스트레칭");
    const monthCells = screen.getAllByTestId("brf-habit-cell").length; // 기한 없음 = 이번 달
    expect(monthCells).toBeGreaterThanOrEqual(28);
    expect(screen.getByTestId("habit-preview-caption").textContent).not.toContain("~");
    setPeriod("Set period");
    fireEvent.change(screen.getByTestId("habit-ends-input"), { target: { value: "2026-12-31" } }); // 확정(blur) 전에도 따라간다
    expect(screen.getByTestId("habit-preview-caption").textContent).toContain("~");
    const cells = screen.getAllByTestId("brf-habit-cell");
    expect(cells.length).toBeLessThanOrEqual(31);
    expect(cells[0].getAttribute("data-day")).toBe(isoLocal(new Date())); // 기한 모드는 오늘부터
    expect(cells[0].getAttribute("data-state")).toBe("open");
    pickMode("Weekdays");
    fireEvent.click(screen.getByTestId("habit-weekday-6")); // 일 해제 → 요일 목록 캡션
    setPeriod("No end");
    expect(screen.getByTestId("habit-preview-caption").textContent).not.toContain("~");
    expect(screen.getAllByTestId("brf-habit-cell")).toHaveLength(monthCells);
  });

  it("there is no save-and-add-another button, when adding or editing", async () => {
    mockHabits([habit("h1", "독서")]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    expect(screen.queryByTestId("habit-form-save-more-btn")).toBeNull();
    fireEvent.click(screen.getByTestId("modal-close-btn"));
    fireEvent.click(await screen.findByTestId("habit-edit-h1"));
    expect(screen.queryByTestId("habit-form-save-more-btn")).toBeNull();
  });

  it("edit keeps the stored icon/hue; picking auto clears the hue (habit_update replaces them wholesale)", async () => {
    mockHabits([{ ...habit("h1", "독서"), icon: "📚", hue: 140 }]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-edit-h1"));
    fireEvent.click(screen.getByTestId("habit-icon-btn"));
    expect((screen.getByTestId("habit-icon-input") as HTMLInputElement).value).toBe("📚");
    expect(screen.getByTestId("habit-color-140").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith("habit_update", { id: "h1", title: "독서", weekday_mask: 127, icon: "📚", hue: 140, time_of_day: "any" }),
    );
    callMock.mockClear();
    fireEvent.click(await screen.findByTestId("habit-edit-h1"));
    fireEvent.click(screen.getByTestId("habit-icon-btn"));
    fireEvent.click(screen.getByTestId("habit-color-auto"));
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_update", expect.anything()));
    const args = callMock.mock.calls.find((c) => c[0] === "habit_update")![1];
    expect(args.hue).toBeUndefined();
    expect(args.icon).toBe("📚");
  });

  it("list rows show the color dot (auto = id-hash swatch, same function as the card) and the icon", async () => {
    mockHabits([{ ...habit("h1", "독서"), icon: "📚", hue: 140 }, habit("h2", "운동")]);
    render(<HabitsEditor />);
    const dot1 = await screen.findByTestId("habit-color-dot-h1");
    // jsdom 은 hsl 을 rgb 로 풀어 쓰므로 같은 식(folderColorCss)을 칠한 기준 요소와 견준다
    const ref = document.createElement("i");
    ref.style.background = folderColorCss(140);
    expect(dot1.style.background).toBe(ref.style.background);
    expect(screen.getByTestId("habit-row-h1").textContent).toContain("📚");
    const dot2 = screen.getByTestId("habit-color-dot-h2");
    expect(dot2.style.background).toContain("light-dark(");
    expect(screen.getByTestId("habit-row-h2").textContent).not.toContain("📚");
  });

  it("edit loads the stored goal mode/N/deadline (weekly and monthly) and sends them back", async () => {
    mockHabits([{ ...habit("h1", "달리기"), icon: "🏃", target_per_week: 3, ends_on: "2026-12-31" }, { ...habit("h2", "독서"), icon: "📚", target_per_month: 8 }]);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-edit-h1"));
    expect((screen.getByTestId("habit-ends-input") as HTMLInputElement).value).toBe("2026-12-31");
    expect(pressed("habit-cycle-week")).toBe(true);
    expect((screen.getByTestId("habit-count-n") as HTMLInputElement).value).toBe("3");
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith("habit_update", expect.objectContaining({ id: "h1", target_per_week: 3, ends_on: "2026-12-31" })),
    );
    callMock.mockClear();
    fireEvent.click(await screen.findByTestId("habit-edit-h2"));
    expect(pressed("habit-cycle-month")).toBe(true);
    expect((screen.getByTestId("habit-count-n") as HTMLInputElement).value).toBe("8");
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_update", expect.objectContaining({ id: "h2", target_per_month: 8 })));
    expect(callMock.mock.calls.find((c) => c[0] === "habit_update")![1].target_per_week).toBeUndefined();
  });

  it("list rows show the goal and deadline, and an Ended badge once the deadline has passed", async () => {
    mockHabits([
      { ...habit("h1", "달리기"), target_per_week: 3, ends_on: "2999-11-30" },
      { ...habit("h2", "독서"), ends_on: "2000-01-05" },
      { ...habit("h4", "요가"), target_per_month: 12, remind_at: "21:00" },
      habit("h3", "운동"),
    ]);
    render(<HabitsEditor />);
    const goal = await screen.findByTestId("habit-goal-h1");
    expect(goal.textContent).toBe("3× a week · ~2999.11.30");
    expect(screen.queryByTestId("habit-ended-h1")).toBeNull();
    expect(screen.getByTestId("habit-goal-h2").textContent).toBe("~2000.01.05");
    expect(screen.getByTestId("habit-ended-h2").textContent).toBe("Ended");
    expect(screen.queryByTestId("habit-goal-h3")).toBeNull();
    expect(screen.getByTestId("habit-goal-h4").textContent).toBe("12× a month · 🔔 21:00");
  });

  it("rolls the row back when habit_delete fails", async () => {
    mockHabits([habit("h1", "독서")], { habit_delete: () => Promise.reject(new Error("boom")) });
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-delete-h1"));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_delete", { id: "h1" }));
    expect(await screen.findByTestId("habit-row-h1")).toBeTruthy();
  });

  it("a failed save keeps the form open and shows no raw backend text inline (call() already toasted)", async () => {
    mockHabits([], { habit_create: () => Promise.reject(new Error("VALIDATION: raw")) });
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "운동" } });
    setIcon({ target: { value: "⭐" } }.target.value);
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.anything()));
    await waitFor(() => expect((screen.getByTestId("habit-form-save-btn") as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByTestId("habit-title-input")).toBeTruthy();
    expect(screen.queryByTestId("habit-form-error")).toBeNull();
  });

  it("uses the shared anchor ids for deep links", async () => {
    mockHabits([]);
    const { container } = render(<HabitsEditor />);
    await screen.findByTestId("habit-add-btn");
    expect(container.querySelector("#settings-anchor-habits")).toBeTruthy();
    expect(screen.getByTestId("habit-add-btn").id).toBe("settings-anchor-habits_add");
  });

  it("rolls the order back when habit_reorder fails", async () => {
    mockHabits([habit("h1", "A"), habit("h2", "B")], { habit_reorder: () => Promise.reject(new Error("boom")) });
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-down-h1"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_reorder", { ids: ["h2", "h1"] }));
    await waitFor(() => {
      const ids = Array.from(screen.getByTestId("habit-list").children).map((n) => n.getAttribute("data-testid"));
      expect(ids).toEqual(["habit-row-h1", "habit-row-h2"]);
    });
  });
});

describe("ScheduleWhenSection", () => {
  it("time input only in 'time' mode; changing 'when'/'time' calls the store setters", () => {
    const setBriefingWhen = vi.fn().mockResolvedValue(undefined);
    const setBriefingTime = vi.fn().mockResolvedValue(undefined);
    useSettingsStore.setState({
      briefingEnabled: true, briefingWhen: "time", briefingTime: "08:00", setBriefingWhen, setBriefingTime,
    } as any);
    render(<ScheduleWhenSection />);
    const input = screen.getByTestId("briefing-time-input") as HTMLInputElement;
    expect(input.getAttribute("aria-label")).toBe("Time");
    // 입력 중엔 저장하지 않고, 포커스가 떠날 때 한 번.
    fireEvent.change(input, { target: { value: "09:30" } });
    expect(setBriefingTime).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(setBriefingTime).toHaveBeenCalledWith("09:30");
    // 지운 값("")은 보내지 않고 원래 값으로 돌아간다.
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(setBriefingTime).toHaveBeenCalledTimes(1);
    expect(input.value).toBe("08:00");
  });

  it("briefing off: every row is disabled with a reason", () => {
    useSettingsStore.setState({ briefingEnabled: false, briefingWhen: "time", briefingEveningEnabled: false } as any);
    render(<ScheduleWhenSection />);
    const row = screen.getByTestId("briefing-when-row");
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.getAttribute("data-disabled-reason")).toBe("Turn on the brief to change this");
    expect(screen.getByTestId("briefing-notify-row").getAttribute("aria-disabled")).toBe("true");
  });

  it("hides the time input outside 'time' mode", () => {
    useSettingsStore.setState({ briefingEnabled: true, briefingWhen: "launch" } as any);
    render(<ScheduleWhenSection />);
    expect(screen.queryByTestId("briefing-time-input")).toBeNull();
  });
});

describe("HabitForm — 기록 달력 · 전체 리셋 (edit mode only)", () => {
  const TODAY = isoLocal(new Date());
  const stored = { ...habit("h1", "독서"), icon: "📚", created_at: "2026-01-01T00:00:00Z" };
  /** habit_history: 요청 범위 매일이 예정, doneDays 만 완료. */
  const histMock = (doneDays: string[]) => (_c: string, args?: { from: string; to: string }) => {
    const days = [];
    for (let d = args!.from; d <= args!.to; d = dayAfter(d, 1)) days.push({ day: d, scheduled: 1, done: doneDays.includes(d) ? 1 : 0 });
    return Promise.resolve({ from: args!.from, to: args!.to, days });
  };
  const setup = (opts: { done?: string[]; check?: () => Promise<unknown> } = {}) => {
    callMock.mockReset().mockImplementation((cmd: string, args?: any) => {
      if (cmd === "habit_list") return Promise.resolve({ habits: [stored] });
      if (cmd === "habit_history") return histMock(opts.done ?? [])(cmd, args);
      if (cmd === "habit_check" && opts.check) return opts.check();
      if (cmd === "habit_checks_clear") return Promise.resolve({ habit_id: "h1", cleared: 3 });
      return Promise.resolve({ ok: true });
    });
    invalidate("");
    useSettingsStore.setState({ uiLang: "en", weekStart: "monday", activeWorkspaceId: "w1" } as any);
  };
  const openEdit = async () => {
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-edit-h1"));
    return screen.findAllByTestId("habit-cal-cell");
  };
  const cell = (day: string) => screen.getAllByTestId("habit-cal-cell").find((c) => c.dataset.day === day) as HTMLButtonElement;

  it("is hidden in create mode", async () => {
    setup();
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    expect(screen.queryByTestId("habit-history")).toBeNull();
    expect(screen.queryByTestId("habit-reset-btn")).toBeNull();
  });

  // 목표형 습관만 기간별 달성·연속 한 줄(서버 periods/streak) — 목표 없는 습관에는 줄도, week_start 요청도 없다.
  it("목표형 습관의 기록 영역에 기간별 달성 한 줄(점·연속)이 뜨고, 일반 습관에는 안 뜬다", async () => {
    setup();
    const periods = [
      { from: "2026-10-12", to: "2026-10-18", done: 3, n: 3, met: true, current: false },
      { from: "2026-10-19", to: "2026-10-25", done: 1, n: 3, met: false, current: false },
      { from: "2026-10-26", to: "2026-11-01", done: 3, n: 3, met: true, current: false },
      { from: "2026-11-02", to: "2026-11-08", done: 1, n: 3, met: false, current: true },
    ];
    const base = callMock.getMockImplementation()!;
    callMock.mockImplementation((cmd: string, args?: any) => {
      if (cmd === "habit_list") return Promise.resolve({ habits: [{ ...stored, target_per_week: 3 }] });
      if (cmd === "habit_history" && args?.week_start) return Promise.resolve({ from: args.from, to: args.to, days: [], periods, streak: 1 });
      return base(cmd, args);
    });
    await openEdit();
    const line = await screen.findByTestId("habit-cal-periods");
    expect(line.textContent).toContain("Last 4 weeks");
    expect(line.textContent).toContain("1-week streak");
    const dots = screen.getAllByTestId("habit-cal-period-dot");
    expect(dots.map((d) => d.dataset.state)).toEqual(["met", "miss", "met", "ongoing"]);
    expect(dots[0].getAttribute("aria-label")).toBe("10/12~10/18 3/3 met");
    expect(callMock).toHaveBeenCalledWith("habit_history", expect.objectContaining({ habit_id: "h1", week_start: "monday" }));
  });

  it("기간 상한형(주 N회 이하): 점 = 지킴/못 지킴, 요약 '지킴/못 지킴' 횟수와 연속 지킴, 점 title 에 합계 / 한도", async () => {
    setup();
    const periods = [
      { from: "2026-10-12", to: "2026-10-18", done: 2, n: 3, met: true, current: false },
      { from: "2026-10-19", to: "2026-10-25", done: 5, n: 3, met: false, current: false },
      { from: "2026-10-26", to: "2026-11-01", done: 3, n: 3, met: true, current: false },
      { from: "2026-11-02", to: "2026-11-08", done: 1, n: 3, met: true, current: true },
    ];
    const base = callMock.getMockImplementation()!;
    callMock.mockImplementation((cmd: string, args?: any) => {
      if (cmd === "habit_list") return Promise.resolve({ habits: [{ ...stored, count_target: 3, count_dir: "max", count_period: "week", count_unit: "개" }] });
      if (cmd === "habit_history" && args?.week_start) return Promise.resolve({ from: args.from, to: args.to, days: [], periods, streak: 2 });
      return base(cmd, args);
    });
    await openEdit();
    const line = await screen.findByTestId("habit-cal-periods");
    expect(screen.getByTestId("habit-cal-summary").textContent).toContain("3 kept / 1 broken");
    expect(screen.getByTestId("habit-cal-streak").textContent).toContain("2-week streak kept");
    const dots = screen.getAllByTestId("habit-cal-period-dot");
    expect(dots.map((d) => d.dataset.state)).toEqual(["met", "broken", "met", "met"]);
    expect(dots[1].getAttribute("aria-label")).toBe("10/19~10/25 total 5 / limit 3 broken");
    expect(line.textContent).toContain("Last 4 weeks");
  });

  it("목표 없는 습관은 기간 줄도 week_start 요청도 없다", async () => {
    setup();
    await openEdit();
    expect(screen.queryByTestId("habit-cal-periods")).toBeNull();
    expect(callMock.mock.calls.some((c) => c[0] === "habit_history" && (c[1] as any)?.week_start)).toBe(false);
  });

  it("edit mode has no preview card (create mode keeps it); 삭제 and 전체 리셋 sit side by side in the footer, not in the calendar header", async () => {
    setup();
    await openEdit();
    expect(screen.queryByTestId("habit-preview")).toBeNull();
    const del = screen.getByTestId("habit-form-delete-btn");
    const reset = screen.getByTestId("habit-reset-btn");
    expect(del.nextElementSibling).toBe(reset);
    expect(screen.getByTestId("habit-row-actions").contains(reset)).toBe(true);
    expect(screen.getByTestId("habit-cal").contains(reset)).toBe(false);
    fireEvent.click(screen.getByTestId("modal-close-btn"));
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    expect(screen.getByTestId("habit-preview")).toBeTruthy();
  });

  it("only checked days are marked; blocked days (future) are muted, today is ringed", async () => {
    setup({ done: [TODAY] });
    await openEdit();
    expect(cell(TODAY).className).toContain("is-today");
    expect(cell(TODAY).className).not.toContain("is-blocked");
    const { last } = monthBounds(TODAY);
    if (last > TODAY) expect(cell(dayAfter(TODAY, 1)).className).toContain("is-blocked");
    expect(document.querySelectorAll("[data-testid='habit-cal-cell'][data-state='done']")).toHaveLength(1);
  });

  it("shows the month calendar in edit mode; future days are disabled and today is a ringed button", async () => {
    setup({ done: [TODAY] });
    await openEdit();
    expect(screen.getByTestId("habit-cal")).toBeTruthy();
    expect(cell(TODAY).dataset.state).toBe("done");
    expect(cell(TODAY).disabled).toBe(false);
    const { last } = monthBounds(TODAY);
    if (last > TODAY) expect(cell(dayAfter(TODAY, 1)).disabled).toBe(true);
    expect((screen.getByTestId("habit-cal-next") as HTMLButtonElement).disabled).toBe(true);
  });

  it("toggles a day through habit_check optimistically, refreshes via onSaved path", async () => {
    setup();
    await openEdit();
    const lists = () => callMock.mock.calls.filter((c) => c[0] === "habit_list").length;
    const before = lists();
    expect(cell(TODAY).dataset.state).not.toBe("done");
    fireEvent.click(cell(TODAY));
    expect(cell(TODAY).dataset.state).toBe("done"); // 낙관적
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_check", { habit_id: "h1", day: TODAY, done: true }));
    await waitFor(() => expect(lists()).toBeGreaterThan(before)); // 부모 목록 reload
  });

  it("rolls the day back when habit_check fails", async () => {
    setup({ check: () => Promise.reject(new Error("boom")) });
    await openEdit();
    const was = cell(TODAY).dataset.state;
    fireEvent.click(cell(TODAY));
    expect(cell(TODAY).dataset.state).toBe("done");
    await waitFor(() => expect(cell(TODAY).dataset.state).toBe(was));
  });

  it("removes a check and walks to the previous month to fix a past day", async () => {
    const prevFirst = monthBounds(dayAfter(monthBounds(TODAY).first, -1)).first;
    const d15 = prevFirst.slice(0, 8) + "15";
    setup({ done: [d15] });
    await openEdit();
    fireEvent.click(screen.getByTestId("habit-cal-prev"));
    await waitFor(() => expect(cell(d15).dataset.state).toBe("done"));
    expect(cell(d15).disabled).toBe(false);
    fireEvent.click(cell(d15));
    expect(cell(d15).dataset.state).not.toBe("done");
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_check", { habit_id: "h1", day: d15, done: false }));
    expect((screen.getByTestId("habit-cal-next") as HTMLButtonElement).disabled).toBe(false);
  });

  it("disables days before the habit was created (unless already checked)", async () => {
    setup();
    callMock.mockClear();
    const young = { ...stored, created_at: new Date().toISOString() };
    callMock.mockImplementation((cmd: string, args?: any) => (cmd === "habit_list" ? Promise.resolve({ habits: [young] }) : cmd === "habit_history" ? histMock([])(cmd, args) : Promise.resolve({ ok: true })));
    await openEdit();
    const first = monthBounds(TODAY).first;
    if (first < TODAY) expect(cell(first).disabled).toBe(true);
    expect(cell(TODAY).disabled).toBe(false);
  });

  it("전체 리셋 asks for confirmation first, then habit_checks_clear and refreshes with a notice", async () => {
    setup({ done: [TODAY] });
    await openEdit();
    fireEvent.click(screen.getByTestId("habit-reset-btn"));
    expect(callMock).not.toHaveBeenCalledWith("habit_checks_clear", expect.anything()); // 확인 전엔 안 지운다
    const dlg = (await screen.findAllByRole("dialog")).pop()!;
    fireEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    expect(callMock).not.toHaveBeenCalledWith("habit_checks_clear", expect.anything());
    fireEvent.click(screen.getByTestId("habit-reset-btn"));
    const dlg2 = (await screen.findAllByRole("dialog")).pop()!;
    fireEvent.click(within(dlg2).getByRole("button", { name: "Reset all" }));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_checks_clear", { habit_id: "h1" }));
    await waitFor(() => expect(emitNotice).toHaveBeenCalled());
    expect(screen.getByTestId("habit-form-save-btn")).toBeTruthy(); // 모달은 그대로, 습관도 그대로
    expect(callMock).not.toHaveBeenCalledWith("habit_delete", expect.anything());
  });
});

describe("HabitForm — 3단계(유형 · 빈도·횟수 · 기간) · D-day · 기한 칩", () => {
  const pick = pickType;
  const openAdd = async () => {
    mockHabits([]);
    useSettingsStore.setState({ uiLang: "en" } as any);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "시험" } });
    setIcon("📝");
  };

  it("the bell is a fixed 32px circle", async () => {
    await openAdd();
    const bell = screen.getByTestId("habit-remind-btn");
    expect(bell.className).toContain("fc-reminder__bell"); // 32px 원은 formControls.css 한 곳
  });

  it("shows the date input only for D-day (on the goal row; the period select is gone there)", async () => {
    await openAdd();
    expect(screen.queryByTestId("habit-ends-input")).toBeNull();
    expect(screen.getByTestId("habit-period-none")).toBeTruthy();
    pick("D-day");
    // D-day: 1줄 = [유형][목표일], 2줄 = 알림 시점 칩 + 🔔 시각 — 기간 세그먼트·빠른 선택은 없다
    expect(screen.getByTestId("habit-row-type").contains(screen.getByTestId("habit-ends-input"))).toBe(true);
    const row2 = screen.getByTestId("habit-row-period");
    expect(screen.getByTestId("habit-row-remind").contains(screen.getByTestId("habit-remind-btn"))).toBe(true);
    for (const d of [2, 1, 0]) expect(row2.contains(screen.getByTestId("habit-remind-day-" + d))).toBe(true);
    expect(screen.queryByTestId("habit-period-none")).toBeNull();
    expect(screen.queryByTestId("habit-ends-quick")).toBeNull();
    expect(screen.queryByTestId("habit-row-ends")).toBeNull();
    expect(screen.queryByTestId("habit-weekdays-btn")).toBeNull();
    pick("Every day");
    expect(screen.queryByTestId("habit-ends-input")).toBeNull();
  });

  it("cannot save a D-day without a valid date; a past date is rejected; a future date creates kind=dday", async () => {
    await openAdd();
    pick("D-day");
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    expect((await screen.findByTestId("habit-ends-error")).textContent).toBeTruthy();
    expect(callMock).not.toHaveBeenCalledWith("habit_create", expect.anything());
    fireEvent.change(screen.getByTestId("habit-ends-input"), { target: { value: "2000-01-01" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    expect((await screen.findByTestId("habit-ends-error")).textContent).toContain("later date");
    expect(callMock).not.toHaveBeenCalledWith("habit_create", expect.anything());
    fireEvent.change(screen.getByTestId("habit-ends-input"), { target: { value: "2099-01-01" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ kind: "dday", ends_on: "2099-01-01", weekday_mask: 127 })));
    const args = callMock.mock.calls.find((c) => c[0] === "habit_create")![1];
    expect(args.target_per_week).toBeUndefined();
  });

  it("the D-day preview shows a badge instead of a check chip", async () => {
    await openAdd();
    pick("D-day");
    fireEvent.change(screen.getByTestId("habit-ends-input"), { target: { value: "2099-01-01" } });
    const preview = screen.getByTestId("habit-preview");
    expect(preview.querySelector(".brf-habit-badge")).toBeTruthy();
    expect(preview.querySelector(".brf-habit-check")).toBeNull();
    expect(screen.queryAllByTestId("brf-habit-cell")).toHaveLength(0);
  });

  it("the period select expands to a date input + a quick-pick popover (1 wk / 1 mo / 3 mo) and can be set back to 'No end'", async () => {
    await openAdd();
    setPeriod("Set period");
    expect(screen.getByTestId("habit-ends-input")).toBeTruthy();
    expect(screen.queryByTestId("habit-ends-quick-1w")).toBeNull(); // 빠른 선택은 팝오버 안
    openQuick();
    expect(screen.getByTestId("habit-ends-quick-1w")).toBeTruthy();
    expect(screen.getByTestId("habit-ends-quick-1m")).toBeTruthy();
    expect(screen.getByTestId("habit-ends-quick-3m")).toBeTruthy();
    fireEvent.click(screen.getByTestId("habit-ends-quick-1w"));
    expect((screen.getByTestId("habit-ends-input") as HTMLInputElement).value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    setPeriod("No end");
    expect(screen.queryByTestId("habit-ends-input")).toBeNull();
    expect(pressed("habit-period-none")).toBe(true);
  });

  it("D-day reminders: 2 days before / the day before / the day of are multi-select chips (need the bell on); the payload sends remind_days_before", async () => {
    await openAdd();
    pick("D-day");
    fireEvent.change(screen.getByTestId("habit-ends-input"), { target: { value: "2099-01-01" } });
    const on = (d: number) => screen.getByTestId("habit-remind-day-" + d).getAttribute("aria-pressed");
    expect([on(2), on(1), on(0)]).toEqual(["false", "false", "false"]); // 벨이 꺼져 있으면 아무 칩도 켜져 있지 않다
    fireEvent.click(screen.getByTestId("habit-remind-btn"));
    expect([on(2), on(1), on(0)]).toEqual(["false", "false", "true"]); // 기본 = 당일
    fireEvent.click(screen.getByTestId("habit-remind-day-2"));
    fireEvent.click(screen.getByTestId("habit-remind-day-0")); // 당일 해제
    fireEvent.click(screen.getByTestId("habit-remind-day-1"));
    fireEvent.click(screen.getByTestId("habit-remind-day-1")); // 하나는 남기려고 막히지 않는 쪽 — 2 와 1 둘 중 1 해제
    expect([on(2), on(1), on(0)]).toEqual(["true", "false", "false"]);
    fireEvent.click(screen.getByTestId("habit-remind-day-2")); // 마지막 하나는 해제되지 않는다
    expect(on(2)).toBe("true");
    fireEvent.click(screen.getByTestId("habit-remind-day-0"));
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ kind: "dday", ends_on: "2099-01-01", remind_at: "21:00", remind_days_before: "2,0" })));
  });

  it("editing a D-day shows no calendar and no 전체 리셋 (it has no check-ins)", async () => {
    mockHabits([{ ...habit("h1", "시험"), icon: "📝", kind: "dday", ends_on: "2099-01-01" }]);
    useSettingsStore.setState({ uiLang: "en" } as any);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-edit-h1"));
    expect(screen.getByTestId("habit-ends-input")).toBeTruthy();
    expect(screen.queryByTestId("habit-cal")).toBeNull();
    expect(screen.queryByTestId("habit-reset-btn")).toBeNull();
    expect(screen.getByTestId("habit-form-delete-btn")).toBeTruthy();
  });

  // PLAN-2026-11-08-brief-tab D7·D15·D17 — D-day 의 시작일은 선택(진행 띠 기준), 과거 허용, 목표일보다 늦으면 거절.
  it("D-day 에만 시작일(선택) 칸과 안내가 있다 — 습관 유형에서는 없다", async () => {
    await openAdd();
    expect(screen.queryByTestId("habit-dday-starts-input")).toBeNull();
    pick("D-day");
    expect(screen.getByTestId("habit-dday-starts-input")).toBeTruthy();
    expect(screen.getByTestId("habit-dday-start-hint").textContent).toContain("progress bar");
    pick("Every day");
    expect(screen.queryByTestId("habit-dday-starts-input")).toBeNull();
  });

  it("시작일을 비워 두면 starts_on 을 보내지 않는다(서버 NULL = 만든 날)", async () => {
    await openAdd();
    pick("D-day");
    fireEvent.change(screen.getByTestId("habit-ends-input"), { target: { value: "2099-01-01" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ kind: "dday", ends_on: "2099-01-01" })));
    expect(callMock.mock.calls.find((c) => c[0] === "habit_create")![1].starts_on).toBeUndefined();
  });

  it("시작일을 적으면(과거 소급 포함) starts_on 으로 보낸다", async () => {
    await openAdd();
    pick("D-day");
    fireEvent.change(screen.getByTestId("habit-ends-input"), { target: { value: "2099-01-01" } });
    fireEvent.change(screen.getByTestId("habit-dday-starts-input"), { target: { value: "2020-05-01" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ kind: "dday", ends_on: "2099-01-01", starts_on: "2020-05-01" })));
  });

  it("시작일이 목표일보다 늦으면 저장을 막고 이유를 띄운다 / 형식이 틀려도 막는다", async () => {
    await openAdd();
    pick("D-day");
    fireEvent.change(screen.getByTestId("habit-ends-input"), { target: { value: "2099-01-01" } });
    fireEvent.change(screen.getByTestId("habit-dday-starts-input"), { target: { value: "2099-02-01" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    expect((await screen.findByTestId("habit-starts-error")).textContent).toBeTruthy();
    expect(callMock).not.toHaveBeenCalledWith("habit_create", expect.anything());
    fireEvent.change(screen.getByTestId("habit-dday-starts-input"), { target: { value: "내일쯤" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    expect(await screen.findByTestId("habit-starts-error")).toBeTruthy();
    expect(callMock).not.toHaveBeenCalledWith("habit_create", expect.anything());
  });

  it("유형을 바꾸면 시작일 입력을 비운다 — 습관의 기본 시작이 D-day 로 새지 않는다", async () => {
    await openAdd();
    pick("D-day");
    fireEvent.change(screen.getByTestId("habit-dday-starts-input"), { target: { value: "2020-05-01" } });
    pick("Every day");
    pick("D-day");
    expect((screen.getByTestId("habit-dday-starts-input") as HTMLInputElement).value).toBe("");
  });

  it("저장된 D-day 를 열면 시작일이 채워져 있고, 지우고 저장하면 starts_on 이 빠진다(통째 교체)", async () => {
    mockHabits([{ ...habit("h1", "시험"), icon: "📝", kind: "dday", ends_on: "2099-01-01", starts_on: "2026-10-01" }]);
    useSettingsStore.setState({ uiLang: "en" } as any);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-edit-h1"));
    expect((screen.getByTestId("habit-dday-starts-input") as HTMLInputElement).value).toBe("2026-10-01");
    fireEvent.change(screen.getByTestId("habit-dday-starts-input"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_update", expect.objectContaining({ id: "h1", kind: "dday" })));
    expect(callMock.mock.calls.find((c) => c[0] === "habit_update")![1].starts_on).toBeUndefined();
  });
});

describe("HabitForm — 횟수형(하루 N회 이상/이하)", () => {
  const pick = pickType;
  const openAdd = async () => {
    mockHabits([]);
    useSettingsStore.setState({ uiLang: "en" } as any);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "물" } });
    setIcon("💧");
  };
  const lastCreate = () => callMock.mock.calls.filter((c) => c[0] === "habit_create").pop()![1];

  it("daily count: [− N +] 회 + a quiet 이상 chip that toggles to 이하; the unit appears only when N > 1, the weekday button hides, the period group stays", async () => {
    await openAdd();
    const dir = screen.getByTestId("habit-dir");
    expect(dir.textContent).toBe("At least"); // 기본 = 이상(조용한 칩)
    expect(dir.tagName).toBe("BUTTON"); // 드롭다운이 아니다
    expect(dir.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(dir);
    expect(dir.textContent).toBe("At most");
    expect(dir.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(dir);
    expect(dir.textContent).toBe("At least");
    expect((screen.getByTestId("habit-count-n") as HTMLInputElement).value).toBe("1"); // 기본 N=1
    expect((screen.getByTestId("habit-n-dec") as HTMLButtonElement).disabled).toBe(true); // 1 아래로는 안 간다
    expect(screen.queryByTestId("habit-count-unit")).toBeNull(); // N>1 일 때만
    expect(screen.getByTestId("habit-weekdays-btn")).toBeTruthy(); // N=1 이상 = 일반 체크
    fireEvent.click(screen.getByTestId("habit-n-inc"));
    expect((screen.getByTestId("habit-count-n") as HTMLInputElement).value).toBe("2");
    expect(screen.getByTestId("habit-row-goal").contains(screen.getByTestId("habit-count-unit"))).toBe(true);
    expect(screen.queryByTestId("habit-weekdays-btn")).toBeNull(); // 횟수형은 매일 고정
    expect(screen.getByTestId("habit-period-none")).toBeTruthy();
  });

  it("creates with count_target/count_dir/count_unit (daily mask); the preview shows a static stepper", async () => {
    await openAdd();
    pick("N× a day or more");
    fireEvent.change(screen.getByTestId("habit-count-n"), { target: { value: "8" } });
    fireEvent.change(screen.getByTestId("habit-count-unit"), { target: { value: "잔" } });
    expect(screen.getByTestId("habit-preview-stepper").textContent).toContain("0/8잔");
    expect(screen.getByTestId("habit-preview-caption").textContent).toContain("8잔");
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ count_target: 8, count_dir: "min", count_unit: "잔", weekday_mask: 127 })));
    expect(lastCreate().target_per_week).toBeUndefined();
  });

  it("'or fewer' sends count_dir=max; going back to N=1 'or more' sends no count fields (a plain check)", async () => {
    await openAdd();
    pick("N× a day or fewer");
    fireEvent.change(screen.getByTestId("habit-count-n"), { target: { value: "3" } });
    openSelect("habit-dir", "At least");
    fireEvent.change(screen.getByTestId("habit-count-n"), { target: { value: "1" } });
    expect(screen.queryByTestId("habit-count-n") === null).toBe(false); // N 입력은 일간에서 늘 있다
    expect(screen.queryByTestId("habit-preview-stepper")).toBeNull();
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.anything()));
    const a = lastCreate();
    expect([a.count_target, a.count_dir, a.count_unit]).toEqual([undefined, undefined, undefined]);
    callMock.mockClear();
    fireEvent.click(screen.getByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "커피" } });
    setIcon("☕");
    pick("N× a day or fewer");
    fireEvent.change(screen.getByTestId("habit-count-n"), { target: { value: "3" } });
    fireEvent.change(screen.getByTestId("habit-count-unit"), { target: { value: "cups" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ count_target: 3, count_dir: "max", count_unit: "cups" })));
  });

  it("rejects N outside 1..99 without calling the server", async () => {
    await openAdd();
    pick("N× a day or more");
    fireEvent.change(screen.getByTestId("habit-count-n"), { target: { value: "0" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    expect((await screen.findByTestId("habit-form-error")).textContent).toContain("1");
    fireEvent.change(screen.getByTestId("habit-count-n"), { target: { value: "100" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    expect(callMock).not.toHaveBeenCalledWith("habit_create", expect.anything());
  });

  it("editing a count habit loads its target/direction/unit and sends them back", async () => {
    mockHabits([{ ...habit("h1", "커피"), icon: "☕", count_target: 3, count_dir: "max", count_unit: "잔" }]);
    useSettingsStore.setState({ uiLang: "en" } as any);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-edit-h1"));
    expect((screen.getByTestId("habit-count-n") as HTMLInputElement).value).toBe("3");
    expect((screen.getByTestId("habit-count-unit") as HTMLInputElement).value).toBe("잔");
    expect(pressed("habit-kind-check")).toBe(true);
    expect(pressed("habit-cycle-daily")).toBe(true);
    expect(pressed("habit-dir")).toBe(true);
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_update", expect.objectContaining({ id: "h1", count_target: 3, count_dir: "max", count_unit: "잔" })));
  });
});

describe("HabitHistoryCalendar — 횟수형", () => {
  const TODAY = isoLocal(new Date());
  const stored = { ...habit("h1", "물"), icon: "💧", created_at: "2026-01-01T00:00:00Z", count_target: 3, count_dir: "min", count_unit: "잔" };
  /** habit_history: 요청 범위 매일 예정, counts[day] 가 그날 횟수, 달성 = 횟수 >= 3(이하는 <= 3). */
  const setup = (counts: Record<string, number>, check?: () => Promise<unknown>, dir: "min" | "max" = "min") => {
    const h = { ...stored, count_dir: dir };
    callMock.mockReset().mockImplementation((cmd: string, args?: any) => {
      if (cmd === "habit_list") return Promise.resolve({ habits: [h] });
      if (cmd === "habit_history") {
        const days = [];
        for (let d = args.from; d <= args.to; d = dayAfter(d, 1)) {
          const c = counts[d] ?? 0;
          days.push({ day: d, scheduled: 1, done: dir === "max" ? (c <= 3 ? 1 : 0) : c >= 3 ? 1 : 0, count: c });
        }
        return Promise.resolve({ from: args.from, to: args.to, days });
      }
      if (cmd === "habit_check" && check) return check();
      return Promise.resolve({ ok: true });
    });
    invalidate("");
    useSettingsStore.setState({ uiLang: "en", weekStart: "monday", activeWorkspaceId: "w1" } as any);
  };
  const open = async () => {
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-edit-h1"));
    await screen.findAllByTestId("habit-cal-cell");
  };
  const cell = (day: string) => screen.getAllByTestId("habit-cal-cell").find((c) => c.dataset.day === day) as HTMLButtonElement;

  it("shows the day's count, a one-line hint, and marks achieved days", async () => {
    setup({ [TODAY]: 3 });
    await open();
    expect(screen.getByTestId("habit-cal-header").getAttribute("title")).toContain("+1"); // 안내는 보이는 줄이 아니라 머리의 툴팁
    expect(cell(TODAY).dataset.state).toBe("done");
    // 칸에 숫자는 없다 — 값은 툴팁/aria 에만, 칸은 불투명도로 말한다.
    expect(cell(TODAY).querySelector("[data-testid='habit-cal-count']")).toBeNull();
    expect(cell(TODAY).textContent).toBe(String(Number(TODAY.slice(8))));
    expect(cell(TODAY).getAttribute("title")).toContain("3/");
    expect(cell(TODAY).dataset.weighted).toBe("1");
  });

  it("over days of a 'max' habit use the over (danger) state", async () => {
    setup({ [TODAY]: 5 }, undefined, "max");
    await open();
    expect(cell(TODAY).dataset.state).toBe("over");
  });

  it("click = +1, Shift+click and right-click = -1, sent as absolute counts", async () => {
    setup({ [TODAY]: 2 });
    await open();
    fireEvent.click(cell(TODAY));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_check", { habit_id: "h1", day: TODAY, done: true, count: 3 }));
    fireEvent.click(cell(TODAY), { shiftKey: true });
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_check", { habit_id: "h1", day: TODAY, done: true, count: 2 }));
    fireEvent.contextMenu(cell(TODAY));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_check", expect.objectContaining({ count: 1 })));
  });

  it("is optimistic and rolls back when the write fails", async () => {
    setup({ [TODAY]: 2 }, () => Promise.reject(new Error("boom")));
    await open();
    expect(cell(TODAY).dataset.state).not.toBe("done");
    fireEvent.click(cell(TODAY));
    expect(cell(TODAY).dataset.state).toBe("done"); // 2 -> 3 달성
    await waitFor(() => expect(cell(TODAY).dataset.state).not.toBe("done"));
    expect(cell(TODAY).getAttribute("title")).toContain("2/");
  });
});

describe("HabitForm — 3단계 한 줄", () => {
  const openAdd = async () => {
    mockHabits([]);
    useSettingsStore.setState({ uiLang: "en" } as any);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "항목" } });
  };
  const lastCreate = () => callMock.mock.calls.filter((c) => c[0] === "habit_create").pop()![1];

  it("① 유형 is a Check | D-day segment; the groups are [유형][주기] / [− N + 회 이상] / [기간][🔔], each on one line", async () => {
    await openAdd();
    expect(screen.getByTestId("habit-kind-check").parentElement!.children).toHaveLength(2);
    const typeRow = screen.getByTestId("habit-row-type");
    for (const id of ["habit-kind-check", "habit-kind-dday", "habit-cycle-daily", "habit-cycle-week", "habit-cycle-month"]) expect(typeRow.contains(screen.getByTestId(id))).toBe(true);
    const goalRow = screen.getByTestId("habit-row-goal");
    for (const id of ["habit-n-dec", "habit-count-n", "habit-n-inc", "habit-dir"]) expect(goalRow.contains(screen.getByTestId(id))).toBe(true);
    const endsRow = screen.getByTestId("habit-row-ends");
    expect(endsRow.contains(screen.getByTestId("habit-period-none")) && screen.getByTestId("habit-row-remind").contains(screen.getByTestId("habit-remind-btn"))).toBe(true);
    for (const r of [typeRow, goalRow, endsRow]) expect(r.className).toContain("form-row"); // 줄바꿈 없음
    expect(document.querySelectorAll("[role=combobox], select").length).toBe(0); // 드롭다운은 팝오버로만
  });

  it("② cycle Daily / Weekly / Monthly are a segment; the 이하 chip works for weekly/monthly too (period cap); D-day hides them", async () => {
    await openAdd();
    expect(Array.from(screen.getByTestId("habit-cycle-daily").parentElement!.children).map((c) => c.textContent)).toEqual(["Daily", "Weekly", "Monthly"]);
    openSelect("habit-goal-mode", "Weekly");
    expect(pressed("habit-cycle-week")).toBe(true);
    const dir = screen.getByTestId("habit-dir") as HTMLButtonElement;
    expect(dir.disabled).toBe(false);
    fireEvent.click(dir);
    expect(pressed("habit-dir")).toBe(true);
    expect(screen.getByTestId("habit-count-n")).toBeTruthy(); // 상한은 N(1..99)
    fireEvent.change(screen.getByTestId("habit-count-n"), { target: { value: "20" } });
    expect((screen.getByTestId("habit-count-n") as HTMLInputElement).value).toBe("20");
    openSelect("habit-kind", "D-day");
    expect(screen.queryByTestId("habit-cycle-daily")).toBeNull();
    expect(screen.queryByTestId("habit-dir")).toBeNull();
    expect(screen.queryByTestId("habit-count-n")).toBeNull();
    expect(screen.getByTestId("habit-ends-input")).toBeTruthy(); // 목표일 필수
  });

  it("switching ① resets the dependents (back to Daily / At least / 1) and keeps title and color", async () => {
    await openAdd();
    fireEvent.click(screen.getByTestId("habit-icon-btn"));
    fireEvent.click(screen.getByTestId("habit-color-190"));
    pickType("Weekdays");
    fireEvent.click(screen.getByTestId("habit-weekday-6"));
    openSelect("habit-goal-mode", "Weekly");
    openSelect("habit-dir", "At most");
    openSelect("habit-kind", "D-day");
    openSelect("habit-kind", "Check");
    expect(pressed("habit-cycle-daily")).toBe(true);
    expect(pressed("habit-dir")).toBe(false);
    expect((screen.getByTestId("habit-count-n") as HTMLInputElement).value).toBe("1");
    expect((screen.getByTestId("habit-title-input") as HTMLInputElement).value).toBe("항목");
    expect(screen.getByTestId("habit-color-190").getAttribute("aria-checked")).toBe("true");
  });

  it("payload per shape: plain daily / weekdays / daily count / weekly max / D-day map to the stored fields", async () => {
    await openAdd();
    pickType("Weekdays");
    fireEvent.click(screen.getByTestId("habit-weekday-6"));
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ weekday_mask: 0b0111111 })));
    expect(lastCreate().kind).toBeUndefined();
    expect(lastCreate().count_target).toBeUndefined();
    callMock.mockClear();
    fireEvent.click(screen.getByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "커피" } });
    openSelect("habit-dir", "At most");
    fireEvent.change(screen.getByTestId("habit-count-n"), { target: { value: "3" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ count_target: 3, count_dir: "max", weekday_mask: 127 })));
    expect(lastCreate().count_period).toBeUndefined();
    callMock.mockClear();
    fireEvent.click(screen.getByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "담배" } });
    openSelect("habit-goal-mode", "Weekly");
    openSelect("habit-dir", "At most");
    fireEvent.change(screen.getByTestId("habit-count-n"), { target: { value: "5" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ count_target: 5, count_dir: "max", count_period: "week", weekday_mask: 127 })));
    expect(lastCreate().target_per_week).toBeUndefined();
    callMock.mockClear();
    fireEvent.click(screen.getByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "시험" } });
    openSelect("habit-kind", "D-day");
    fireEvent.change(screen.getByTestId("habit-ends-input"), { target: { value: "2099-01-01" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ kind: "dday", ends_on: "2099-01-01", weekday_mask: 127 })));
  });

  it("editing preselects every control from the stored fields", async () => {
    mockHabits([
      { ...habit("w", "주"), icon: "🏃", target_per_week: 3, ends_on: "2099-05-01" },
      { ...habit("c", "횟수"), icon: "☕", count_target: 3, count_dir: "max", count_unit: "잔" },
      { ...habit("m", "담배"), icon: "🚬", count_target: 4, count_dir: "max", count_period: "month", count_unit: "개" },
      { ...habit("d", "시험"), icon: "📝", kind: "dday", ends_on: "2099-01-01", remind_at: "09:00", remind_days_before: "2,0" },
    ]);
    useSettingsStore.setState({ uiLang: "en" } as any);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-edit-w"));
    expect(pressed("habit-kind-check")).toBe(true);
    expect(pressed("habit-cycle-week")).toBe(true);
    expect((screen.getByTestId("habit-ends-input") as HTMLInputElement).value).toBe("2099-05-01"); // 기간 설정
    expect(pressed("habit-period-set")).toBe(true);
    fireEvent.click(screen.getByTestId("modal-close-btn"));
    fireEvent.click(await screen.findByTestId("habit-edit-c"));
    expect(pressed("habit-cycle-daily")).toBe(true);
    expect(pressed("habit-dir")).toBe(true);
    fireEvent.click(screen.getByTestId("modal-close-btn"));
    fireEvent.click(await screen.findByTestId("habit-edit-m"));
    expect(pressed("habit-cycle-month")).toBe(true);
    expect(pressed("habit-dir")).toBe(true);
    expect((screen.getByTestId("habit-count-n") as HTMLInputElement).value).toBe("4");
    expect((screen.getByTestId("habit-count-unit") as HTMLInputElement).value).toBe("개");
    fireEvent.click(screen.getByTestId("modal-close-btn"));
    fireEvent.click(await screen.findByTestId("habit-edit-d"));
    expect(pressed("habit-kind-dday")).toBe(true);
    expect(screen.queryByTestId("habit-cycle-daily")).toBeNull();
    expect((screen.getByTestId("habit-ends-input") as HTMLInputElement).value).toBe("2099-01-01");
    expect(["2", "1", "0"].map((d) => screen.getByTestId("habit-remind-day-" + d).getAttribute("aria-pressed"))).toEqual(["true", "false", "true"]);
  });
});

describe("HabitForm — 저장 모델 왕복(toPayload ∘ formFromHabit)", () => {
  const base = { ...habit("r", "왕복"), icon: "✅" } as any;
  const roundtrip = (over: Record<string, unknown>) => {
    const h = { ...base, ...over };
    const p = toPayload(formFromHabit(h));
    return { h, p };
  };

  it.each([
    ["plain daily", {}],
    ["weekdays mask", { weekday_mask: 0b0011111 }],
    ["daily count min", { count_target: 8, count_dir: "min", count_unit: "잔" }],
    ["daily count max", { count_target: 3, count_dir: "max", count_unit: "잔" }],
    ["count N=1 (old count habit stays a count habit)", { count_target: 1, count_dir: "min" }],
    ["weekly min", { target_per_week: 3 }],
    ["weekly min with a custom mask (carried)", { target_per_week: 2, weekday_mask: 0b0011111 }],
    ["monthly min", { target_per_month: 5 }],
    ["weekly cap", { count_target: 5, count_dir: "max", count_period: "week", count_unit: "개" }],
    ["monthly cap", { count_target: 12, count_dir: "max", count_period: "month" }],
  ])("%s opens as the same stored values", (_n, over) => {
    const { h, p } = roundtrip(over as Record<string, unknown>);
    expect(p.weekday_mask).toBe(((over as any).count_target != null && (over as any).count_period != null) || (over as any).count_target != null ? 127 : h.weekday_mask);
    expect(p.target_per_week).toBe(h.target_per_week ?? undefined);
    expect(p.target_per_month).toBe(h.target_per_month ?? undefined);
    expect(p.count_target).toBe(h.count_target ?? undefined);
    expect(p.count_dir).toBe(h.count_dir ?? undefined);
    expect(p.count_period).toBe(h.count_period ?? undefined);
    expect(p.count_unit).toBe(h.count_unit ?? undefined);
    expect(p.remind_days_before).toBeUndefined();
  });

  it("D-day: remind_days_before normalises (desc, unique); no list = [0] sent only when the bell is on", () => {
    expect(toPayload(formFromHabit({ ...base, kind: "dday", ends_on: "2099-01-01", remind_at: "09:00", remind_days_before: "0,2,2" })).remind_days_before).toBe("2,0");
    expect(toPayload(formFromHabit({ ...base, kind: "dday", ends_on: "2099-01-01", remind_at: "09:00", remind_days_before: null, starts_on: null })).remind_days_before).toBe("0");
    expect(toPayload(formFromHabit({ ...base, kind: "dday", ends_on: "2099-01-01", remind_at: null, remind_days_before: "2,1" })).remind_days_before).toBeUndefined();
  });
});

describe("HabitHistoryCalendar — 기간 표시", () => {
  const TODAY = isoLocal(new Date());
  const first = monthBounds(TODAY).first;
  const prevFirst = monthBounds(dayAfter(first, -1)).first;
  const setup = (over: Record<string, unknown>) => {
    const h = { ...habit("h1", "독서"), icon: "📚", ...over };
    callMock.mockReset().mockImplementation((cmd: string, args?: any) => {
      if (cmd === "habit_list") return Promise.resolve({ habits: [h] });
      if (cmd === "habit_history") {
        const days = [];
        for (let d = args.from; d <= args.to; d = dayAfter(d, 1)) days.push({ day: d, scheduled: 1, done: 0, count: 0 });
        return Promise.resolve({ from: args.from, to: args.to, days });
      }
      return Promise.resolve({ ok: true });
    });
    invalidate("");
    useSettingsStore.setState({ uiLang: "en", weekStart: "monday", activeWorkspaceId: "w1" } as any);
  };
  const open = async () => {
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-edit-h1"));
    await screen.findAllByTestId("habit-cal-cell");
  };
  const cell = (day: string) => screen.getAllByTestId("habit-cal-cell").find((c) => c.dataset.day === day) as HTMLButtonElement;

  it("editing loads starts_on (period set) and the history calendar dims days before it (no band)", async () => {
    // 시작일은 이번 달 안이어야 한다 — 달력은 이번 달을 그린다. 월초(1~3일)엔 오늘−3일이 지난달이라 칸이 없어 실패했다(2026-12-01).
    const start = dayAfter(TODAY, -3) >= first ? dayAfter(TODAY, -3) : first;
    setup({ created_at: new Date(Date.parse(first + "T12:00:00")).toISOString(), starts_on: start });
    await open();
    expect((screen.getByTestId("habit-starts-input") as HTMLInputElement).value).toBe(start);
    expect(pressed("habit-period-set")).toBe(true);
    if (dayAfter(start, -1) >= first) {
      expect(cell(dayAfter(start, -1)).className).toContain("is-dim");
      expect((cell(dayAfter(start, -1)) as HTMLButtonElement).disabled).toBe(true); // 시작 전은 못 누른다
    }
    expect(cell(start).className).not.toContain("is-dim");
    expect(document.querySelector(".in-period")).toBeNull();
  });

  it("open-ended: label 'Period M/D ~', in-period band from the creation day, next stops at this month", async () => {
    setup({ created_at: new Date(Date.parse(first + "T12:00:00")).toISOString() });
    await open();
    expect(screen.getByTestId("habit-cal-period").textContent).toMatch(/^\d{1,2}\/\d{1,2} ~$/); // M/D ~ (슬래시, 로캘 점표기 아님)
    expect(cell(first).className).not.toContain("is-dim"); // 시작일 = 채움 없는 평범한 칸(밴드 없음)
    expect(document.querySelector(".in-period, [data-testid='habit-cal-end']")).toBeNull(); // 밴드·끝 마커 없음
    expect((screen.getByTestId("habit-cal-next") as HTMLButtonElement).disabled).toBe(true);
  });

  it("with an end date: label 'Period a ~ b', end marker + aria on the end day, days after it muted, nav reaches the end month and the creation month only", async () => {
    const end = dayAfter(TODAY, 40);
    const endFirst = monthBounds(end).first;
    setup({ created_at: new Date(Date.parse(prevFirst + "T12:00:00")).toISOString(), ends_on: end });
    await open();
    // 끝이 다른 해면 끝 쪽에 연도가 붙는다(오늘+40일이라 11월 말 이후 실행이면 해를 넘긴다).
    const crossesYear = end.slice(0, 4) !== prevFirst.slice(0, 4);
    expect(screen.getByTestId("habit-cal-period").textContent).toMatch(
      crossesYear ? /^\d{1,2}\/\d{1,2} ~ \d{4} \d{1,2}\/\d{1,2}$/ : /^\d{1,2}\/\d{1,2} ~ \d{1,2}\/\d{1,2}$/,
    );
    // 이번 달 → 끝 달까지 갈 수 있다
    while (!(screen.getByTestId("habit-cal-next") as HTMLButtonElement).disabled) {
      fireEvent.click(screen.getByTestId("habit-cal-next"));
      await waitFor(() => expect(screen.getAllByTestId("habit-cal-cell").length).toBeGreaterThan(27));
    }
    expect(cell(endFirst).dataset.day).toBe(endFirst);
    const endCell = cell(end);
    expect(endCell.querySelector("[data-testid='habit-cal-end']")).toBeNull();
    expect(endCell.getAttribute("aria-label")).toContain("Ends");
    expect(endCell.className).not.toContain("is-dim");
    const after = dayAfter(end, 1);
    if (after.slice(0, 7) === end.slice(0, 7) && after <= TODAY) expect(cell(after).className).toContain("is-dim"); // 종료 뒤 = 흐림
    // 만든 달에서 멈춘다
    while (!(screen.getByTestId("habit-cal-prev") as HTMLButtonElement).disabled) {
      fireEvent.click(screen.getByTestId("habit-cal-prev"));
      await waitFor(() => expect(screen.getAllByTestId("habit-cal-cell").length).toBeGreaterThan(27));
    }
    expect(screen.getByTestId("habit-cal-month").textContent).toBe(monthLongLabelFor(prevFirst));
  });
});

/** "November 2026" 꼴 — 달력 머리와 같은 포맷(en). */
function monthLongLabelFor(first: string): string {
  return new Intl.DateTimeFormat("en", { year: "numeric", month: "long", timeZone: "UTC" }).format(new Date(first + "T00:00:00Z"));
}

describe("BriefBlocksSection — 브리프 블록 표(PLAN-2026-11-27-brief-blocks-table W1)", () => {
  beforeEach(() => {
    callMock.mockReset().mockResolvedValue({ ok: true });
    useSettingsStore.setState({ uiLang: "en", briefingHiddenBlocks: ["axis"] } as any);
  });

  it("모든 블록의 켜기는 briefing_hidden_blocks 하나로 저장한다", async () => {
    render(<BriefBlocksSection />);
    expect(screen.getByTestId("brief-block-axis-toggle").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("brief-block-upcoming-toggle").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByTestId("brief-block-upcoming-toggle"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("settings_set", { entries: { briefing_hidden_blocks: ["axis", "upcoming"] } }));
    fireEvent.click(screen.getByTestId("brief-block-habits-toggle"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("settings_set", { entries: { briefing_hidden_blocks: ["axis", "upcoming", "habits"] } }));
    fireEvent.click(screen.getByTestId("brief-block-axis-toggle"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("settings_set", { entries: { briefing_hidden_blocks: ["upcoming", "habits"] } }));
  });

  it("기본값으로 = 켜기만 전부 복원, 다가오는 일정 줄을 펼치면 범위 선택", async () => {
    render(<BriefBlocksSection />);
    fireEvent.click(screen.getByTestId("brief-blocks-reset"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("settings_set", { entries: { briefing_hidden_blocks: [] } }));
    expect(screen.queryByTestId("briefing-upcoming-hours")).toBeNull();
    fireEvent.click(screen.getByTestId("brief-block-upcoming-expand"));
    expect(screen.getByTestId("briefing-upcoming-hours")).toBeTruthy();
  });

  it("W2 펼침: 빠른 노트 = 저장 위치(quick_note_folder_id), 시간축 = 근무 시간 칸으로 가는 링크", async () => {
    callMock.mockImplementation((cmd: string) => Promise.resolve(cmd === "folder_list_meta" ? { folders: [{ id: "f1", name: "일기", color_hue: null, auto_role: null }] } : { ok: true }));
    useSettingsStore.setState({ quickNoteFolderId: "" } as any);
    render(<BriefBlocksSection />);
    fireEvent.click(screen.getByTestId("brief-block-quick_note-expand"));
    expect(screen.getByTestId("brief-block-quick-note-folder")).toBeTruthy();
    fireEvent.click(screen.getByTestId("brief-block-axis-expand"));
    fireEvent.click(screen.getByTestId("brief-block-axis-go"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("settings_window_open", expect.objectContaining({ anchor: "calendar_work_hours" })));
  });

  it("W3: 딥링크로 도착한 앵커가 줄 안에 있으면 그 줄이 펼쳐진다", () => {
    expect(blockForAnchor("phrase_sources")).toBe("hero_phrase");
    expect(blockForAnchor("brief_block_quick_note")).toBe("quick_note");
    expect(blockForAnchor("brief_block_update")).toBeNull(); // 펼칠 게 없는 줄
    render(
      <SettingsAnchorContext.Provider value={{ name: "briefing_upcoming_hours" }}>
        <BriefBlocksSection />
      </SettingsAnchorContext.Provider>,
    );
    expect(document.getElementById(anchorId("briefing_upcoming_hours"))).not.toBeNull();
  });
});

describe("HabitForm — 기간 띠(segmented) · 요일 같은 줄", () => {
  const openAdd = async () => {
    mockHabits([]);
    useSettingsStore.setState({ uiLang: "en" } as any);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "항목" } });
    setIcon("📝");
  };

  it("the period select: No end ↔ Set period; the quick-pick popover fills 1 wk / 1 mo / 3 mo; 'No end' clears", async () => {
    await openAdd();
    expect(pressed("habit-period-none")).toBe(true);
    expect(screen.queryByTestId("habit-ends-input")).toBeNull();
    setPeriod("Set period"); // 입력만 열린다
    expect((screen.getByTestId("habit-ends-input") as HTMLInputElement).value).toBe("");
    openQuick();
    fireEvent.click(screen.getByTestId("habit-ends-quick-1m"));
    const ends = (screen.getByTestId("habit-ends-input") as HTMLInputElement).value;
    expect(ends).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ ends_on: ends })));
    callMock.mockClear();
    fireEvent.click(screen.getByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "다시" } });
    setPeriod("Set period");
    openQuick();
    fireEvent.click(screen.getByTestId("habit-ends-quick-1w"));
    setPeriod("No end");
    expect(screen.queryByTestId("habit-ends-input")).toBeNull();
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.anything()));
    expect(callMock.mock.calls.find((c) => c[0] === "habit_create")![1].ends_on).toBeUndefined();
  });

  it("Set period = start ~ end: the start defaults to today, the quick picks count from the START, a changed start is sent as starts_on (an unchanged one is not)", async () => {
    await openAdd();
    setPeriod("Set period");
    const today = isoLocal(new Date());
    const starts = screen.getByTestId("habit-starts-input") as HTMLInputElement;
    expect(starts.value).toBe(today);
    const row = screen.getByTestId("habit-row-range");
    expect(row.contains(starts) && row.contains(screen.getByTestId("habit-ends-input")) && row.contains(screen.getByTestId("habit-ends-quick"))).toBe(true);
    // 시작을 바꾸면 빠른 선택(1주)은 그 시작 기준
    fireEvent.change(starts, { target: { value: "2099-03-01" } });
    fireEvent.blur(starts);
    openQuick();
    fireEvent.click(screen.getByTestId("habit-ends-quick-1w"));
    expect((screen.getByTestId("habit-ends-input") as HTMLInputElement).value).toBe("2099-03-08");
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ starts_on: "2099-03-01", ends_on: "2099-03-08" })));
    callMock.mockClear();
    // 시작을 안 건드리면 보내지 않는다(서버 NULL = 만든 날)
    fireEvent.click(screen.getByTestId("habit-add-btn"));
    fireEvent.change(screen.getByTestId("habit-title-input"), { target: { value: "다시" } });
    setPeriod("Set period");
    fireEvent.change(screen.getByTestId("habit-ends-input"), { target: { value: "2099-04-01" } });
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.objectContaining({ ends_on: "2099-04-01" })));
    expect(callMock.mock.calls.find((c) => c[0] === "habit_create")![1].starts_on).toBeUndefined();
  });

  it("a start after the end, or a non-date start, blocks saving with a message; 'No end' clears the start too", async () => {
    await openAdd();
    setPeriod("Set period");
    fireEvent.change(screen.getByTestId("habit-ends-input"), { target: { value: "2099-01-10" } });
    fireEvent.blur(screen.getByTestId("habit-ends-input"));
    const starts = screen.getByTestId("habit-starts-input");
    fireEvent.change(starts, { target: { value: "2099-02-01" } });
    fireEvent.blur(starts);
    expect(screen.getByTestId("habit-starts-error").textContent).toContain("after the end");
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    expect(callMock).not.toHaveBeenCalledWith("habit_create", expect.anything());
    fireEvent.change(starts, { target: { value: "nope" } });
    fireEvent.blur(starts);
    expect(screen.getByTestId("habit-starts-error").textContent).toContain("YYYY-MM-DD");
    setPeriod("No end");
    expect(screen.queryByTestId("habit-starts-input")).toBeNull();
    fireEvent.click(screen.getByTestId("habit-form-save-btn"));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith("habit_create", expect.anything()));
    expect(callMock.mock.calls.find((c) => c[0] === "habit_create")![1].starts_on).toBeUndefined();
  });

  it("the weekday button (32px, next to the daily cycle) opens a popover with a multi-toggle group of 7 equal cells; the button lights when not every day", async () => {
    await openAdd();
    const row = screen.getByTestId("habit-row-type");
    const btn = screen.getByTestId("habit-weekdays-btn");
    expect(row.contains(btn)).toBe(true);
    expect(btn.getAttribute("data-active")).toBeNull(); // 매일 = 꺼진 모양
    fireEvent.click(btn);
    const cells = Array.from(screen.getByTestId("habit-weekday-0").parentElement!.children) as HTMLElement[];
    expect(cells).toHaveLength(7);
    expect(cells.every((c) => c.getAttribute("aria-pressed") === "true")).toBe(true);
    fireEvent.click(screen.getByTestId("habit-weekday-6"));
    expect(screen.getByTestId("habit-weekday-6").getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("habit-weekday-0").getAttribute("aria-pressed")).toBe("true"); // 다중 토글 — 다른 칸은 그대로
    expect(btn.getAttribute("data-active")).toBe("1");
  });

  it("footer: 삭제 and 전체 리셋 are the same quiet danger text buttons, 저장 is the only primary button", async () => {
    mockHabits([{ ...habit("h1", "독서"), icon: "📚", created_at: "2026-01-01T00:00:00Z" }]);
    useSettingsStore.setState({ uiLang: "en", activeWorkspaceId: "w1" } as any);
    render(<HabitsEditor />);
    fireEvent.click(await screen.findByTestId("habit-edit-h1"));
    const del = screen.getByTestId("habit-form-delete-btn");
    const reset = screen.getByTestId("habit-reset-btn");
    expect(del.className).toBe(reset.className);
    expect(del.className).toContain("brf-ghost-danger");
    const save = screen.getByTestId("habit-form-save-btn");
    expect(save.className).toContain("btn-primary");
    expect(screen.getByTestId("habit-row-actions").querySelectorAll(".btn-primary")).toHaveLength(1);
  });
});
