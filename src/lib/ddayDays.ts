/**
 * D-day 목표일(`habit.ends_on`, kind='dday')을 날짜별로 모은다(W12 D4) — 달력 월 그리드와 브리프 미니 달력 팝오버가 같은 표지를 그린다.
 * 순수 함수(`ddayDaysFrom`) + 달력 탭용 조회 훅(`useDdayDays`: habit_list — 브리프와 같은 요청 캐시).
 */
import { useEffect, useState } from "react";
import { callSilent } from "./invoke";
import { useSettingsStore } from "../stores/settings";
import { cachedRequest } from "../briefing/requestCache";
import type { Habit, HabitWeekRow } from "./commands.gen";

export interface DdayMark {
  habitId: string;
  title: string;
  hue: number | null;
}

/** day(YYYY-MM-DD) → 그날이 목표일인 D-day 들. 목표일이 없는(기한 없는) 목표는 빠진다. */
export function ddayDaysFrom(rows: readonly Pick<HabitWeekRow, "habit">[] | null | undefined): ReadonlyMap<string, DdayMark[]> {
  const out = new Map<string, DdayMark[]>();
  for (const { habit } of rows ?? []) {
    if (habit.kind !== "dday" || !habit.ends_on) continue;
    const list = out.get(habit.ends_on) ?? [];
    list.push({ habitId: habit.id, title: habit.title, hue: habit.hue });
    out.set(habit.ends_on, list);
  }
  return out;
}

const EMPTY: ReadonlyMap<string, DdayMark[]> = new Map();

/**
 * 달력 탭용 — 활성 노트북의 D-day 목표일. 필요한 건 `ends_on` 뿐이라 `habit_list`(체크 행 없음)를 읽고, 브리프와 같은 요청 캐시(`habit:` 접두 —
 * 창 포커스마다 requestCache 가 먼저 비우고, 습관 체크·고침은 `invalidate("habit:")`)를 거친다. 그래서 포커스가 돌아와도(설정 창에서 고쳤을 수 있다)
 * TTL 안의 중복 호출은 없고, **숨은 탭(`active=false`)은 읽지도 포커스를 듣지도 않는다**. 실패하면 표지만 없다(callSilent 가 기록).
 */
export function useDdayDays(todayIso: string, active = true): ReadonlyMap<string, DdayMark[]> {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const [map, setMap] = useState<ReadonlyMap<string, DdayMark[]>>(EMPTY);
  useEffect(() => {
    if (!workspaceId) {
      setMap(EMPTY);
      return;
    }
    if (!active) return;
    let cancelled = false;
    const load = () => {
      cachedRequest(`habit:${workspaceId}:list`, () => callSilent<{ habits: Habit[] }>("habit_list", { workspace_id: workspaceId })).then(
        (r) => {
          if (!cancelled) setMap(ddayDaysFrom((r?.habits ?? []).map((habit) => ({ habit }))));
        },
        () => {
          // silent-ok: callSilent 가 진단에 남겼다 — D-day 표지만 없다.
        },
      );
    };
    load();
    window.addEventListener("focus", load);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", load);
    };
  }, [workspaceId, todayIso, active]);
  return map;
}
