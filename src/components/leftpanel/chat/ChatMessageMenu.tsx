import { ContextMenuShell } from "../../common/ContextMenuShell";
import { t } from "../../../i18n/t";

/** 메뉴 동작 — 부모(`SidebarChat`)가 실행한다. 선택 범위가 있으면 copy·quote·decision 은 그 글자에만. */
export type ChatMenuAction =
  | "copy"
  | "insert_section"
  | "decision"
  | "add_memory"
  | "quote"
  | "regen"
  | "summarize"
  | "translate"
  | "rewind"
  | "edit_resend"
  | "delete";

/**
 * 말풍선 메뉴(PLAN-2026-10-30 W2, GRILL Q7) — 꾹 누르기·우클릭·Shift+F10 이 모두 이 메뉴 하나를 연다.
 * AI 응답: 복사 · 섹션으로 삽입 · (결정으로 남기기) · 기억에 추가 · 인용해서 이어 묻기 · 다시 생성 ·
 * 요약 · 번역 │ 여기까지 되감기 · 삭제. 내 메시지: 복사 · 고쳐서 다시 보내기 · 되감기 · 삭제.
 */
export function ChatMessageMenu({
  anchor,
  role,
  pending,
  canInsertSection,
  canDecide,
  onAction,
  ask,
  onClose,
}: {
  anchor: { x: number; y: number };
  role: "user" | "assistant";
  pending: boolean;
  canInsertSection: boolean;
  /** W5 전엔 false — 항목 자체를 숨긴다. */
  canDecide: boolean;
  /** 이 줄로 이어 묻기(W8) — 메뉴를 연 자리에 카드 줄이 있을 때만. */
  ask?: { label: string; run: () => void };
  onAction: (action: ChatMenuAction) => void;
  onClose: () => void;
}) {
  const row = (action: ChatMenuAction, label: string, opts?: { disabled?: boolean; danger?: boolean }) => (
    <button
      key={action}
      type="button"
      className="menu-row menu-item"
      data-testid={`chat-menu-${action}`}
      disabled={opts?.disabled}
      style={opts?.danger ? { color: "var(--danger)" } : undefined}
      onClick={() => {
        onClose();
        onAction(action);
      }}
    >
      {label}
    </button>
  );
  return (
    <ContextMenuShell
      anchor={anchor}
      onClose={onClose}
      testId="chat-message-menu"
      ariaLabel={t("search.chat_menu_label")}
      autoFocusFirst
    >
      {ask ? (
        <button
          type="button"
          className="menu-row menu-item"
          data-testid="chat-menu-ask"
          onClick={() => {
            onClose();
            ask.run();
          }}
        >
          {ask.label}
        </button>
      ) : null}
      {row("copy", t("search.chat_copy"))}
      {role === "assistant" ? (
        <>
          {canInsertSection ? row("insert_section", t("search.chat_insert_section")) : null}
          {canDecide ? row("decision", t("search.chat_menu_decision")) : null}
          {row("add_memory", t("search.chat_menu_add_memory"))}
          {row("quote", t("search.chat_menu_quote"))}
          {row("regen", t("search.chat_menu_regen"), { disabled: pending })}
          {row("summarize", t("search.chat_menu_summarize"), { disabled: pending })}
          {row("translate", t("search.chat_menu_translate"), { disabled: pending })}
          <div className="menu-sep" />
          {row("rewind", t("search.chat_menu_rewind_here"), { disabled: pending })}
        </>
      ) : (
        <>
          {row("edit_resend", t("search.chat_menu_edit_resend"), { disabled: pending })}
          <div className="menu-sep" />
          {row("rewind", t("search.chat_rewind"), { disabled: pending })}
        </>
      )}
      {row("delete", t("search.chat_delete_bubble"), { disabled: pending, danger: true })}
    </ContextMenuShell>
  );
}
