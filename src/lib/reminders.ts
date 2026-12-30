/**
 * 일정 알림 목록(`schedule_today`)의 조회·끄기 한 벌 — 벨(components/home/useDueReminders)과 브리프 '지난 알림'
 * (briefing/hooks/useOverdue)이 같이 쓴다(AUDIT-2026-11-27 A6·B2). 목록 상태는 각 훅이 갖고, 길은 여기 하나다.
 */
import { useMemo } from "react";
import { create } from "zustand";
import { cachedRequest, invalidate } from "../briefing/requestCache";
import { useNotesStore } from "../stores/notes";
import { reportFallback } from "./diag";
import { useFrameNotices } from "./frameNotices";
import { useMirroredNotices } from "./frameNoticesMirror";
import { callSilent, emitNotice } from "./invoke";
import { patchDateRow } from "./primaryDate";
import type { DueReminder, ScheduleTodayResult } from "./commands.gen";

/** 한 노트에 관련 날짜 알림이 여럿 있을 수 있어 행의 정체는 (note_id, related_date_id) 쌍이다. */
export const sameReminder = (a: DueReminder, b: DueReminder) => a.note_id === b.note_id && a.related_date_id === b.related_date_id;

/** 오늘 + 지난 알림 — 벨과 브리프가 같은 캐시 요청(`od:`)을 나눠 쓴다. `fresh` = 사용자가 다시 읽기를 요청했다. */
export function fetchDueReminders(workspaceId: string, fresh: boolean): Promise<ScheduleTodayResult> {
  return cachedRequest(`od:${workspaceId}`, () => callSilent<ScheduleTodayResult>("schedule_today", { workspace_id: workspaceId }), { fresh });
}

/**
 * 알림 끄기(`remind:false`) — 완료가 아니라 그 행의 알림만 끈다(PLAN-2026-09-08-dates-rebuild §1.5). 낙관적으로 빼고, 실패하면
 * **그 항목만** 원래 자리로 되돌린다(그 사이 끝난 다시 읽기를 덮지 않게). `update` 는 부르는 훅의 함수형 상태 갱신.
 */
export async function dismissReminder(r: DueReminder, update: (fn: (items: DueReminder[]) => DueReminder[]) => void): Promise<void> {
  let at = 0;
  update((items) => {
    at = items.findIndex((x) => sameReminder(x, r));
    return items.filter((x) => !sameReminder(x, r));
  });
  try {
    await patchDateRow(r.note_id, r.related_date_id ?? null, { remind: false });
  } catch (e) {
    update((items) => {
      if (items.some((x) => sameReminder(x, r))) return items;
      const next = [...items];
      next.splice(Math.max(at, 0), 0, r);
      return next;
    });
    // call() 의 AppError 는 이미 토스트됐고 {code,message} 평범한 객체라 instanceof Error 가 거짓이다 — 그대로 String(e) 하면
    // "[object Object]" 토스트가 하나 더 뜬다.
    if (!(e && typeof e === "object" && "code" in e)) emitNotice((e as Error)?.message ?? String(e));
    return;
  }
  invalidate("od:");
  // 대표 행일 때만 notes.remind 투영이 바뀐다 — 트리 요약과 열려 있는 노트에 반영(브리핑 독립 창의 빈 스토어에선 아무 일도 없다).
  if (r.related_date_id) return;
  useNotesStore.getState().patchNoteSummary(r.note_id, { remind: false });
  if (useNotesStore.getState().activeNote?.note.id !== r.note_id) return;
  try {
    await useNotesStore.getState().reloadActive();
  } catch (e) {
    reportFallback("reminders", "reload_active_failed", String((e as Error)?.message ?? "unknown"));
  }
}

const noticePrefix = (noteId: string, relatedDateId: string | null) => `reminder:${noteId}:${relatedDateId ?? "note"}:`;

/** 울린 알림의 앱 알림 key — `reminder:<노트>:<날짜 행|note>:<울린 날>`. */
export const reminderNoticeKey = (noteId: string, relatedDateId: string | null, day: string) => noticePrefix(noteId, relatedDateId) + day;

/** 울린 횟수 — 일정 목록이 다시 읽는 신호. */
export const useReminderFired = create<{ n: number }>(() => ({ n: 0 }));

export function noteReminderFired(): void {
  invalidate("od:");
  useReminderFired.setState((s) => ({ n: s.n + 1 }));
}

/**
 * 앱 알림 행으로 떠 있는 일정은 목록에서 뺀다 — 같은 화면에 두 줄로 보이지 않게. 알림 행을 닫으면 목록에 다시 나온다(끈 게 아니다).
 * 본 창은 스토어, 브리핑 독립 창은 본 창의 거울에서 key 를 본다.
 */
export function useUnnoticedReminders(items: DueReminder[]): DueReminder[] {
  const local = useFrameNotices((s) => s.notices);
  const mirrored = useMirroredNotices(true);
  return useMemo(() => {
    const keys = [...local, ...mirrored].map((n) => n.key);
    if (!keys.length) return items;
    return items.filter((r) => !keys.some((k) => k.startsWith(noticePrefix(r.note_id, r.related_date_id ?? null))));
  }, [items, local, mirrored]);
}
