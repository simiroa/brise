import { useContext, useEffect, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { useSettingsStore } from "../../../stores/settings";
import { t } from "../../../i18n/t";
import { TableSection } from "../TableSection";
import { SettingsTable, SettingsTableRow } from "../SettingsTable";
import { Toggle } from "../Toggle";
import { Select } from "../../Select";
import { SettingsExpandButton, useSingleOpen } from "../SettingsExpand";
import { IconClock, IconExternalLink, IconLock, IconUndo } from "../../icons";
import { anchorId, SettingsAnchorContext } from "../settingsAnchor";
import { BRIEFING_UPCOMING_HOURS, type BriefingUpcomingHours } from "../../../stores/prefs";
import { UPCOMING_RANGE_KEY } from "../../../briefing/cards/UpcomingCard";
import { BRIEF_BLOCKS, blockForAnchor, briefBlockAnchor, briefBlockExpandable, briefBlockOn, resetBriefBlocks, setBriefBlockOn, type BriefBlock, type BriefBlockId } from "../../../briefing/blocks";
import { effectivePhraseSources } from "../../../lib/phraseSources";
import { showToastOnly } from "../../../lib/undo";
import { openSettings } from "../../../lib/openSettings";
import { folderOptions, liveFolderId, useFolderMeta } from "../../../lib/folderOptions";
import { PhraseSourcesPanel } from "../PhrasePacksSection";
import "./briefBlocks.css";

const SIDE = { head: "settings.brief_block_side_head", left: "settings.brief_block_side_left", right: "settings.brief_block_side_right" } as const;

export { blockForAnchor };

/** 빠른 노트 위치 — 카드 칩과 같은 키·같은 후보(lib/folderOptions). 목록은 펼칠 때 한 번 읽는다. */
function QuickNoteFolderRow({ disabled }: { disabled: boolean }) {
  const folderId = useSettingsStore((x) => x.quickNoteFolderId);
  const setFolderId = useSettingsStore((x) => x.setQuickNoteFolderId);
  const folders = useFolderMeta();
  const value = liveFolderId(folders, folderId);
  return (
    <div className="brief-block-detail" id={anchorId("quick_note_folder")}>
      <span>{t("settings.brief_block_quick_note_folder")}</span>
      <Select
        value={value}
        onChange={(v) => void setFolderId(v)}
        options={folderOptions(folders, { inbox: t("briefing.draft_folder_default") })}
        ariaLabel={t("settings.brief_block_quick_note_folder")}
        disabled={disabled}
        testid="brief-block-quick-note-folder"
        style={{ width: "var(--settings-ctrl-w)" }}
      />
    </div>
  );
}

const COLUMNS = "var(--ctrl-h) minmax(0, 1fr) auto 4.5rem";

/**
 * 브리프 블록 표(PLAN-2026-11-27-brief-blocks-table W1) — 블록마다 켜기 · 이름·설명 · 지금 옵션 요약 · 자리.
 * 머리 날짜·인사는 잠금 줄(Q4). 표 머리 "기본값으로" = 켜기만 전부 복원(Q6, 되돌리기 토스트).
 * 펼침 줄(W2): 한 문장 = 문구 소스 목록 전체, 빠른 노트 = 위치, 다가오는 일정 = 범위, 날씨·시간축·습관 = 그 설정 칸으로 가는 링크.
 */
export function BriefBlocksSection() {
  const s = useSettingsStore(
    useShallow((x) => ({
      briefingHiddenBlocks: x.briefingHiddenBlocks,
      briefingUpcomingHours: x.briefingUpcomingHours,
      setBriefingUpcomingHours: x.setBriefingUpcomingHours,
      calendarWorkStartHour: x.calendarWorkStartHour,
      calendarWorkEndHour: x.calendarWorkEndHour,
      phraseSources: x.phraseSources,
      phrasePackId: x.phrasePackId,
    })),
  );
  const { open, setOpen, toggle } = useSingleOpen<BriefBlockId>();
  const arriving = useContext(SettingsAnchorContext);
  useEffect(() => {
    const id = arriving && blockForAnchor(arriving.name);
    if (id) setOpen(id);
  }, [arriving, setOpen]);

  const summary = (id: BriefBlockId): string => {
    if (id === "upcoming") return t(UPCOMING_RANGE_KEY[s.briefingUpcomingHours]);
    if (id === "axis") return t("settings.brief_block_axis_sum", { from: s.calendarWorkStartHour, to: s.calendarWorkEndHour });
    if (id === "hero_phrase") return t("settings.brief_block_phrase_sum", { n: effectivePhraseSources(s.phraseSources, s.phrasePackId).length });
    return "";
  };
  const detail = ({ id, link }: BriefBlock, on: boolean): ReactNode => {
    if (link)
      return (
        <div className="brief-block-detail">
          <span className="brief-block-hint">{t("settings.brief_block_elsewhere")}</span>
          <button type="button" className="btn btn-sm" data-testid={`brief-block-${id}-go`} onClick={() => void openSettings(link.to)}>
            <IconExternalLink size={12} aria-hidden /> {t(link.label)}
          </button>
        </div>
      );
    if (id === "hero_phrase")
      return (
        <div className="brief-block-detail is-panel">
          <PhraseSourcesPanel disabled={!on} disabledReason={t("settings.brief_block_off_reason")} />
        </div>
      );
    if (id === "quick_note") return <QuickNoteFolderRow disabled={!on} />;
    if (id === "upcoming")
      return (
        <div className="brief-block-detail" id={anchorId("briefing_upcoming_hours")}>
          <span>{t("settings.briefing_upcoming_range")}</span>
          <Select
            value={String(s.briefingUpcomingHours)}
            onChange={(v) => void s.setBriefingUpcomingHours(Number(v) as BriefingUpcomingHours)}
            ariaLabel={t("settings.briefing_upcoming_range")}
            options={BRIEFING_UPCOMING_HOURS.map((h) => ({ value: String(h), label: t(UPCOMING_RANGE_KEY[h]) }))}
            disabled={!on}
            testid="briefing-upcoming-hours"
            style={{ width: "var(--settings-ctrl-w)" }}
          />
        </div>
      );
    return null;
  };
  const reset = async () => {
    const undo = await resetBriefBlocks();
    showToastOnly(t("settings.brief_blocks_reset_done"), () => void undo(), { isUndo: true });
  };

  return (
    <TableSection
      anchor="briefing_cards"
      title={t("settings.briefing_cards_section")}
      hint={t("settings.brief_blocks_hint")}
      icon={<IconClock size={14} strokeWidth={2} />}
      actions={
        <button type="button" className="btn btn-sm" data-testid="brief-blocks-reset" onClick={() => void reset()}>
          <IconUndo size={14} /> {t("settings.brief_blocks_reset")}
        </button>
      }
      data-testid="briefing-cards-card"
    >
      <SettingsTable
        columns={COLUMNS}
        maxHeight="none"
        data-testid="brief-blocks-table"
        header={
          <>
            <span />
            <span>{t("settings.brief_blocks_col_block")}</span>
            <span>{t("settings.brief_blocks_col_summary")}</span>
            <span>{t("settings.brief_blocks_col_side")}</span>
          </>
        }
      >
        <SettingsTableRow data-testid="brief-block-locked">
          <span className="brief-block-lock" title={t("settings.brief_blocks_locked_hint")}>
            <IconLock size={14} />
          </span>
          <span className="brief-block-name">
            <span>{t("settings.brief_blocks_locked")}</span>
            <span className="brief-block-hint">{t("settings.brief_blocks_locked_hint")}</span>
          </span>
          <span />
          <span className="brief-block-side">{t(SIDE.head)}</span>
        </SettingsTableRow>
        {BRIEF_BLOCKS.map((b, i) => {
          const on = briefBlockOn(s, b.id);
          const expandable = briefBlockExpandable(b);
          const isOpen = open === b.id && expandable;
          return (
            <div key={b.id} id={anchorId(briefBlockAnchor(b))} data-on={on ? "1" : undefined}>
              <SettingsTableRow isLast={i === BRIEF_BLOCKS.length - 1 && !isOpen} data-testid={`brief-block-${b.id}`}>
                <Toggle checked={on} onChange={(next) => void setBriefBlockOn(b.id, next)} aria-label={t(b.label)} data-testid={`brief-block-${b.id}-toggle`} />
                <span className="brief-block-name">
                  {expandable ? (
                    <SettingsExpandButton className="brief-block-expand" open={isOpen} onToggle={() => toggle(b.id)} testid={`brief-block-${b.id}-expand`}>
                      {t(b.label)}
                    </SettingsExpandButton>
                  ) : (
                    <span>{t(b.label)}</span>
                  )}
                  <span className="brief-block-hint">{t(b.hint)}</span>
                </span>
                <span className="brief-block-sum">{on ? summary(b.id) : ""}</span>
                <span className="brief-block-side">{t(SIDE[b.side])}</span>
              </SettingsTableRow>
              {isOpen && detail(b, on)}
            </div>
          );
        })}
      </SettingsTable>
    </TableSection>
  );
}
