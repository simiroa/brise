import { call, emitNotice, flushAll } from "./invoke";
import { useNotesStore } from "../stores/notes";
import { t } from "../i18n/t";
import { chatWritesDone, type ChatWritesApplied } from "./chatWrites";
import type { AiPlan } from "./aiAgentBridge";
import type { ChatPlanApplyOutput, ChatPlanUndoOutput, PlannedWrite } from "./commands.gen";

/**
 * 챗 쓰기 제안 적용·되돌리기(PLAN-2026-11-02 W9) — 칩 1건·묶음 모달이 같은 관문 `chat_plan_apply` 하나로 적용하고 `chat_plan_undo` 로 되돌린다.
 * 쓰기 전에 편집기를 비우고(열린 노트에 섹션·체크를 쓰면 낡은 자동 저장이 덮는다, 함정 4) 뒤에 트리·열린 노트를 다시 읽는다.
 * 실패는 `call()` 이 토스트·진단을 남긴다 — 여기선 null/false 로만 돌려준다(Rust 가 이미 적용분을 되돌렸다).
 */

async function refresh(): Promise<void> {
  const notes = useNotesStore.getState();
  await notes.loadTree();
  await notes.reloadActive();
}

export async function applyChatWrites(key: string, writes: PlannedWrite[]): Promise<ChatWritesApplied | null> {
  if (!writes.length || chatWritesDone.has(key)) return null;
  await flushAll();
  try {
    const res = await call<ChatPlanApplyOutput>("chat_plan_apply", { items: writes.map((w) => ({ tool: w.tool, args: w.args })) });
    const done = { applied: res.applied, undoToken: res.undo_token };
    chatWritesDone.set(key, done);
    await refresh();
    return done;
  } catch {
    return null; // call() 이 알렸다 — Rust 가 적용분을 이미 되돌렸다.
  }
}

/** 토스트와 칩이 둘 다 되돌리기를 부를 수 있다 — 이미 되돌렸으면(기록 없음) 조용히 true. */
export async function undoChatWrites(key: string, undoToken: string): Promise<boolean> {
  const prev = chatWritesDone.get(key);
  if (!prev) return true;
  chatWritesDone.delete(key);
  await flushAll();
  try {
    const report = await call<ChatPlanUndoOutput>("chat_plan_undo", { undo_token: undoToken });
    await refresh();
    emitNotice(report.conflicts > 0 ? t("search.chat_writes_undo_conflict", { n: report.conflicts }) : t("search.chat_writes_undone"));
    return true;
  } catch {
    chatWritesDone.set(key, prev); // 실패 — 다시 누를 수 있게 기록을 되살린다(함정 9).
    return false;
  }
}

/** 묶음 모달(AiAgentReviewModal `write_bundle`)의 계획 — 항목 = 쓰기 하나. 웹·수집 글을 읽은 턴의 항목은 기본 체크 해제(모달). */
export function writeBundlePlan(writes: PlannedWrite[]): AiPlan {
  return {
    kind: "write_bundle",
    title: t("search.chat_writes_review_title"),
    summary: t("search.chat_writes_review_summary"),
    actions: writes.map((w) => ({
      id: w.id,
      type: "chat_write",
      description: w.note_title ? t("search.chat_writes_target", { title: w.note_title }) : "",
      payload: { title: w.summary, ...(typeof w.args?.body === "string" ? { bodyMd: w.args.body } : {}) },
      write: w,
    })),
  };
}
