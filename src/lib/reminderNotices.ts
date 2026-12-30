/**
 * 일정·습관 알림이 울렸다(Rust 틱의 `app-notice`) → 앱 알림 한 행(AUDIT-2026-11-27 A2). 본 창의 **단 하나뿐인** 리스너다 —
 * 토스트·벨·브리프 '알림·일정'이 같은 행을 보고, 일정 목록은 이 신호로 다시 읽는다. 클릭 가능한 펫 말풍선은 Rust 가 직접 띄운다.
 */
import { t } from "../i18n/t";
import { displayTitle } from "../stores/notes";
import { listenMany } from "./tauriListen";
import { pushNotice } from "./frameNotices";
import { requestOpenNoteInMain } from "./openNoteInMain";
import { isoLocal } from "./dateUtils";
import { noteReminderFired, reminderNoticeKey } from "./reminders";

export interface AppNoticePayload {
  text?: string;
  title?: string;
  note_id?: string;
  related_date_id?: string | null;
  habit_id?: string;
  /** 로컬 "YYYY-MM-DDTHH:MM". */
  fire_at?: string | null;
}

function publish(p: AppNoticePayload): void {
  const id = p.note_id ?? p.habit_id;
  if (!p.text || !id) return;
  // 날짜가 키에 들어가야 매일 반복하는 알림이 다음 날 다시 토스트된다(토스트 기억은 key 단위).
  const day = p.fire_at?.slice(0, 10) || isoLocal();
  const noteId = p.note_id;
  pushNotice({
    key: noteId ? reminderNoticeKey(noteId, p.related_date_id ?? null, day) : `reminder:habit:${id}:${day}`,
    kind: "reminder",
    title: displayTitle(p.title ?? ""),
    text: p.text,
    actionLabel: noteId ? t("home.notice_reminder_open") : undefined,
    onAction: noteId ? () => void requestOpenNoteInMain(noteId) : undefined,
  });
}

export function installReminderNotices(): () => void {
  return listenMany([
    [
      "app-notice",
      (e: { payload?: AppNoticePayload }) => {
        publish(e.payload ?? {});
        noteReminderFired();
      },
    ],
  ]);
}
