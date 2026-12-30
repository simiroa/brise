import { useState } from "react";
import { t } from "../i18n/t";
import type { PetSessionSummary } from "../lib/commands.gen";
import { useSettingsStore } from "../stores/settings";
import { MobileModal } from "./MobileModal";

function formatSessionDate(iso: string, uiLang: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  try {
    return new Intl.DateTimeFormat(uiLang || "ko", { month: "short", day: "numeric" }).format(d);
  } catch {
    return iso.slice(0, 10);
  }
}

/**
 * 챗 세션 목록 시트(W7, 목업 §39) — `pet_session_list` / `pet_session_open` / `pet_session_new` / `pet_session_delete`.
 * 삭제는 영구 삭제라 한 번 눌러 무장(arm) 후 두 번째 탭으로 실행한다(실수 방지 + 모달 위 모달 없음).
 */
export function MobileChatSessionSheet({
  sessions,
  hasConversation,
  pending,
  offline,
  onOpenSession,
  onNewSession,
  onDeleteSession,
  onClose,
}: {
  sessions: PetSessionSummary[];
  hasConversation: boolean;
  pending: boolean;
  offline: boolean;
  onOpenSession: (session: PetSessionSummary) => Promise<void>;
  onNewSession: () => Promise<void>;
  onDeleteSession: (session: PetSessionSummary) => Promise<boolean>;
  onClose: () => void;
}) {
  const uiLang = useSettingsStore((s) => s.uiLang) || "ko";
  const [armedDeleteId, setArmedDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleOpen = async (session: PetSessionSummary) => {
    if (session.live || pending || offline || busyId) {
      if (session.live) onClose();
      return;
    }
    setBusyId(session.id);
    try {
      await onOpenSession(session);
      onClose();
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (session: PetSessionSummary) => {
    if (offline || busyId || (pending && session.live)) return;
    if (armedDeleteId !== session.id) {
      setArmedDeleteId(session.id);
      return;
    }
    setBusyId(session.id);
    try {
      await onDeleteSession(session);
      setArmedDeleteId(null);
    } finally {
      setBusyId(null);
    }
  };

  const handleNew = async () => {
    if (pending || offline || !hasConversation) {
      onClose();
      return;
    }
    setBusyId("__new__");
    try {
      await onNewSession();
      onClose();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <MobileModal
      title={t("search.chat_session_history")}
      placement="bottom"
      onClose={onClose}
      footer={
        <button
          type="button"
          className="mobile-btn"
          data-primary=""
          data-testid="chat-session-new-btn"
          disabled={pending || offline || !hasConversation || busyId !== null}
          onClick={() => void handleNew()}
        >
          {t("search.chat_new_session")}
        </button>
      }
    >
      <div className="mobile-chat-sessions" data-testid="mobile-chat-sessions">
        {sessions.length === 0 ? (
          <p className="mobile-hint">{t("search.chat_session_empty")}</p>
        ) : (
          sessions.map((s) => {
            const title = s.title?.trim() || s.preview?.trim() || t("search.chat_new_session");
            const armed = armedDeleteId === s.id;
            return (
              <div key={s.id} className="mobile-line" data-testid={`chat-session-${s.id}`}>
                <button
                  type="button"
                  className="mobile-row"
                  data-selected={s.live ? "true" : undefined}
                  disabled={busyId !== null || offline}
                  onClick={() => void handleOpen(s)}
                >
                  <span className="mobile-row-title">
                    <span>{title}</span>
                    <small>
                      {formatSessionDate(s.created_at, uiLang)}
                      {s.message_count > 0 ? ` · ${s.message_count}` : ""}
                      {s.live ? ` · ${t("search.chat_session_live")}` : ""}
                    </small>
                  </span>
                </button>
                <button
                  type="button"
                  className={armed ? "mobile-text-btn mobile-text-btn--danger" : "mobile-iconbtn"}
                  data-testid={`chat-session-del-${s.id}`}
                  disabled={busyId !== null || offline || (pending && s.live)}
                  aria-label={armed ? t("search.chat_session_delete_confirm") : t("search.chat_session_delete")}
                  onClick={() => void handleDelete(s)}
                >
                  {armed ? (
                    t("common.delete")
                  ) : (
                    <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />
                    </svg>
                  )}
                </button>
              </div>
            );
          })
        )}
      </div>
    </MobileModal>
  );
}
