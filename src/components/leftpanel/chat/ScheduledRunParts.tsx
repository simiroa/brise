import { useState } from "react";
import { IconCheck, IconExternalLink, IconUndo } from "../../icons";
import { runSummary, type RunDraft } from "../../../lib/chatSchedule";
import { isBrowser } from "../../../lib/env";
import { call } from "../../../lib/invoke";
import { useAiPresetsStore } from "../../../stores/aiPresets";
import { useSettingsStore } from "../../../stores/settings";
import type { ChatScheduledMeta } from "../../../plugins/pet/bridge/petChatHistory";
import { t } from "../../../i18n/t";

/**
 * 질문 답변 역할(PLAN-2026-11-02 W8 → 2026-11-10 W5) 챗 파트 두 개.
 *  - `RunChip` — [예약 만들기]: 반복 실행 요청에서 뽑은 초안을 AI 프리셋(프리셋 스토어 한 관문) + 그 프리셋을 참조하는 질문 답변 역할(`automation_save`, 켜진 채)로 저장한다.
 *    되돌리기 = 역할과 프리셋을 지운다. 결과는 이 말풍선 안의 상태(세션 한정 — 다른 칩과 같다). 브라우저(원격)는 역할을 만들 수 없으므로(`automation_save` http:false) 그리지 않는다.
 *  - `ScheduledCard` — 배달 카드: 결과 노트 열기 · 이어 묻기(그 노트를 컨텍스트로) / 실패 이유.
 */
export function RunChip({ draft }: { draft: RunDraft }) {
  const [created, setCreated] = useState<{ presetId: string; roleId: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (isBrowser()) return null;
  const create = async () => {
    const workspaceId = useSettingsStore.getState().activeWorkspaceId;
    if (!workspaceId) return;
    setBusy(true);
    const presetId = await useAiPresetsStore.getState().addForAnswerRole(draft.name, draft.prompt);
    if (presetId) {
      let roleId: string | null = null;
      try {
        const r = await call<{ id: string }>("automation_save", {
          workspace_id: workspaceId,
          kind: "answer",
          name: draft.name,
          trigger_kind: "repeat",
          trigger: { rrule: draft.rrule, time: draft.time, start: draft.start },
          result: { where: "new_note", notify: "chat" },
          config: { preset_id: presetId },
        });
        roleId = r.id;
        await call("automation_set_enabled", { id: r.id, enabled: true });
        setCreated({ presetId, roleId: r.id });
      } catch {
        // call() 이 토스트를 띄웠다 — 역할·프리셋 둘 다 되돌린다(함정 9: 프리셋 없는 역할이 남으면 매 실행 preset_missing).
        if (roleId) {
          try {
            await call("automation_delete", { id: roleId });
          } catch {
            // call() 이 토스트를 띄웠다 — 프리셋을 지우면 역할이 고아가 되니 둘 다 남긴다.
            setBusy(false);
            return;
          }
        }
        await useAiPresetsStore.getState().deleteItem(presetId);
      }
    }
    setBusy(false);
  };
  const undo = async () => {
    if (!created) return;
    setBusy(true);
    try {
      await call("automation_delete", { id: created.roleId });
      await useAiPresetsStore.getState().deleteItem(created.presetId);
      setCreated(null);
    } catch {
      // call() 이 토스트를 띄웠다 — 역할이 그대로 남았으니 칩도 "만듦" 상태로 둔다.
    }
    setBusy(false);
  };
  if (created) {
    return (
      <span className="chat-msg__done" data-testid="chat-run-done">
        <span className="chat-msg__done-ok">
          <IconCheck size={13} strokeWidth={2} aria-hidden /> {t("search.chat_run_done")}
        </span>
        <button type="button" className="pet-chat__icon-btn" data-testid="chat-run-undo" disabled={busy} aria-label={t("search.chat_section_undo")} title={t("search.chat_section_undo")} onClick={() => void undo()}>
          <IconUndo size={13} strokeWidth={2} />
        </button>
      </span>
    );
  }
  return (
    <div className="chat-msg__chips" data-testid="chat-run">
      <span className="chat-msg__sched" data-testid="chat-run-summary" title={draft.prompt}>
        {runSummary(draft)}
      </span>
      <button type="button" className="pet-chip pet-chip--plan" data-testid="chat-run-create" disabled={busy} title={t("search.chat_run_create_tip")} onClick={() => void create()}>
        {t("search.chat_run_create")}
      </button>
    </div>
  );
}

/** 실패 이유 코드 → 문구. 모르는 코드는 일반 문구. */
function reasonText(reason: string | null): string {
  if (reason === "daily_cap") return t("search.chat_run_fail_cap");
  if (reason === "realtime" || reason === "search_unconfigured" || reason === "web_off") return t("search.chat_run_fail_grounds");
  return t("search.chat_run_fail_other");
}

export function ScheduledCard({
  scheduled,
  onOpenNote,
  onFollowup,
}: {
  scheduled: ChatScheduledMeta;
  onOpenNote: (noteId: string) => void;
  onFollowup?: (noteId: string, title: string) => void;
}) {
  const ok = scheduled.status === "ok" && scheduled.note_id;
  const title = `${scheduled.date} ${scheduled.name}`;
  return (
    <div className="chat-report-card" data-testid="chat-scheduled-card" data-status={scheduled.status}>
      <strong>{t("search.chat_run_card_title", { name: scheduled.name })}</strong>
      {ok ? (
        <span className="chat-msg__chips">
          <button type="button" className="pet-chip" data-testid="chat-scheduled-open" onClick={() => onOpenNote(scheduled.note_id as string)}>
            <IconExternalLink size={12} strokeWidth={2} aria-hidden /> {t("search.chat_open_note")}
          </button>
          {onFollowup ? (
            <button type="button" className="pet-chip" data-testid="chat-scheduled-followup" onClick={() => onFollowup(scheduled.note_id as string, title)}>
              {t("search.chat_report_followup")}
            </button>
          ) : null}
        </span>
      ) : (
        <span className="chat-report-card__review" data-testid="chat-scheduled-failed">
          {reasonText(scheduled.reason)}
        </span>
      )}
    </div>
  );
}
