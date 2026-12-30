import { useSettingsStore, type BriefingNotify, type BriefingWhen } from "../../../stores/settings";
import { Toggle } from "../Toggle";
import { t } from "../../../i18n/t";
import { SettingsRow } from "../SettingsRow";
import { TimeField } from "../../TimeField";
import { Select } from "../../Select";
import { IconClock } from "../../icons";
import { SettingsCard } from "../SettingsCard";

/**
 * 브리프 창을 언제 자동으로 띄우나 — 지정 시각 / 앱 실행 시 / 수동만(PLAN-2026-09-30 D3). 첫 행이 `briefing_enabled` 스위치.
 * 꺼져 있으면 아래 행은 전부 `disabled` + 이유 툴팁(SettingsRow 가 조작을 막는다).
 */
export function ScheduleWhenSection() {
  const enabled = useSettingsStore((s) => s.briefingEnabled);
  const setEnabled = useSettingsStore((s) => s.setBriefingEnabled);
  const when = useSettingsStore((s) => s.briefingWhen);
  const setWhen = useSettingsStore((s) => s.setBriefingWhen);
  const time = useSettingsStore((s) => s.briefingTime);
  const setTime = useSettingsStore((s) => s.setBriefingTime);
  const eveningEnabled = useSettingsStore((s) => s.briefingEveningEnabled);
  const setEveningEnabled = useSettingsStore((s) => s.setBriefingEveningEnabled);
  const eveningTime = useSettingsStore((s) => s.briefingEveningTime);
  const setEveningTime = useSettingsStore((s) => s.setBriefingEveningTime);
  const notify = useSettingsStore((s) => s.briefingNotify);
  const setNotify = useSettingsStore((s) => s.setBriefingNotify);

  const off = !enabled;
  const offReason = off ? t("settings.briefing_off_reason") : undefined;

  return (
    <SettingsCard title={t("settings.briefing_schedule_section")} icon={<IconClock size={14} strokeWidth={2} />} anchor="schedule" testId="briefing-schedule-card">
      {/* 마스터 스위치 = "정해진 때 창으로 띄우기"(W5) — 탭 표시와 무관, 아래 행들이 이 스위치에 종속된다. */}
      <SettingsRow
        anchor="briefing_enable"
        label={t("settings.briefing_enable")}
        control={
          <Toggle
            checked={enabled}
            onChange={(next) => void setEnabled(next)}
            aria-label={t("settings.briefing_enable")}
            data-testid="briefing-enabled-toggle"
          />
        }
      />
      <SettingsRow
        anchor="briefing_when"
        label={t("settings.briefing_when")}
        disabled={off}
        disabledReason={offReason}
        control={
          <Select
            value={when}
            onChange={(v) => void setWhen(v as BriefingWhen)}
            ariaLabel={t("settings.briefing_when")}
            options={[
              { value: "time", label: t("settings.briefing_when_time") },
              { value: "launch", label: t("settings.briefing_when_launch") },
              { value: "manual", label: t("settings.briefing_when_manual") },
            ]}
          />
        }
        data-testid="briefing-when-row"
      />
      {when === "time" && (
        <SettingsRow
          label={t("settings.briefing_time")}
          disabled={off}
          disabledReason={offReason}
          control={
            <TimeField
              value={time}
              onCommit={(v) => void setTime(v)}
              ariaLabel={t("settings.briefing_time")}
              data-testid="briefing-time-input"
              // 설정 행 오른쪽 열 폭 — 위아래 드롭다운(Select)과 줄을 맞춘다(PLAN-2026-11-27 A3).
              style={{ width: "var(--settings-ctrl-w)" }}
            />
          }
        />
      )}
      <SettingsRow
        anchor="briefing_evening"
        label={t("settings.briefing_evening")}
        hint={t("settings.briefing_evening_hint")}
        disabled={off}
        disabledReason={offReason}
        control={
          <Toggle
            checked={eveningEnabled}
            onChange={(v) => void setEveningEnabled(v)}
            aria-label={t("settings.briefing_evening")}
            data-testid="briefing-evening-toggle"
          />
        }
        data-testid="briefing-evening-row"
      />
      {eveningEnabled && (
        <SettingsRow
          label={t("settings.briefing_evening_time")}
          disabled={off}
          disabledReason={offReason}
          control={
            <TimeField
              value={eveningTime}
              onCommit={(v) => void setEveningTime(v)}
              ariaLabel={t("settings.briefing_evening_time")}
              data-testid="briefing-evening-time-input"
              // 설정 행 오른쪽 열 폭 — 위아래 드롭다운(Select)과 줄을 맞춘다(PLAN-2026-11-27 A3).
              style={{ width: "var(--settings-ctrl-w)" }}
            />
          }
        />
      )}
      <SettingsRow
        anchor="briefing_notify"
        label={t("settings.briefing_notify")}
        hint={notify === "window" ? undefined : t("settings.briefing_notify_hint")}
        disabled={off}
        disabledReason={offReason}
        control={
          <Select
            value={notify}
            onChange={(v) => void setNotify(v as BriefingNotify)}
            ariaLabel={t("settings.briefing_notify")}
            options={[
              { value: "window", label: t("settings.briefing_notify_window") },
              { value: "os", label: t("settings.briefing_notify_os") },
              { value: "both", label: t("settings.briefing_notify_both") },
            ]}
          />
        }
        data-testid="briefing-notify-row"
      />
    </SettingsCard>
  );
}
