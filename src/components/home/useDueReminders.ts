import { useCallback, useEffect, useRef, useState } from "react";
import { dismissReminder, fetchDueReminders, useReminderFired, useUnnoticedReminders } from "../../lib/reminders";
import type { DueReminder } from "../../lib/commands.gen";

/**
 * 벨의 일정 알림 데이터 — `schedule_today`(오늘 + 지난 것) 조회 + `reload`. 조회·끄기의 길은 브리프와 같은 lib/reminders.ts. 벨 컴포넌트에서 뗐다.
 *
 * 알림이 울리면(useReminderFired — lib/reminderNotices.ts 의 `app-notice` 리스너) 다시 읽어 배지를 맞춘다. 앱 알림 행으로 떠 있는
 * 일정은 목록에서 빠진다(같은 팝오버에 두 줄 방지).
 */
export function useDueReminders(workspaceId: string | null) {
  const [items, setItems] = useState<DueReminder[]>([]);
  const [reloadToken, setReloadToken] = useState(0);
  const fresh = useRef(false); // reload() 뒤 다음 로드는 브리프와 나눠 쓰는 캐시를 우회한다
  const reload = useCallback(() => {
    fresh.current = true;
    setReloadToken((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!workspaceId) {
      setItems([]);
      return;
    }
    let cancelled = false;
    const bypass = fresh.current;
    fresh.current = false;
    fetchDueReminders(workspaceId, bypass)
      .then((r) => {
        if (!cancelled) setItems(r.items);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, reloadToken]);

  useEffect(() => useReminderFired.subscribe(reload), [reload]);

  const dismiss = useCallback((r: DueReminder) => dismissReminder(r, setItems), []);

  return { items: useUnnoticedReminders(items), reload, dismiss };
}
