import { useMetaProgress } from "../briefing/useMetaProgress";
import { useMemo, useState } from "react";
import { t } from "../i18n/t";
import type { BrainProposal, BrainSummary } from "../lib/commands.gen";
import { MobileBrainReportSheet } from "./MobileBrainReportSheet";
import { MobileModal } from "./MobileModal";
import { useHorizontalSwipe } from "./useHorizontalSwipe";
import {
  executeReviewOption,
  mapProposalToReviewCard,
  type MobileReviewCard,
  type ReviewOptionId,
} from "./mobileReviewModel";
import { proposalKey, useReviewDeck } from "../briefing/reviewDeckModel";

const MAX_DOTS = 7;

function summaryDoneCount(s: BrainSummary | null): number {
  if (!s) return 0;
  return (s.material ?? 0) + (s.record ?? 0) + (s.topics ?? 0) + (s.links ?? 0);
}

/**
 * 브리프 검토 칸(W6, 목업 §30·§35·§36) — 상단 통계 타일 둘([어젯밤 정돈] · [남은 검토]) + 검토 덱 한 장.
 * - `BrainProposal → MobileReviewCard` 순수 매핑(`mobileReviewModel.ts`)
 * - 원격 처리 가능한 카드(`review`·`trial`)는 바로 확인/적용/건너뛰기, `http:false` 카드(`merge`·`rule`)는 "PC에서 처리해요" + 열기/나중에.
 * - "나중에" 보류한 카드는 별도 목록에 쌓여 [보류한 항목 다시 보기] 또는 검토 목록 시트([남은 | 보류])에서 언제든 다시 꺼내 검토한다.
 */
export function MobileBriefReview({
  workspaceId,
  offline,
  proposals,
  enabled,
  loading,
  error,
  summary,
  onReload,
  onOpenNote,
}: {
  workspaceId: string | null;
  offline: boolean;
  proposals: BrainProposal[];
  enabled: boolean;
  loading: boolean;
  error: boolean;
  summary: BrainSummary | null;
  onReload: () => void;
  onOpenNote: (noteId: string) => void;
}) {
  const { pending, settled } = useMetaProgress(onReload);
  const { state: deckState, update: updateDeck } = useReviewDeck(workspaceId);
  const [busy, setBusy] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [listTab, setListTab] = useState<"remaining" | "postponed" | null>(null);

  const { activeCards, postponedCards } = useMemo(() => {
    const goneSet = new Set(deckState.gone);
    const live = proposals.filter((p) => !goneSet.has(proposalKey(p))).map(pending).map(mapProposalToReviewCard);
    const postponedSet = new Set(deckState.postponed);
    const active = live.filter((c) => !postponedSet.has(c.key));
    if (deckState.focusedKey) {
      const idx = active.findIndex((c) => c.key === deckState.focusedKey);
      if (idx > 0) {
        const [picked] = active.splice(idx, 1);
        active.unshift(picked);
      }
    }
    const postponedOrdered = deckState.postponed
      .map((k) => live.find((c) => c.key === k))
      .filter((c): c is MobileReviewCard => Boolean(c));
    return { activeCards: active, postponedCards: postponedOrdered };
  }, [proposals, deckState, pending]);

  const top = activeCards[0] ?? null;
  const doneCount = summaryDoneCount(summary);

  const postponeCard = (key: string) => {
    updateDeck((prev) => ({
      ...prev,
      postponed: [...prev.postponed.filter((k) => k !== key), key],
      focusedKey: prev.focusedKey === key ? null : prev.focusedKey,
    }));
  };

  const bringToFront = (key: string) => {
    updateDeck((prev) => ({
      ...prev,
      postponed: prev.postponed.filter((k) => k !== key),
      focusedKey: key,
    }));
    setListTab(null);
  };

  const restoreAllPostponed = () => {
    updateDeck((prev) => ({
      ...prev,
      postponed: [],
      focusedKey: null,
    }));
    setListTab(null);
  };

  const runOption = async (card: MobileReviewCard, optionId: ReviewOptionId) => {
    if (busy || offline) return;
    setBusy(true);
    try {
      const ok = settled(await executeReviewOption(card, optionId));
      if (ok) {
        updateDeck((prev) => ({
          gone: prev.gone.includes(card.key) ? prev.gone : [...prev.gone, card.key],
          postponed: prev.postponed.filter((k) => k !== card.key),
          focusedKey: prev.focusedKey === card.key ? null : prev.focusedKey,
        }));
        onReload();
      }
    } finally {
      setBusy(false);
    }
  };

  const cardSwipe = useHorizontalSwipe((step) => {
    if (step === 1 && top) postponeCard(top.key);
  });

  const summaryParts: string[] = [];
  if (summary) {
    if (summary.material > 0) summaryParts.push(`${t("brain.chip_material")} ${summary.material}`);
    if (summary.record > 0) summaryParts.push(`${t("brain.chip_record")} ${summary.record}`);
    if (summary.topics > 0) summaryParts.push(`${t("brain.chip_topics")} ${summary.topics}`);
    if (summary.links > 0) summaryParts.push(`${t("brain.chip_links")} ${summary.links}`);
  }

  if (offline) {
    return (
      <div className="mobile-rv" data-testid="mobile-brief-review">
        <div className="mobile-rv-empty" role="status" data-testid="brief-review-offline">
          <p>{t("mobile.offline_brief_hint")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="mobile-rv" data-testid="mobile-brief-review">
      <div className="mobile-rv-stats">
        <button
          type="button"
          className="mobile-rv-tile"
          data-testid="brief-tile-report"
          onClick={() => setReportOpen(true)}
        >
          <small>{t("mobile.brief_overnight_title")}</small>
          <b>
            {doneCount}
            <i>{t("mobile.brief_unit_items")}</i>
          </b>
          <span>{summaryParts.slice(0, 2).join(" · ") || t("mobile.brief_report_open")}</span>
        </button>

        <button
          type="button"
          className="mobile-rv-tile"
          data-testid="brief-tile-remaining"
          onClick={() => setListTab(activeCards.length > 0 || postponedCards.length === 0 ? "remaining" : "postponed")}
        >
          <small>{t("mobile.brief_remaining_title")}</small>
          <b>
            {activeCards.length}
            <i>{t("mobile.brief_unit_cards")}</i>
          </b>
          <span>
            {postponedCards.length > 0
              ? t("mobile.brief_postponed_count", { n: postponedCards.length })
              : t("mobile.brief_review_list_open")}
          </span>
        </button>
      </div>

      {!enabled ? (
        <div className="mobile-rv-empty" data-testid="brief-review-off">
          <p>{t("briefing.proposals_off")}</p>
        </div>
      ) : error && proposals.length === 0 ? (
        <div className="mobile-rv-empty">
          <p>{t("briefing.load_failed")}</p>
          <button type="button" className="mobile-btn" onClick={onReload}>
            {t("briefing.retry")}
          </button>
        </div>
      ) : loading && proposals.length === 0 ? (
        <div className="mobile-rv-empty">
          <p>{t("briefing.loading")}</p>
        </div>
      ) : !top ? (
        <div className="mobile-rv-empty" data-testid="brief-review-empty">
          <p>{t("briefing.proposals_empty")}</p>
          {postponedCards.length > 0 && (
            <button
              type="button"
              className="mobile-btn"
              data-testid="brief-revisit-postponed"
              onClick={() => setListTab("postponed")}
            >
              {t("mobile.brief_revisit_postponed", { n: postponedCards.length })}
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="mobile-deck">
            {activeCards.slice(1, 3).map((c, i) => (
              <div key={c.key} className={`mobile-deck-back k${i + 1}`} aria-hidden="true" />
            ))}
            <article
              key={top.key}
              className="mobile-deck-card"
              data-testid="brief-deck-card"
              data-kind={top.kind}
              {...cardSwipe}
            >
              <div className="mobile-deck-where">
                <span className="mobile-deck-kind">{t(top.kindLabelKey)}</span>
                <button
                  type="button"
                  className="mobile-deck-later"
                  data-testid="brief-deck-later"
                  disabled={busy}
                  onClick={() => postponeCard(top.key)}
                >
                  {t("briefing.proposal_later")}
                </button>
              </div>

              {top.noteId ? (
                <button
                  type="button"
                  className="mobile-deck-title"
                  data-testid="brief-deck-open"
                  onClick={() => onOpenNote(top.noteId!)}
                >
                  {top.title}
                </button>
              ) : (
                <span className="mobile-deck-title is-static">{top.title}</span>
              )}

              <div className="mobile-deck-q">
                <p>{top.subtitle}</p>
                {top.detailLines.map((line) => (
                  <small key={line}>{line}</small>
                ))}
                {!top.canActRemote && (
                  <small className="mobile-deck-pc-hint" data-testid="brief-deck-pc-only">
                    {t("mobile.brief_review_pc_only")}
                  </small>
                )}
              </div>

              <div className="mobile-deck-actions">
                {top.canActRemote ? (
                  top.options.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className="mobile-btn"
                      data-primary={opt.primary ? "" : undefined}
                      data-testid={`brief-deck-opt-${opt.id}`}
                      disabled={busy || offline}
                      onClick={() => void runOption(top, opt.id)}
                    >
                      {t(opt.labelKey)}
                    </button>
                  ))
                ) : (
                  <>
                    {top.noteId && (
                      <button
                        type="button"
                        className="mobile-btn"
                        data-testid="brief-deck-pc-open"
                        onClick={() => onOpenNote(top.noteId!)}
                      >
                        {t("mobile.brief_review_open_note")}
                      </button>
                    )}
                    <button
                      type="button"
                      className="mobile-btn"
                      data-primary=""
                      onClick={() => postponeCard(top.key)}
                    >
                      {t("briefing.proposal_later")}
                    </button>
                  </>
                )}
              </div>
            </article>
          </div>

          {activeCards.length > 1 && (
            <div className="mobile-deck-dots" aria-hidden="true">
              {Array.from({ length: Math.min(activeCards.length, MAX_DOTS) }, (_, i) => (
                <i key={i} className={i === 0 ? "is-on" : undefined} />
              ))}
            </div>
          )}
        </>
      )}

      {reportOpen && (
        <MobileBrainReportSheet
          workspaceId={workspaceId}
          summary={summary}
          onClose={() => setReportOpen(false)}
          onOpenNote={onOpenNote}
        />
      )}

      {listTab !== null && (
        <MobileModal
          title={t("mobile.brief_review_list_title")}
          placement="bottom"
          onClose={() => setListTab(null)}
          footer={
            listTab === "postponed" && postponedCards.length > 0 ? (
              <button
                type="button"
                className="mobile-btn"
                data-primary=""
                data-testid="brief-restore-all-postponed"
                onClick={restoreAllPostponed}
              >
                {t("mobile.brief_restore_all_postponed")}
              </button>
            ) : undefined
          }
        >
          <div className="mobile-seg2" role="tablist" aria-label={t("mobile.brief_review_list_title")}>
            <button
              type="button"
              role="tab"
              aria-selected={listTab === "remaining"}
              data-testid="brief-list-tab-remaining"
              onClick={() => setListTab("remaining")}
            >
              {t("mobile.brief_tab_remaining")} <b>{activeCards.length}</b>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={listTab === "postponed"}
              data-testid="brief-list-tab-postponed"
              onClick={() => setListTab("postponed")}
            >
              {t("mobile.brief_tab_postponed")} <b>{postponedCards.length}</b>
            </button>
          </div>

          <div className="mobile-review-list" data-testid="brief-review-list">
            {(listTab === "remaining" ? activeCards : postponedCards).length === 0 ? (
              <p className="mobile-hint">
                {t(listTab === "remaining" ? "briefing.proposals_empty" : "mobile.brief_postponed_empty")}
              </p>
            ) : (
              (listTab === "remaining" ? activeCards : postponedCards).map((card) => (
                <button
                  key={card.key}
                  type="button"
                  className="mobile-row"
                  data-testid={`brief-list-item-${card.proposal.id}`}
                  onClick={() => bringToFront(card.key)}
                >
                  <span className="mobile-row-title">
                    <span>{card.title}</span>
                    <small>
                      {t(card.kindLabelKey)}
                      {!card.canActRemote ? ` · ${t("mobile.brief_review_pc_only")}` : ""}
                    </small>
                  </span>
                </button>
              ))
            )}
          </div>
        </MobileModal>
      )}
    </div>
  );
}
