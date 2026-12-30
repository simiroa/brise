import { useContext } from "react";
import type { PlannedWrite } from "../../../lib/commands.gen";
import { ChatTurnContext } from "./formats/turnContext";
import { useChatInbox, CHAT_REFS_MAX, type ChatRef } from "../../../lib/chatInbox";
import { chatWriteLabel } from "../../../lib/chatWrites";
import { emitNotice } from "../../../lib/invoke";
import { displayTitle } from "../../../stores/notes";
import { IconChat } from "../../icons";
import { t } from "../../../i18n/t";

/**
 * 카드에서 이어 묻기(chat-answer-ui W8) — 줄마다 버튼을 늘어놓지 않는다: 줄에 올리면(포커스하면) 아이콘 하나, 우클릭·꾹 누르기 메뉴에 같은 항목.
 * 하는 일은 입력창에 글과 칩을 **놓는 것까지**다 — 보내지 않고, 쓰던 글은 지우지 않는다(SidebarChat 이 덧붙인다).
 */
export function AskIcon({ label, ask }: { label: string; ask: () => void }) {
  return (
    <button type="button" className="icon-btn icon-btn--sm chat-ask" data-testid="chat-ask" data-ask-label={label} aria-label={label} title={label} onClick={ask}>
      <IconChat size={13} strokeWidth={2} />
    </button>
  );
}

function attach(label: string, ref: ChatRef, draft: string) {
  const box = useChatInbox.getState();
  if (!box.add({ label, ref })) emitNotice(t("search.chat_ref_full", { n: CHAT_REFS_MAX }));
  else box.put({ draft });
}

/** 노트 줄 — 노트 칩 + 글. */
export function AskNote({ id, title }: { id: string; title: string }) {
  return <AskIcon label={t("search.chat_ask_note_tip", { name: displayTitle(title) })} ask={() => useChatInbox.getState().put({ noteId: id, draft: t("search.chat_ask_note") })} />;
}

/** 비교 항목·날짜·장소 줄 — 그 줄의 글을 칩으로. */
export function AskText({ name, text }: { name: string; text: string }) {
  const src = useContext(ChatTurnContext).createdAt;
  return <AskIcon label={t("search.chat_ask_text_tip", { name })} ask={() => attach(name, { t: "text", text: text.slice(0, 600), ...(src ? { src } : {}) }, t("search.chat_ask_text", { name }))} />;
}

/** 쓰기 제안 — 같은 대상을 다르게. 대상과 내용은 보낼 때 서버가 그 제안에서 읽는다(context_refs::proposal). */
export const askRewrite = (write: PlannedWrite) => attach(chatWriteLabel(write).slice(0, 80), { t: "proposal", write_id: write.id }, t("search.chat_ask_rewrite"));

export function AskRewrite({ write }: { write: PlannedWrite }) {
  return <AskIcon label={t("search.chat_ask_rewrite_tip")} ask={() => askRewrite(write)} />;
}
