/**
 * 세컨드 브레인 제안을 **처리하는** 동작 한 벌 — 보고서 모달(`ReportModal`)과 브리프 제안 덱(`ProposalDeck`)이 같이 쓴다
 * (PLAN-2026-11-08-brief-tab W5, "두 번째 구현 금지": 같은 일을 하는 두 화면은 같은 관문을 지난다).
 *
 * 단일 작업은 성공하면 true — 호출자는 true 일 때만 그 칸을 화면에서 치운다(낙관적 갱신이 아니라 성공 뒤 갱신이라 롤백이 필요 없다).
 * 실패는 `call()` 이 이미 토스트를 띄웠으므로 여기서는 false 만 돌려준다(칸은 그대로 남는다).
 */
import { call, callSilent } from "./invoke";
import { showUndoToast } from "./undo";
import { t } from "../i18n/t";
import type { UndoReport } from "./commands.gen";

/** 확인 필요 노트의 [확인] — 그 노트의 "확인 필요"를 푼다(되돌리기 없음: 이벤트 하나). */
export async function markReviewDone(noteId: string): Promise<boolean> {
  try {
    await call("brain_review_done", { note_id: noteId });
    return true;
  } catch {
    // call() 이 토스트를 띄웠다 — 줄은 그대로 남는다.
    return false;
  }
}

/** 합치기 제안 [합치기] — 사람이 고른 병합(자동 병합과 같은 관문) + 되돌리기 토스트(그 실행 되돌리기). */
export async function acceptMerge(keepId: string, dropId: string): Promise<boolean> {
  try {
    const r = await call<{ run_id: string }>("brain_topic_merge", { keep_id: keepId, drop_id: dropId });
    showUndoToast(t("search.chat_merge_done"), () => {
      void (async () => {
        try {
          await call<UndoReport>("brain_run_undo", { run_id: r.run_id });
        } catch {
          // call() 이 토스트를 띄웠다 — 휴지통에서 직접 되살릴 수 있다.
        }
      })();
    });
    return true;
  } catch {
    // call() 이 토스트를 띄웠다 — 칩은 그대로 둔다.
    return false;
  }
}

export interface MetaResolution {
  completed: string[];
  failed: string[];
  unattempted: string[];
  reviewDone: boolean;
}

/** 첫 실패에서 멈춘다. 마지막 확인만 실패한 경우에는 남은 필드가 없다. */
export async function resolveMetaOverwrite(noteId: string, suggestionIds: string[], status: "accepted" | "dismissed"): Promise<MetaResolution> {
  const ids = [...new Set(suggestionIds)];
  const completed: string[] = [];
  for (const [index, id] of ids.entries()) {
    try {
      await call("suggestion_set_status", { id, status });
      completed.push(id);
    } catch {
      return { completed, failed: [id], unattempted: ids.slice(index + 1), reviewDone: false };
    }
  }
  return { completed, failed: [], unattempted: [], reviewDone: await markReviewDone(noteId) };
}

/**
 * 사용자 역할 시험 운행 카드(PLAN-2026-11-10-brain-roles W4) — [확인](accepted: Rust 가 그 결과를 적용하고 시험 운행을 하나 줄인다) 또는 [건너뛰기](dismissed).
 * 성공한 뒤에만 true(낙관적 갱신 없음). 실패는 call() 이 토스트를 띄웠고 카드는 남는다.
 */
export async function resolveTrial(suggestionId: string, status: "accepted" | "dismissed"): Promise<boolean> {
  try {
    await call("suggestion_set_status", { id: suggestionId, status });
    return true;
  } catch {
    // call() 이 토스트를 띄웠다 — 카드는 그대로 남는다.
    return false;
  }
}

export interface RuleSuggestionRef {
  key: string;
  folder_id: string;
  reason: string;
}

/** 지침 제안 [지침에 추가] — 폴더 rules 한 줄(+되돌리기 토스트는 실제로 더했을 때만). */
export async function acceptRule(sg: RuleSuggestionRef): Promise<boolean> {
  try {
    const r = await call<{ added: boolean }>("chat_rule_add", { folder_id: sg.folder_id, reason: sg.reason, key: sg.key });
    if (r.added) {
      showUndoToast(t("search.chat_rule_added"), () => {
        void (async () => {
          try {
            await call("chat_rule_remove", { folder_id: sg.folder_id, reason: sg.reason });
          } catch {
            // call() 이 토스트를 띄웠다 — 지침 줄은 폴더 지침 화면에서 직접 지울 수 있다.
          }
        })();
      });
    }
    return true;
  } catch {
    // call() 이 토스트를 띄웠다 — 제안은 그대로 둔다.
    return false;
  }
}

/** 지침 제안 [무시] — 새 근거가 생기기 전에는 같은 제안이 다시 오지 않는다. 기록 실패는 진단에만 남고 화면은 치운다(같은 제안이 다시 올 수 있을 뿐). */
export async function dismissRule(key: string): Promise<void> {
  await callSilent("chat_signal_log", { kind: "rule_dismiss", key }).catch(() => {
    // silent-ok: callSilent 가 진단을 남겼다 — 같은 제안이 다시 올 수 있을 뿐이다.
  });
}
