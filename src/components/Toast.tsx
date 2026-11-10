import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { onAppError, onAppNotice } from '../lib/invoke';
import { onUndoToast, onUndoToastDismiss } from '../lib/undo';
import { hideProgress, onProgressToast, onProgressToastDismiss } from '../lib/progressToast';
import type { AppError } from '../lib/commands.gen';
import { IconClose, IconCircleAlert, IconInfo } from './icons';
import { formatFriendlyError } from '../lib/errorText';
// Aliased: the render loop below uses `t` as its per-toast map parameter name.
import { t as translate } from '../i18n/t';

type ToastItem = { id: number; leaving?: boolean; count?: number } & (
  | { kind: 'error'; error: AppError }
  | { kind: 'notice'; message: string }
  // undoId is the undo-primitive's own entry id (distinct namespace from this component's local
  // toast `id`) — onUndoToastDismiss reports by undoId, so we need it to find the right toast.
  | { kind: 'undo'; undoId: number; label: string; onUndo: () => void; actionLabel?: string; extraAction?: { label: string; onAction: () => void } }
  // progressKey is the caller-chosen batch key (emitProgress's `key`) — repeated emits with the
  // same key update this toast's label in place instead of stacking a new one.
  | { kind: 'progress'; progressKey: string; label: string }
);

// Toast 는 작은 보조 창에도 뜬다(펫 말풍선은 폭 260~300px, AUDIT-2026-09-26 G3) — 여백·폭이 뷰포트를
// 따라 줄어든다. 폭은 고정이다: 내용 따라 280~400px 로 흔들리던 시절엔 쌓인 토스트의 왼쪽 가장자리가
// 들쭉날쭉했다(2026-10-29 시각 QA).
const TOAST_EDGE = 'clamp(8px, 3vw, 24px)';
// 토스트가 덮으면 안 되는 하단 고정 컨트롤 — 섹션 상태줄(그 아래 첨부 띠까지 함께 넘는다)·대시보드 관계도 줌.
// 그릴 2026-10-29 Q4: 위치는 우하단 그대로, 이것들과 겹치는 화면에서만 위로 올린다.
const TOAST_AVOID = '.section-statusbar, [data-testid=graph-zoom-controls]';
const TOAST_COLUMN = 376; // 카드 폭 360 + 가장자리 여유
const TOAST_W = 'min(360px, calc(100vw - 16px))';
// 수명 — 오류는 두 줄을 읽을 시간, 안내는 한 줄. 마우스가 올라가 있으면 멈춘다(아래 expire).
const TTL = { error: 7000, notice: 4000, undo: 5000 } as const;
// tokens.css `.ai-toast.leaving`(--dur-fast .12s)보다 살짝 길게 — 애니메이션이 끝난 뒤에 뺀다.
const TOAST_LEAVE_MS = 140;

/** 오류 코드 → 아이콘 색. 회색은 쓰지 않는다 — NOT_FOUND 가 회색이라 중립 알림처럼 읽혔다. */
function errorColor(code: string): string {
  if (code === 'IO' || code === 'DB') return 'var(--danger)';
  return 'var(--warn)';
}

export const Toast: React.FC = () => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  // 진실은 ref 에 둔다 — 같은 틱에 연달아 오는 같은 오류를 병합하려면 렌더를 기다리지 않는 목록이 필요하다.
  const itemsRef = useRef<ToastItem[]>([]);
  const hoverRef = useRef(false);
  // 닫기 버튼이 effect 안의 leave() 를 부르는 통로.
  const dismissRef = useRef<(id: number) => void>(() => {});

  useEffect(() => {
    let nextId = 1;
    const expiresAt = new Map<number, number>();
    const commit = () => setToasts([...itemsRef.current]);

    // 빼기는 한 곳 — 나가기 애니메이션을 걸고 TOAST_LEAVE_MS 뒤에 목록에서 지운다.
    const leave = (pred: (item: ToastItem) => boolean) => {
      const victims = itemsRef.current.filter((item) => pred(item) && !item.leaving);
      if (victims.length === 0) return;
      for (const v of victims) expiresAt.delete(v.id);
      const ids = new Set(victims.map((v) => v.id));
      if (process.env.NODE_ENV === 'test') {
        itemsRef.current = itemsRef.current.filter((item) => !ids.has(item.id));
        commit();
        return;
      }
      itemsRef.current = itemsRef.current.map((item) => (ids.has(item.id) ? { ...item, leaving: true } : item));
      commit();
      setTimeout(() => {
        itemsRef.current = itemsRef.current.filter((item) => !ids.has(item.id));
        commit();
      }, TOAST_LEAVE_MS);
    };
    dismissRef.current = (id) => leave((item) => item.id === id);

    // 만료 확인 — 호버 중이면 미루고, 병합으로 수명이 늘었으면 남은 만큼 다시 잰다.
    const expire = (id: number) => {
      const at = expiresAt.get(id);
      if (at === undefined) return;
      if (hoverRef.current) {
        setTimeout(() => expire(id), 500);
        return;
      }
      const left = at - Date.now();
      if (left > 10) setTimeout(() => expire(id), left);
      else leave((item) => item.id === id);
    };
    const arm = (id: number, ttlMs: number) => {
      expiresAt.set(id, Date.now() + ttlMs);
      setTimeout(() => expire(id), ttlMs);
    };

    const push = (item: ToastItem, ttlMs: number) => {
      const next = [...itemsRef.current, item];
      // 3개 상한은 알림·에러만 밀어낸다 — undo 토스트가 밀리면 버튼째 사라져 되돌릴 길이 없어진다
      // (AUDIT-2026-09-05-ai-guard-friction §2-5). progress 토스트도 같은 이유로 제외한다 —
      // 밀려 사라지면 사용자는 배치가 멈춘 줄 안다. 밀어낼 비-undo·비-progress 가 없으면
      // 상한을 넘겨도 둔다.
      while (next.filter((x) => !x.leaving).length > 3) {
        const victim = next.findIndex((x) => !x.leaving && x.kind !== 'undo' && x.kind !== 'progress');
        if (victim === -1) break;
        expiresAt.delete(next[victim].id);
        next.splice(victim, 1);
      }
      itemsRef.current = next;
      commit();
      arm(item.id, ttlMs);
    };

    // 같은 문구가 이미 떠 있으면 새로 쌓지 않고 수명만 늘리고 횟수를 센다 — 한 동작이 같은 조회를 두 번
    // 하면(내보내기 미리보기) 똑같은 토스트 두 장이 쌓였다(2026-10-29 시각 QA).
    const pushOrMerge = (key: string, make: (id: number) => ToastItem, ttlMs: number) => {
      const dup = itemsRef.current.find((x) => !x.leaving && toastKey(x) === key);
      if (!dup) {
        push(make(nextId++), ttlMs);
        return;
      }
      itemsRef.current = itemsRef.current.map((x) => (x === dup ? { ...x, count: (x.count ?? 1) + 1 } : x));
      commit();
      expiresAt.set(dup.id, Date.now() + ttlMs);
    };

    onAppError((error) => pushOrMerge(`error:${error.code}:${error.message}`, (id) => ({ id, kind: 'error', error }), TTL.error));
    onAppNotice((message) => pushOrMerge(`notice:${message}`, (id) => ({ id, kind: 'notice', message }), TTL.notice));
    // 5000ms matches the undo primitive's commit delay — by the time this fallback timer fires,
    // the primitive will normally have already emitted an explicit dismiss (see below).
    onUndoToast(({ id, label, onUndo, ttlMs, actionLabel, extraAction }) =>
      push({ id: nextId++, kind: 'undo', undoId: id, label, onUndo, actionLabel, extraAction }, ttlMs ?? TTL.undo),
    );
    // Explicit dismiss from the primitive — commit fired, or the user undid it elsewhere.
    onUndoToastDismiss((undoId) => leave((item) => item.kind === 'undo' && item.undoId === undoId));

    // Progress toast: no ttl (see progressToast.ts) — same key updates the existing toast's label
    // in place rather than pushing a new one, and it is never evicted by the 3-toast cap above.
    onProgressToast(({ key, label }) => {
      const idx = itemsRef.current.findIndex((item) => item.kind === 'progress' && item.progressKey === key && !item.leaving);
      if (idx >= 0) {
        itemsRef.current = itemsRef.current.map((item, i) => (i === idx ? { ...item, label } as ToastItem : item));
      } else {
        itemsRef.current = [...itemsRef.current, { id: nextId++, kind: 'progress', progressKey: key, label }];
      }
      commit();
    });
    // Caller-driven dismiss — the batch finished (success, failure, or exception).
    onProgressToastDismiss((key) => leave((item) => item.kind === 'progress' && item.progressKey === key));
  }, []);

  // ponytail: 토스트가 바뀔 때만 잰다 — 떠 있는 동안 첨부 띠를 끌어 키우면 다음 토스트부터 반영된다.
  const [lift, setLift] = useState(0);
  const hasToasts = toasts.length > 0;
  useLayoutEffect(() => {
    if (!hasToasts) return;
    let top = Infinity;
    for (const el of document.querySelectorAll(TOAST_AVOID)) {
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.right > window.innerWidth - TOAST_COLUMN && r.bottom > 0) top = Math.min(top, r.top);
    }
    setLift(top === Infinity ? 0 : Math.max(0, window.innerHeight - top + 8));
  }, [toasts, hasToasts]);

  if (toasts.length === 0) return null;

  const closeLabel = translate('common.close_notification');
  // 진행 토스트의 × 는 "숨기기" — 배치는 계속 돌고 벨 메뉴에 남는다(lib/progressToast.ts hideProgress).
  const closeButton = (item: ToastItem) => (
    <button
      type="button"
      aria-label={item.kind === 'progress' ? translate('common.hide') : closeLabel}
      onClick={() => (item.kind === 'progress' ? hideProgress(item.progressKey) : dismissRef.current(item.id))}
      style={{ alignSelf: 'start', cursor: 'pointer', opacity: 0.7, color: 'inherit', background: 'transparent', border: 'none', padding: "var(--space-2xs)", display: 'grid', placeItems: 'center' }}
    >
      <IconClose size={16} />
    </button>
  );
  const actionButtonStyle: React.CSSProperties = {
    flex: 'none',
    border: '1px solid var(--accent-ink)',
    background: 'transparent',
    color: 'var(--accent-ink)',
    borderRadius: 'var(--radius-sm)',
    padding: '4px 10px',
    fontSize: "var(--text-sm)",
    fontWeight: 600,
    cursor: 'pointer',
  };
  // 카드 테두리는 중립 — 종류는 아이콘 색이 말한다. 세 장이 쌓여도 색 테두리 세 겹이 되지 않는다.
  const cardStyle: React.CSSProperties = {
    border: '1px solid var(--divider)',
    borderRadius: 'var(--radius-md)',
    padding: '12px 14px',
    color: 'var(--text)',
    boxShadow: 'var(--shadow-lg)',
    width: TOAST_W,
    boxSizing: 'border-box',
  };

  // body 직속 포털 + data-keep-live — 모달이 열리면 ModalShell 이 #root 를 inert 로 만드는데, 토스트가
  // 그 안에 있으면 스크림 위에 선명하게 보이면서 닫기·실행 취소가 눌리지 않았다(2026-10-29 시각 QA).
  return createPortal(
    // bottom 은 --toast-bottom 이 있으면 그 값 — 폰 노트 화면은 하단 독 위로 올린다(styles/mobile/note-capture.css).
    // 하단 고정 컨트롤(TOAST_AVOID)과 겹치면 그 위로(lift).
    <div
      role="region"
      aria-label={translate('common.notifications')}
      data-keep-live=""
      onMouseEnter={() => { hoverRef.current = true; }}
      onMouseLeave={() => { hoverRef.current = false; }}
      onFocus={() => { hoverRef.current = true; }}
      onBlur={() => { hoverRef.current = false; }}
      style={{ position: 'fixed', bottom: lift ? `max(var(--toast-bottom, ${TOAST_EDGE}), ${lift}px)` : `var(--toast-bottom, ${TOAST_EDGE})`, right: TOAST_EDGE, zIndex: 'var(--z-toast)', display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {toasts.map((t) => {
        const cls = `overlay ai-toast${t.leaving ? ' leaving' : ''}`;
        if (t.kind === 'undo') {
          const act = (fn: () => void) => () => {
            fn();
            dismissRef.current(t.id);
          };
          // 행동이 둘이면(내보내기 완료: [기본 앱으로 열기] · [폴더 열기]) 한 줄에 다 안 들어간다 — 문구는 줄바꿈하고
          // 버튼은 아래 줄. DOM 순서(문구 → 버튼들 → 닫기)는 한 줄짜리와 같게 두고 자리는 그리드 영역으로 잡는다.
          const extra = t.extraAction;
          return (
            <div key={t.id} className={cls} role="status" aria-live="polite" aria-atomic="true" style={{
              ...cardStyle,
              display: 'grid',
              gridTemplateColumns: extra ? 'minmax(0, 1fr) auto' : 'minmax(0, 1fr) auto auto',
              gridTemplateAreas: extra ? '"label close" "actions actions"' : '"label actions close"',
              alignItems: 'center',
              columnGap: 12,
              rowGap: 8,
            }}>
              <div style={{ gridArea: 'label', minWidth: 0, fontSize: "var(--text-md)", overflowWrap: 'anywhere' }}>
                {t.label}
              </div>
              <div style={{ gridArea: 'actions', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" onClick={act(t.onUndo)} style={actionButtonStyle}>
                  {t.actionLabel ?? translate('undo.action')}
                </button>
                {extra && (
                  <button type="button" onClick={act(extra.onAction)} style={actionButtonStyle}>
                    {extra.label}
                  </button>
                )}
              </div>
              <div style={{ gridArea: 'close' }}>{closeButton(t)}</div>
            </div>
          );
        }

        let icon: React.ReactNode = null;
        let title = '';
        let message = '';
        let titleColor = 'var(--text)';
        if (t.kind === 'error') {
          titleColor = errorColor(t.error.code);
          icon = <IconCircleAlert size={18} style={{ color: titleColor }} />;
          const friendly = formatFriendlyError(t.error);
          title = friendly.title;
          message = friendly.message;
        } else if (t.kind === 'notice') {
          // 안내는 제목 없이 한 줄 — 예전 "Notice" 제목은 번역되지 않은 영어였고 정보도 없었다.
          icon = <IconInfo size={18} style={{ color: 'var(--info)' }} />;
          message = t.message;
        } else {
          message = t.label;
        }

        return (
          <div
            key={t.id}
            className={cls}
            role={t.kind === 'error' ? 'alert' : 'status'}
            aria-live={t.kind === 'error' ? 'assertive' : 'polite'}
            aria-atomic="true"
            style={{ ...cardStyle, display: 'flex', alignItems: 'flex-start', gap: 10 }}
          >
            {icon && <span style={{ flex: 'none', display: 'grid', marginTop: 1 }}>{icon}</span>}
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
              {title && (
                <div style={{ fontSize: "var(--text-md)", fontWeight: 600, color: titleColor }}>
                  {title}
                  {(t.count ?? 1) > 1 && <span style={{ marginLeft: 6, color: 'var(--muted)', fontWeight: 400 }}>×{t.count}</span>}
                </div>
              )}
              <div style={{ fontSize: title ? "var(--text-sm)" : "var(--text-md)", opacity: title ? 0.9 : 1, overflowWrap: 'anywhere' }}>
                {message}
                {!title && (t.count ?? 1) > 1 && <span style={{ marginLeft: 6, color: 'var(--muted)' }}>×{t.count}</span>}
              </div>
              {t.kind === 'progress' && <div className="toast-progress" aria-hidden="true" />}
            </div>
            {closeButton(t)}
          </div>
        );
      })}
    </div>,
    document.body,
  );
};

function toastKey(item: ToastItem): string | null {
  if (item.kind === 'error') return `error:${item.error.code}:${item.error.message}`;
  if (item.kind === 'notice') return `notice:${item.message}`;
  return null;
}
