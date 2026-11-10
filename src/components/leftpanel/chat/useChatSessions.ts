import { useCallback, useState } from "react";
import { call, emitNotice } from "../../../lib/invoke";
import type { PetSessionListOutput, PetSessionNewOutput, PetSessionOpenOutput, PetSessionSummary } from "../../../lib/commands.gen";
import { t } from "../../../i18n/t";
import { applyHistory, type ChatHistoryItem } from "../../../plugins/pet/bridge/petChatHistory";

/**
 * 세션 목록 — 기록 불러오기·새 세션·열기·삭제. 대화 목록(items)과 진행 중 여부(pending)는 호스트가 소유한다.
 * 훅 순서: 호스트 컴포넌트의 조기 반환 위에서 호출한다(함정 1).
 */
export function useChatSessions({
  items,
  setItems,
  pending,
  onSwitched,
}: {
  items: ChatHistoryItem[];
  setItems: React.Dispatch<React.SetStateAction<ChatHistoryItem[]>>;
  pending: boolean;
  /** 화면의 대화가 다른 세션으로 바뀐 뒤 — 이전 세션의 실패 줄·멈춤 줄을 지운다(다시 시도가 새 세션 턴을 다시 만들지 않게). */
  onSwitched: () => void;
}) {
  const [sessions, setSessions] = useState<PetSessionSummary[]>([]);
  const [newSessionAsk, setNewSessionAsk] = useState(false); // 새 세션 확인 대화상자(window.confirm 대체 — 감사 D7)
  const hasConversation = items.some((item) => item.text.trim().length > 0);

  const refreshSessions = useCallback(async () => {
    try {
      const res = await call<PetSessionListOutput>("pet_session_list", {});
      setSessions(res.sessions ?? []);
    } catch {
      /* call() already toasted */
    }
  }, []);


  /** 확인(PromptDialog, SidebarChat 이 그림)을 받은 뒤의 실제 새 세션 — 요청은 `newSessionAsk`. */
  const startNewSession = async () => {
    if (pending || !hasConversation) return;
    try {
      const res = await call<PetSessionNewOutput>("pet_session_new", {});
      setItems(applyHistory(res.messages ?? []));
      onSwitched();
      await refreshSessions();
    } catch {
      emitNotice(t("search.chat_failed"));
    }
  };

  const openSession = async (session: PetSessionSummary) => {
    if (session.live || pending) return;
    try {
      const res = await call<PetSessionOpenOutput>("pet_session_open", {
        session_id: session.id,
      });
      setItems(applyHistory(res.messages ?? []));
      onSwitched();
      await refreshSessions();
    } catch {
      emitNotice(t("search.chat_failed"));
    }
  };

  /** 세션 기록 삭제(영구 — 휴지통을 거치지 않는다) — 서버가 지우고 나서 목록·화면을 바꾼다(낙관적으로 숨기지 않으니 되돌릴 것이 없다). 지금 대화였으면 화면도 비운다. */
  const deleteSession = async (session: PetSessionSummary): Promise<boolean> => {
    if (pending && session.live) return false;
    try {
      const res = await call<{ was_live: boolean }>("pet_session_delete", { session_id: session.id });
      if (res.was_live) {
        setItems([]);
        onSwitched();
      }
      await refreshSessions();
      return true;
    } catch {
      return false; // call() 이 토스트를 띄웠다 — 목록은 그대로다.
    }
  };


  return { sessions, refreshSessions, startNewSession, newSessionAsk, setNewSessionAsk, openSession, deleteSession };
}
