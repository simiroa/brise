import { useCallback, useEffect, useState } from "react";
import type { BrainProposal } from "../lib/commands.gen";
import { reportFallback } from "../lib/diag";

/**
 * 검토 덱(세컨드 브레인 제안)의 보류·완료·포커스 상태 — 본체 `ProposalDeck` 과 폰 `MobileBriefReview` 가 **같이** 쓰는 한 곳.
 * 노트북(= workspace)별로 모듈 메모리와 sessionStorage 에 둔다 — 탭 전환·새로고침으로 언마운트돼도 안 사라진다.
 * 처리 결과(서버)와는 별개인 화면 쪽 기억이다: 보류 = 이 덱에서만 접어 둠, 처리 = 서버가 이미 치운 카드가 잠깐 남는 것을 가린다.
 * ponytail: sessionStorage 라 앱을 완전히 끄면 비워진다. 더 오래 두려면 localStorage — 단 `gone` 은 지난 키가 쌓이니 정리 규칙과 함께.
 */
export const proposalKey = (p: Pick<BrainProposal, "kind" | "id">): string => `${p.kind}:${p.id}`;

export interface ReviewDeckState {
  postponed: string[];
  gone: string[];
  focusedKey: string | null;
}

const REVIEW_STATE_PREFIX = "brise.review.v1:";
const reviewDeckMemory = new Map<string, ReviewDeckState>();

const reviewScopeKey = (workspaceId: string | null): string => workspaceId || "__default__";
const emptyReviewDeckState = (): ReviewDeckState => ({ postponed: [], gone: [], focusedKey: null });

export function loadReviewDeckState(workspaceId: string | null): ReviewDeckState {
  const scope = reviewScopeKey(workspaceId);
  try {
    if (typeof sessionStorage !== "undefined") {
      const raw = sessionStorage.getItem(`${REVIEW_STATE_PREFIX}${scope}`);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<ReviewDeckState>;
        const state: ReviewDeckState = {
          postponed: Array.isArray(parsed.postponed) ? parsed.postponed.filter((v): v is string => typeof v === "string") : [],
          gone: Array.isArray(parsed.gone) ? parsed.gone.filter((v): v is string => typeof v === "string") : [],
          focusedKey: typeof parsed.focusedKey === "string" ? parsed.focusedKey : null,
        };
        reviewDeckMemory.set(scope, state);
        return state;
      }
      // sessionStorage 가 비워진 경우(새 세션·테스트) 메모리도 함께 비운다.
      reviewDeckMemory.delete(scope);
      return emptyReviewDeckState();
    }
  } catch (e) {
    reportFallback("brief-review", "review_state_read_failed", e instanceof Error ? e.message.slice(0, 60) : "error");
  }
  return reviewDeckMemory.get(scope) ?? emptyReviewDeckState();
}

export function saveReviewDeckState(workspaceId: string | null, next: ReviewDeckState): void {
  const scope = reviewScopeKey(workspaceId);
  reviewDeckMemory.set(scope, next);
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(`${REVIEW_STATE_PREFIX}${scope}`, JSON.stringify(next));
    }
  } catch (e) {
    reportFallback("brief-review", "review_state_write_failed", e instanceof Error ? e.message.slice(0, 60) : "error");
  }
}

/** 덱 상태 훅 — 노트북이 바뀌면 그 노트북의 상태를 불러오고, 바꿀 때마다 저장한다. */
export function useReviewDeck(workspaceId: string | null) {
  const [state, setState] = useState<ReviewDeckState>(() => loadReviewDeckState(workspaceId));
  useEffect(() => {
    setState(loadReviewDeckState(workspaceId));
  }, [workspaceId]);
  const update = useCallback(
    (updater: (prev: ReviewDeckState) => ReviewDeckState) => {
      setState((prev) => {
        const next = updater(prev);
        saveReviewDeckState(workspaceId, next);
        return next;
      });
    },
    [workspaceId],
  );
  return { state, update };
}
