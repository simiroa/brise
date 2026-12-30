import { useState, type ReactNode } from "react";
import { IconClose, IconCopy, IconTriangleAlert } from "../../icons";
import { t } from "../../../i18n/t";
import { emitNotice } from "../../../lib/invoke";

/**
 * 실패 카드(오너 QA 2026-10-30) — 친절한 한 줄 · 멈춘 단계(보조) · 접힌 원문 에러 · 행동 버튼 · 닫기를 각자 자리에.
 * 강조색 없이 중성색 + 경고 토큰만. 하단 배너(SidebarChat)와 대화 줄의 실패 기록이 같은 모양을 쓴다.
 * 원문은 호출자가 `redactSecrets` 를 거쳐 넘긴다.
 */
export interface FailureAction {
  id: string;
  label: string;
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}

export function ChatFailureCard({
  title,
  sentence,
  step,
  raw,
  actions,
  onDismiss,
  kind,
  live,
  extra,
}: {
  /** 짧은 이름표(예: "API 키 확인"). 문장은 `sentence` 로 — 자세히 안에서만 보인다. */
  title: string;
  sentence?: string;
  step?: string;
  raw?: string;
  actions?: FailureAction[];
  onDismiss?: () => void;
  kind?: string;
  /** 방금 난 실패(하단 배너)만 live 알림 — 대화 줄에 남은 옛 실패 기록은 열 때마다 읽히지 않게 일반 요소로. */
  live?: boolean;
  /** 행동 줄 앞에 끼우는 추가 칸(예: 한도 실패의 프로필 고르기). */
  extra?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(raw ?? "");
      emitNotice(t("search.chat_copied"));
    } catch {
      emitNotice(t("search.chat_failed"));
    }
  };
  return (
    <div className="chat-fail" role={live ? "alert" : undefined} data-testid="chat-failure" data-kind={kind}>
      <div className="chat-fail__head">
        <IconTriangleAlert size={14} strokeWidth={1.8} aria-hidden />
        <span className="chat-fail__title" data-testid="chat-failure-title">{title}</span>
        {onDismiss ? (
          <button type="button" className="chat-fail__x" data-testid="chat-failure-dismiss" aria-label={t("search.chat_dismiss")} title={t("search.chat_dismiss")} onClick={onDismiss}>
            <IconClose size={13} strokeWidth={2} />
          </button>
        ) : null}
      </div>
      {sentence || step || raw ? (
        <div className="chat-fail__raw">
          <div className="chat-fail__rawbar">
            <button type="button" className="chat-fail__link" data-testid="chat-failure-detail-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              {t(open ? "search.chat_fail_hide" : "search.chat_fail_details")}
            </button>
            {open && raw ? (
              <button type="button" className="chat-fail__x" data-testid="chat-failure-copy" aria-label={t("search.chat_copy")} title={t("search.chat_copy")} onClick={() => void copy()}>
                <IconCopy size={13} strokeWidth={2} />
              </button>
            ) : null}
          </div>
          {open ? (
            <div className="chat-fail__more">
              {sentence ? <div data-testid="chat-failure-sentence">{sentence}</div> : null}
              {step ? (
                <div className="chat-fail__step" data-testid="chat-failure-step">
                  {step}
                </div>
              ) : null}
              {raw ? (
                <pre className="chat-fail__pre" data-testid="chat-failure-raw">
                  {raw}
                </pre>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {extra}
      {actions?.length ? (
        <div className="chat-fail__actions">
          {actions.map((a) => (
            <button key={a.id} type="button" className="chip-btn" data-testid={`chat-failure-${a.id}`} disabled={a.disabled} aria-label={a.label} title={a.label} onClick={a.onClick}>
              {a.icon}
              <span>{a.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
