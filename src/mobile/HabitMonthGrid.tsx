import { useLayoutEffect, useMemo, useRef, type MutableRefObject, type ReactNode } from "react";
import { habitStartDay } from "../briefing/cards/habitCells";
import { countAchieved, isCountHabit } from "../briefing/cards/habitCount";
import { dayAfter, notifyHabitsChanged, useHabitRange } from "../briefing/hooks/useBriefingData";
import { dayLabel, weekdayShortLabels } from "../components/home/dateFmt";
import { t } from "../i18n/t";
import type { HabitWeekRow } from "../lib/commands.gen";
import { call } from "../lib/invoke";
import { dismissToast, showUndoToast } from "../lib/undo";
import { consumeLongPress } from "../lib/longPress";
import { usePressHold } from "./usePressHold";
import { useSettingsStore } from "../stores/settings";

/** 큰 격자가 한 번에 보여 주는 주 수 — 한 달 남짓. 12주를 한 화면에 키우면 화면을 거의 다 먹어서 6주씩 넘긴다. */
export const GRID_WEEKS = 6;
const EXPAND_MS = 320;

/** 한 페이지(6주 = 42일)의 날짜들 — page 0 = 오늘이 든 주에서 끝나는 최근 6주, 클수록 과거. 주 시작 요일에 맞춘다. */
export function gridPageDays(today: string, weekStart: "monday" | "sunday", page: number): string[] {
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0=일
  const col = weekStart === "monday" ? (dow + 6) % 7 : dow;
  const end = dayAfter(today, 6 - col - page * GRID_WEEKS * 7);
  const start = dayAfter(end, -(GRID_WEEKS * 7 - 1));
  return Array.from({ length: GRID_WEEKS * 7 }, (_, i) => dayAfter(start, i));
}

/**
 * 큰 잔디 격자 — 접힌 한 줄 잔디의 칸들이 이 자리로 **커지며** 옮겨 온다(FLIP: 줄의 같은 날짜 칸 → 격자 칸, Web Animations).
 * 요일 머리글 · 칸마다 날짜 숫자 · 달이 바뀌는 칸에 월 표시 · 오늘 강조 · 미래 흐림. 칸을 누르면 그날 기록을 토글(되돌리기 토스트).
 * `stripRects` 는 HabitRow 가 펼치기 직전에 잰 줄 칸들의 위치(날짜 → rect).
 */
export function HabitMonthGrid({
  row,
  today,
  offline,
  open,
  page,
  stripRects,
}: {
  row: HabitWeekRow;
  today: string;
  offline: boolean;
  open: boolean;
  page: number;
  stripRects: MutableRefObject<Map<string, DOMRect> | null>;
}) {
  const uiLang = useSettingsStore((s) => s.uiLang) || "ko";
  const weekStart = useSettingsStore((s) => s.weekStart) === "monday" ? "monday" : "sunday";
  const days = useMemo(() => gridPageDays(today, weekStart, page), [today, weekStart, page]);
  const { history, reload, patchDay } = useHabitRange(row.habit.id, days[0], days[days.length - 1], today, !offline);
  const byDay = useMemo(() => new Map((history?.days ?? []).map((d) => [d.day, d])), [history]);
  const startDay = habitStartDay(row.habit);
  const weekdays = weekdayShortLabels(uiLang, weekStart);
  const gridRef = useRef<HTMLDivElement>(null);

  // 펼칠 때마다: 줄의 칸 위치 → 격자 칸 위치로 transform 을 이어 붙인다. 줄에 없는 날짜는 줄의 양끝 칸에서 자란다.
  useLayoutEffect(() => {
    const first = stripRects.current;
    const grid = gridRef.current;
    if (!open || !first || first.size === 0 || !grid || typeof grid.animate !== "function") return;
    if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const keys = [...first.keys()].sort();
    const lo = first.get(keys[0])!;
    const hi = first.get(keys[keys.length - 1])!;
    grid.querySelectorAll<HTMLElement>("[data-day]").forEach((el, i) => {
      const day = el.dataset.day!;
      const from = first.get(day) ?? (day < keys[0] ? lo : hi);
      const to = el.getBoundingClientRect();
      if (!to.width || !to.height) return;
      const dx = from.left - to.left;
      const dy = from.top - to.top;
      el.animate(
        [
          { transform: `translate(${dx}px, ${dy}px) scale(${from.width / to.width}, ${from.height / to.height})`, transformOrigin: "0 0", opacity: 0.5 },
          { transform: "none", transformOrigin: "0 0", opacity: 1 },
        ],
        { duration: EXPAND_MS, delay: Math.floor(i / 7) * 14, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "backwards" },
      );
    });
    stripRects.current = null;
  }, [open, stripRects]);

  // 칸 탭 +1 · 롱프레스 −1. 날짜별 "지금 값"(낙관)과 쓰기 줄을 따로 둬서 빠른 연타도 값이 뒤섞이지 않는다(쓰기는 날짜마다 순서대로).
  const vals = useRef(new Map<string, number>());
  const chain = useRef(new Map<string, { p: Promise<void>; n: number }>());
  const burst = useRef<{ day: string; before: number; id: number; at: number } | null>(null);
  const isCount = isCountHabit(row.habit);
  const habitId = row.habit.id;
  const write = (day: string, v: number) => {
    const cur = chain.current.get(day) ?? { p: Promise.resolve(), n: 0 };
    cur.n++;
    cur.p = cur.p
      .then(async () => {
        try {
          await call("habit_check", isCount ? { habit_id: habitId, day, done: v > 0, count: v } : { habit_id: habitId, day, done: v > 0 });
          notifyHabitsChanged();
        } catch {
          // 실패 → 서버 값으로 되돌림(낙관 갱신의 롤백). call() 이 이미 오류 토스트를 띄웠다.
          vals.current.delete(day);
          burst.current = null;
          reload();
        }
      })
      .finally(() => {
        if (--cur.n <= 0) { chain.current.delete(day); vals.current.delete(day); }
      });
    chain.current.set(day, cur);
  };
  const setValue = (day: string, v: number) => {
    vals.current.set(day, v);
    if (isCount) patchDay(day, countAchieved(row.habit, v), v);
    else patchDay(day, v > 0);
    write(day, v);
  };
  const adjust = (day: string, delta: 1 | -1) => {
    if (offline || day > today || (startDay && day < startDay)) return;
    if (row.habit.ends_on && day > row.habit.ends_on) return;
    const rec = byDay.get(day);
    const cur = vals.current.get(day) ?? (isCount ? rec?.count ?? 0 : (rec?.done ?? 0) > 0 ? 1 : 0);
    const next = isCount ? Math.max(0, cur + delta) : delta > 0 ? 1 : 0;
    if (next === cur) return;
    setValue(day, next);
    // 같은 날짜를 5초 안에 다시 누르면 알림을 하나로 합친다("+3") — 되돌리기는 연타 전 값으로.
    const prevBurst = burst.current && burst.current.day === day && Date.now() - burst.current.at < 5000 ? burst.current : null;
    if (prevBurst) dismissToast(prevBurst.id);
    const before = prevBurst ? prevBurst.before : cur;
    const net = next - before;
    if (net === 0) { burst.current = null; return; }
    const label = dayLabel(day, uiLang, { month: "numeric", day: "numeric" });
    const text = isCount ? t("mobileHabit.cell_delta", { day: label, delta: `${net > 0 ? "+" : "−"}${Math.abs(net)}` }) : t("mobile.habit_day_updated", { day: label });
    const id = showUndoToast(text, () => { burst.current = null; setValue(day, before); });
    burst.current = { day, before, id, at: Date.now() };
  };

  return (
    <div className="mobile-habit-month" data-testid={`habit-12w-${row.habit.id}`}>
      <div className="mobile-month-dow" aria-hidden="true">
        {weekdays.map((wd, i) => <span key={`${wd}-${i}`}>{wd}</span>)}
      </div>
      <div className="mobile-month-grid" ref={gridRef} role="group" aria-label={t("mobile.habit_12w_aria", { title: row.habit.title })}>
        {days.map((day, i) => {
          const rec = byDay.get(day);
          const future = day > today;
          const blocked = future || Boolean(startDay && day < startDay) || Boolean(row.habit.ends_on && day > row.habit.ends_on);
          const done = !blocked && (rec?.done ?? 0) > 0;
          const missed = !blocked && !done && (rec?.scheduled ?? 0) > 0 && day < today;
          const cls = ["mobile-month-cell", done && "is-done", missed && "is-missed", day === today && "is-today", blocked && "is-blocked", future && "is-future"].filter(Boolean).join(" ");
          const d = Number(day.slice(8));
          const value = isCount ? vals.current.get(day) ?? rec?.count ?? 0 : done ? 1 : 0;
          const state = isCount ? `${value}/${row.habit.count_target ?? 0}${row.habit.count_unit ?? ""}` : done ? t("briefing.habit_cell_done") : t("briefing.habit_cell_open");
          return (
            <GridCell
              key={day}
              day={day}
              cls={cls}
              disabled={blocked || offline}
              pressed={done}
              label={`${dayLabel(day, uiLang, { month: "numeric", day: "numeric" })} ${state}`}
              hint={t(isCount ? "mobileHabit.cell_hint_count" : "mobileHabit.cell_hint_check")}
              onPlus={() => adjust(day, 1)}
              onMinus={() => adjust(day, -1)}
            >
              {(i === 0 || d === 1) && <small className="mobile-month-m">{dayLabel(day, uiLang, { month: "short" })}</small>}
              <span className="mobile-month-d">{d}</span>
              {isCount && value > 0 && <small className="mobile-month-v">{value}</small>}
            </GridCell>
          );
        })}
      </div>
      <p className="mobile-hcal-hint">{t("mobile.habit_12w_hint")}</p>
    </div>
  );
}

/** 격자 칸 — 탭 = +1(체크형은 완료), 롱프레스 = −1(체크형은 해제). 키보드: Enter/Space = +1, Backspace/Delete/− = −1. */
function GridCell({
  day, cls, disabled, pressed, label, hint, onPlus, onMinus, children,
}: {
  day: string; cls: string; disabled: boolean; pressed: boolean; label: string; hint: string;
  onPlus: () => void; onMinus: () => void; children: ReactNode;
}) {
  const hold = usePressHold(onMinus, !disabled);
  return (
    <button
      type="button"
      className={cls}
      data-day={day}
      data-testid={`habit-12w-cell-${day}`}
      disabled={disabled}
      aria-pressed={pressed}
      aria-label={label}
      aria-description={hint}
      aria-keyshortcuts="Backspace Delete"
      {...hold}
      onClick={(e) => {
        e.stopPropagation();
        if (consumeLongPress()) return;
        onPlus();
      }}
      onKeyDown={(e) => {
        if (e.key === "Backspace" || e.key === "Delete" || e.key === "-") { e.preventDefault(); onMinus(); }
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </button>
  );
}
