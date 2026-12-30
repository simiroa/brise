import { call, emitNotice, flushAll } from "./invoke";
import { useNotesStore } from "../stores/notes";
import { t } from "../i18n/t";
import { chatWritesDone, type ChatWritesApplied } from "./chatWrites";
import { revealChatTargets } from "./chatReveal";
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

/** 섹션 고치기에서 고른 덩어리(W9) — `body` 는 화면에 보인 본문에서 합친 것(전부 골랐으면 넘기지 않는다). base 는 서버가 토큰·해시로 지킨다. */
export interface ChatWritePick {
  hunks: boolean[];
  body: string;
}

/** `"changed"` = 그 사이 섹션이 바뀌어 거절(아무것도 쓰지 않았다). */
export async function applyChatWrites(key: string, writes: PlannedWrite[], pick?: ChatWritePick): Promise<ChatWritesApplied | "changed" | null> {
  if (!writes.length || chatWritesDone.has(key)) return null;
  await flushAll();
  try {
    // write_id(C1) — 서버가 그 메시지 meta 에 적용 기록을 남기고, 이미 적용된 제안이면 거부한다(앱을 다시 켜도).
    const res = await call<ChatPlanApplyOutput>("chat_plan_apply", {
      items: writes.map((w) => ({ tool: w.tool, args: pick ? { ...w.args, body: pick.body } : w.args })),
      write_id: key || undefined,
      ...(pick ? { hunks: pick.hunks } : {}),
    });
    const done: ChatWritesApplied = { applied: res.applied, undoToken: res.undo_token, snapshots: res.snapshots, ...(pick ? { hunks: pick.hunks, sectionUpdatedAt: res.section_updated_at } : {}) };
    chatWritesDone.set(key, done);
    await refresh();
    // 바뀐 곳 보이기(chat-answer-ui W3) — 첫 대상 노트를 열고 바뀐 섹션 탭을 잠깐 빛낸다.
    await revealChatTargets(res.targets ?? []);
    return done;
  } catch (e) {
    // call() 이 알렸다(errorText 가 같은 문구로) — Rust 가 적용분을 이미 되돌렸다.
    return String((e as { message?: string })?.message ?? "").includes("chat_section_changed") ? "changed" : null;
  }
}

/** 토스트와 칩이 둘 다 되돌리기를 부를 수 있다 — 이미 되돌렸으면(기록 없음) 조용히 true. */
export async function undoChatWrites(key: string, undoToken: string): Promise<boolean> {
  const prev = chatWritesDone.get(key);
  if (!prev) return true;
  chatWritesDone.delete(key);
  await flushAll();
  try {
    const report = await call<ChatPlanUndoOutput>("chat_plan_undo", { undo_token: undoToken, write_id: key || undefined });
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
