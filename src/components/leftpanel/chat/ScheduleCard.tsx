import { IconCalendar } from "../../icons";
import { scheduleSummary, type ScheduleDone, type ScheduleDraft } from "../../../lib/chatSchedule";
import { t } from "../../../i18n/t";
import { ChatCard, DoneState } from "./ChatCard";
import type { ScheduleAction } from "./chatParts";

/** 일정 칩 카드(PLAN-2026-11-02 W2) — 일정 셈(chatSchedule)까지 챗 부팅 밖에서 받는다(폰 부팅 래칫). */
export function ScheduleCard({
  draft,
  done,
  busy,
  onOpenNote,
  onSchedule,
}: {
  draft: ScheduleDraft;
  done?: ScheduleDone;
  busy?: boolean;
  onOpenNote: (noteId: string) => void;
  onSchedule?: (a: ScheduleAction) => void;
}) {
  const band = draft.kind === "band";
  return (
    <ChatCard
      line
      testId="chat-schedule"
      foot={
        done ? (
          <DoneState id="chat-schedule" busy={busy} onOpen={done.noteId ? () => onOpenNote(done.noteId as string) : undefined} onUndo={() => onSchedule?.("undo")} />
        ) : (
          <>
            {band ? (
              <button type="button" className="chip-btn" data-testid="chat-schedule-as-event" disabled={busy} title={t("search.chat_sched_habit_tip")} onClick={() => onSchedule?.("as_event")}>
                {t("search.chat_sched_as_event")}
              </button>
            ) : null}
            {/* 반복 규칙이 붙은 일정은 습관 체크(routine_today)에도 오른다 — 띠(반복 일정)는 아니다. */}
            <button
              type="button"
              className="btn btn-primary btn--sm"
              data-testid="chat-schedule-create"
              disabled={busy}
              title={band ? t("search.chat_sched_band_tip") : draft.rrule ? t("search.chat_sched_habit_tip") : undefined}
              onClick={() => onSchedule?.("create")}
            >
              {band ? t("search.chat_sched_band") : t("search.chat_sched_create")}
            </button>
          </>
        )
      }
    >
      <div className="chat-card__body">
        <IconCalendar size={13} strokeWidth={1.8} aria-hidden /> <span data-testid="chat-schedule-summary">{scheduleSummary(draft)}</span>
      </div>
    </ChatCard>
  );
}
