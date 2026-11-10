import { useEffect, useRef, useState, type CSSProperties, type ComponentType } from "react";
import { anchorId } from "./settingsAnchor";
import {
  useSettingsStore,
  ensureOneEnabled,
  type DashboardTabEntry,
  type DashboardTabId,
} from "../../stores/settings";
import {
  BOARD_DONE_AUTOHIDE,
  DASHBOARD_START_MODES,
  TIMELINE_RANGES,
  type BoardDoneAutohide,
  type DashboardStartMode,
  type TimelineDefaultRange,
} from "../../stores/prefs";
import { t } from "../../i18n/t";
import { optionsOf, groupCardStyle } from "./shared";
import { SectionHeader } from "./SectionHeader";
import { SettingsCard } from "./SettingsCard";
import { SettingsRow } from "./SettingsRow";
import { Toggle } from "./Toggle";
import { Select } from "../Select";
import { dashboardTabLabelKey, renderDashboardTabIcon } from "../../lib/dashboardTabs";
import { Badge } from "./Badge";
import { IconLayoutGrid } from "../icons";

/**
 * 설정 > 대시보드 — 탭 순서 고정(브리프·달력·타임라인·지도·칸반·관계) + 켜기/끄기 칩 + 시작 탭 선택 + **켜진 탭마다 하위 설정 카드**. 미리보기는 W5 부터 `DashboardSection`(서브탭 위)이 그린다.
 * PLAN-2026-11-08-brief-window-design-feedback.md §8.2 (W4): 탭 순서 고정, 순서 재정렬(ReorderList) 제거, 켜기/끄기 칩 단순화.
 *
 * 하위 설정은 탭별 컴포넌트(`TimelineTabSettings`·`BoardTabSettings`·`GraphTabSettings`)가 갖고, `TAB_SETTINGS` 맵이 탭 id 로 고른다 —
 * 카드 하나가 모든 탭의 설정값을 한꺼번에 구독하던 구조를 걷어냈다(구독은 그 탭의 컴포넌트만). 맵에 없는 탭(달력·지도)은 카드를 만들지 않는다.
 * PLAN-2026-09-12 D10: `statusAddLocked`(상태 추가 잠금)는 지역이 아니라 **대시보드 칸반의 규칙**이라 칸반(board) 카드에 둔다.
 * 선택지 값 목록은 stores/prefs.ts 의 `as const` 배열 — 라벨 맵이 모든 값을 덮어야 컴파일된다(shared.ts::optionsOf).
 */
export function DashboardTabsSection() {
  const dashboardTabs = useSettingsStore((s) => s.dashboardTabs);
  const setDashboardTabs = useSettingsStore((s) => s.setDashboardTabs);

  const startMode = useSettingsStore((s) => s.dashboardStartMode);
  const setStartMode = useSettingsStore((s) => s.setDashboardStartMode);

  const [shakeId, setShakeId] = useState<string | null>(null);
  const [lastNotice, setLastNotice] = useState(false);
  const shakeTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (shakeTimer.current !== null) window.clearTimeout(shakeTimer.current);
    },
    [],
  );

  const activeCount = dashboardTabs.filter((e) => e.enabled).length;

  const shake = (id: string) => {
    setShakeId(id);
    if (shakeTimer.current !== null) window.clearTimeout(shakeTimer.current);
    shakeTimer.current = window.setTimeout(() => {
      shakeTimer.current = null;
      setShakeId((cur) => (cur === id ? null : cur));
    }, 280);
  };

  const handleToggle = (id: string) => {
    const target = dashboardTabs.find((e) => e.id === id);
    if (!target) return;
    const isCurrentlyEnabled = target.enabled;
    if (isCurrentlyEnabled && activeCount <= 1) {
      shake(id);
      setLastNotice(true);
      return;
    }
    setLastNotice(false);
    const next: DashboardTabEntry[] = dashboardTabs.map((entry) =>
      entry.id === id ? { ...entry, enabled: !isCurrentlyEnabled } : entry,
    );
    void setDashboardTabs(ensureOneEnabled(next));
  };

  // 시작 규칙이 "첫 번째 탭"일 때만: 첫 번째로 **켜진** 탭이 앱을 열면 처음 보이는 화면이다.
  // "마지막에 본 탭"(기본)이면 시작 화면이 매번 달라 배지를 달지 않는다(PLAN-2026-11-08-brief-tab D2).
  const startId = startMode === "first" ? dashboardTabs.find((e) => e.enabled)?.id : undefined;

  return (
    <>
      {/* 탭 칩 줄은 프레임(카드) 없이 — 제목 아래 한 줄(2026-10-28). */}
      <div id={anchorId("dashboard_tabs")} data-testid="settings-dashboard-tabs">
        <SectionHeader
          title={t("settings.dashboard_top_tabs")}
          hint={t("settings.dashboard_top_tabs_hint")}
          icon={<IconLayoutGrid size={14} strokeWidth={2} />}
        />
        <div
          data-testid="settings-dashboard-tabs-caption"
          style={{ fontSize: "var(--text-xs)", color: "var(--muted)", marginBottom: "var(--space-3)" }}
        >
          {t("settings.dashboard_tabs_active_caption", { n: activeCount, m: dashboardTabs.length })}
        </div>
        <div
          data-testid="dashboard-tabs-list"
          role="group"
          style={{
            display: "flex",
            flexDirection: "row",
            gap: "var(--space-2)",
          }}
        >
          {dashboardTabs.map((entry) => {
            const label = t(dashboardTabLabelKey(entry.id)) || entry.id;
            const shaking = shakeId === entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                data-testid={`dashboard-tabs-item-${entry.id}`}
                data-enabled={entry.enabled ? "true" : "false"}
                data-shake={shaking ? "true" : undefined}
                aria-pressed={entry.enabled}
                aria-label={label}
                onClick={() => handleToggle(entry.id)}
                style={tabChipStyle(entry.enabled, shaking)}
              >
                <span
                  style={{
                    display: "grid",
                    placeItems: "center",
                    flex: "none",
                    width: 18,
                    height: 18,
                    color: entry.enabled ? "var(--accent)" : "var(--faint)",
                  }}
                >
                  {renderDashboardTabIcon(entry.id, 15)}
                </span>
                <span
                  style={{
                    fontSize: "var(--text-md)",
                    fontWeight: 600,
                    color: entry.enabled ? "var(--text)" : "var(--faint)",
                    flex: 1,
                    textAlign: "left",
                    minWidth: 0,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                >
                  {label}
                </span>
                {entry.id === startId && (
                  <span data-testid="dashboard-tabs-start-badge">
                    <Badge>{t("settings.dashboard_start_badge")}</Badge>
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div style={{ fontSize: "var(--text-xs)", color: "var(--muted)", marginTop: "var(--space-2)" }}>
          <span role="status" aria-live="polite" data-testid="dashboard-tabs-last-notice">
            {lastNotice ? ` ${t("settings.reorder_last_enabled")}` : ""}
          </span>
        </div>

        <div className="card" style={{ ...groupCardStyle, marginTop: "var(--space-4)" }}>
          <SettingsRow
            anchor="dashboard_start_mode"
            label={t("settings.dashboard_start_mode")}
            hint={t("settings.dashboard_start_mode_hint")}
            control={
              <Select
                value={startMode}
                onChange={(v) => void setStartMode(v as DashboardStartMode)}
                ariaLabel={t("settings.dashboard_start_mode")}
                options={optionsOf(DASHBOARD_START_MODES, DASHBOARD_START_MODE_LABELS)}
              />
            }
          />
        </div>
      </div>

      {/* 켜진 탭의 하위 설정을 탭 순서대로 전부 아래에 펼친다(접힘 없음, 2026-10-27). 꺼진 탭의 설정은 숨긴다.
          설정이 없는 탭(타임라인·지도)은 카드를 만들지 않는다. */}
      {dashboardTabs
        .filter((e) => e.enabled)
        .map((e) => (
          <DashboardTabSettingsCard key={e.id} id={e.id} />
        ))}
    </>
  );
}

function tabChipStyle(enabled: boolean, shaking: boolean): CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: "var(--space-2)",
    flex: "1 1 0",
    minWidth: 0,
    boxSizing: "border-box",
    padding: "var(--space-3) var(--space-4)",
    border: "1px solid var(--divider)",
    borderRadius: "var(--radius-md)",
    background: enabled ? "color-mix(in srgb, var(--accent) 12%, transparent)" : "transparent",
    borderColor: enabled ? "var(--accent)" : "var(--divider)",
    opacity: enabled ? 1 : "var(--dim-disabled)",
    cursor: "pointer",
    whiteSpace: "nowrap",
    userSelect: "none",
    transform: shaking ? "translateX(3px)" : undefined,
    transition: shaking ? "transform var(--dur-fast)" : "opacity var(--dur-fast)",
  };
}

const DASHBOARD_START_MODE_LABELS: Record<DashboardStartMode, () => string> = {
  last: () => t("settings.dashboard_start_mode_last"),
  first: () => t("settings.dashboard_start_mode_first"),
};

const TIMELINE_RANGE_LABELS: Record<TimelineDefaultRange, () => string> = {
  fit: () => t("settings.timeline_range_fit"),
  around_now: () => t("settings.timeline_range_around_now"),
  recent_3m: () => t("settings.timeline_range_recent_3m"),
  recent_1y: () => t("settings.timeline_range_recent_1y"),
};

const BOARD_DONE_AUTOHIDE_LABELS: Record<BoardDoneAutohide, () => string> = {
  off: () => t("settings.board_done_autohide_off"),
  "7d": () => t("settings.board_done_autohide_7d"),
  "30d": () => t("settings.board_done_autohide_30d"),
};

function TimelineTabSettings() {
  const timelineRange = useSettingsStore((s) => s.timelineDefaultRange);
  const setTimelineRange = useSettingsStore((s) => s.setTimelineDefaultRange);
  return (
    <SettingsRow
      anchor="timeline_default_range"
      label={t("settings.timeline_default_range")}
      hint={t("settings.timeline_default_range_hint")}
      control={
        <Select
          value={timelineRange}
          onChange={(v) => void setTimelineRange(v as TimelineDefaultRange)}
          ariaLabel={t("settings.timeline_default_range")}
          options={optionsOf(TIMELINE_RANGES, TIMELINE_RANGE_LABELS)}
        />
      }
    />
  );
}

function BoardTabSettings() {
  const statusAddLocked = useSettingsStore((s) => s.statusAddLocked);
  const setStatusAddLocked = useSettingsStore((s) => s.setStatusAddLocked);
  const doneAutohide = useSettingsStore((s) => s.boardDoneAutohide);
  const setDoneAutohide = useSettingsStore((s) => s.setBoardDoneAutohide);
  const cardDate = useSettingsStore((s) => s.boardCardDate);
  const setCardDate = useSettingsStore((s) => s.setBoardCardDate);
  return (
    <>
      <SettingsRow
        anchor="status_add_locked"
        label={t("settings.status_add_locked")}
        hint={t("settings.status_add_locked_hint")}
        control={
          <Toggle
            checked={statusAddLocked}
            onChange={(next) => void setStatusAddLocked(next)}
            aria-label={t("settings.status_add_locked")}
            data-testid="settings-status-add-locked"
          />
        }
      />
      <SettingsRow
        anchor="board_done_autohide"
        label={t("settings.board_done_autohide")}
        hint={t("settings.board_done_autohide_hint")}
        control={
          <Select
            value={doneAutohide}
            onChange={(v) => void setDoneAutohide(v as BoardDoneAutohide)}
            ariaLabel={t("settings.board_done_autohide")}
            options={optionsOf(BOARD_DONE_AUTOHIDE, BOARD_DONE_AUTOHIDE_LABELS)}
          />
        }
      />
      <SettingsRow
        anchor="board_card_date"
        label={t("settings.board_card_date")}
        control={
          <Toggle
            checked={cardDate}
            onChange={(next) => void setCardDate(next)}
            aria-label={t("settings.board_card_date")}
            data-testid="settings-board-card-date"
          />
        }
      />
    </>
  );
}

function GraphTabSettings() {
  const hideIsolated = useSettingsStore((s) => s.graphHideIsolated);
  const setHideIsolated = useSettingsStore((s) => s.setGraphHideIsolated);
  const nodeCap = useSettingsStore((s) => s.graphNodeCap);
  const setNodeCap = useSettingsStore((s) => s.setGraphNodeCap);
  return (
    <>
      <SettingsRow
        anchor="graph_hide_isolated"
        label={t("settings.graph_hide_isolated")}
        hint={t("settings.graph_hide_isolated_hint")}
        control={
          <Toggle
            checked={hideIsolated}
            onChange={(next) => void setHideIsolated(next)}
            aria-label={t("settings.graph_hide_isolated")}
            data-testid="settings-graph-hide-isolated"
          />
        }
      />
      <SettingsRow
        anchor="graph_node_cap"
        label={t("settings.graph_node_cap")}
        hint={t("settings.graph_node_cap_hint")}
        control={
          <Select
            value={String(nodeCap)}
            onChange={(v) => void setNodeCap(Number(v))}
            ariaLabel={t("settings.graph_node_cap")}
            options={[
              { value: "0", label: t("settings.graph_node_cap_default") },
              ...[100, 200, 300].map((n) => ({ value: String(n), label: t("settings.graph_node_cap_option", { n }) })),
            ]}
          />
        }
      />
    </>
  );
}

/** 탭 id → 그 탭의 하위 설정 행. 달력·지도는 이 페이지에 행이 없다 — 시간축은 달력 및 일정 한 곳에만 둔다(2026-10-28). */
const TAB_SETTINGS: Partial<Record<DashboardTabId, ComponentType>> = {
  timeline: TimelineTabSettings,
  board: BoardTabSettings,
  graph: GraphTabSettings,
};

/** 탭 하나의 하위 설정 카드. 이름은 탭 라벨의 단일 소스(칸반 = 내부 식별자 board, docs/GLOSSARY.md). */
function DashboardTabSettingsCard({ id }: { id: DashboardTabId }) {
  const Rows = TAB_SETTINGS[id];
  if (!Rows) return null;
  return (
    <SettingsCard
      title={t(dashboardTabLabelKey(id))}
      icon={renderDashboardTabIcon(id, 14)}
      testId={`settings-dashboard-${id}-group`}
    >
      <Rows />
    </SettingsCard>
  );
}
