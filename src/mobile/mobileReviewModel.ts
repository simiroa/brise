import { t } from "../i18n/t";
import { markReviewDone, resolveMetaOverwrite, resolveTrial } from "../lib/brainProposalActions";
import type { BrainProposal } from "../lib/commands.gen";
import { proposalKey } from "../briefing/reviewDeckModel";

/**
 * 세컨드 브레인 제안(`BrainProposal`) → 모바일 검토 덱 카드 한 장으로 옮기는 순수 매핑
 * (PLAN-2026-12-02-body-first-for-mobile §1ⓒ · §7 후속).
 *
 * PC `ProposalDeck` 과 같은 문구·판정·관문(`lib/brainProposalActions`)을 쓰되,
 * 원격(`http:true`)으로 열리지 않은 쓰기(`merge` · `rule`)는 `canActRemote: false` 로 내려
 * 폰에서 안전하게 "PC에서 처리해요" + 노트 열기/나중에로 처리한다.
 */

export type ReviewCardType = "yesno" | "choice" | "readonly";
export type ReviewOptionId = "done" | "accept" | "dismiss";

export interface ReviewCardOption {
  id: ReviewOptionId;
  labelKey: string;
  primary?: boolean;
}

export interface MobileReviewCard {
  key: string;
  proposal: BrainProposal;
  kind: BrainProposal["kind"];
  kindLabelKey: string;
  type: ReviewCardType;
  /** 원격 HTTP(폰)에서 바로 처리 가능한가. false 면 PC 전용 안내 + 노트 열기/나중에만. */
  canActRemote: boolean;
  title: string;
  noteId: string | null;
  subtitle: string;
  detailLines: string[];
  options: ReviewCardOption[];
}

const KIND_LABEL: Record<BrainProposal["kind"], string> = {
  review: "briefing.proposal_kind_review",
  merge: "briefing.proposal_kind_merge",
  rule: "briefing.proposal_kind_rule",
  trial: "roles.trial_kind",
};

const KIND_HINT: Record<BrainProposal["kind"], string> = {
  review: "briefing.proposal_hint_review",
  merge: "briefing.proposal_hint_merge",
  rule: "briefing.proposal_hint_rule",
  trial: "roles.trial_hint",
};

const RULE_REASON_KEY: Record<string, string> = {
  wrong: "search.chat_down_wrong",
  no_evidence: "search.chat_down_no_evidence",
  long: "search.chat_down_long",
  offtopic: "search.chat_down_offtopic",
};

export function mapProposalToReviewCard(p: BrainProposal): MobileReviewCard {
  const key = proposalKey(p);
  const kindLabelKey = KIND_LABEL[p.kind];
  const meta = p.kind === "review" ? (p.meta_overwrite ?? []) : [];

  const title =
    p.kind === "rule"
      ? t("search.chat_rule_suggest", { line: p.line ?? "" })
      : p.kind === "merge"
        ? `${p.keep_title ?? ""} ← ${p.drop_title ?? ""}`
        : p.title;

  const noteId =
    p.kind === "review" || p.kind === "trial"
      ? p.note_id
      : p.kind === "merge"
        ? p.keep_id
        : null;

  const subtitle =
    p.kind === "trial"
      ? t("roles.trial_hint", { name: p.trial?.role_name ?? "" })
      : p.kind === "rule" && p.title
        ? t("briefing.proposal_rule_folder", { folder: p.title })
        : p.kind === "review" && p.flag
          ? t(p.flag === "suspicious" ? "briefing.proposal_hint_review_suspicious" : "briefing.proposal_hint_review_unsure")
          : t(KIND_HINT[p.kind]);

  const detailLines: string[] = [];
  if (p.kind === "rule" && p.reason && RULE_REASON_KEY[p.reason]) {
    detailLines.push(t("briefing.proposal_rule_reason", { reason: t(RULE_REASON_KEY[p.reason]) }));
  }
  if (p.kind === "trial" && p.trial) {
    if (p.trial.move_to) detailLines.push(t("roles.trial_move", { folder: p.trial.move_to }));
    if (p.trial.fields.length > 0) {
      detailLines.push(t("roles.trial_fields", { fields: p.trial.fields.map((f) => t(`roles.field_${f}`)).join(", ") }));
    }
  }
  for (const m of meta) {
    detailLines.push(
      t("briefing.proposal_meta_line", {
        field: t(m.field === "date" ? "briefing.proposal_meta_date" : "briefing.proposal_meta_region"),
        current: m.current,
        proposed: m.proposed,
      }),
    );
  }

  if (p.kind === "review") {
    if (meta.length > 0) {
      return {
        key,
        proposal: p,
        kind: p.kind,
        kindLabelKey,
        type: "yesno",
        canActRemote: true,
        title,
        noteId,
        subtitle,
        detailLines,
        options: [
          { id: "dismiss", labelKey: "briefing.proposal_meta_keep" },
          { id: "accept", labelKey: "briefing.proposal_meta_apply", primary: true },
        ],
      };
    }
    return {
      key,
      proposal: p,
      kind: p.kind,
      kindLabelKey,
      type: "yesno",
      canActRemote: true,
      title,
      noteId,
      subtitle,
      detailLines,
      options: [{ id: "done", labelKey: "search.chat_review_done", primary: true }],
    };
  }

  if (p.kind === "trial") {
    return {
      key,
      proposal: p,
      kind: p.kind,
      kindLabelKey,
      type: "yesno",
      canActRemote: true,
      title,
      noteId,
      subtitle,
      detailLines,
      options: [
        { id: "dismiss", labelKey: "roles.trial_skip" },
        { id: "accept", labelKey: "roles.trial_confirm", primary: true },
      ],
    };
  }

  // merge (`brain_topic_merge`) · rule (`chat_rule_add` / `chat_signal_log`) 는 http:false — 폰은 읽기·열기·보류만.
  return {
    key,
    proposal: p,
    kind: p.kind,
    kindLabelKey,
    type: "readonly",
    canActRemote: false,
    title,
    noteId,
    subtitle,
    detailLines,
    options: [],
  };
}

export async function executeReviewOption(card: MobileReviewCard, optionId: ReviewOptionId) {
  if (!card.canActRemote) return false;
  const p = card.proposal;
  if (p.kind === "review") {
    const meta = p.meta_overwrite ?? [];
    if (meta.length > 0 && (optionId === "accept" || optionId === "dismiss")) {
      return resolveMetaOverwrite(
        p.note_id ?? p.id,
        meta.map((m) => m.suggestion_id),
        optionId === "accept" ? "accepted" : "dismissed",
      );
    }
    return markReviewDone(p.note_id ?? p.id);
  }
  if (p.kind === "trial") {
    const sid = p.trial?.suggestion_id ?? p.id;
    return resolveTrial(sid, optionId === "accept" ? "accepted" : "dismissed");
  }
  return false;
}
