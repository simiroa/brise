import { useSettingsStore } from "../../stores/settings";
import { t } from "../../i18n/t";

/**
 * "앱 알림이 꺼져 있어요" 안내의 한 벌(AUDIT-2026-11-27 A7) — 조건(`notificationsEnabled`)과 문구는 여기 하나다. 안내를 줄로 보일 곳은
 * `<NotifOffHint/>`(켜기 단추 포함), 줄이 늘면 안 되는 곳(습관 폼의 종)은 `useNotifOffText()` 를 툴팁에 넣는다.
 */
export function useNotifOffText(): string | undefined {
  const on = useSettingsStore((s) => s.notificationsEnabled);
  return on ? undefined : t("editor.reminder_app_off");
}

export function NotifOffHint() {
  const text = useNotifOffText();
  const setEnabled = useSettingsStore((s) => s.setNotificationsEnabled);
  if (!text) return null;
  return (
    <div className="notif-off-hint" data-testid="notif-off-hint">
      <span>{text}</span>
      <button
        type="button"
        data-testid="notif-off-enable"
        onClick={() => void setEnabled(true)}
      >
        {t("editor.reminder_app_on_action")}
      </button>
    </div>
  );
}
