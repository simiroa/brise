import { t } from "../i18n/t";
import type { PlannedWrite } from "./commands.gen";

/**
 * 챗 쓰기 제안(PLAN-2026-11-02 W9) — 부팅에 실리는 가벼운 반쪽(라벨·세션 결과). 적용·되돌리기·묶음 계획은
 * `chatWritesApply.ts` 로 떼어 칩을 누를 때 동적 import 한다(모바일 부팅 래칫, W4 chatScheduleProposal 과 같은 방식).
 */
export type ChatWritesApplied = { applied: number; undoToken: string };

/** 같은 제안을 두 번 적용하지 않게 — 첫 항목 id 로 이 세션의 결과를 기억한다(말풍선이 다시 그려져도).
 * ponytail: 세션 한정 — 앱을 다시 켜면 같은 제안을 또 적용할 수 있다(RunChip 과 같다). 막으려면 meta 에 적용 기록을 남긴다. */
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
  } as Record<string, string>)[tool];
  return key ? t(key) : tool;
}

export function chatWriteLabel(w: PlannedWrite): string {
  return `${chatWriteToolLabel(w.tool)} · ${w.summary}`;
}
