/**
 * 변경 검토 — 세컨드 브레인 제안 덱(PLAN-2026-11-08-brief-tab W5, D10).
 * QA2 F2(2026-12-20): 브리프 레일에서는 이 카드가 빠지고 검토할 것은 알림·일정 카드의 줄(`briefing/reviewFeed` + `FrameNoticeRows`)이 됐다.
 * 이 덱은 설정 › 세컨드 브레인 [검토하기] 모달(`BrainReviewModal`)이 쓴다 — 처리 함수·보류 기억은 두 곳이 같은 것을 쓴다.
 *
 * 세컨드 브레인이 켜져 있을 때 AI 가 사람의 확인·승인을 기다리는 것 세 종류(확인 필요 · 합치기 제안 · 지침 제안)를 겹친 카드 한 벌로 보여 주고,
 * 맨 위 한 장만 읽히게 한다. 카드마다 [나중에](덱에서 접어 두는 보류 — 노트북별로 기억되고 `briefing/reviewDeckModel` 을 폰 검토 덱과 같이 쓴다. 머리의 "보류 N" 으로 되돌린다)와 처리 버튼. 프레임(카드 틀) 없이 레일에 바로 놓인다.
 * 데이터는 `brain_proposals`(현재 상태로 다시 읽는 읽기 전용), 처리는 보고서 모달과 같은 관문(`lib/brainProposalActions`) — 성공한 뒤에만 카드를 치운다.
 * 세컨드 브레인이 꺼져 있으면 카드 자체가 없다(2026-12-19, PLAN-2026-11-27-brief-blocks-table 의 안내 줄 결정을 뒤집음 — 설정의 브리프 블록 표 힌트가 이유를 말한다). 켜져 있고 처리할 게 없으면 빈 문구 칸이 자리를 지킨다. 폰(원격)은 http 로 열린 [확인]만 — 합치기·지침 추가는 데스크톱 전용이라 그 카드는 빼 둔다.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { t } from "../../i18n/t";
import { CardShell } from "./CardShell";
import { isBrowser } from "../../lib/env";
import { useMetaProgress } from "../useMetaProgress";
import { acceptMerge, acceptRule, dismissRule, markReviewDone, resolveMetaOverwrite, resolveTrial } from "../../lib/brainProposalActions";
import type { BrainProposal } from "../../lib/commands.gen";
import { IconCheck } from "../../components/icons";
import { BrainSummaryChips } from "../../components/brain/BrainSummaryChips";
import { useBrainSummary } from "../../lib/useBrainSummary";
import { useSettingsStore } from "../../stores/settings";
import { useBrainProposals } from "../hooks/useBriefingData";
import { useOpenNote } from "../openNote";
import { proposalKey as keyOf, useReviewDeck } from "../reviewDeckModel";

/** 카드가 날아가는 시간 — briefing.css 의 .is-leaving 전환과 같은 값. */
const LEAVE_MS = 180;
const STACK = 3;
const MAX_DOTS = 7;
const OMIT = ["needs_review"] as const;

const KIND_LABEL: Record<BrainProposal["kind"], string> = {
  review: "briefing.proposal_kind_review",
  merge: "briefing.proposal_kind_merge",
  rule: "briefing.proposal_kind_rule",
  trial: "roles.trial_kind",
};
/** 지침 제안의 사유(`reason`)를 말로 — 챗 [👎] 사유와 같은 값이라 같은 문구를 쓴다. 모르는 값은 줄을 그리지 않는다. */
const RULE_REASON_KEY: Record<string, string> = {
  wrong: "search.chat_down_wrong",
  no_evidence: "search.chat_down_no_evidence",
  long: "search.chat_down_long",
  offtopic: "search.chat_down_offtopic",
};
const KIND_HINT: Record<BrainProposal["kind"], string> = {
  review: "briefing.proposal_hint_review",
  merge: "briefing.proposal_hint_merge",
  rule: "briefing.proposal_hint_rule",
  trial: "roles.trial_hint",
};

export function ProposalDeck() {
  const { data, reload } = useBrainProposals();
  const { pending, settled } = useMetaProgress(reload);
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  // 어젯밤 칩(BrainSummary) — "확인 필요"는 머리의 "남은 N"이 이미 말하니 칩에선 뺀다.
  const summary = useBrainSummary(workspaceId, data?.enabled === true);
  const openNote = useOpenNote();
  const remote = isBrowser();
  // 처리해서 치운 카드 · 나중으로 보류한 카드(보낸 순서) — 노트북별로 기억한다(폰 검토 덱과 같은 모델).
  const { state: deck, update: updateDeck } = useReviewDeck(workspaceId);
  const [leaving, setLeaving] = useState<{ key: string; how: "later" | "done" } | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const { ordered, held } = useMemo(() => {
    const goneSet = new Set(deck.gone);
    const heldSet = new Set(deck.postponed);
    const live = (data?.items ?? []).filter((p) => !goneSet.has(keyOf(p)) && (!remote || p.kind === "review"));
    return { ordered: live.filter((p) => !heldSet.has(keyOf(p))), held: live.length - live.filter((p) => !heldSet.has(keyOf(p))).length };
  }, [data, deck, remote]);
  const restoreHeld = () => updateDeck((prev) => ({ ...prev, postponed: [], focusedKey: null }));
  const heldButton = (testId: string, label: string) => (
    <button type="button" className="brf-link-btn" data-testid={testId} onClick={restoreHeld}>
      {label}
    </button>
  );

  if (!data || !data.enabled) return null;
  if (ordered.length === 0) {
    // 고정 칸(G4, PLAN-2026-11-08-brief-window-design-feedback): 비어도 자리를 지키고 한 줄만 말한다.
    return (
      <CardShell testId="brf-deck" className="brf-deck-empty" title={t("briefing.proposals_title")}>
        <BrainSummaryChips summary={summary} omit={OMIT} />
        <div className="brf-state" data-testid="brf-deck-empty">
          {t(held > 0 ? "briefing.proposals_all_held" : "briefing.proposals_empty")}
          {held > 0 && <> {heldButton("brf-deck-restore", t("briefing.proposals_held_restore", { n: held }))}</>}
        </div>
      </CardShell>
    );
  }
  const top = pending(ordered[0]);
  const topKey = keyOf(top);
  const total = ordered.length;

  /** 한 장을 치우거나 뒤로 보낸다 — 날아가는 전환을 한 번 보여 준 뒤 상태를 바꾼다. */
  const settle = (key: string, how: "later" | "done") => {
    setLeaving({ key, how });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setLeaving(null);
      updateDeck((prev) =>
        how === "done"
          ? { ...prev, gone: prev.gone.includes(key) ? prev.gone : [...prev.gone, key], postponed: prev.postponed.filter((k) => k !== key) }
          : { ...prev, postponed: [...prev.postponed.filter((k) => k !== key), key] },
      );
      if (how === "done") reload();
    }, LEAVE_MS);
  };
  const run = async (action: () => Promise<boolean>) => {
    if (busy || leaving) return;
    setBusy(true);
    try {
      if (await action()) settle(topKey, "done");
    } finally {
      setBusy(false);
    }
  };
  const postpone = () => {
    if (busy || leaving) return;
    settle(topKey, "later");
  };
  const primary = () =>
    void run(() =>
      top.kind === "review"
        ? markReviewDone(top.note_id ?? top.id)
        : top.kind === "trial"
          ? resolveTrial(top.trial?.suggestion_id ?? top.id, "accepted")
          : top.kind === "merge"
          ? acceptMerge(top.keep_id ?? "", top.drop_id ?? "")
          : acceptRule({ key: top.key ?? top.id, folder_id: top.folder_id ?? "", reason: top.reason ?? "" }),
    );
  // 키보드(W5 ⓑ → W12): 덱 자체에 포커스가 있을 때만 — Enter = 처리(확인·합치기·지침 더하기), →/↓ = 나중에. 단추에 포커스가 있으면 단추의 Enter 가 그대로 간다.
  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      if (!busy && !leaving && meta.length === 0 && top.kind !== "trial") primary(); // 값을 바꾸는 카드(덮어쓰기·시험 운행)는 Enter 로 지나가지 않는다 — 단추로만
    } else if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      postpone();
    }
  };

  const meta = top.kind === "review" ? (top.meta_overwrite ?? []) : [];
  const resolveMeta = (status: "accepted" | "dismissed") =>
    void run(async () => settled(await resolveMetaOverwrite(top.note_id ?? top.id, meta.map((m) => m.suggestion_id), status)));
  const mergeTitle = top.kind === "merge" ? `${top.keep_title ?? ""} ← ${top.drop_title ?? ""}` : null;
  const title =
    top.kind === "rule" ? t("search.chat_rule_suggest", { line: top.line ?? "" }) : top.kind === "merge" ? mergeTitle! : top.title;
  const openId = top.kind === "review" || top.kind === "trial" ? top.note_id : top.kind === "merge" ? top.keep_id : null;
  // 시험 운행(W4) — 역할 이름 + 할 결과(옮길 곳 · 채울 칸).
  const trialLines =
    top.kind === "trial" && top.trial
      ? [
          ...(top.trial.move_to ? [t("roles.trial_move", { folder: top.trial.move_to })] : []),
          ...(top.trial.fields.length ? [t("roles.trial_fields", { fields: top.trial.fields.map((f) => t(`roles.field_${f}`)).join(", ") })] : []),
        ]
      : [];
  const sub =
    top.kind === "trial"
      ? t("roles.trial_hint", { name: top.trial?.role_name ?? "" })
      : top.kind === "rule" && top.title
      ? t("briefing.proposal_rule_folder", { folder: top.title })
      : top.kind === "review" && top.flag
        ? t(top.flag === "suspicious" ? "briefing.proposal_hint_review_suspicious" : "briefing.proposal_hint_review_unsure") // 왜 걸렸나(W12 D3)
        : t(KIND_HINT[top.kind]);
  const ruleReasonKey = top.kind === "rule" && top.reason ? RULE_REASON_KEY[top.reason] : undefined;
  const dots = Math.min(total, MAX_DOTS);

  return (
    <section className="brf-deck" data-testid="brf-deck" aria-label={t("briefing.proposals_title")} tabIndex={0} aria-keyshortcuts="Enter ArrowRight" onKeyDown={onKeyDown}>
      <div className="brf-card-head">
        <h2 className="brf-card-title">{t("briefing.proposals_title")}</h2>
        <span className="brf-card-aside" data-testid="brf-deck-count">
          {t("briefing.proposals_remaining", { n: total })}
          {held > 0 && <> · {heldButton("brf-deck-held", t("briefing.proposals_held", { n: held }))}</>}
        </span>
      </div>
      <BrainSummaryChips summary={summary} omit={OMIT} />
      <div className="brf-deck-stack">
        {ordered.slice(1, STACK).map((p, i) => (
          <div key={keyOf(p)} className={`brf-deck-card brf-deck-back k${i + 1}`} aria-hidden />
        ))}
        <article
          key={topKey}
          className={`brf-deck-card k0${leaving?.key === topKey ? ` is-leaving is-${leaving.how}` : ""}`}
          data-testid="brf-deck-card"
          data-kind={top.kind}
        >
          <div className="brf-deck-meta">
            <span className="brf-deck-kind" data-testid="brf-deck-kind">
              {t(KIND_LABEL[top.kind])}
            </span>
          </div>
          {openId ? (
            <button type="button" className="brf-deck-title brf-link-btn" data-testid="brf-deck-open" onClick={() => void openNote(openId)}>
              {title}
            </button>
          ) : (
            <span className="brf-deck-title" data-testid="brf-deck-title">
              {title}
            </span>
          )}
          <span className="brf-deck-sub">{sub}</span>
          {ruleReasonKey && (
            <span className="brf-deck-sub" data-testid="brf-deck-reason">
              {t("briefing.proposal_rule_reason", { reason: t(ruleReasonKey) })}
            </span>
          )}
          {trialLines.map((line) => (
            <span key={line} className="brf-deck-sub" data-testid="brf-deck-trial">
              {line}
            </span>
          ))}
          {meta.map((m) => (
            <span key={m.suggestion_id} className="brf-deck-sub" data-testid="brf-deck-meta">
              {t("briefing.proposal_meta_line", { field: t(m.field === "date" ? "briefing.proposal_meta_date" : "briefing.proposal_meta_region"), current: m.current, proposed: m.proposed })}
            </span>
          ))}
          <div className="brf-deck-actions">
            <button type="button" className="btn btn--sm" data-testid="brf-deck-later" disabled={busy} onClick={postpone}>
              {t("briefing.proposal_later")}
            </button>
            {top.kind === "rule" && (
              <button
                type="button"
                className="btn btn--sm"
                data-testid="brf-deck-dismiss"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await dismissRule(top.key ?? top.id);
                    return true;
                  })
                }
              >
                {t("search.chat_rule_dismiss")}
              </button>
            )}
            {top.kind === "trial" && (
              <button
                type="button"
                className="btn btn--sm"
                data-testid="brf-deck-skip"
                disabled={busy}
                onClick={() => void run(() => resolveTrial(top.trial?.suggestion_id ?? top.id, "dismissed"))}
              >
                {t("roles.trial_skip")}
              </button>
            )}
            {meta.length > 0 ? (
              <>
                <button type="button" className="btn btn--sm" data-testid="brf-deck-keep" disabled={busy} onClick={() => resolveMeta("dismissed")}>
                  {t("briefing.proposal_meta_keep")}
                </button>
                <button type="button" className="btn btn--sm brf-deck-primary" data-testid="brf-deck-apply" disabled={busy} onClick={() => resolveMeta("accepted")}>
                  {t("briefing.proposal_meta_apply")}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn--sm brf-deck-primary"
                data-testid="brf-deck-primary"
                disabled={busy}
                onClick={primary}
              >
                {top.kind === "review" && <IconCheck size={13} strokeWidth={2} aria-hidden />}
                {t(top.kind === "review" ? "search.chat_review_done" : top.kind === "trial" ? "roles.trial_confirm" : top.kind === "merge" ? "search.chat_merge" : "search.chat_rule_add")}
              </button>
            )}
          </div>
        </article>
      </div>
      {total > 1 && (
        <div className="brf-deck-dots" aria-hidden>
          {Array.from({ length: dots }, (_, i) => (
            <i key={i} className={i === 0 ? "is-on" : undefined} />
          ))}
        </div>
      )}
    </section>
  );
}
