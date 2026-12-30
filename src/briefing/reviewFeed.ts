/**
 * 변경 검토(세컨드 브레인 제안) 줄 목록 — 알림 줄(`FrameNoticeRows`)에 섞여 들어가는 데이터 한 벌(QA2 F2).
 * 벨 팝오버·브리프 '알림·일정' 카드·독립 브리핑 창이 같은 훅을 쓴다 — 머리 숫자와 벨 배지가 같은 수를 센다.
 *
 * 새로 만든 것은 줄 모델뿐이다. 처리 함수(`lib/brainProposalActions`)와 보류·완료 기억(`reviewDeckModel` 의 `useReviewDeck`)은 옛 `ProposalDeck` 과 같은 것을 그대로 쓴다.
 * 세컨드 브레인이 꺼져 있거나 설정의 "변경 제안" 블록이 꺼져 있으면 줄이 없다(조회도 하지 않는다). 폰(원격 http)은 [확인] 종류만 — 합치기·지침 추가는 데스크톱 전용.
 * 벨(부팅 경로)이 쓰므로 무거운 브리핑 데이터 훅(`useBriefingData`)과 처리 함수 모듈은 정적으로 끌어오지 않는다 — 조회는 같은 캐시 키(`proposals:`)로 직접, 처리 함수는 누를 때 불러온다.
 * 성공한 뒤에만 줄을 치운다(낙관적 갱신 없음 → 롤백 불필요). 실패하면 줄이 남고 토스트는 `call()` 이 이미 띄웠다.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMetaProgress } from "./useMetaProgress";
import { t } from "../i18n/t";
import { isBrowser } from "../lib/env";
import { callSilent } from "../lib/invoke";
import { BRAIN_RUN_FINISHED_EVENT } from "../lib/brain";
import { listenMany } from "../lib/tauriListen";
import type { BrainProposal, BrainProposals } from "../lib/commands.gen";
import { useSettingsStore } from "../stores/settings";
import { useBriefBlockOn } from "./blocks";
import { useBriefActive } from "./openNote";
import { cachedRequest } from "./requestCache";
import { proposalKey, useReviewDeck } from "./reviewDeckModel";

/** 지침 제안의 사유(`reason`)를 말로 — 챗 [👎] 사유와 같은 값이라 같은 문구를 쓴다. 모르는 값은 줄을 그리지 않는다. */
const RULE_REASON_KEY: Record<string, string> = {
  wrong: "search.chat_down_wrong",
  no_evidence: "search.chat_down_no_evidence",
  long: "search.chat_down_long",
  offtopic: "search.chat_down_offtopic",
};

export type ReviewActionId = "primary" | "apply" | "keep" | "skip" | "dismiss";

export interface ReviewAction {
  id: ReviewActionId;
  label: string;
  /** 줄의 대표 동작(강조 모양). 값을 바꾸는 줄(덮어쓰기)은 [바꾸기]가 대표고 [그대로 두기]가 따로 있다 — 하나로 합치지 않는다. */
  primary?: boolean;
}

export interface ReviewItem {
  key: string;
  kind: BrainProposal["kind"];
  /** 접힌 줄에 보이는 제목. */
  title: string;
  kindLabel: string;
  /** 펼쳤을 때 제목 아래 설명 줄들(왜 걸렸나 · 시험 운행 결과 …). */
  lines: string[];
  /** 값이 바뀌는 제안의 "현재 → 제안" 줄(날짜·지역). 있으면 반드시 펼쳐서 보이고 두 단추 중 하나로만 처리한다. */
  meta: { id: string; line: string }[];
  /** 노트를 여는 제목 단추가 있는 종류의 노트 id. */
  openId: string | null;
  actions: ReviewAction[];
}

export interface ReviewFeed {
  items: ReviewItem[];
  /** 나중으로 미룬 개수 — 줄에서는 빠지고, 숫자(머리·벨)에도 세지 않는다. */
  held: number;
  busyKey: string | null;
  restoreHeld: () => void;
  /** 한 줄을 처리한다. 성공하면 줄이 사라지고 true. 실패하면 줄이 남고 false. */
  act: (key: string, action: ReviewActionId) => Promise<boolean>;
  later: (key: string) => void;
}

export const EMPTY_REVIEW_FEED: ReviewFeed = {
  items: [],
  held: 0,
  busyKey: null,
  restoreHeld: () => {},
  act: async () => false,
  later: () => {},
};

function toItem(p: BrainProposal): ReviewItem {
  const key = proposalKey(p);
  const meta = p.kind === "review" ? (p.meta_overwrite ?? []) : [];
  const title =
    p.kind === "rule" ? t("search.chat_rule_suggest", { line: p.line ?? "" }) : p.kind === "merge" ? `${p.keep_title ?? ""} ← ${p.drop_title ?? ""}` : p.title;
  const hint =
    p.kind === "trial"
      ? t("roles.trial_hint", { name: p.trial?.role_name ?? "" })
      : p.kind === "rule" && p.title
        ? t("briefing.proposal_rule_folder", { folder: p.title })
        : p.kind === "review" && p.flag
          ? t(p.flag === "suspicious" ? "briefing.proposal_hint_review_suspicious" : "briefing.proposal_hint_review_unsure") // 왜 걸렸나(W12 D3)
          : t(p.kind === "review" ? "briefing.proposal_hint_review" : p.kind === "merge" ? "briefing.proposal_hint_merge" : "briefing.proposal_hint_rule");
  const reasonKey = p.kind === "rule" && p.reason ? RULE_REASON_KEY[p.reason] : undefined;
  const trial =
    p.kind === "trial" && p.trial
      ? [
          ...(p.trial.move_to ? [t("roles.trial_move", { folder: p.trial.move_to })] : []),
          ...(p.trial.fields.length ? [t("roles.trial_fields", { fields: p.trial.fields.map((f) => t(`roles.field_${f}`)).join(", ") })] : []),
        ]
      : [];
  const actions: ReviewAction[] = [];
  if (p.kind === "rule") actions.push({ id: "dismiss", label: t("search.chat_rule_dismiss") });
  if (p.kind === "trial") actions.push({ id: "skip", label: t("roles.trial_skip") });
  if (meta.length > 0) {
    actions.push({ id: "keep", label: t("briefing.proposal_meta_keep") }, { id: "apply", label: t("briefing.proposal_meta_apply"), primary: true });
  } else {
    actions.push({
      id: "primary",
      primary: true,
      label: t(p.kind === "review" ? "search.chat_review_done" : p.kind === "trial" ? "roles.trial_confirm" : p.kind === "merge" ? "search.chat_merge" : "search.chat_rule_add"),
    });
  }
  return {
    key,
    kind: p.kind,
    title,
    kindLabel: t(p.kind === "review" ? "briefing.proposal_kind_review" : p.kind === "merge" ? "briefing.proposal_kind_merge" : p.kind === "rule" ? "briefing.proposal_kind_rule" : "roles.trial_kind"),
    lines: [hint, ...(reasonKey ? [t("briefing.proposal_rule_reason", { reason: t(reasonKey) })] : []), ...trial],
    meta: meta.map((m) => ({
      id: m.suggestion_id,
      line: t("briefing.proposal_meta_line", { field: t(m.field === "date" ? "briefing.proposal_meta_date" : "briefing.proposal_meta_region"), current: m.current, proposed: m.proposed }),
    })),
    openId: p.kind === "review" || p.kind === "trial" ? p.note_id : p.kind === "merge" ? p.keep_id : null,
    actions,
  };
}

/** 한 제안에 대한 동작 → 처리 함수(`lib/brainProposalActions`, 누를 때 불러온다). 옛 덱의 `primary`·`resolveMeta`·[건너뛰기]·[무시]와 같은 분기다. */
async function runAction(p: BrainProposal, action: ReviewActionId) {
  const A = await import("../lib/brainProposalActions");
  const meta = p.kind === "review" ? (p.meta_overwrite ?? []) : [];
  switch (action) {
    case "keep":
    case "apply":
      return A.resolveMetaOverwrite(p.note_id ?? p.id, meta.map((m) => m.suggestion_id), action === "apply" ? "accepted" : "dismissed");
    case "skip":
      return A.resolveTrial(p.trial?.suggestion_id ?? p.id, "dismissed");
    case "dismiss":
      await A.dismissRule(p.key ?? p.id);
      return true;
    default:
      return p.kind === "review"
        ? A.markReviewDone(p.note_id ?? p.id)
        : p.kind === "trial"
          ? A.resolveTrial(p.trial?.suggestion_id ?? p.id, "accepted")
          : p.kind === "merge"
            ? A.acceptMerge(p.keep_id ?? "", p.drop_id ?? "")
            : A.acceptRule({ key: p.key ?? p.id, folder_id: p.folder_id ?? "", reason: p.reason ?? "" });
  }
}

/**
 * 제안 조회 — `brain_proposals` 를 60초 캐시(`proposals:<노트북>`, 브리프의 `useBrainProposals` 와 같은 키)로. 창이 포커스로 돌아오거나 정돈이 끝나면(`brain-run-finished`) 다시 읽는다.
 * 실패는 `callSilent` 가 이미 진단에 남겼다 — 줄이 없는 채로 두고 다음 포커스에 다시 시도한다.
 */
function useProposals(workspaceId: string | null, enabled: boolean, paused: boolean) {
  const [data, setData] = useState<BrainProposals | null>(null);
  const [tick, setTick] = useState(0);
  const fresh = useRef(false);
  const reload = useCallback(() => {
    fresh.current = true;
    setTick((n) => n + 1);
  }, []);
  useEffect(() => {
    if (!workspaceId || !enabled) {
      setData(null);
      return;
    }
    if (paused) return; // 숨은 브리프 탭은 조회하지 않는다(N1) — 보이게 되면 이 효과가 한 번 읽는다
    let cancelled = false;
    const bypass = fresh.current;
    fresh.current = false;
    cachedRequest(`proposals:${workspaceId}`, () => callSilent<BrainProposals>("brain_proposals", { workspace_id: workspaceId }), { fresh: bypass })
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch(() => {}); // silent-ok: callSilent 가 이미 진단 로그에 남겼다 — 줄이 없는 채로 둔다
    return () => {
      cancelled = true;
    };
  }, [workspaceId, enabled, paused, tick]);
  useEffect(() => {
    if (!enabled || paused) return;
    const onFocus = () => setTick((n) => n + 1); // 60초 캐시가 잡아 준다
    window.addEventListener("focus", onFocus);
    const off = listenMany([[BRAIN_RUN_FINISHED_EVENT, reload]]);
    return () => {
      window.removeEventListener("focus", onFocus);
      off();
    };
  }, [enabled, paused, reload]);
  return { data, reload };
}

export function useReviewFeed(): ReviewFeed {
  const blockOn = useBriefBlockOn("proposals");
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const active = useBriefActive();
  const { data, reload } = useProposals(workspaceId, blockOn, !active);
  const { pending, settled } = useMetaProgress(reload);
  const { state: deck, update } = useReviewDeck(workspaceId);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const remote = isBrowser();
  const on = blockOn && data?.enabled === true;

  const { live, shown, held } = useMemo(() => {
    if (!on) return { live: [] as BrainProposal[], shown: [] as BrainProposal[], held: 0 };
    const gone = new Set(deck.gone);
    const heldSet = new Set(deck.postponed);
    const all = (data?.items ?? []).map(pending).filter((p) => !gone.has(proposalKey(p)) && (!remote || p.kind === "review"));
    const visible = all.filter((p) => !heldSet.has(proposalKey(p)));
    return { live: all, shown: visible, held: all.length - visible.length };
  }, [on, data, deck, remote, pending]);

  const items = useMemo(() => shown.map(toItem), [shown]);

  const restoreHeld = useCallback(() => update((prev) => ({ ...prev, postponed: [], focusedKey: null })), [update]);
  const later = useCallback(
    (key: string) => update((prev) => ({ ...prev, postponed: [...prev.postponed.filter((k) => k !== key), key] })),
    [update],
  );
  const act = useCallback(
    async (key: string, action: ReviewActionId): Promise<boolean> => {
      const p = live.find((x) => proposalKey(x) === key);
      if (!p || busyKey) return false;
      setBusyKey(key);
      try {
        const ok = settled(await runAction(p, action));
        if (!ok) return false;
        update((prev) => ({ ...prev, gone: prev.gone.includes(key) ? prev.gone : [...prev.gone, key], postponed: prev.postponed.filter((k) => k !== key) }));
        reload();
        return true;
      } finally {
        setBusyKey(null);
      }
    },
    [live, busyKey, update, reload, settled],
  );

  return useMemo(() => ({ items, held, busyKey, restoreHeld, act, later }), [items, held, busyKey, restoreHeld, act, later]);
}
