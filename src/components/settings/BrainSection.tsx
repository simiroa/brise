import { useMemo, useState } from "react";
import { t } from "../../i18n/t";
import { emitNotice } from "../../lib/invoke";
import { BRAIN_ROLES, openFolderRulesInMain, roleLabel } from "../../lib/brain";
import { AUTOMATION_CLASSIFY_ID, AUTOMATION_KNOWLEDGE_ID } from "../../stores/automationPrompts";
import { useSettingsStore } from "../../stores/settings";
import { Pill } from "../common/Pill";
import { Stat } from "../common/Stat";
import { Select } from "../Select";
import { AiInternalInstructionsEditor } from "./AiSettings";
import { AiOffLink } from "./AiOffLink";
import { BrainRunHistory } from "./BrainRunHistory";
import { SettingsRow } from "./SettingsRow";
import { TimeField } from "../TimeField";
import { Toggle } from "./Toggle";
import { linkBtn } from "./shared";
import { SettingsCard } from "./SettingsCard";
import { IconAi, IconCalendar, IconFolder, IconHistory, IconSettings } from "../icons";
import { expectedCallsToday, useBrain } from "./useBrain";
import { BrainOnboardingModal } from "./BrainOnboardingModal";
import { RolesCard } from "../brain/RolesCard";
import { formatDateTime } from "../../lib/dateUtils";
import { SegmentedControl } from "../../components/common/SegmentedControl";
import { SETTINGS_CTRL_WIDTH } from "../../components/settings/shared";

/** 처음 켜기 카드(GRILL Q6) — 제목 + 한 줄 설명. 카드 전체가 버튼이다. */
function StartCard({ testId, title, desc, primary, disabled, onClick }: { testId: string; title: string; desc: string; primary?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className={primary ? "btn btn-primary" : "btn"}
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "var(--space-1)", padding: "var(--space-4)", height: "auto", textAlign: "left", whiteSpace: "normal" }}
    >
      <span style={{ fontWeight: 600 }}>{title}</span>
      <span style={{ fontSize: "var(--text-sm)", lineHeight: "var(--lh-ui)", opacity: 0.85 }}>{desc}</span>
    </button>
  );
}

const INSTRUCTION_IDS = [AUTOMATION_CLASSIFY_ID, AUTOMATION_KNOWLEDGE_ID] as const;

/** 요일 이름 — 월요일이 0(brain_report_day). 키는 리터럴로 쓴다(i18n 미사용 키 검사). */
function dayOptions() {
  return [
    { value: "0", label: t("brain.day_0") },
    { value: "1", label: t("brain.day_1") },
    { value: "2", label: t("brain.day_2") },
    { value: "3", label: t("brain.day_3") },
    { value: "4", label: t("brain.day_4") },
    { value: "5", label: t("brain.day_5") },
    { value: "6", label: t("brain.day_6") },
  ];
}

/**
 * 설정 > AI > 세컨드 브레인 (PLAN-2026-10-28-second-brain-M1 §2 WB1).
 * 켜기(이 PC 에서만) · 상태와 "지금 정돈" · 일정 · 역할 폴더 · 정돈 기록(되돌리기) · 고급(호출 상한·모델·지침).
 * M1 에는 "채우기"(빈 위키를 과거 노트로 채움)가 없다 — M2.
 */
export function BrainSection({ onNavigate }: { onNavigate?: (page: string) => void } = {}) {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const aiEnabled = useSettingsStore((s) => s.aiEnabled);
  const { settings, on, firstRun, emptyOn, status, runs, folders, busy, save, enable, startEmpty, disable, runNow, undoRun, setRole, reload } = useBrain(workspaceId);
  const startDefault = () => void enable().then((ok) => ok && setOnboarding(true));

  const roleFolders = useMemo(() => folders.filter((f) => f.auto_role), [folders]);
  const wikiTaken = roleFolders.some((f) => f.auto_role === "wiki");
  // 역할을 줄 수 있는 폴더 — 아직 역할이 없는 사용자 폴더(미분류 폴더 자체는 역할 후보가 아니다).
  const plainFolders = useMemo(() => folders.filter((f) => !f.auto_role && f.name.trim() !== ""), [folders]);
  const [pickFolder, setPickFolder] = useState("");
  const [pickRole, setPickRole] = useState<string>("material");
  const [capDraft, setCapDraft] = useState<string | null>(null);
  const [lightDraft, setLightDraft] = useState<string | null>(null);
  // 켠 직후 세컨드 브레인 온보딩(L5) — 건너뛸 수 있다.
  const [onboarding, setOnboarding] = useState(false);

  const roleOptions = BRAIN_ROLES.map((r) => ({
    value: r,
    label: roleLabel(r) ?? r,
    disabled: r === "wiki" && wikiTaken,
    title: r === "wiki" && wikiTaken ? t("brain.role_wiki_taken") : undefined,
  }));

  const commitCap = () => {
    const n = Number(capDraft);
    setCapDraft(null);
    if (capDraft === null || !Number.isInteger(n) || n < 1 || n > 10_000 || n === settings.brain_daily_call_cap) return;
    void save({ brain_daily_call_cap: n });
  };

  const commitLight = () => {
    const m = (lightDraft ?? "").trim();
    const draft = lightDraft;
    setLightDraft(null);
    if (draft === null || m.length > 128 || m === settings.brain_light_model) return;
    void save({ brain_light_model: m });
  };

  const lastTidy = status?.last_tidy_at ? formatDateTime(status.last_tidy_at, useSettingsStore.getState().uiLang) || status.last_tidy_at : t("brain.status_never");

  return (
    <>
      <AiOffLink onNavigate={onNavigate} />
      {onboarding && (
        <BrainOnboardingModal
          folders={folders}
          period={settings.brain_tidy_period}
          onSavePeriod={(p) => save({ brain_tidy_period: p as typeof settings.brain_tidy_period })}
          onRunTen={() => runNow(10)}
          onClose={() => setOnboarding(false)}
        />
      )}

      {/* 스위치는 카드 제목 줄 actions, [지금 정돈]·마지막 정돈은 일정 그룹 첫 행(리드 카드 철회, 2026-11-09). */}
      <SettingsCard
        title={t("brain.toggle")}
        icon={<IconAi size={14} strokeWidth={2} />}
        testId="settings-brain-card"
        anchor="brain_enabled"
        actions={
          firstRun || emptyOn ? undefined : <Toggle
            checked={on}
            busy={busy}
            disabled={!workspaceId}
            onChange={(next) => (next ? startDefault() : void disable())}
            aria-label={t("brain.toggle")}
            data-testid="brain-enabled-toggle"
          />
        }
      >
        <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)", lineHeight: "var(--lh-ui)" }} data-testid="brain-desc">
          {t("brain.toggle_desc")}
          <br />
          {t("brain.toggle_device")}
        </p>

        {firstRun && (
          <div data-testid="brain-start-choice" style={{ display: "flex", gap: "var(--space-3)", marginTop: "var(--space-5)" }}>
            <StartCard testId="brain-start-default" title={t("brain.start_default_title")} desc={t("brain.start_default_desc")} primary disabled={busy || !workspaceId} onClick={startDefault} />
            <StartCard testId="brain-start-empty" title={t("brain.start_empty_title")} desc={t("brain.start_empty_desc")} disabled={busy || !workspaceId} onClick={() => void startEmpty()} />
          </div>
        )}

        {emptyOn && (
          <SettingsRow
            label={<span data-testid="brain-empty-roles">{t("brain.empty_roles")}</span>}
            control={
              <button type="button" className="btn" data-testid="brain-add-default-set" disabled={busy || !workspaceId} onClick={startDefault}>
                {t("brain.add_default_set")}
              </button>
            }
          />
        )}

        {on && (
          <div data-testid="brain-status-group" style={{ marginTop: "var(--space-5)" }}>
              {status ? (
                <div style={{ display: "flex", gap: "var(--space-3)" }}>
                  <Stat testId="brain-stat-pending" label={t("brain.stat_pending")} value={t("brain.stat_pending_value", { n: status.pending })} />
                  <Stat testId="brain-stat-topics" label={t("brain.stat_topics")} value={t("brain.stat_topics_value", { n: status.topics })} />
                  <Stat testId="brain-stat-calls" label={t("brain.stat_calls")} value={`${status.calls_today} / ${status.call_cap}`} />
                </div>
              ) : null}
              <SettingsRow
                label={
                  <span data-testid="brain-status-line">
                    {status ? t("brain.status_last", { when: lastTidy }) : ""}
                    {status &&
                      (() => {
                        const f = expectedCallsToday(status);
                        return <span data-testid="brain-forecast"> · {t(f.overflow ? "brain.status_forecast_over" : f.lowerBound ? "brain.status_forecast_min" : "brain.status_forecast", { calls: f.calls })}</span>;
                      })()}
                  </span>
                }
                control={
                  <button
                    type="button"
                    className="btn"
                    data-testid="brain-run-now"
                    disabled={!aiEnabled}
                    onClick={() => void runNow().then((ok) => ok && emitNotice(t("brain.run_now_started")))}
                  >
                    {t("brain.run_now")}
                  </button>
                }
              />
          </div>
        )}
      </SettingsCard>

      {/* 빈 채로 시작한 노트북(Q6)도 역할을 하나씩 넣는다. */}
      {/* 질문 답변 역할(W5)은 정돈(세컨드 브레인)과 무관하게 돌므로 꺼진 노트북에서도 목록·고치기가 닿아야 한다 — 켜진 뒤엔 아래 묶음 안의 같은 카드. */}
      {!on && workspaceId && <RolesCard workspaceId={workspaceId} folders={folders} reloadFolders={reload} aiEnabled={aiEnabled} />}

      {on && (
        <>
            <SettingsCard title={t("brain.schedule_title")} icon={<IconCalendar size={14} strokeWidth={2} />} testId="brain-schedule-group">
              <SettingsRow
                label={t("brain.tidy_period")}
                control={
                  <SegmentedControl width={SETTINGS_CTRL_WIDTH}
                    value={settings.brain_tidy_period}
                    onChange={(v) => void save({ brain_tidy_period: v })}
                    ariaLabel={t("brain.tidy_period")}
                    options={[
                      { value: "daily", label: t("brain.period_daily") },
                      { value: "weekly", label: t("brain.period_weekly") },
                      { value: "monthly", label: t("brain.period_monthly") },
                    ]}
                  />
                }
              />
              <SettingsRow
                label={t("brain.tidy_at")}
                control={<TimeField value={settings.brain_tidy_at} onCommit={(v) => void save({ brain_tidy_at: v })} ariaLabel={t("brain.tidy_at")} data-testid="brain-tidy-at" />}
              />
              <SettingsRow
                label={t("brain.report_period")}
                control={
                  <SegmentedControl width={SETTINGS_CTRL_WIDTH}
                    value={settings.brain_report_period}
                    onChange={(v) => void save({ brain_report_period: v })}
                    ariaLabel={t("brain.report_period")}
                    options={[
                      { value: "twice_daily", label: t("brain.period_twice_daily") },
                      { value: "daily", label: t("brain.period_daily") },
                      { value: "weekly", label: t("brain.period_weekly") },
                      { value: "monthly", label: t("brain.period_monthly") },
                    ]}
                  />
                }
              />
              {(settings.brain_report_period === "weekly" || settings.brain_report_period === "monthly") && (
                <SettingsRow
                  label={t("brain.report_day")}
                  control={
                    <Select
                      value={String(settings.brain_report_day)}
                      onChange={(v) => void save({ brain_report_day: Number(v) })}
                      options={dayOptions()}
                      ariaLabel={t("brain.report_day")}
                      testid="brain-report-day"
                    />
                  }
                />
              )}
            </SettingsCard>

            <SettingsCard title={t("brain.roles_title")} hint={t("brain.roles_hint")} icon={<IconFolder size={14} strokeWidth={2} />} testId="brain-roles-group">
              {roleFolders.length === 0 ? (
                <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)" }}>{t("brain.roles_empty")}</p>
              ) : (
                <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                  {roleFolders.map((f) => (
                    <li key={f.id} data-testid="brain-role-folder" data-folder-id={f.id} style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
                      <span style={{ fontSize: "var(--text-md)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.name}</span>
                      <Pill tone="muted">{roleLabel(f.auto_role)}</Pill>
                      <span style={{ flex: 1 }} />
                      <button type="button" style={linkBtn} data-testid="brain-role-rules" onClick={() => void openFolderRulesInMain(f.id)}>
                        {t("brain.role_open_rules")}
                      </button>
                      <button type="button" className="btn btn--sm" data-testid="brain-role-remove" onClick={() => void setRole(f.id, null)}>
                        {t("brain.role_remove")}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {plainFolders.length > 0 && (
                <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap", marginTop: "var(--space-4)" }}>
                  <Select
                    value={pickFolder}
                    onChange={setPickFolder}
                    options={plainFolders.map((f) => ({ value: f.id, label: f.name }))}
                    ariaLabel={t("brain.roles_title")}
                    testid="brain-role-folder-pick"
                  />
                  <Select
                    value={pickRole}
                    onChange={setPickRole}
                    options={roleOptions}
                    ariaLabel={t("brain.role_label")}
                    testid="brain-role-pick"
                  />
                  <button
                    type="button"
                    className="btn"
                    data-testid="brain-role-add"
                    disabled={!pickFolder}
                    onClick={() => void setRole(pickFolder, pickRole).then((ok) => ok && setPickFolder(""))}
                  >
                    {t("brain.role_add")}
                  </button>
                </div>
              )}
            </SettingsCard>

            {workspaceId && <RolesCard workspaceId={workspaceId} folders={folders} reloadFolders={reload} aiEnabled={aiEnabled} />}

            <SettingsCard title={t("brain.usage_models_title")} icon={<IconSettings size={14} strokeWidth={2} />} testId="brain-advanced">
                <SettingsRow
                  label={t("brain.cap_label")}
                  hint={t("brain.cap_hint")}
                  control={
                    <input
                      type="number"
                      className="field"
                      min={1}
                      max={10000}
                      aria-label={t("brain.cap_label")}
                      data-testid="brain-cap"
                      value={capDraft ?? String(settings.brain_daily_call_cap)}
                      onChange={(e) => setCapDraft(e.target.value)}
                      onBlur={commitCap}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") e.currentTarget.blur();
                      }}
                    />
                  }
                />
                <SettingsRow
                  label={t("brain.light_model_label")}
                  hint={t("brain.light_model_hint")}
                  control={
                    <input
                      type="text"
                      className="field"
                      maxLength={128}
                      aria-label={t("brain.light_model_label")}
                      data-testid="brain-light-model"
                      placeholder={t("brain.light_model_placeholder")}
                      value={lightDraft ?? settings.brain_light_model}
                      onChange={(e) => setLightDraft(e.target.value)}
                      onBlur={commitLight}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") e.currentTarget.blur();
                      }}
                    />
                  }
                />
                <SettingsRow
                  label={t("brain.model_label")}
                  hint={t("brain.model_hint")}
                  control={
                    <button type="button" style={linkBtn} data-testid="brain-model-open" disabled={!onNavigate} onClick={() => onNavigate?.("ai")}>
                      {t("brain.model_open")}
                    </button>
                  }
                />
                <p style={{ margin: "var(--space-4) 0", fontSize: "var(--text-sm)", color: "var(--muted)" }}>{t("brain.instructions_hint")}</p>
                <AiInternalInstructionsEditor only={INSTRUCTION_IDS} initialId={AUTOMATION_CLASSIFY_ID} />
            </SettingsCard>

            <SettingsCard title={t("brain.history_title")} icon={<IconHistory size={14} strokeWidth={2} />} testId="brain-history-group">
              <BrainRunHistory runs={runs} onUndo={undoRun} />
            </SettingsCard>
        </>
      )}
    </>
  );
}
