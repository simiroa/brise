import { useEffect, useRef, useState } from "react";
import type React from "react";
import { t } from "../../i18n/t";
import { IconArchive, IconBell, IconDownload, IconInfo, IconRefresh, IconSparkles, IconTriangleAlert } from "../icons";
import type { ReviewActionId, ReviewFeed, ReviewItem } from "../../briefing/reviewFeed";
import type { NoticeView } from "../../lib/frameNoticesBridge";
import { NoticeRow } from "./NoticeRow";
import "./reminderBell.css";

/** 앱 알림 종류별 아이콘·색 — 같은 파란 i 로는 무엇이 급한지 갈리지 않았다(2026-11-26 실기). */
const NOTICE_ICON: Record<NonNullable<NoticeView["kind"]> | "info", { Icon: React.ComponentType<{ size?: number; strokeWidth?: number; style?: React.CSSProperties }>; color: string }> = {
  backup: { Icon: IconArchive, color: "var(--warn)" },
  suggestion: { Icon: IconSparkles, color: "var(--accent-ink)" },
  storage: { Icon: IconTriangleAlert, color: "var(--danger)" },
  progress: { Icon: IconRefresh, color: "var(--info)" },
  update: { Icon: IconDownload, color: "var(--accent-ink)" },
  reminder: { Icon: IconBell, color: "var(--accent-ink)" },
  diag: { Icon: IconTriangleAlert, color: "var(--warn)" },
  info: { Icon: IconInfo, color: "var(--info)" },
};

/** 놓치면 안 되는 알림 — 새로 들어오면 펼친 채로 보인다. */
const isCritical = (n: NoticeView) => n.kind === "diag" || n.kind === "storage";

/** 변경 검토 묶음 줄의 key. 한 건의 key 는 제안 key(`kind:id`)를 그대로 쓴다 — 한 건짜리 줄과 묶음 안의 한 건이 같은 key 라서 묶음이 한 건으로 줄어도 포커스·펼침이 이어진다. */
const REVIEW_GROUP = "review";
const REVIEW_ICON = { Icon: IconSparkles, color: "var(--accent-ink)" };

/**
 * 앱 알림 목록("확인할 것 · N") — 벨 팝오버와 브리핑 '알림·일정' 카드가 **같은 컴포넌트**로 그린다(2026-11-26 통합). 목록·행동은
 * 부르는 쪽이 `useNoticeFeed`(lib/frameNoticesBridge.ts)로 받는다 — 벨은 본 창 스토어, 브리핑 독립 창은 본 창 방송의 거울.
 * 행(QA2 F1, 오너 2026-12-19) = 평소엔 아이콘과 제목 한 줄. 줄을 누르면 그 줄만 펼쳐져 설명 · 행동 버튼 하나 · [나중에]. 다른 줄을 누르면 앞 줄은 접힌다.
 * 펼침은 알림 **key** 로 기억한다(목록이 다시 그려지거나 새 알림이 끼어도 번호가 밀려 다른 줄이 펼쳐지지 않는다).
 * 변경 검토(`review`, QA2 F2) 도 같은 목록의 줄이다 — 한 건이면 한 줄, 여러 건이면 "검토할 것 N개" 한 줄로 묶고 펼치면 한 건씩.
 * 값이 바뀌는 검토(날짜·지역 덮어쓰기)는 펼친 곳에 현재 → 제안 값을 보이고 두 단추 중 하나를 눌러야만 처리된다(Enter 한 번으로 지나가지 않는다).
 */
export function FrameNoticeRows({
  notices,
  onAction,
  onDismiss,
  onSnooze,
  review,
  onOpenNote,
}: {
  notices: NoticeView[];
  onAction: (key: string) => void;
  onDismiss: (key: string) => void;
  onSnooze: (key: string) => void;
  review?: ReviewFeed;
  /** 검토 줄의 "이 노트 열기" — 부르는 쪽이 노트를 여는 방법을 안다(벨: 본 창 스토어 · 브리프: Brief 의 통로). */
  onOpenNote?: (noteId: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const seenCritical = useRef<Set<string>>(new Set());
  const [openKey, setOpenKey] = useState<string | null>(() => notices.find(isCritical)?.key ?? null);
  // 묶음 안에서 펼친 한 건(묶음이 열린 동안만 보인다) — 묶음을 접었다 펴도 기억한다.
  const [openSub, setOpenSub] = useState<string | null>(null);
  // 처리한 줄이 사라지면 포커스를 다음 줄(없으면 앞 줄)의 머리 단추로 — { from: 처리한 줄, to: 옮길 줄 }.
  const refocus = useRef<{ from: string; to: string } | null>(null);

  const items = review?.items ?? [];
  const grouped = items.length > 1;
  // 화면 순서대로 머리 단추가 될 수 있는 key — 포커스 이동과 "사라졌나" 판정에 쓴다.
  const order: string[] = [
    ...notices.map((n) => n.key),
    ...(grouped ? [REVIEW_GROUP, ...(openKey === REVIEW_GROUP ? items.map((it) => it.key) : [])] : items.map((it) => it.key)),
  ];
  const present = [...notices.map((n) => n.key), ...(grouped ? [REVIEW_GROUP] : []), ...items.map((it) => it.key)];
  const keys = present.join("\u0000");
  useEffect(() => {
    const here = new Set(present);
    // 중요 알림은 처음 보는 순간 펼친다(이미 본 것은 사용자가 접은 채로 둔다).
    const fresh = notices.find((n) => isCritical(n) && !seenCritical.current.has(n.key));
    for (const n of notices) if (isCritical(n)) seenCritical.current.add(n.key);
    setOpenKey((cur) => (fresh ? fresh.key : cur && here.has(cur) ? cur : null));
    setOpenSub((cur) => (cur && here.has(cur) ? cur : null));
    const r = refocus.current;
    if (r && !here.has(r.from)) {
      refocus.current = null;
      const root = rootRef.current;
      if (root && !root.contains(document.activeElement)) [...root.querySelectorAll<HTMLElement>("[data-notice-toggle]")].find((el) => el.dataset.noticeToggle === r.to)?.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys]);

  const total = notices.length + items.length;
  const held = review?.held ?? 0;
  if (total === 0 && held === 0) return null;

  /** 줄을 처리하는 동작을 부르기 전에, 사라질 경우 포커스를 옮길 곳을 적어 둔다. */
  const markFocus = (key: string) => {
    const i = order.indexOf(key);
    const next = order[i + 1] ?? order[i - 1];
    refocus.current = next ? { from: key, to: next } : null;
  };
  const handle = (key: string, run: (key: string) => void) => {
    markFocus(key);
    run(key);
  };

  const renderReview = (it: ReviewItem, nested: boolean) => {
    const rk = it.key;
    const busy = review?.busyKey != null;
    const act = (id: ReviewActionId) => {
      markFocus(rk);
      void review?.act(it.key, id);
    };
    return (
      <NoticeRow
        key={rk}
        rowKey={rk}
        testId={`home-review-${it.key}`}
        Icon={REVIEW_ICON.Icon}
        color={REVIEW_ICON.color}
        title={it.title}
        expandable
        nested={nested}
        open={nested ? openSub === rk : openKey === rk}
        onToggle={() => (nested ? setOpenSub((cur) => (cur === rk ? null : rk)) : setOpenKey((cur) => (cur === rk ? null : rk)))}
      >
        <p className="reminder-notice-detail" data-testid="home-review-kind">{it.kindLabel}</p>
        {it.lines.map((line) => (
          <p key={line} className="reminder-notice-detail">{line}</p>
        ))}
        {it.meta.map((m) => (
          <p key={m.id} className="reminder-notice-detail" data-testid="home-review-meta">{m.line}</p>
        ))}
        {it.openId && onOpenNote && (
          <button type="button" className="reminder-notice-title-link" data-testid={`home-review-open-${it.key}`} onClick={() => onOpenNote(it.openId!)}>
            {t("briefing.quote_open_note")}
          </button>
        )}
        <div className="reminder-notice-acts">
          {it.actions.map((a) => (
            <button
              key={a.id}
              type="button"
              className={`btn btn--sm${a.primary ? " reminder-notice-primary" : ""}`}
              data-testid={`home-review-action-${a.id}-${it.key}`}
              disabled={busy}
              onClick={() => act(a.id)}
            >
              {a.label}
            </button>
          ))}
          <button
            type="button"
            className="btn btn--sm"
            data-testid={`home-review-later-${it.key}`}
            disabled={busy}
            onClick={() => {
              markFocus(rk);
              review?.later(it.key);
            }}
          >
            {t("home.notice_later")}
          </button>
        </div>
      </NoticeRow>
    );
  };

  return (
    <div ref={rootRef} data-testid="home-reminder-notices" className="reminder-notices">
      {total > 0 && <div className="reminder-section-head">{t("home.reminder_notices_n", { n: total })}</div>}
      {notices.map((n) => {
        const { Icon, color } = NOTICE_ICON[n.kind ?? "info"];
        const title = n.title ?? n.text;
        const rawBody = n.title ? (n.detail ?? n.text) : null;
        const body = rawBody && rawBody !== title ? rawBody : null;
        // 펼칠 것이 없는 진행 알림은 누를 수 없는 줄 — 진행 상태만 오른쪽에.
        const expandable = !(n.kind === "progress" && !body && !n.hasAction);
        return (
          <NoticeRow
            key={n.key}
            rowKey={n.key}
            testId={`home-notice-${n.key}`}
            Icon={Icon}
            color={color}
            title={title}
            critical={isCritical(n)}
            expandable={expandable}
            open={openKey === n.key}
            onToggle={() => setOpenKey((cur) => (cur === n.key ? null : n.key))}
            status={expandable ? undefined : <span className="reminder-notice-status">{t("home.notice_progress")}</span>}
          >
            {body && <p className="reminder-notice-detail">{body}</p>}
            <div className="reminder-notice-acts">
              {n.hasAction && (
                <button
                  type="button"
                  className="btn btn--sm reminder-notice-primary"
                  data-testid={`home-notice-action-${n.key}`}
                  disabled={n.busy}
                  onClick={() => handle(n.key, onAction)}
                >
                  {n.actionLabel}
                </button>
              )}
              {n.snoozeDays ? (
                <button
                  type="button"
                  className="btn btn--sm"
                  data-testid={`home-notice-snooze-${n.key}`}
                  disabled={n.busy}
                  title={t("home.notice_snooze_days", { n: n.snoozeDays })}
                  onClick={() => handle(n.key, onSnooze)}
                >
                  {t("home.notice_later")}
                </button>
              ) : (
                <button type="button" className="btn btn--sm" data-testid={`home-notice-dismiss-${n.key}`} onClick={() => handle(n.key, onDismiss)}>
                  {n.dismissLabel ?? t("home.notice_later")}
                </button>
              )}
            </div>
          </NoticeRow>
        );
      })}
      {items.length === 1 && renderReview(items[0], false)}
      {grouped && (
        <NoticeRow
            rowKey={REVIEW_GROUP}
            testId="home-review-group"
            Icon={REVIEW_ICON.Icon}
            color={REVIEW_ICON.color}
            title={t("briefing.proposals_group", { n: items.length })}
            expandable
            flush
            open={openKey === REVIEW_GROUP}
            onToggle={() => setOpenKey((cur) => (cur === REVIEW_GROUP ? null : REVIEW_GROUP))}
          >
            <div className="reminder-notice-group">{items.map((it) => renderReview(it, true))}</div>
          </NoticeRow>
      )}
      {held > 0 && (
        <button type="button" className="reminder-notice-title-link reminder-notice-held" data-testid="home-review-restore" onClick={review?.restoreHeld}>
          {t("briefing.proposals_held_restore", { n: held })}
        </button>
      )}
    </div>
  );
}
