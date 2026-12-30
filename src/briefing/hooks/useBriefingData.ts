/**
 * 브리핑 창의 데이터 관문 — 카드는 IPC 를 직접 부르지 않고 여기 훅만 쓴다(PLAN-2026-09-30 §2).
 * 창 하나가 자체 zustand 스토어를 가지므로 노트 스토어는 쓰지 않고 전부 커맨드로 읽는다.
 *
 * 규칙: 날짜는 전부 **로컬일** 문자열("YYYY-MM-DD"). 순수 계산(요일 마스크·내일·새 항목 수·체크 갱신)은
 * 훅 밖 함수로 빼서 테스트한다. 실패는 카드가 조용히 비지 않도록 status "error" + reportFallback.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { call, callSilent } from "../../lib/invoke";
import { scheduleMonth, scheduleRoutines, SCHEDULE_TTL_MS } from "../scheduleCache";
import { useScheduleVersion } from "../scheduleVersion";
import { cachedRequest, invalidate } from "../requestCache";
import { reportFallback } from "../../lib/diag";
import { displayTitleOf } from "../../lib/noteTitle";
import { t } from "../../i18n/t";
import { holidaysForYear } from "../../lib/holidays";
import { collapseOccurrencesForDay, parseHhmm, rowIsSameDay, startsOnDay } from "../../components/home/calendarLayout";
import { addDaysIso, isoWeekdayBit } from "../../components/home/dateFmt";
import { FACTORY_DEFAULT_MAP_LOCATION, useSettingsStore } from "../../stores/settings";
import {
  fetchDailyForecast,
  fetchHourlyForecast,
  fetchWeather,
  resolveWeatherLocation,
  type DailyForecast,
  type HourlyForecast,
  type LatLng,
  type WeatherSnapshot,
} from "../../lib/weather";
import { listenMany } from "../../lib/tauriListen";
import { useBriefActive } from "../openNote";
import { BRAIN_RUN_FINISHED_EVENT } from "../../lib/brain";
import type {
  BrainProposals,
  CalendarItem,
  BriefingRecentCollectedOutput,
  BriefingRecentNotesOutput,
  BriefingResumeOutput,
  ResumeRow,
  CollectedNote,
  CollectSource,
  HabitHistory,
  HabitPeriod,
  HabitWeek,
  HabitWeekRow,
  RecentWorkNote,
  TimelineRoutine,
} from "../../lib/commands.gen";
import { pad2 } from "../../lib/dateUtils";

export type LoadStatus = "loading" | "ready" | "error";

/* ───────────────────────── 순수 계산 ───────────────────────── */

/** (연, 0기준 월, 일) → "YYYY-MM-DD". */
export const ymd = (y: number, m0: number, d: number) => `${y}-${pad2(m0 + 1)}-${pad2(d)}`;

/** "YYYY-MM-DD" 에 n 일을 더한다 — 구현은 `addDaysIso`(dateFmt) 한 곳이고, 여기는 형식이 깨졌으면 입력 그대로 돌려주는 폴백만 얹는다. */
export function dayAfter(day: string, n: number): string {
  return addDaysIso(day, n) ?? day;
}

export interface DayEntry {
  key: string;
  title: string;
  /** "HH:MM" — null 이면 종일. */
  start: string | null;
  end: string | null;
  kind: "routine" | "event";
  noteId: string | null;
  hue: number | null;
}

/** 그 날의 요일 비트에 걸리는 반복 일정(공휴일이면 skip_holidays 인 것 제외). */
export function routinesForDay(routines: TimelineRoutine[], day: string, isHoliday: boolean): TimelineRoutine[] {
  const bit = isoWeekdayBit(day);
  if (bit === 0) return [];
  return routines.filter((r) => (r.weekday_mask & bit) !== 0 && !(isHoliday && r.skip_holidays));
}

/** 반복 일정 + 노트 일정을 시각순으로 합친다(종일은 뒤). 같은 노트의 반복 회차가 겹쳐도 한 번만. */
export function buildDayEntries(
  day: string,
  routines: TimelineRoutine[],
  items: CalendarItem[],
  isHoliday: boolean,
): DayEntry[] {
  const out: DayEntry[] = routinesForDay(routines, day, isHoliday).map((r) => ({
    key: `r:${r.id}`,
    title: r.title,
    start: r.start_time,
    end: r.end_time,
    kind: "routine",
    noteId: null,
    hue: r.color_hue,
  }));
  // 같은 날짜 행(date_id)의 회차가 그 날 여럿 겹치면 하나만 남긴다 — 남기는 것은 **그 날 시작하는
  // 회차**다. 서버 정렬(span_start 오름차순)대로 첫 것을 남기면, 지난달에 시작해 이어지는 회차
  // (span_start 가 1일로 잘린 것)가 먼저 와서 그 날 23:22 에 시작하는 회차를 밀어내고 종일로
  // 보였다(2026-10-18).
  const dayItems = collapseOccurrencesForDay(items, day);
  for (const it of dayItems) {
    // 시각은 그 날 시작하는 항목만 갖는다(잘린 span_start 가 아니라 행의 시작 — startsOnDay).
    // 끝 시각은 행의 마지막 날 것이라(§1.3 I3) 하루짜리 행에서만 이 날의 끝이다.
    const timed = it.start_time != null && startsOnDay(it, day);
    out.push({
      key: `e:${it.date_id}`,
      // 센티널 제목("Untitled Note")이 브리핑 카드에 그대로 새지 않게 — 이 창은 notes 스토어를 싣지 않는다.
      title: displayTitleOf(it.title),
      start: timed ? it.start_time : null,
      end: timed && rowIsSameDay(it) ? it.end_time : null,
      kind: "event",
      noteId: it.note_id,
      hue: null,
    });
  }
  return out.sort((a, b) => {
    if (a.start === null && b.start === null) return 0;
    if (a.start === null) return 1;
    if (b.start === null) return -1;
    return a.start.localeCompare(b.start);
  });
}

/** 습관 체크 한 칸을 바꾼 새 HabitWeek — 낙관적 갱신과 롤백(반대값으로 다시 적용)이 같은 함수를 쓴다. */
export function applyHabitCheck(week: HabitWeek, habitId: string, day: string, done: boolean): HabitWeek {
  const rows = week.rows.map((row) => {
    if (row.habit.id !== habitId) return row;
    const days = row.days.map((d) => (d.day === day ? { ...d, done } : d));
    const done_count = days.filter((d) => d.scheduled && d.done).length;
    // 스트릭은 기준일(오늘) 체크만 정확히 ±1 이다(미체크 오늘은 어제부터 세므로). 다른 날 체크는 이음/끊김이
    // 서버 집계에 달려 있어 여기서 추측하지 않고, useHabitWeek.toggle 이 성공 뒤 재조회한다.
    const todayCell = day === week.today ? row.days.find((d) => d.day === day) : undefined;
    // 주 N회 목표 습관(H4) — 스트릭 단위가 일이 아니라 "목표를 채운 주"라 ±1 이 안 맞는다(reload 가 서버 값으로 맞춘다).
    // 오늘 체크는 이번 목표 주의 goal_done 만 ±1 한다. due_today("오늘 갚아야 하는가")는 오늘 체크로 안 바뀌므로 건드리지 않는다.
    const goal = row.habit.target_per_week != null || row.habit.target_per_month != null;
    const changed = todayCell !== undefined && todayCell.done !== done;
    const streak =
      !goal && todayCell?.scheduled && changed ? Math.max(0, row.streak + (done ? 1 : -1)) : row.streak;
    const goal_done = goal && changed && todayCell.scheduled ? Math.max(0, row.goal_done + (done ? 1 : -1)) : row.goal_done; // 목표는 체크할 수 있는 날(요일 마스크)만 센다
    // 목표 습관의 카드 잔디는 목표 기간 전체(goal_days)라 거기서도 같은 칸을 바꾼다.
    const goal_days = row.goal_days.map((d) => (d.day === day ? { ...d, done } : d));
    return {
      ...row,
      days,
      goal_days,
      streak,
      goal_done,
      done_count,
      rate: row.scheduled_count > 0 ? done_count / row.scheduled_count : null,
    };
  });
  const done_count = rows.reduce((s, r) => s + r.done_count, 0);
  return {
    ...week,
    rows,
    done_count,
    rate: week.scheduled_count > 0 ? done_count / week.scheduled_count : null,
  };
}

/**
 * 횟수형 습관의 한 날 횟수를 바꾼 새 HabitWeek(낙관적 갱신) — done = 그 횟수의 달성 여부(호출자가 거울 판정으로 계산).
 * 스트릭·평생 달성률·due_today 는 서버 집계라 여기서 추측하지 않는다(성공 뒤 재조회가 맞춘다).
 */
export function applyHabitCount(week: HabitWeek, habitId: string, day: string, count: number, done: boolean): HabitWeek {
  const rows = week.rows.map((row) => {
    if (row.habit.id !== habitId) return row;
    const days = row.days.map((d) => (d.day === day ? { ...d, count, done } : d));
    if (row.habit.count_period) {
      // 기간 상한형 — 7일 집계엔 안 들어가고(done_count 0), 이번 기간 칸과 합계(goal_done)만 바뀐다. 못 지킴 판정은 서버(재조회가 맞춘다).
      const goal_days = row.goal_days.map((d) => (d.day === day ? { ...d, count, done: count > 0 } : d));
      return { ...row, days, goal_days, goal_done: goal_days.reduce((a, d) => a + d.count, 0) };
    }
    return { ...row, days, done_count: days.filter((d) => d.scheduled && d.done).length };
  });
  const done_count = rows.reduce((s, r) => s + r.done_count, 0);
  return { ...week, rows, done_count, rate: week.scheduled_count > 0 ? done_count / week.scheduled_count : null };
}

/**
 * 오늘 갚아야 하는 습관 — 서버가 정한 `due_today`(= 오늘이 체크할 수 있는 날이고, 주 N회 목표 습관이면 오늘 전까지 이번 주 체크가 N 미만)
 * 한 가지 판정(GRILL-2026-11-03 H4). n/m 머리·넛지·저녁 "오늘 정리"·OS 요약이 전부 이 함수만 쓴다 — 둘째 필터를 두지 않는다.
 * `done` = 그 습관의 오늘 칸이 체크됐나. 목표를 이미 채운 날의 덤 체크는 due_today 가 안 바뀌므로 n/m 에 안 잡힌다.
 */
export function owedToday(week: HabitWeek): { row: HabitWeekRow; done: boolean }[] {
  const out: { row: HabitWeekRow; done: boolean }[] = [];
  for (const row of week.rows) {
    if (!row.due_today) continue;
    out.push({ row, done: row.days.find((x) => x.day === week.today)?.done === true });
  }
  return out;
}

/** 헤더 "n/m 완료" — 오늘 갚아야 하는 습관(owedToday)만 센다. */
export function todayHabitStats(week: HabitWeek): { done: number; total: number } {
  const owed = owedToday(week);
  return { done: owed.filter((o) => o.done).length, total: owed.length };
}

/** 두 "YYYY-MM-DD" 사이의 일수(to - from). UTC 산술이라 DST 에 흔들리지 않는다. */
export function daysUntil(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** "HH:MM" → 분. 형식이 깨졌으면 null. */
export const timeToMinutes = parseHhmm; // 시각 파서는 calendarLayout.parseHhmm 하나(D4)

/* ───────────────────────── 훅 ───────────────────────── */

/** 비동기 조회 한 개의 loading/ready/error + 다시 불러오기. 언마운트·deps 변경 뒤 도착한 응답은 버린다. */
function useLoad<T>(
  load: ((fresh: boolean) => Promise<T>) | null,
  deps: unknown[],
  opts?: { focusAlways?: boolean },
): {
  status: LoadStatus;
  data: T | null;
  reload: () => void;
  setData: (fn: (prev: T | null) => T | null) => void;
} {
  const [state, setState] = useState<{ status: LoadStatus; data: T | null }>({ status: "loading", data: null });
  const [tick, setTick] = useState(0);
  const active = useBriefActive(); // 숨은 브리프는 조회하지 않는다 — 보이게 되면 이 값이 바뀌어 아래 효과가 한 번 다시 읽는다(N1)
  const fresh = useRef(false); // reload()/포커스 복귀 뒤의 다음 로드는 캐시를 우회한다
  const loadedAt = useRef(0);
  const lastDeps = useRef<string | null>(null);
  useEffect(() => {
    if (!load) {
      setState({ status: "loading", data: null });
      return;
    }
    if (!active) return;
    let cancelled = false;
    // 조회 대상(deps)이 바뀐 로드, 또는 아직 ready 가 아닌 상태의 재시도만 loading 으로 — 같은 대상의 재조회(포커스·reload)는
    // 기존 값을 그대로 보여 주며 갱신한다(카드가 깜빡이지 않게).
    const depsKey = JSON.stringify(deps);
    const depsChanged = lastDeps.current !== depsKey;
    lastDeps.current = depsKey;
    setState((s) => (depsChanged || s.status !== "ready" ? { status: "loading", data: s.data } : s));
    const bypass = fresh.current;
    fresh.current = false;
    load(bypass)
      .then((data) => {
        loadedAt.current = Date.now();
        if (!cancelled) setState({ status: "ready", data });
      })
      .catch(() => {
        // callSilent 가 이미 logError 로 남겼다 — 여기서는 카드가 오류 상태를 그리도록만 한다.
        if (!cancelled) setState((s) => ({ status: "error", data: s.data }));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick, active]);
  const reload = useCallback(() => {
    fresh.current = true;
    setTick((n) => n + 1);
  }, []);
  // 본 창에서 바뀐 일정·습관·노트 반영: 창이 포커스로 돌아왔고 마지막 로드가 TTL 보다 오래됐으면 새로 읽는다.
  const enabled = load !== null && active;
  const focusAlways = opts?.focusAlways === true;
  useEffect(() => {
    if (!enabled) return;
    const onFocus = () => {
      // focusAlways(일정 카드) — 설정 창에서 반복 일정을 고치고 돌아오면 TTL 안이어도 다시 읽는다. scheduleCache 가 반복
      // 일정 항목을 이미 포커스에서 만료시켰으므로 캐시 우회(fresh)는 필요 없다(월 조회는 TTL 규칙 그대로).
      if (focusAlways) setTick((n) => n + 1);
      else if (Date.now() - loadedAt.current > SCHEDULE_TTL_MS) reload();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [enabled, reload, focusAlways]);
  const setData = useCallback(
    (fn: (prev: T | null) => T | null) => setState((s) => ({ ...s, data: fn(s.data) })),
    [],
  );
  return { status: state.status, data: state.data, reload, setData };
}

/** 일정이 바뀌었다는 신호(scheduleVersion)가 오면 같은 대상을 다시 읽는다 — 첫 값은 건너뛴다(마운트 로드와 겹치지 않게). */
export function useReloadOnScheduleChange(reload: () => void): void {
  const v = useScheduleVersion();
  const first = useRef(v);
  useEffect(() => {
    if (v !== first.current) reload();
  }, [v, reload]);
}

/** 하루치 일정(반복 일정 + 노트 일정). 반복 일정 조회만 실패하면 노트 일정은 보여 주고 폴백을 남긴다. */
export function useDaySchedule(day: string): { status: LoadStatus; entries: DayEntry[]; reload: () => void } {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const holidayRegion = useSettingsStore((s) => s.holidayRegion);
  const { status, data, reload } = useLoad<DayEntry[]>(
    workspaceId
      ? async (fresh) => {
          const [y, m] = day.split("-").map(Number);
          // 창 단위 캐시(scheduleCache) — 오늘·내일·시간축 카드가 같은 월 조회를 공유한다.
          const [routines, cal] = await Promise.all([
            scheduleRoutines(workspaceId, fresh).then((r) => r, (): TimelineRoutine[] | null => null),
            scheduleMonth(workspaceId, y, m, fresh).then((r) => r, (): CalendarItem[] | null => null),
          ]);
          if (routines === null && cal === null) throw new Error("schedule_unavailable");
          if (routines === null) reportFallback("briefing", "routine_list_failed", "schedule shown without routines");
          if (cal === null) reportFallback("briefing", "calendar_failed", "schedule shown without note events");
          const isHoliday = holidaysForYear(holidayRegion, y).has(day);
          return buildDayEntries(day, routines ?? [], cal ?? [], isHoliday);
        }
      : null,
    [workspaceId, day, holidayRegion],
    { focusAlways: true },
  );
  useReloadOnScheduleChange(reload);
  // 다른 날로 넘어가는 동안 이전 날의 일정이 새 날짜 밑에 남아 보이지 않게 ready 일 때만 내준다.
  return { status, entries: status === "ready" ? (data ?? []) : [], reload };
}

/**
 * `start` 부터 `n` 일의 DayEntry 묶음(days[i] = start+i) — 다가오는 일정 범위(24시간~7일)용. useDaySchedule 을 n 번 부르면
 * 훅 개수가 설정에 따라 바뀌므로 한 번의 로드로 필요한 달(최대 둘)을 같은 scheduleCache 에서 읽어 날마다 펼친다.
 */
export function useScheduleDays(start: string, n: number, enabled = true): { status: LoadStatus; days: DayEntry[][]; reload: () => void } {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const holidayRegion = useSettingsStore((s) => s.holidayRegion);
  const { status, data, reload } = useLoad<DayEntry[][]>(
    workspaceId && enabled
      ? async (fresh) => {
          const dayList = Array.from({ length: n }, (_, i) => dayAfter(start, i));
          const months = [...new Set(dayList.map((d) => d.slice(0, 7)))];
          const [routines, ...cals] = await Promise.all([
            scheduleRoutines(workspaceId, fresh).then((r) => r, (): TimelineRoutine[] | null => null),
            ...months.map((ym) => {
              const [y, m] = ym.split("-").map(Number);
              return scheduleMonth(workspaceId, y, m, fresh).then((r) => r, (): CalendarItem[] | null => null);
            }),
          ]);
          if (routines === null && cals.every((c) => c === null)) throw new Error("schedule_unavailable");
          if (routines === null) reportFallback("briefing", "routine_list_failed", "schedule shown without routines");
          if (cals.some((c) => c === null)) reportFallback("briefing", "calendar_failed", "schedule shown without note events");
          const byMonth = new Map(months.map((ym, i) => [ym, cals[i] ?? []]));
          return dayList.map((d) =>
            buildDayEntries(d, routines ?? [], byMonth.get(d.slice(0, 7)) ?? [], holidaysForYear(holidayRegion, Number(d.slice(0, 4))).has(d)),
          );
        }
      : null,
    [workspaceId, start, n, holidayRegion, enabled],
    { focusAlways: true },
  );
  useReloadOnScheduleChange(reload);
  return { status, days: status === "ready" ? (data ?? []) : [], reload };
}

export interface DayItems {
  /** 이 값이 어느 날 것인가 — 날짜를 넘기는 동안 이전 날의 항목을 새 날짜 밑에 그리지 않게 대조한다. */
  day: string;
  /** 그 날을 품은 달의 dashboard_calendar 항목 그대로 — 축은 planTimedDay 로 그 날 것만 고른다. */
  items: CalendarItem[];
  /** 다음 날을 품은 달의 항목 — 축의 익일 구간(tailPlan)이 쓴다. 같은 달이면 `items` 와 같은 배열이다(조회 재사용). */
  nextItems: CalendarItem[];
  /** 그 날 요일에 걸리는 반복 루틴(공휴일 제외 규칙까지 적용) — 축의 배경 띠. */
  routines: TimelineRoutine[];
  /** 그 날의 공휴일 이름(없으면 null). */
  holidayName: string | null;
}

/**
 * 쓰는 시간축(PLAN-2026-10-19 §4.3)의 데이터 — DayEntry 로 평탄화하기 **전**의 CalendarItem 이 필요하다
 * (축 칩은 date_id·rrule·is_occurrence 로 쓰기 경로를 탄다). 조회는 useDaySchedule 과 같은 캐시 키를 공유한다.
 * 반복 루틴 조회만 실패하면 노트 일정은 그대로 그리고 폴백을 남긴다(useDaySchedule 과 같은 규칙).
 */
export function useDayItems(day: string): { status: LoadStatus; data: DayItems | null; reload: () => void } {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const holidayRegion = useSettingsStore((s) => s.holidayRegion);
  const { status, data, reload } = useLoad<DayItems>(
    workspaceId
      ? async (fresh) => {
          const [y, m] = day.split("-").map(Number);
          const [routines, cal] = await Promise.all([
            scheduleRoutines(workspaceId, fresh).then((r) => r, (): TimelineRoutine[] | null => null),
            scheduleMonth(workspaceId, y, m, fresh).then((r) => r, (): CalendarItem[] | null => null),
          ]);
          if (cal === null) throw new Error("calendar_unavailable");
          // 익일 구간 — 다음 날이 다른 달이면 그 달만 한 번 더(scheduleMonth 캐시). 실패는 빈 구간으로 둔다(당일 축은 그대로).
          const [ny, nm] = dayAfter(day, 1).split("-").map(Number);
          const nextItems =
            ny === y && nm === m
              ? cal
              : await scheduleMonth(workspaceId, ny, nm, fresh).then((r) => r, (): CalendarItem[] => []);
          if (routines === null) reportFallback("briefing", "routine_list_failed", "axis shown without routine bands");
          const holidayName = holidaysForYear(holidayRegion, y).get(day) ?? null;
          return { day, items: cal, nextItems, routines: routinesForDay(routines ?? [], day, holidayName !== null), holidayName };
        }
      : null,
    [workspaceId, day, holidayRegion],
    { focusAlways: true },
  );
  useReloadOnScheduleChange(reload);
  // 같은 날의 재조회가 한 번 실패해도(useLoad 는 이전 값을 지킨다) 축을 비우지 않는다 — 날짜만 맞으면 그대로 그린다.
  // 같은 달 안에서 날을 옮겼으면 이미 가진 그 달 항목으로 바로 그린다 — 달력에서 날을 누를 때마다 빈 축이 번쩍이지 않게.
  // 루틴은 요일마다 달라 새 조회가 올 때까지 비운다.
  const shown = useMemo<DayItems | null>(() => {
    if (!data || data.day === day) return data;
    if (data.day.slice(0, 7) !== day.slice(0, 7)) return null;
    const nextSameMonth = dayAfter(day, 1).slice(0, 7) === day.slice(0, 7);
    return { ...data, day, nextItems: nextSameMonth ? data.items : [], routines: [], holidayName: holidaysForYear(holidayRegion, Number(day.slice(0, 4))).get(day) ?? null };
  }, [data, day, holidayRegion]);
  return { status, data: shown, reload };
}

const habitListeners = new Set<() => void>();

/** 습관이 바뀌었다(체크·추가·수정) — 이 창의 습관 캐시를 버리고 마운트된 주간을 전부 다시 읽는다. */
export function notifyHabitsChanged(): void {
  invalidate("habit:");
  for (const l of [...habitListeners]) l();
}

/**
 * 습관 최근 7일(롤링 — 맨 끝 = day) + 낙관적 체크. 저장 실패 시 그 칸만 되돌린다(call() 이 토스트를 띄운 뒤 다시 throw).
 * 창은 롤링이다(GRILL-2026-11-03 H1): `week_start: null` = 백엔드가 day 로 끝나는 7일을 준다. 주 시작 요일은 **목표 주** 경계로만
 * 넘긴다(`goal_week_start` — 주 N회 습관의 goal_done·due_today·스트릭·평생 달성률이 이 경계로 센다). OS 알림 요약(briefingSummary)도
 * 같은 값으로 읽어 "오늘 갚아야 하는가" 가 카드와 어긋나지 않는다.
 */
export function useHabitWeek(
  day: string,
  weekStart: "monday" | "sunday" | null = null,
  /** false = 조회하지 않는다 — 호스트(브리프)가 자기 주간을 주입한 하루 타임라인. */
  enabled = true,
): {
  status: LoadStatus;
  week: HabitWeek | null;
  reload: () => void;
  /** count 를 주면 횟수형 — 그날 횟수를 절대값으로 맞춘다(done = 그 횟수의 달성 여부, 낙관적 갱신용). 없으면 체크형 토글. */
  toggle: (habitId: string, checkDay: string, done: boolean, count?: number) => Promise<void>;
} {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const { status, data, reload, setData } = useLoad<HabitWeek>(
    workspaceId && enabled
      ? (fresh) =>
          cachedRequest(
            `habit:${workspaceId}:${day}:${weekStart}`,
            () => callSilent<HabitWeek>("habit_week", { workspace_id: workspaceId, day, week_start: null, goal_week_start: weekStart }),
            { fresh },
          )
      : null,
    [workspaceId, day, weekStart, enabled],
    { focusAlways: true }, // 설정 창에서 습관을 고치고 돌아오면 TTL 안이어도 다시 읽는다(requestCache 가 habit: 를 포커스마다 비운다)
  );
  // 같은 창의 다른 주간(브리프 카드 · 달력 축 · 사이드바 축)이 체크하면 여기도 다시 읽는다(PLAN-2026-11-25 E5).
  useEffect(() => {
    if (!enabled) return;
    habitListeners.add(reload);
    return () => {
      habitListeners.delete(reload);
    };
  }, [enabled, reload]);
  const toggle = useCallback(
    async (habitId: string, checkDay: string, done: boolean, count?: number) => {
      if (count !== undefined) {
        setData((w) => (w ? applyHabitCount(w, habitId, checkDay, count, done) : w));
        try {
          await call("habit_check", { habit_id: habitId, day: checkDay, done: count > 0, count });
          notifyHabitsChanged();
        } catch {
          // 횟수는 이전 값을 들고 있지 않다 — 되돌림 = 서버 값으로 다시 읽기(call() 이 토스트를 띄웠다).
          notifyHabitsChanged();
        }
        return;
      }
      setData((w) => (w ? applyHabitCheck(w, habitId, checkDay, done) : w));
      try {
        await call("habit_check", { habit_id: habitId, day: checkDay, done });
        // 성공하면 늘 서버 값으로 맞춘다 — 평생 달성률(lifetime_*)은 오늘 체크에도 바뀌고, 지난 날 체크는 스트릭도 바뀔 수 있다
        // (reload 는 기존 data 를 유지해 깜빡이지 않는다). 자기 자신도 구독자라 함께 다시 읽는다.
        notifyHabitsChanged();
      } catch {
        setData((w) => (w ? applyHabitCheck(w, habitId, checkDay, !done) : w));
      }
    },
    [setData],
  );
  return { status, week: data, reload, toggle };
}

/** day 가 속한 달의 첫날·말일. */
export function monthBounds(day: string): { first: string; last: string } {
  const y = Number(day.slice(0, 4));
  const m0 = Number(day.slice(5, 7)) - 1;
  return { first: ymd(y, m0, 1), last: ymd(y, m0, new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate()) };
}

/** day 가 속한 주의 첫날·끝날(weekStart 기준, 7칸) — 미리보기용. 실데이터의 주 경계는 서버(goal_week_start)가 정한다. */
export function weekBounds(day: string, weekStart: "monday" | "sunday"): { first: string; last: string } {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0=일
  const off = weekStart === "monday" ? (dow + 6) % 7 : dow;
  const first = dayAfter(day, -off);
  return { first, last: dayAfter(first, 6) };
}

/**
 * 습관 카드 한 줄 잔디의 날짜 범위 — 기한 없음 = 오늘로 끝나는 최근 30일(롤링), 기한 있음 = 기한 날까지 최대 31일(생성일이 더 늦으면 생성일부터).
 * from <= to 를 늘 지킨다.
 */
export function habitStripRange(today: string, endsOn: string | null, createdDay: string | null): { from: string; to: string } {
  if (!endsOn) {
    return { from: dayAfter(today, -29), to: today }; // 롤링 30일 — 오늘이 오른쪽 끝
  }
  const floor = dayAfter(endsOn, -30);
  const from = createdDay && createdDay > floor ? createdDay : floor;
  return { from: from > endsOn ? endsOn : from, to: endsOn };
}

/**
 * D-day 배지 글자 — n = 목표일까지 남은 일수(daysUntil). 앞으로 D-n · 당일 D-day · 지난 뒤 7일까지 D+m · 그 뒤 "지남".
 */
export function ddayBadgeText(n: number): string {
  if (n > 0) return t("briefing.habit_deadline", { n });
  if (n === 0) return t("briefing.habit_dday_today");
  return -n <= 7 ? t("briefing.habit_dday_plus", { n: -n }) : t("briefing.habit_dday_past");
}

/** 습관 하나의 히스토리에서 한 날을 바꾼 새 값 — 잔디·모달 달력의 낙관적 갱신(scheduled/done 은 0|1). */
export function applyHistoryCheck(history: HabitHistory, day: string, done: boolean, count?: number): HabitHistory {
  return { ...history, days: history.days.map((d) => (d.day === day ? { ...d, done: done ? 1 : 0, count: count ?? (done ? 1 : 0) } : d)) };
}

/**
 * 습관 하나(habitId 가 null 이면 **합산** — 작은 월 달력의 달성 농도, 분모 규칙은 서버 history 한 곳)의 [from, to] 날짜별 기록(카드 한 줄 잔디·펼친 월 달력). habit_history 는 오늘 이후를 부르지 않는다 — 요청은 오늘로 자르고
 * (min(from,today)~min(to,today)) 오늘 뒤 칸은 부르는 쪽이 "upcoming" 으로 그린다. 낙관적 갱신(patchDay)·롤백(reload)은 부르는 쪽이 서버 값을 다시 읽어 한다.
 */
export function useHabitRange(
  habitId: string | null,
  from: string,
  to: string,
  today: string,
  /** false = 조회하지 않는다(기간 목표 습관의 카드는 habit_week 의 goal_days 로 그리므로 기록을 또 읽지 않는다). */
  enabled = true,
): { status: LoadStatus; history: HabitHistory | null; reload: () => void; patchDay: (day: string, done: boolean, count?: number) => void } {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const qFrom = from < today ? from : today;
  const qTo = to < today ? to : today;
  const target = `${workspaceId}:${habitId}:${qFrom}:${qTo}`;
  const { status, data, reload, setData } = useLoad<{ target: string; h: HabitHistory }>(
    workspaceId && enabled
      ? (fresh) =>
          cachedRequest(
            `habit:hist:${workspaceId}:${habitId ?? "all"}:r:${qFrom}:${qTo}`,
            () => callSilent<HabitHistory>("habit_history", { workspace_id: workspaceId, from: qFrom, to: qTo, ...(habitId ? { habit_id: habitId } : {}) }),
            { fresh },
          ).then((h) => ({ target, h }))
      : null,
    [workspaceId, habitId, qFrom, qTo, enabled],
    { focusAlways: true },
  );
  const patchDay = useCallback(
    (day: string, done: boolean, count?: number) => setData((d) => (d?.h ? { ...d, h: applyHistoryCheck(d.h, day, done, count) } : d)),
    [setData],
  );
  const shown = data && data.target === target ? data.h : null;
  return { status, history: shown, reload, patchDay };
}

/**
 * 목표형(주/월 N회) 습관 하나의 최근 기간별 달성·연속(상세 모달 한 줄). 기간 경계·연속 규칙은 서버 history 한 곳 — 여기는 읽기만 한다.
 * 목표형이 아니면 조회하지 않는다(null). from=to=오늘이라 날 단위 기록은 하루뿐이다. 캐시 키가 habit: 접두라 체크 뒤 invalidate("habit:") 로 비워진다.
 */
export function useHabitPeriods(
  habit: { id: string; target_per_week: number | null; target_per_month: number | null; count_period?: string | null },
  weekStart: "monday" | "sunday",
  today: string,
): { periods: HabitPeriod[]; streak: number; reload: () => void } {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const isGoal = habit.target_per_week != null || habit.target_per_month != null || habit.count_period != null;
  const { data, reload } = useLoad<HabitHistory>(
    workspaceId && isGoal
      ? (fresh) =>
          cachedRequest(
            `habit:hist:${workspaceId}:${habit.id}:periods:${today}:${weekStart}`,
            () => callSilent<HabitHistory>("habit_history", { workspace_id: workspaceId, from: today, to: today, habit_id: habit.id, week_start: weekStart }),
            { fresh },
          )
      : null,
    [workspaceId, habit.id, isGoal, today, weekStart],
    { focusAlways: true },
  );
  return { periods: data?.periods ?? [], streak: data?.streak ?? 0, reload };
}

/** 5분 이내에 이미 찍었으면 다시 쓰지 않는다 — 열 때마다 DB 쓰기 + 다른 창 브로드캐스트를 피한다. */
export const LAST_SEEN_REFRESH_MS = 5 * 60_000;
/** 탭 호스트가 "봤다"로 도장을 찍기까지 보이는 채 머물러야 하는 시간(W12 리뷰 10) — 마운트 즉시 찍으면 스치기만 해도 새 수집 표시가 사라진다. */
export const TAB_STAMP_DWELL_MS = 10_000;
export function shouldStampLastSeen(prev: string, nowMs: number): boolean {
  const t = Date.parse(prev);
  if (!prev || Number.isNaN(t)) return true;
  const age = nowMs - t;
  return age < 0 || age >= LAST_SEEN_REFRESH_MS;
}

export interface RecentCollect {
  items: CollectedNote[];
  /** 창 세션 시작 시점의 briefing_last_seen 이후(없으면 24h) 수집된 수 — 세션 안에서 안 변한다. */
  newCount: number;
  /** 수집 소스가 하나라도 있는가 — 빈 목록이 "소스 없음"인지 "새 항목 없음"인지 가른다. */
  hasSources: boolean;
  /** 소스는 있는데 전부 "브리핑에 표시"가 꺼져 있다(E3) — 빈 목록의 세 번째 이유. */
  allHidden: boolean;
}

const RECENT_LIMIT = 5; // 카드 스타일·level 별 최대 표시 개수(5)

export type BriefHost = "window" | "tab";

export interface UseRecentCollectOptions {
  host?: BriefHost;
}

/**
 * 최근 수집 노트(PLAN-2026-09-30 W7) — notes.origin_source_id/collected_at 을 읽는 briefing_recent_collected.
 * since 는 창 세션 첫 로드 때 briefing_last_seen 을 **고정**해서 쓰고(재시도·재조회에도 그대로), 첫 성공 뒤에
 * 그 값을 "지금"으로 갱신한다 → 다음 열림부터 적용, 같은 세션의 "새 항목" 배지는 안 사라진다.
 * ponytail: 창 닫힘 훅(pagehide/onCloseRequested)은 WebView2 에서 신뢰가 안 돼 "첫 표시 직후"에 찍는다.
 * 창을 연 채 새로 들어온 항목은 다음 열림에서 새 항목으로 다시 잡힌다(놓치는 쪽이 아니라 중복 쪽 오차).
 */
export function useRecentCollect(
  options?: UseRecentCollectOptions,
): { status: LoadStatus; data: RecentCollect | null; reload: () => void } {
  const host = options?.host ?? "window";
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const loaded = useSettingsStore((s) => s.loaded);
  const frozenSince = useRef<string | null>(null);
  const stamped = useRef(false);
  const active = useBriefActive();
  const tabStartedAt = useRef<string | null>(null); // 탭 호스트: 첫 로드 시각 — 체류 뒤 이 값으로 찍는다
  const [tabLoaded, setTabLoaded] = useState(false);
  const tabStamped = useRef(false);
  const { status, data, reload } = useLoad<RecentCollect>(
    workspaceId && loaded
      ? async (fresh) => {
          if (frozenSince.current === null) {
            frozenSince.current = useSettingsStore.getState().briefingLastSeen || "";
          }
          const since = frozenSince.current;
          const startedAt = new Date().toISOString();
          const res = await cachedRequest(
            `recent:${workspaceId}:${since}:${RECENT_LIMIT}`,
            () =>
              callSilent<BriefingRecentCollectedOutput>("briefing_recent_collected", {
                workspace_id: workspaceId,
                ...(since ? { since } : {}),
                limit: RECENT_LIMIT,
              }),
            { fresh },
          );
          let hasSources = res.items.length > 0;
          let allHidden = false;
          if (!hasSources) {
            try {
              const src = await cachedRequest(
                `src:${workspaceId}`,
                () => callSilent<{ sources: CollectSource[] }>("collect_source_list", { workspace_id: workspaceId }),
                { fresh },
              );
              hasSources = src.sources.length > 0;
              allHidden = hasSources && src.sources.every((s) => s.show_in_briefing === false);
            } catch {
              // 조회 실패면 "소스 없음"이라고 단정하지 않는다 — 새 항목 없음 쪽 문구가 덜 거짓이다.
              reportFallback("briefing", "collect_sources_failed", "empty state assumes sources exist");
              hasSources = true;
            }
          }
          if (!stamped.current) {
            stamped.current = true;
            if (host === "tab") {
              // 탭 호스트(W12 리뷰 10): 마운트 즉시 찍지 않는다 — 보이는 채 TAB_STAMP_DWELL_MS 머문 뒤에만(아래 효과). 스쳐 지나가면 "새 수집"이 그대로 남는다.
              tabStartedAt.current = startedAt;
              setTabLoaded(true);
            } else {
              // 독립 창은 현행: 첫 로드 시 고정(frozenSince) 후 첫 성공 뒤 찍는다.
              // ponytail: 5분 안에 다시 열면 그 사이 수집분이 "새 항목"으로 한 번 더 셀 수 있다 — 허용(쓰기·브로드캐스트 절감).
              try {
                if (shouldStampLastSeen(frozenSince.current ?? "", Date.now())) await useSettingsStore.getState().setBriefingLastSeen(startedAt);
              } catch {
                reportFallback("briefing", "last_seen_save_failed", "new-item badge may repeat next open");
              }
            }
          }
          return { items: res.items, newCount: res.new_count, hasSources, allHidden };
        }
      : null,
    [workspaceId, loaded, host],
  );
  // 탭 호스트의 체류 도장 — 보이는(active) 동안 첫 로드 뒤 TAB_STAMP_DWELL_MS 가 지나면 한 번 찍는다. 숨으면 타이머를 접고 다시 보이면 처음부터 센다.
  useEffect(() => {
    if (host !== "tab" || !tabLoaded || !active || tabStamped.current) return;
    const id = window.setTimeout(() => {
      tabStamped.current = true;
      void (async () => {
        try {
          if (shouldStampLastSeen(frozenSince.current ?? "", Date.now()) && tabStartedAt.current) await useSettingsStore.getState().setBriefingLastSeen(tabStartedAt.current);
        } catch {
          reportFallback("briefing", "last_seen_save_failed", "new-item badge may repeat next open");
        }
      })();
    }, TAB_STAMP_DWELL_MS);
    return () => window.clearTimeout(id);
  }, [host, tabLoaded, active]);
  return { status, data, reload };
}

/**
 * 최근 작업 노트 — briefing_recent_notes(활동 기록 보관 7일 안의 생성·편집, last_at 내림차순).
 * 노트 쓰기 신호(scheduleVersion — remote-note-write 가 이미 울린다)에 맞춰 같은 대상을 다시 읽는다.
 */
export function useRecentNotes(): { status: LoadStatus; items: RecentWorkNote[]; reload: () => void } {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const { status, data, reload } = useLoad<RecentWorkNote[]>(
    workspaceId
      ? (fresh) =>
          cachedRequest(
            `rnotes:${workspaceId}:${RECENT_LIMIT}`,
            () => callSilent<BriefingRecentNotesOutput>("briefing_recent_notes", { workspace_id: workspaceId, limit: RECENT_LIMIT }),
            { fresh },
          ).then((r) => r.items)
      : null,
    [workspaceId],
  );
  useReloadOnScheduleChange(reload);
  return { status, items: data ?? [], reload };
}

/**
 * 이어서 보기 — 고른 폴더(+하위)의 마지막 작업/최근 변경·확정한 결정·남은 일(briefing_resume, 최대 3줄). 폴더를 안 골랐으면 읽지 않는다.
 * 노트 쓰기 신호에 맞춰 다시 읽는다. 실패하면 줄이 없을 뿐 — 기존 최근 작업 목록은 그대로다.
 */
export function useResume(folderId: string): { rows: ResumeRow[]; reload: () => void } {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const { data, reload } = useLoad<ResumeRow[]>(
    workspaceId && folderId
      ? (fresh) =>
          cachedRequest(
            `resume:${workspaceId}:${folderId}`,
            () => callSilent<BriefingResumeOutput>("briefing_resume", { workspace_id: workspaceId, folder_id: folderId }),
            { fresh },
          ).then((r) => r?.rows ?? [])
      : null,
    [workspaceId, folderId],
  );
  useReloadOnScheduleChange(reload);
  return { rows: folderId ? (data ?? []) : [], reload };
}

export interface BriefingWeather {
  now: WeatherSnapshot | null;
  daily: DailyForecast | null;
  hourly: HourlyForecast | null;
}

/** 브리핑 창은 노트 스토어가 없어 노트 좌표 군집을 못 쓴다 → 저장된 기본 위치, 없으면 공장 기본. */
export function resolveBriefingLocation(): LatLng {
  const s = useSettingsStore.getState();
  const saved = s.defaultMapLocationCustomized ? s.defaultMapLocation : null;
  const r = resolveWeatherLocation(saved, []);
  return r ?? { lat: FACTORY_DEFAULT_MAP_LOCATION.lat, lng: FACTORY_DEFAULT_MAP_LOCATION.lng };
}

/**
 * 현재·일 최고/최저·시간별. 현재값이 없으면 error; 시간별/일별만 없으면 그 부분만 숨기고 폴백을 남긴다.
 * `enabled` = false 면 조회하지 않는다 — 기본 위치를 사용자가 정하지 않았을 때(공장 기본 서울)는 날씨를 부르지 않는다(브리프 히어로 D6).
 */
export function useBriefingWeather(enabled = true): { status: LoadStatus; data: BriefingWeather | null; reload: () => void } {
  const regionEnabled = useSettingsStore((s) => s.regionEnabled) && enabled;
  const lat = useSettingsStore((s) => s.defaultMapLocation.lat);
  const lng = useSettingsStore((s) => s.defaultMapLocation.lng);
  const customized = useSettingsStore((s) => s.defaultMapLocationCustomized);
  const { status, data, reload } = useLoad<BriefingWeather>(
    regionEnabled
      ? async () => {
          const loc = resolveBriefingLocation();
          const [now, daily, hourly] = await Promise.all([
            fetchWeather(loc),
            fetchDailyForecast(loc),
            fetchHourlyForecast(loc),
          ]);
          if (!now) throw new Error("weather_unavailable");
          if (!hourly || hourly.time.length < 2) reportFallback("briefing", "weather_hourly_missing", "curve hidden");
          return { now, daily, hourly };
        }
      : null,
    [regionEnabled, lat, lng, customized],
  );
  return { status, data, reload };
}

/**
 * 브리프 제안 덱의 데이터 — 세컨드 브레인이 사람의 확인·승인을 기다리는 것(확인 필요·합치기·지침 제안)을 현재 상태로(`brain_proposals`).
 * 창이 포커스로 돌아오거나 정돈이 끝나면(`brain-run-finished`) 다시 읽는다. 세컨드 브레인이 꺼져 있으면 `enabled:false`(카드 없음).
 */
export function useBrainProposals(enabled = true): { status: LoadStatus; data: BrainProposals | null; reload: () => void } {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const { status, data, reload } = useLoad<BrainProposals>(
    // N2(W11): 포커스가 올 때마다(focusAlways) 다시 읽던 것을 60초 캐시로 — 처리·정돈 종료(brain-run-finished)는 reload() 가 fresh 로 우회한다.
    workspaceId && enabled
      ? (fresh) => cachedRequest(`proposals:${workspaceId}`, () => callSilent<BrainProposals>("brain_proposals", { workspace_id: workspaceId }), { fresh })
      : null,
    [workspaceId, enabled],
    { focusAlways: true },
  );
  useEffect(() => listenMany([[BRAIN_RUN_FINISHED_EVENT, reload]]), [reload]);
  return { status, data, reload };
}

export { useNow } from "./useNow"; // 카드별 interval 대신 tickMs 별 공유 타이머
