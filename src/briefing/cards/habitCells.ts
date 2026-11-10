/**
 * 습관 한 칸의 상태와 날짜 글자 — 카드 한 줄 잔디·모달 달력·폼 미리보기가 같이 쓴다. (옛 합산 12주 히트맵은 걷어냈다 — 오너 2026-11-04.)
 */

import { t } from "../../i18n/t";
import type { Habit, HabitDay } from "../../lib/commands.gen";
import { isoLocal } from "../../lib/dateUtils";

/**
 * 습관 한 칸의 상태(GRILL-2026-11-03 H2·H4) — done 완료 / off 쉬는 요일·생성 전·기한 뒤(누를 수 없는 빈자리) / open 오늘 미체크(아직 할 수 있다)
 * / missed 지난 날 놓침 / free 주 N회 목표 습관의 "체크할 수 있지만 꼭은 아닌" 날(중립) / upcoming 오늘 뒤 남은 날.
 * **완료가 이긴다**(쉬는 요일에 남은 체크도 완료로 보이고 풀 수 있다).
 * `goalDue`: null = 주 N회 목표 없는 습관(안 한 지난 날 = missed), boolean = 목표 습관이고 그 값이 오늘 갚아야 하는가(due_today) —
 * spare = 기간 목표를 이미 채운 뒤 남은 칸(안 한 free·남은 날) — 흐리게, "쉬어도 된다"(habitCellState 는 돌려주지 않고 goalStripCells 가 얹는다).
 * 목표 습관은 안 한 날이 놓침이 아니라 free 이고, 오늘은 갚아야 할 때만 open(목표를 이미 채웠으면 오늘도 free).
 */
export type HabitCellState = "done" | "off" | "open" | "missed" | "free" | "upcoming" | "spare";
export function habitCellState(scheduled: boolean, done: boolean, day: string, today: string, goalDue: boolean | null = null): HabitCellState {
  if (done) return "done";
  if (day > today) return "upcoming";
  if (!scheduled) return "off";
  if (goalDue !== null) return day === today && goalDue ? "open" : "free";
  return day >= today ? "open" : "missed";
}

/**
 * 기간 목표 습관(주 N회 = 이번 주 7칸, 월 N회 = 이번 달 전체)의 카드 스트립 칸 — habit_week 의 goal_days(서버가 goal_week_start 로 자른 기간 전체)를 그대로
 * 칸으로 쓴다(기간 경계는 서버 한 곳). 규칙: ① 안 한 날은 free(중립, 놓침 색 없음) ② 목표를 채우면 남은 안 한 칸은 spare(흐림)
 * ③ 칸 툴팁 = 상태 한 줄 + 그날까지의 기간 진행("이번 주 2/3째", 오늘 뒤 칸은 생략).
 * 기한(endsOn)이 이 기간의 끝보다 이르면 null — 부르는 쪽이 기존 기한 규칙(habitStripRange)으로 그린다.
 */
export function goalStripCells(
  g: { n: number; unit: "week" | "month"; endsOn: string | null; days: HabitDay[]; due: boolean },
  today: string,
): { day: string; state: HabitCellState; tip: string }[] | null {
  if (g.days.length === 0) return null;
  if (g.endsOn && g.endsOn < g.days[g.days.length - 1].day) return null;
  const met = g.days.filter((d) => d.done).length >= g.n;
  let cum = 0;
  return g.days.map((d) => {
    if (d.done) cum++;
    let state = habitCellState(d.scheduled, d.done, d.day, today, g.due);
    if (met && (state === "free" || state === "upcoming" || state === "open")) state = "spare";
    const base = t(`briefing.habit_cell_${state}`);
    const progress = d.day <= today ? t(g.unit === "month" ? "briefing.habit_goal_month_upto" : "briefing.habit_goal_week_upto", { done: cum, n: g.n }) : "";
    return { day: d.day, state, tip: progress ? `${base}\n${progress}` : base };
  });
}

/**
 * 기간 상한형(주 N회 이하·월 N회 이하)의 카드 스트립 칸 — 이번 기간(goal_days) 칸마다 그날 발생 횟수를 **불투명도**로(숫자 없음, 기간 안 최대 발생일 대비 25~100%),
 * 기간 합계가 한도 N 을 넘었으면 그 칸들이 경고색(weighted_over — 실패가 정보라 놓침 색을 쓴다). 발생 없는 칸은 중립(free·오늘 고리·남은 날).
 * 툴팁 = 발생 횟수 + 그날까지의 기간 합계와 한도("이번 주 2/3 이하"). 판정(합계 <= N)은 서버 한 곳, 여기는 합계를 그릴 뿐이다.
 */
export function periodMaxStripCells(
  g: { n: number; unit: "week" | "month"; days: HabitDay[]; countUnit: string },
  today: string,
): { day: string; state: HabitCellState | "weighted" | "weighted_over"; fill?: number; tip: string }[] {
  const total = g.days.reduce((a, d) => a + d.count, 0);
  const max = Math.max(1, ...g.days.map((d) => d.count));
  const over = total > g.n;
  let cum = 0;
  return g.days.map((d) => {
    cum += d.count;
    const progress = d.day <= today ? t(g.unit === "month" ? "briefing.habit_goal_month_max" : "briefing.habit_goal_week_max", { done: cum, n: g.n }) : "";
    if (d.count > 0) {
      const line = t("briefing.habit_cell_occurred", { count: d.count, unit: g.countUnit });
      return { day: d.day, state: over ? "weighted_over" : "weighted", fill: Math.round(25 + (75 * d.count) / max), tip: progress ? `${line}\n${progress}` : line };
    }
    const state = habitCellState(d.scheduled, false, d.day, today, true);
    const base = t(`briefing.habit_cell_${state === "open" || state === "missed" ? "free" : state}`);
    return { day: d.day, state: state === "missed" || state === "open" ? "free" : state, tip: progress ? `${base}\n${progress}` : base };
  });
}

/**
 * 작은 월 달력 칸의 달성 농도 단계 0..4 — done/scheduled(그날 해야 하는 습관 중 한 비율). 0 = 틴트 없음(예정 없음·하나도 안 함).
 * 분모(scheduled)는 서버 합산 history 가 이미 센다: dday 제외, 주/월 N회 목표 습관은 **체크한 날만** 분자·분모(안 한 날이 놓침으로 안 보인다 —
 * habitCellState 의 free 와 같은 취급), 횟수형은 달성 여부. 여기서 다시 세지 않는다.
 */
export function habitTintLevel(done: number, scheduled: number): 0 | 1 | 2 | 3 | 4 {
  if (scheduled <= 0 || done <= 0) return 0;
  if (done >= scheduled) return 4;
  const r = done / scheduled;
  return r < 1 / 3 ? 1 : r < 2 / 3 ? 2 : 3;
}

/** "YYYY-MM-DD" → 로캘 날짜·요일 글자. UTC 로 읽어 타임존에 흔들리지 않는다 — Intl 포매터는 만들기 비싸 한 번만 만든다(useMemo). */
export type DayFmt = (day: string) => { date: string; weekday: string };
export function dayFormatter(uiLang: string): DayFmt {
  const md = new Intl.DateTimeFormat(uiLang || "en", { month: "numeric", day: "numeric", timeZone: "UTC" });
  const wd = new Intl.DateTimeFormat(uiLang || "en", { weekday: "short", timeZone: "UTC" });
  return (day) => {
    const d = new Date(`${day}T00:00:00Z`);
    return { date: md.format(d), weekday: wd.format(d) };
  };
}

/** "YYYY-MM-DD" → "M/D"(로캘 점표기가 아닌 슬래시 — 기간 글자·기간 점 title 공용). */
export const mdText = (iso: string): string => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;

/**
 * 습관의 유효 시작일(로컬 "YYYY-MM-DD") — starts_on 이 있으면 그날, 없으면 만든 날. 서버 repo/habits.rs start_local 의 거울이고, 이 날 이전은 체크·집계 밖이다.
 * 만든 시각을 읽을 수 없으면 "" (가드 없음).
 */
export function habitStartDay(h: Pick<Habit, "starts_on" | "created_at">): string {
  if (h.starts_on) return h.starts_on;
  const d = new Date(h.created_at);
  if (Number.isNaN(+d)) return "";
  return isoLocal(d);
}

/** D-day 진행 띠의 최대 칸 수(습관 띠와 같은 30칸). */
export const DDAY_STRIP_MAX = 30;

const utcMs = (iso: string): number => Date.parse(`${iso}T00:00:00Z`);
const daysBetween = (a: string, b: string): number => Math.round((utcMs(b) - utcMs(a)) / 86_400_000);

/**
 * D-day 카드의 진행 띠(PLAN-2026-11-08-brief-tab D7·D8) — 시작일(starts_on ?? 만든 날)부터 목표일까지를 습관 띠와 같은 칸 모양으로.
 * 기간이 30일 이하면 하루 한 칸, 더 길면 30칸에 고르게 나눈다(칸의 날짜 = 그 칸이 시작하는 날, 마지막 칸 = 목표일).
 * 오늘 이전(포함)의 칸은 지난 날(done), 그 뒤는 남은 날(upcoming). 시작일이 목표일과 같거나 늦으면(기간 0일 이하) null — 띠를 그리지 않는다.
 */
export function ddayStripCells(start: string, today: string, endsOn: string): { day: string; state: "done" | "upcoming" }[] | null {
  if (!start || !endsOn || Number.isNaN(utcMs(start)) || Number.isNaN(utcMs(endsOn))) return null;
  const span = daysBetween(start, endsOn);
  if (span < 1) return null;
  const n = Math.min(DDAY_STRIP_MAX, span + 1);
  return Array.from({ length: n }, (_, i) => {
    const offset = n === span + 1 ? i : Math.round((i * span) / (n - 1));
    const d = new Date(utcMs(start) + offset * 86_400_000);
    const day = d.toISOString().slice(0, 10);
    return { day, state: day <= today ? ("done" as const) : ("upcoming" as const) };
  });
}
