import "../styles/mobileSettings.css";
import { Suspense, useEffect, useState } from "react";
import { t } from "../i18n/t";
import { reportFallback } from "../lib/diag";
import { useSettingsStore } from "../stores/settings";
import { useWorkspacesStore } from "../stores/workspaces";
import { TimeField } from "../components/TimeField";
import { MobileActionLogSheet } from "./lazyTabSheets";
import { fetchPing, type MobilePing } from "./mobileApi";
import {
  getMobileActionLogs,
  getMobileQaMode,
  isErrorLogEntry,
  setMobileQaMode,
  subscribeMobileActionLogs,
  subscribeMobileQaMode,
} from "./mobileActionLog";
import { MobileConnCard } from "./MobileConnCard";
import { MobileModal } from "./MobileModal";
import { MobileSettingsAiPresets } from "./MobileSettingsAiPresets";
import { hasQueueBridge, type QueueStatus } from "./syncQueue";
import { useMobileChoiceSettings, type ChoiceSetting } from "./useMobileChoiceSettings";

/**
 * 설정 탭 — 연결 · 노트북 · 모양 · 입력 · 알림 · 노트 작업 프리셋 · 앱 버전.
 * 노출되는 DB 설정 키의 SSOT 는 `lib/remoteSettingsPolicy.ts::PHONE_SETTINGS_KEYS` 다.
 */
export function MobileSettings({
  status = null,
  onOpenSync,
}: {
  status?: QueueStatus | null;
  onOpenSync?: () => void;
}) {
  // = 노트북 (내부 식별자: useWorkspacesStore / active_workspace_id)
  const notebooks = useWorkspacesStore((s) => s.workspaces);
  const activeId = useWorkspacesStore((s) => s.activeId);
  const loaded = useWorkspacesStore((s) => s.loaded);
  const load = useWorkspacesStore((s) => s.load);
  const switchTo = useWorkspacesStore((s) => s.switchTo);

  const voiceTranscribeMode = useSettingsStore((s) => s.voiceTranscribeMode);
  const notificationsEnabled = useSettingsStore((s) => s.notificationsEnabled);
  const setNotificationsEnabled = useSettingsStore((s) => s.setNotificationsEnabled);
  const reminderAllDayAt = useSettingsStore((s) => s.reminderAllDayAt);
  const setReminderAllDayAt = useSettingsStore((s) => s.setReminderAllDayAt);

  const { choices, inputChoices } = useMobileChoiceSettings();
  const [nbOpen, setNbOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [openPicker, setOpenPicker] = useState<ChoiceSetting["key"] | null>(null);
  const [ping, setPing] = useState<MobilePing | null>(null);
  const [qaMode, setQaMode] = useState(getMobileQaMode);
  const [logOpen, setLogOpen] = useState(false);
  const [logCount, setLogCount] = useState(() => getMobileActionLogs().length);
  const [logErrCount, setLogErrCount] = useState(() => getMobileActionLogs().filter((e) => isErrorLogEntry(e)).length);

  useEffect(() => subscribeMobileQaMode(() => setQaMode(getMobileQaMode())), []);
  useEffect(() => {
    const sync = () => {
      const list = getMobileActionLogs();
      setLogCount(list.length);
      setLogErrCount(list.filter((e) => isErrorLogEntry(e)).length);
    };
    return subscribeMobileActionLogs(sync);
  }, []);

  useEffect(() => {
    if (!loaded) load().catch((e) => reportFallback("mobile-settings", "workspaces_load_failed", String(e)));
  }, [loaded, load]);

  useEffect(() => {
    let dead = false;
    void fetchPing().then((p) => {
      if (!dead) setPing(p);
    });
    return () => {
      dead = true;
    };
  }, []);

  const active = notebooks.find((w) => w.id === activeId) ?? null;
  const picker = [...choices, ...inputChoices].find((c) => c.key === openPicker) ?? null;
  const q = status ? status.pending + status.stuck : 0;

  const pickNotebook = async (id: string) => {
    if (id !== activeId) {
      setSwitching(true);
      try {
        await switchTo(id);
      } catch (e) {
        reportFallback("mobile-settings", "workspace_switch_failed", String(e));
      } finally {
        setSwitching(false);
      }
    }
    setNbOpen(false);
  };

  const renderChoice = (c: ChoiceSetting, showHint: boolean) => (
    <button
      key={c.key}
      type="button"
      className="mobile-row mobile-settings-row"
      data-testid={`mobile-settings-choice-${c.key}`}
      aria-haspopup="dialog"
      disabled={c.disabled}
      onClick={() => setOpenPicker(c.key)}
    >
      <span className="mobile-row-title">
        <span>{c.label}</span>
        {showHint && c.hint && <small>{c.hint}</small>}
      </span>
      <span className="mobile-pick">
        <span>{c.value}</span>
        <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </span>
    </button>
  );

  return (
    <>
      <div className="mobile-scroll" data-testid="mobile-settings">
        {/* 1. 연결 · 보낼 노트 · 노트북 */}
        <section className="mobile-settings-sec" aria-label={t("mobile.sync_title")}>
          <h2 className="mobile-settings-sec-title">{t("mobile.sync_title")}</h2>
          <MobileConnCard status={status} noShell={!hasQueueBridge()} />
          <button
            type="button"
            className="mobile-row mobile-settings-row"
            data-testid="mobile-settings-sync"
            onClick={() => onOpenSync?.()}
          >
            <span className="mobile-row-title">{t("mobile.sync_queue_title")}</span>
            <span className="mobile-row-value">
              {q > 0 ? t("mobile.settings_queue_count", { n: q }) : t("mobile.settings_queue_none")}
            </span>
            <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
              <path d="m9 5 7 7-7 7" />
            </svg>
          </button>
          <button
            type="button"
            className="mobile-row mobile-settings-row"
            data-testid="mobile-settings-notebook"
            aria-haspopup="dialog"
            onClick={() => setNbOpen(true)}
          >
            <span className="mobile-row-title">{t("mobile.settings_notebook")}</span>
            <span className="mobile-row-value">{active?.name ?? "…"}</span>
            <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
              <path d="m9 5 7 7-7 7" />
            </svg>
          </button>
        </section>

        {/* 2. 모양 — 테마 · 글자 크기 · 언어 */}
        <section className="mobile-settings-sec" aria-label={t("mobile.settings_appearance")}>
          <h2 className="mobile-settings-sec-title">{t("mobile.settings_appearance")}</h2>
          {choices.map((c) => renderChoice(c, false))}
          <p className="mobile-hint">{t("mobile.settings_device_only_hint")}</p>
        </section>

        {/* 3. 입력 — 사진 · 음성 · 받아쓴 글 정리 · 위치 */}
        <section className="mobile-settings-sec" aria-label={t("mobile.settings_input")}>
          <h2 className="mobile-settings-sec-title">{t("mobile.settings_input")}</h2>
          {inputChoices
            .filter((c) => !(c.key === "cleanup" && voiceTranscribeMode === "off"))
            .map((c) => renderChoice(c, true))}
        </section>

        {/* 4. 알림 */}
        <section className="mobile-settings-sec" aria-label={t("settings.notifications_group")}>
          <h2 className="mobile-settings-sec-title">{t("settings.notifications_group")}</h2>
          <button
            type="button"
            role="switch"
            aria-checked={notificationsEnabled}
            className="mobile-row mobile-settings-row"
            data-testid="mobile-settings-notifications"
            onClick={() => void setNotificationsEnabled(!notificationsEnabled)}
          >
            <span className="mobile-row-title">{t("settings.notifications_enabled")}</span>
            <span className="mobile-switch" aria-hidden="true" />
          </button>
          {notificationsEnabled && (
            <div className="mobile-row mobile-settings-row mobile-settings-row--field">
              <span className="mobile-row-title">{t("settings.notifications_all_day_at")}</span>
              <TimeField
                immediate
                className="mobile-settings-time"
                value={reminderAllDayAt}
                ariaLabel={t("settings.notifications_all_day_at")}
                data-testid="mobile-settings-reminder-time"
                onCommit={(v) => void setReminderAllDayAt(v)}
              />
            </div>
          )}
        </section>

        {/* 5. 노트 작업 프리셋 */}
        <MobileSettingsAiPresets />

        {/* 6. 앱 버전 + QA/행동 로그 + 데스크톱 안내 */}
        <section className="mobile-settings-sec" aria-label={t("mobile.settings_app")}>
          <h2 className="mobile-settings-sec-title">{t("mobile.settings_app")}</h2>
          <div className="mobile-row mobile-settings-row mobile-settings-row--static" data-testid="mobile-settings-version">
            <span className="mobile-row-title">{t("mobile.settings_app_version")}</span>
            <span className="mobile-row-value">{ping?.app_version ? `v${ping.app_version}` : "—"}</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={qaMode}
            className="mobile-row mobile-settings-row"
            data-testid="mobile-settings-qa-mode"
            onClick={() => setMobileQaMode(!qaMode)}
          >
            <span className="mobile-row-title">
              <span>{t("mobile.qa_mode_label")}</span>
              <small>{t("mobile.qa_mode_hint")}</small>
            </span>
            <span className="mobile-switch" aria-hidden="true" />
          </button>
          <button
            type="button"
            className="mobile-row mobile-settings-row"
            data-testid="mobile-settings-action-log"
            aria-haspopup="dialog"
            onClick={() => setLogOpen(true)}
          >
            <span className="mobile-row-title">{t("mobile.log_row_title")}</span>
            <span className="mobile-row-value">
              {logErrCount > 0 ? t("mobile.log_row_errors", { n: logCount, e: logErrCount }) : t("mobile.log_row_count", { n: logCount })}
            </span>
            <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
              <path d="m9 5 7 7-7 7" />
            </svg>
          </button>
          <p className="mobile-hint">{t("mobile.settings_desktop_only_hint")}</p>
        </section>
      </div>

      {logOpen && (
        <Suspense fallback={null}>
          <MobileActionLogSheet status={status} appVersion={ping?.app_version ?? null} onClose={() => setLogOpen(false)} />
        </Suspense>
      )}

      {nbOpen && (
        <MobileModal
          title={t("mobile.workspace_switch_title")}
          placement="bottom"
          onClose={() => { if (!switching) setNbOpen(false); }}
        >
          <div className="mobile-modal-options">
            {notebooks.map((w) => (
              <button
                key={w.id}
                type="button"
                className="mobile-ai-action"
                data-selected={w.id === activeId}
                disabled={switching}
                onClick={() => void pickNotebook(w.id)}
              >
                <span className="mobile-row-title">{w.name}</span>
                {w.id === activeId && (
                  <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m5 12 5 5 9-10" />
                  </svg>
                )}
              </button>
            ))}
          </div>
        </MobileModal>
      )}

      {picker && (
        <MobileModal
          title={picker.label}
          placement="bottom"
          onClose={() => setOpenPicker(null)}
        >
          <div className="mobile-modal-options">
            {picker.options.map((o) => (
              <button
                key={o.id}
                type="button"
                className="mobile-ai-action mobile-choice-opt"
                data-selected={picker.selected === o.id}
                onClick={() => {
                  picker.choose(o.id);
                  setOpenPicker(null);
                }}
              >
                <span className="mobile-row-title">
                  <span>{o.label}</span>
                  {o.desc && <small>{o.desc}</small>}
                </span>
                {picker.selected === o.id && (
                  <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m5 12 5 5 9-10" />
                  </svg>
                )}
              </button>
            ))}
          </div>
        </MobileModal>
      )}
    </>
  );
}
