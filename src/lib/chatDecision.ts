import { call, callSilent } from "./invoke";
import { showUndoToast } from "./undo";
import { withSourceLine } from "./aiSectionBridge";
import { t } from "../i18n/t";
import type { ChatDecisionSaveOutput } from "./commands.gen";
import { isoLocal } from "./dateUtils";

/**
 * 챗 "결정으로 남기기"(PLAN-2026-10-30 W5, GRILL Q5) — 한 번 누르면 저장 + 되돌리기 토스트.
 * 노트는 Rust `chat_decision_save` 가 기록 폴더에 만든다(태그 `결정`·대표 날짜·근거 링크, plan_apply 한 관문).
 * 위키 반영은 다음 정돈 때 — 토스트가 그렇게 말한다.
 */

/** 대화에서 결정으로 보이는 말 — 감지 칩("결정으로 남길까요?")을 띄울지만 정한다. 과하면 끈다(GRILL §6). */
export const DECISION_HINT = /(하기로|하자\b|결정|정했|확정|가기로|쓰기로|decid|let'?s go with|we'll go with|décid)/i;

const TITLE_CAP = 60;

/** 첫 줄에서 마크다운 기호를 걷어 낸 제목. */
export function decisionTitle(text: string): string {
  const line = text.split("\n").map((l) => l.replace(/^[#>\-*\s\d.]+/, "").replace(/[*_`[\]]/g, "").trim()).find(Boolean) ?? "";
  return [...line].slice(0, TITLE_CAP).join("") || t("search.chat_menu_decision");
}

export async function saveChatDecision(opts: {
  text: string;
  /** 대화 시각(대표 날짜) — 없으면 오늘. */
  createdAt?: string;
  evidenceNoteIds?: string[];
}): Promise<string | null> {
  const body = opts.text.trim();
  if (!body) return null;
  const d = opts.createdAt ? new Date(opts.createdAt) : new Date();
  const when = Number.isNaN(d.getTime()) ? new Date() : d;
  const ymd = isoLocal(when);
  try {
    const res = await call<ChatDecisionSaveOutput>("chat_decision_save", {
      title: decisionTitle(body),
      body_md: withSourceLine(body, [{ label: t("search.chat_decision_source", { date: ymd }) }]),
      year: when.getFullYear(),
      month: when.getMonth() + 1,
      day: when.getDate(),
      evidence_note_ids: opts.evidenceNoteIds ?? [],
    });
    showUndoToast(t("search.chat_decision_saved"), () => {
      void undoChatDecision(res.note_id);
    });
    return res.note_id;
  } catch {
    return null; // call() 이 토스트·진단을 남겼다.
  }
}

async function undoChatDecision(noteId: string): Promise<void> {
  try {
    await call("chat_decision_undo", { note_id: noteId });
    // 결정 감지 칩이 과했다는 신호(W7) — 노트·제목 없이 종류만.
    void callSilent("chat_signal_log", { kind: "decision_undo" }).catch(() => {
      // silent-ok: callSilent 가 진단을 남겼다 — 신호가 빠질 뿐이다.
    });
  } catch {
    // call() 이 토스트를 띄웠다 — 노트는 기록 폴더에 남아 있고 사용자가 직접 지울 수 있다.
  }
}
