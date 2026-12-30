/**
 * 지난 알림 카드의 데이터 — schedule_today(지난 것 overdue + 오늘 due). 조회·끄기는 벨(ReminderBell)과 같은 길(lib/reminders.ts)이고
 * 여기는 카드의 상태와 다시 읽기 시점만 갖는다. 브리핑 독립 창의 일로 본 창 벨 배지는 벨을 열 때 다시 읽으며 맞춰진다.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { dismissReminder, fetchDueReminders, useReminderFired, useUnnoticedReminders } from "../../lib/reminders";
import { useSettingsStore } from "../../stores/settings";
import { SCHEDULE_TTL_MS } from "../scheduleCache";
import type { DueReminder } from "../../lib/commands.gen";
import { useBriefActive } from "../openNote";
import { useReloadOnScheduleChange, type LoadStatus } from "./useBriefingData";

export function useOverdue(enabled = true): {
  status: LoadStatus;
  items: DueReminder[];
  reload: () => void;
  dismiss: (r: DueReminder) => Promise<void>;
} {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const [state, setState] = useState<{ status: LoadStatus; items: DueReminder[] }>({ status: "loading", items: [] });
  const [tick, setTick] = useState(0);
  const loadedAt = useRef(0);
  const fresh = useRef(false); // reload()/포커스 복귀 뒤 다음 로드는 캐시 우회
  const active = useBriefActive(); // 숨은 브리프는 조회하지 않는다(N1)

  useEffect(() => {
    if (!workspaceId || !active || !enabled) return;
    let cancelled = false;
    const bypass = fresh.current;
    fresh.current = false;
    fetchDueReminders(workspaceId, bypass)
      .then((r) => {
        loadedAt.current = Date.now();
        if (!cancelled) setState({ status: "ready", items: r.items });
      })
      .catch(() => {
        // callSilent 가 이미 logError 로 남겼다 — 카드가 오류 상태를 그리도록만 한다.
        if (!cancelled) setState((s) => ({ status: "error", items: s.items }));
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, tick, active, enabled]);

  const reload = useCallback(() => {
    fresh.current = true;
    setTick((n) => n + 1);
  }, []);
  // 이 창·본 창의 일정 쓰기(scheduleVersion) — 시각을 옮기면 알림 시각도 따라 바뀐다.
  useReloadOnScheduleChange(reload);
  // 같은 창(대시보드 브리프 탭)에서 알림이 울리면 바로 다시 읽는다.
  useEffect(() => useReminderFired.subscribe(reload), [reload]);
  // 본 창에서 끈 알림·새 알림 반영 — 창이 포커스로 돌아왔고 마지막 로드가 TTL 보다 오래됐으면 새로 읽는다.
  useEffect(() => {
    if (!active || !enabled) return;
    const onFocus = () => {
      if (Date.now() - loadedAt.current > SCHEDULE_TTL_MS) reload();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [reload, active, enabled]);

  const dismiss = useCallback(
    (r: DueReminder) => dismissReminder(r, (fn) => setState((s) => ({ ...s, items: fn(s.items) }))),
    [],
  );

  return { status: state.status, items: useUnnoticedReminders(state.items), reload, dismiss };
}
