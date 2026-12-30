import { useId, useRef, type ComponentType, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { IconChevron } from "../icons";
import "./reminderBell.css";

export type NoticeIcon = ComponentType<{ size?: number; strokeWidth?: number; style?: CSSProperties }>;

/**
 * 알림 한 줄의 틀 — 접힌 때는 아이콘과 제목만, 줄 전체가 버튼 하나(`aria-expanded`)다. 펼친 부분(설명·행동)은 그 아래 `children`.
 * 앱 알림(`FrameNoticeRows`)과 변경 검토 줄이 같이 쓴다 — 벨 팝오버·브리프 카드·독립 창이 한 모양이다(QA2 F1).
 * 펼칠 것이 없는 줄(`expandable=false`)은 버튼이 아니라 그냥 줄이고, 오른쪽에 `status` 만 둔다.
 * Enter·Space 로 여닫고(버튼 기본), Esc 로 접는다 — 접을 때만 Esc 를 먹어서 벨 팝오버가 같이 닫히지 않는다.
 */
export function NoticeRow({
  rowKey,
  testId,
  Icon,
  color,
  title,
  expandable,
  open,
  onToggle,
  critical,
  nested,
  flush,
  status,
  children,
}: {
  rowKey: string;
  testId: string;
  Icon: NoticeIcon;
  color: string;
  title: string;
  expandable: boolean;
  open: boolean;
  onToggle: () => void;
  critical?: boolean;
  /** 묶음 줄 안의 한 건 — 안쪽으로 한 단만 들여 쓴다(좁은 사이드바에서도 읽히게 크게 밀지 않는다). */
  nested?: boolean;
  /** 펼친 부분이 줄 목록(묶음)일 때 — 설명 들여쓰기를 주지 않는다. */
  flush?: boolean;
  status?: ReactNode;
  children?: ReactNode;
}) {
  const panelId = useId();
  const headRef = useRef<HTMLButtonElement>(null);
  const isOpen = expandable && open;
  const content = (
    <>
      <span className="reminder-notice-icon" style={{ color }}>
        <Icon size={14} strokeWidth={2} />
      </span>
      <span className="reminder-notice-title" title={title} data-open={isOpen ? "true" : undefined}>
        {title}
      </span>
      {status}
      {expandable && <IconChevron size={12} strokeWidth={2} className="reminder-notice-chev" aria-hidden />}
    </>
  );
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || !isOpen || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    onToggle();
    headRef.current?.focus();
  };
  return (
    <div
      data-testid={testId}
      className="reminder-notice"
      data-open={isOpen ? "true" : undefined}
      data-critical={critical ? "true" : undefined}
      data-nested={nested ? "true" : undefined}
      onKeyDown={onKeyDown}
    >
      {expandable ? (
        <button
          ref={headRef}
          type="button"
          className="reminder-notice-head"
          data-notice-toggle={rowKey}
          aria-expanded={isOpen}
          aria-controls={panelId}
          onClick={onToggle}
        >
          {content}
        </button>
      ) : (
        <div className="reminder-notice-head" data-static="true">
          {content}
        </div>
      )}
      {isOpen && (
        <div id={panelId} className={`reminder-notice-more${flush ? " is-flush" : ""}`}>
          {children}
        </div>
      )}
    </div>
  );
}
