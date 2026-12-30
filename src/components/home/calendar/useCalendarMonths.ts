/**
 * 월 달력 세 곳(대시보드 달력 탭·사이드바 미니 달력·폰 달력)의 일정 조회 — scheduleCache(scheduleMonth) 하나를 지난다
 * (AUDIT-2026-11-27 B1). 노트 쓰기·원격 쓰기·루틴 변경은 scheduleVersion 신호가 캐시를 비우고 알려 주므로 호출자는
 * noteQueryVersion 을 따로 걸지 않는다. 작은 브리프 달력은 briefing/hooks/useMonthCalendar(루틴까지 전개) — 다른 것이다.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { scheduleMonth } from "../../../briefing/scheduleCache";
import { useScheduleVersion } from "../../../briefing/scheduleVersion";
import type { CalendarItem } from "../../../lib/commands.gen";

const EMPTY: { items: CalendarItem[]; loading: boolean; error: boolean } = { items: [], loading: false, error: false };

/**
 * `months` 의 month 는 1~12. `active=false`(숨은 탭)면 변경 신호를 붙들었다가 다시 보일 때 한 번만 읽는다 — 연 보기는
 * 한 번이 36개 달이다. `reload()` 는 캐시를 우회한다(재시도·직접 쓰기 직후). 실패는 error 로만 알린다(callSilent 가 진단에 남김).
 */
export function useCalendarMonths(workspaceId: string | null, months: { year: number; month: number }[], active = true) {
  const live = useScheduleVersion();
  const seen = useRef(live);
  if (active) seen.current = live; // 렌더 중 ref 쓰기 — 같은 값이면 멱등
  const version = seen.current;
  const key = months.map((m) => `${m.year}:${m.month}`).join(",");
  const [tick, setTick] = useState(0);
  const fresh = useRef(false);
  const [state, setState] = useState(EMPTY);

  useEffect(() => {
    if (!workspaceId) {
      setState(EMPTY);
      return;
    }
    let cancelled = false;
    const bypass = fresh.current;
    fresh.current = false;
    setState((s) => ({ ...s, loading: true, error: false }));
    Promise.all(
      key.split(",").map((k) => {
        const [y, m] = k.split(":").map(Number);
        return scheduleMonth(workspaceId, y, m, bypass);
      }),
    ).then(
      (results) => {
        if (!cancelled) setState({ items: results.flatMap((r) => r ?? []), loading: false, error: false });
      },
      () => {
        if (!cancelled) setState({ items: [], loading: false, error: true });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [workspaceId, key, version, tick]);

  const reload = useCallback(() => {
    fresh.current = true;
    setTick((n) => n + 1);
  }, []);

  return { ...state, reload };
}
