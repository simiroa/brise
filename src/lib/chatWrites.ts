import { t } from "../i18n/t";
import type { PlannedWrite } from "./commands.gen";
import { statusLabel } from "./status";
import { useTaxonomyStore } from "../stores/taxonomy";

/**
 * 챗 쓰기 제안(PLAN-2026-11-02 W9) — 부팅에 실리는 가벼운 반쪽(라벨·세션 결과). 적용·되돌리기·묶음 계획은
 * `chatWritesApply.ts` 로 떼어 칩을 누를 때 동적 import 한다(모바일 부팅 래칫, W4 chatScheduleProposal 과 같은 방식).
 */
export type ChatWritesApplied = {
  applied: number;
  undoToken: string;
  /** 섹션 고치기에서 고른 덩어리(W9) — 없으면 제안 전부. */
  hunks?: boolean[];
  /** 적용 뒤 그 섹션의 토큰 — 지금도 같으면 카드가 "적용 안 함" 덩어리를 다시 그릴 수 있다. */
  sectionUpdatedAt?: string;
  /** 쓰기 전에 남긴 노트 스냅샷 수(이 세션에서만). */
  snapshots?: number;
};

/** 같은 제안을 두 번 적용하지 않게 — 첫 항목 id 로 결과를 기억한다(말풍선이 다시 그려져도). 영속 기록은 서버가 그 메시지 meta
 * (`writes_applied`)에 남기고(C1, `chat_plan_apply{write_id}`), 다시 켠 앱은 그 기록으로 이 Map 을 채운다(`WriteChips`). */
export const chatWritesDone = new Map<string, ChatWritesApplied>();

/** 도구 이름(repo/pet/writes.rs WRITE_TOOLS) → 현지화 라벨. 모르는 도구는 이름 그대로. */
export function chatWriteToolLabel(tool: string): string {
  const key = ({
    note_create: "search.chat_write_note_create",
    section_create: "search.chat_write_section_create",
    note_set_status: "search.chat_write_note_set_status",
    todo_toggle: "search.chat_write_todo_toggle",
    attachment_add_link: "search.chat_write_attachment_add_link",
    schedule_add: "search.chat_write_schedule_add",
    habit_check: "search.chat_write_habit_check",
    section_update: "search.chat_write_section_update",
  } as Record<string, string>)[tool];
  return key ? t(key) : tool;
}

/** 제안 한 건의 이름 — 상태 변경은 키("done")가 아니라 화면의 상태 이름("완료")으로. */
export function chatWriteName(w: PlannedWrite): string {
  if (w.tool === "note_set_status") return statusLabel(typeof w.args?.status === "string" ? w.args.status : w.summary, useTaxonomyStore.getState().statuses);
  return typeof w.args?.section === "string" ? w.args.section : w.summary;
}

export function chatWriteLabel(w: PlannedWrite): string {
  return `${chatWriteToolLabel(w.tool)} · ${chatWriteName(w)}`;
}
