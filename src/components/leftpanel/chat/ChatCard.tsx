import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { CheckDraw } from "../../common/CheckDraw";
import { IconExternalLink, IconUndo } from "../../icons";
import { t } from "../../../i18n/t";

/**
 * 챗 카드 한 벌(chat-answer-ui W6) — 테두리는 블록마다 하나, 동작은 카드 안 바닥 줄(`foot`)에. 안쪽은 선(divider)으로만 나눈다.
 * 바닥 줄의 주 동작 하나만 `.btn.btn-primary`, 나머지는 `.chip-btn` — 새 버튼 얼굴을 만들지 않는다(DESIGN.md).
 */
export function ChatCard({ testId, kind, line, children, foot }: { testId?: string; kind?: string; line?: boolean; children?: ReactNode; foot?: ReactNode }) {
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
  }, []);
  return (
    <CardShown.Provider value={shown}>
      <div className={line ? "chat-card chat-card--line" : "chat-card"} data-fmt={kind} data-testid={testId}>
        {children}
        {foot ? <div className="chat-card__foot">{foot}</div> : null}
      </div>
    </CardShown.Provider>
  );
}

/** 카드가 이미 떠 있었는가 — 그 뒤에 생긴 "완료"만 방금 한 일이다(대화를 다시 열었을 때의 완료는 그리지 않는다). */
const CardShown = createContext<{ readonly current: boolean } | null>(null);

/** 끝난 동작 — 버튼이 있던 바닥 줄 같은 자리에서 "추가됨 · 열기 · 되돌리기"로 바뀐다. testid = `<id>-done|open|undo`. */
export function DoneState({ id, label, busy, onOpen, onUndo }: { id: string; label?: string; busy?: boolean; onOpen?: () => void; onUndo?: () => void }) {
  const card = useContext(CardShown);
  const [draw] = useState(() => !!card?.current);
  return (
    <span className="chat-card__done" data-testid={`${id}-done`}>
      <CheckDraw on draw={draw} size={13} />
      <span>{label ?? t("search.chat_section_done")}</span>
      {onOpen ? (
        <button type="button" className="icon-btn icon-btn--sm" data-testid={`${id}-open`} aria-label={t("search.chat_open_note")} title={t("search.chat_open_note")} onClick={onOpen}>
          <IconExternalLink size={13} strokeWidth={2} />
        </button>
      ) : null}
      {onUndo ? (
        <button type="button" className="icon-btn icon-btn--sm" data-testid={`${id}-undo`} disabled={busy} aria-label={t("search.chat_section_undo")} title={t("search.chat_section_undo")} onClick={onUndo}>
          <IconUndo size={13} strokeWidth={2} />
        </button>
      ) : null}
    </span>
  );
}
