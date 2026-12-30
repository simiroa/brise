// Lucian UX/UI Prompt #435 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#435
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { onAppError, onAppNotice } from '../lib/invoke';
import { holdUndoTimers, onUndoToast, onUndoToastDismiss, type UndoToast } from '../lib/undo';
import { hideProgress, onProgressToast, onProgressToastDismiss } from '../lib/progressToast';
import type { AppError } from '../lib/commands.gen';
import { formatFriendlyError } from '../lib/errorText';
// Aliased: the render loop below uses `t` as its per-toast map parameter name.
import { t as translate } from '../i18n/t';
import './Toast.css';

// bar = 시간 막대(수명 ms + 다시 잴 때마다 바뀌는 번호). 진행 토스트는 수명이 없어 bar 도 없다.
type ToastItem = { id: number; leaving?: boolean; count?: number; bar?: { ms: number; n: number } } & (
  | { kind: 'error'; error: AppError }
  | { kind: 'notice'; message: string }
  // undoId is the undo-primitive's own entry id (distinct namespace from this component's local
  // toast `id`) — onUndoToastDismiss reports by undoId, so we need it to find the right toast.
  | ({ kind: 'undo'; undoId: number; undone?: boolean } & Pick<UndoToast, 'label' | 'onUndo' | 'actionLabel' | 'isUndo' | 'extraAction'>)
  // progressKey is the caller-chosen batch key (emitProgress's `key`) — repeated emits with the
  // same key update this toast's label in place instead of stacking a new one.
  | { kind: 'progress'; progressKey: string; label: string }
);

// Toast 는 작은 보조 창에도 뜬다(펫 말풍선은 폭 260~300px, AUDIT-2026-09-26 G3) — 여백·폭이 뷰포트를
// 따라 줄어든다(폭은 Toast.css `.u435`).
const TOAST_EDGE = 'clamp(8px, 3vw, 24px)';
// 토스트가 덮으면 안 되는 하단 고정 컨트롤 — 본문 우하단 도구·코드 미리보기 상태줄(그 아래 첨부 띠까지 함께 넘는다)·대시보드 관계도 줌.
// 그릴 2026-10-29 Q4: 위치는 우하단 그대로, 이것들과 겹치는 화면에서만 위로 올린다.
// 폰은 알림을 위(상태줄 밑)에 띄운다 — styles/mobileShell.css 가 --toast-top 을 준다. 없으면 기존 하단 우측.
const isTopMode = () => typeof document !== 'undefined' && !!getComputedStyle(document.documentElement).getPropertyValue('--toast-top').trim();
const TOAST_AVOID = '.section-statusbar, .editor-corner, [data-testid=graph-zoom-controls]';
const TOAST_COLUMN = 376; // 카드 폭 360 + 가장자리 여유
// 수명 — 오류는 두 줄을 읽을 시간, 안내는 한 줄. 더미를 펼쳐 두면(호버·포커스) 멈춘다.
const TTL = { error: 7000, notice: 4000, undo: 5000, undone: 2000 } as const;
const MIN_H = 56;
const GAP = 8;
const MAX = 3;
const LEAVE_CLOSE_MS = 120;
// 터치는 손을 떼는 순간 pointerleave 가 온다 — 펼친 더미를 읽을 시간을 준다.
const TOUCH_CLOSE_MS = 3000;

/** 오류 코드 → 아이콘 색. 회색은 쓰지 않는다 — NOT_FOUND 가 회색이라 중립 알림처럼 읽혔다. */
function errorColor(code: string): string {
  if (code === 'IO' || code === 'DB') return 'var(--danger)';
  return 'var(--warn)';
}

const GLYPH = {
  check: 'm6 12.5 4 4 8-9',
  alert: 'M12 6v7M12 17.5v.01',
  info: 'M12 6.5v.01M12 11v7',
  dots: 'M6 12h.01M12 12h.01M18 12h.01',
} as const;

const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

export const Toast: React.FC = () => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  // 진실은 ref 에 둔다 — 같은 틱에 연달아 오는 같은 오류를 병합하려면 렌더를 기다리지 않는 목록이 필요하다.
  // 순서 = 쌓인 순서(마지막이 맨 앞 카드). DOM 순서는 id 로 고정한다 — 노드를 옮기면 모션이 끊긴다.
  const itemsRef = useRef<ToastItem[]>([]);
  const regionRef = useRef<HTMLElement | null>(null);
  const cardsRef = useRef(new Map<number, HTMLElement>());
  const seenRef = useRef(new Set<number>());
  // effect 밖에 둔다 — StrictMode 가 effect 를 두 번 돌리면 번호가 1 로 돌아가 같은 key 가 둘 생긴다.
  const seqRef = useRef(1);
  const timersRef = useRef(new Map<number, { left: number; t0: number; tm?: ReturnType<typeof setTimeout> }>());
  const openRef = useRef(false);
  const hoverRef = useRef(false);
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // 키보드로 들어오기 직전의 초점 — 마지막 토스트가 닫히면 여기로 돌려준다.
  const outsideRef = useRef<HTMLElement | null>(null);
  // 옆으로 던진 카드 — leave 가 그 방향·속도로 날린다.
  const flingRef = useRef(new Map<number, { dir: number; dx: number; v: number }>());
  // 버튼·펼침이 effect 안의 함수를 부르는 통로.
  const engine = useRef({
    dismiss: (_id: number) => {},
    undo: (_id: number) => {},
    pause: (_on: boolean) => {},
  });

  // 모든 토스트의 자리: 접히면 카드 더미처럼 뒤로 작아지고, 펼치면 위로 나란히 선다.
  const layout = () => {
    const region = regionRef.current;
    if (!region) return;
    const open = openRef.current;
    const dir = isTopMode() ? 1 : -1; // 쌓이는 방향: 위 앵커면 아래로
    region.toggleAttribute('data-top', dir === 1);
    const els = itemsRef.current.flatMap((x) => (x.leaving ? [] : (cardsRef.current.get(x.id) ?? [])));
    // 내용 높이를 잰 뒤에 뒤 카드를 앞 카드 높이로 맞춘다.
    for (const el of els) el.style.height = '';
    const heights = els.map((el) => Math.max(MIN_H, el.offsetHeight));
    const n = els.length;
    const front = heights[n - 1] ?? MIN_H;
    let up = 0;
    for (let k = n - 1; k >= 0; k--) {
      const el = els[k];
      const i = n - 1 - k;
      const s = open ? 1 : Math.max(0.5, 1 - i * 0.055);
      // 원본은 높이 56 고정 — 앞 카드가 더 크면 줄어드는 만큼 더 올려 뒤 카드가 같은 폭으로 비친다.
      const y = open ? dir * up : dir * (i * 11 + (1 - s) * (front - MIN_H));
      el.style.setProperty('--y', `${y}px`);
      el.style.setProperty('--s', s.toFixed(3));
      // 되돌리기·진행은 상한(3)을 넘겨도 살아 있다 — 접혔을 때만 숨기고 펼치면 전부 보인다.
      el.style.setProperty('--o', open || i < MAX ? '1' : '0');
      // z-ok: 토스트 스택(--z-toast 컨테이너) 안의 지역 겹침 순서
      el.style.zIndex = String(20 - i);
      el.style.height = !open && i > 0 ? `${front}px` : '';
      el.toggleAttribute('data-back', !open && i > 0);
      up += heights[k] + GAP;
    }
    region.style.height = `${open ? Math.max(0, up - GAP) : n > 1 ? front + 20 : front}px`;
  };

  const setOpen = (v: boolean) => {
    clearTimeout(leaveTimer.current);
    if (openRef.current === v) return;
    openRef.current = v;
    regionRef.current?.toggleAttribute('data-paused', v);
    engine.current.pause(v);
    layout();
  };

  useEffect(() => {
    const timers = timersRef.current;
    const commit = () => setToasts([...itemsRef.current]);
    const patch = (id: number, p: Partial<ToastItem>) => {
      itemsRef.current = itemsRef.current.map((x) => (x.id === id ? ({ ...x, ...p } as ToastItem) : x));
    };
    const remove = (id: number) => {
      itemsRef.current = itemsRef.current.filter((x) => x.id !== id);
      flingRef.current.delete(id);
      commit();
    };

    // 초점이 있던 카드가 사라진다 — 앞 카드의 닫기로, 없으면 들어오기 전 자리로.
    const moveFocus = (gone: ToastItem[]) => {
      if (!gone.some((x) => cardsRef.current.get(x.id)?.contains(document.activeElement))) return;
      const next = itemsRef.current.filter((x) => !x.leaving).pop();
      const target = next ? cardsRef.current.get(next.id)?.querySelector<HTMLElement>('.u435-x') : outsideRef.current;
      if (target?.isConnected) target.focus({ preventScroll: true });
    };

    // 빼기는 한 곳 — 던졌으면 그 속도로 날리고, 아니면 살짝 가라앉으며 흐려진다. quiet = 상한에 밀린 카드.
    const leave = (pred: (item: ToastItem) => boolean, quiet = false) => {
      const victims = itemsRef.current.filter((item) => pred(item) && !item.leaving);
      if (victims.length === 0) return;
      for (const v of victims) {
        clearTimeout(timers.get(v.id)?.tm);
        timers.delete(v.id);
        patch(v.id, { leaving: true });
      }
      moveFocus(victims);
      commit();
      for (const { id } of victims) {
        const el = cardsRef.current.get(id);
        if (!el?.animate || reducedMotion()) {
          remove(id);
          continue;
        }
        const y = el.style.getPropertyValue('--y') || '0px';
        const s = Number(el.style.getPropertyValue('--s') || 1);
        const fling = flingRef.current.get(id);
        let anim: Animation;
        if (fling) {
          const dist = 380;
          const duration = Math.max(160, Math.min(320, dist / Math.max(1.2, Math.abs(fling.v))));
          anim = el.animate(
            [
              { transform: `translate3d(${fling.dx}px,${y},0) scale(${s})`, opacity: 1 },
              { transform: `translate3d(${fling.dir * dist}px,${y},0) scale(${s}) rotate(${fling.dir * 6}deg)`, opacity: 0 },
            ],
            { duration, easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'forwards' },
          );
        } else {
          anim = el.animate(
            [{ opacity: quiet ? 0 : 1 }, { transform: `translate3d(0,calc(${y} ${isTopMode() ? '-' : '+'} 14px),0) scale(${s * 0.94})`, opacity: 0 }],
            { duration: 260, easing: 'cubic-bezier(.4,0,.6,1)', fill: 'forwards' },
          );
        }
        anim.onfinish = anim.oncancel = () => remove(id);
      }
    };

    const start = (id: number) => {
      const tm = timers.get(id);
      if (!tm) return;
      clearTimeout(tm.tm);
      tm.t0 = Date.now();
      if (!openRef.current) tm.tm = setTimeout(() => leave((x) => x.id === id), tm.left);
    };
    const arm = (id: number, ms: number) => {
      clearTimeout(timers.get(id)?.tm);
      timers.set(id, { left: ms, t0: 0 });
      start(id);
      patch(id, { bar: { ms, n: seqRef.current++ } });
    };

    engine.current = {
      dismiss: (id) => leave((item) => item.id === id),
      // 펼친 동안 수명도 지연 확정(undo.ts)도 같이 멈춘다.
      pause: (on) => {
        holdUndoTimers(on);
        for (const [id, tm] of timers) {
          if (on) {
            clearTimeout(tm.tm);
            tm.left = Math.max(500, tm.left - (Date.now() - tm.t0));
          } else start(id);
        }
      },
      // 되돌리기: 같은 카드가 "되돌렸어요"로 바뀌고 조금 뒤에 사라진다. 먼저 표시하고 부른다 —
      // 지연 삭제의 onUndo 는 그 자리에서 자기 토스트를 닫으라고 알려 온다(아래 onUndoToastDismiss 가 건너뛴다).
      undo: (id) => {
        const item = itemsRef.current.find((x) => x.id === id);
        if (item?.kind !== 'undo' || item.undone || item.leaving) return;
        const card = cardsRef.current.get(id);
        if (card?.querySelector('.u435-ac')?.contains(document.activeElement)) {
          card.querySelector<HTMLElement>('.u435-x')?.focus({ preventScroll: true });
        }
        patch(id, { undone: true });
        if (item.onUndo() === false) {
          leave((x) => x.id === id);
          return;
        }
        // onUndo 가 그 자리에서 오류를 냈으면 pushOrMerge 가 이미 거뒀다.
        if (itemsRef.current.some((x) => x.id === id && !x.leaving)) arm(id, TTL.undone);
        commit();
      },
    };

    const push = (item: ToastItem, ttlMs?: number) => {
      itemsRef.current = [...itemsRef.current, item];
      // 3개 상한은 알림·에러만 밀어낸다 — undo 토스트가 밀리면 버튼째 사라져 되돌릴 길이 없어진다
      // (AUDIT-2026-09-05-ai-guard-friction §2-5). progress 토스트도 같은 이유로 제외한다 —
      // 밀려 사라지면 사용자는 배치가 멈춘 줄 안다. 밀어낼 비-undo·비-progress 가 없으면
      // 상한을 넘겨도 둔다. 방금 온 것도 밀지 않는다 — undo·progress 로 이미 찼을 때 새 오류가 뜨지도 못하고 사라졌다.
      while (itemsRef.current.filter((x) => !x.leaving).length > MAX) {
        const victim = itemsRef.current.find((x) => !x.leaving && x.id !== item.id && x.kind !== 'undo' && x.kind !== 'progress');
        if (!victim) break;
        leave((x) => x === victim, true);
      }
      if (ttlMs !== undefined) arm(item.id, ttlMs);
      commit();
    };

    // 같은 문구가 이미 떠 있으면 새로 쌓지 않고 수명만 늘리고 횟수를 센다 — 한 동작이 같은 조회를 두 번
    // 하면(내보내기 미리보기) 똑같은 토스트 두 장이 쌓였다(2026-10-29 시각 QA). 뒤에 가려 있었으면 맨 앞으로 온다.
    const pushOrMerge = (key: string, make: (id: number) => ToastItem, ttlMs: number) => {
      // 되돌리기가 실패·건너뜀이면 그 결과가 오류·안내로 온다(호출부는 대부분 결과를 안 돌려준다) —
      // "되돌렸어요"를 나란히 두면 화면이 거짓말을 하므로 확인 문구를 거둔다.
      leave((x) => x.kind === 'undo' && !!x.undone);
      const dup = itemsRef.current.find((x) => !x.leaving && toastKey(x) === key);
      if (!dup) {
        push(make(seqRef.current++), ttlMs);
        return;
      }
      itemsRef.current = [...itemsRef.current.filter((x) => x !== dup), { ...dup, count: (dup.count ?? 1) + 1 }];
      arm(dup.id, ttlMs);
      commit();
    };

    onAppError((error) => pushOrMerge(`error:${error.code}:${error.message}`, (id) => ({ id, kind: 'error', error }), TTL.error));
    onAppNotice((message) => pushOrMerge(`notice:${message}`, (id) => ({ id, kind: 'notice', message }), TTL.notice));
    // 5000ms matches the undo primitive's commit delay — by the time this fallback timer fires,
    // the primitive will normally have already emitted an explicit dismiss (see below).
    onUndoToast(({ id, ttlMs, ...rest }) => push({ ...rest, id: seqRef.current++, kind: 'undo', undoId: id }, ttlMs ?? TTL.undo));
    // Explicit dismiss from the primitive — commit fired, or the user undid it elsewhere.
    onUndoToastDismiss((undoId) => leave((item) => item.kind === 'undo' && item.undoId === undoId && !item.undone));

    // Progress toast: no ttl (see progressToast.ts) — same key updates the existing toast's label
    // in place rather than pushing a new one, and it is never evicted by the 3-toast cap above.
    onProgressToast(({ key, label }) => {
      const cur = itemsRef.current.find((item) => item.kind === 'progress' && item.progressKey === key && !item.leaving);
      if (!cur) {
        push({ id: seqRef.current++, kind: 'progress', progressKey: key, label });
        return;
      }
      patch(cur.id, { label } as Partial<ToastItem>);
      commit();
    });
    // Caller-driven dismiss — the batch finished (success, failure, or exception).
    onProgressToastDismiss((key) => leave((item) => item.kind === 'progress' && item.progressKey === key));
  }, []);

  useLayoutEffect(() => {
    if (toasts.length === 0) {
      // 영역이 통째로 사라지면 pointerleave·blur 가 안 온다 — 펼침·멈춤을 여기서 푼다.
      hoverRef.current = false;
      setOpen(false);
      seenRef.current.clear();
      return;
    }
    for (const [id, el] of cardsRef.current) {
      if (seenRef.current.has(id)) continue;
      seenRef.current.add(id);
      if (reducedMotion()) continue;
      el.style.setProperty('--y', isTopMode() ? '-84px' : '84px');
      el.style.setProperty('--s', '.9');
      el.style.setProperty('--o', '0');
      el.style.transition = 'none';
      void el.offsetWidth;
      el.style.transition = '';
    }
    layout();
    // layout·setOpen 은 ref 만 읽는다 — 매 렌더 새 함수여도 결과가 같다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toasts]);

  // 창이 좁아지면(또는 숨은 창이 보이면) 줄 수가 달라진다 — 자리를 다시 잰다.
  useEffect(() => {
    const onResize = () => layout();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  // 진행 토스트를 닫는 건 "숨기기" — 배치는 계속 돌고 벨 메뉴에 남는다(lib/progressToast.ts hideProgress).
  const close = (item: ToastItem) => (item.kind === 'progress' ? hideProgress(item.progressKey) : engine.current.dismiss(item.id));

  const collapse = (ms: number) => {
    clearTimeout(leaveTimer.current);
    leaveTimer.current = setTimeout(() => {
      if (!hoverRef.current && !regionRef.current?.contains(document.activeElement)) setOpen(false);
    }, ms);
  };

  // 밀어서 닫기: 마지막 움직임의 속도를 재서, 충분히 빠르거나 멀리 밀었으면 날려 보낸다.
  const onPointerDown = (item: ToastItem) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || item.leaving || (e.target as Element).closest('button')) return;
    const el = e.currentTarget;
    const pid = e.pointerId;
    const x0 = e.clientX;
    let dx = 0;
    let last: [number, number][] = [[e.clientX, e.timeStamp]];
    el.toggleAttribute('data-drag', true);
    try {
      el.setPointerCapture(pid);
    } catch {
      // silent-ok: 캡처가 안 되는 포인터(합성 이벤트)도 카드 위에서는 밀린다.
    }
    const ac = new AbortController();
    const on = (type: 'pointermove' | 'pointerup' | 'pointercancel', fn: (ev: PointerEvent) => void) =>
      el.addEventListener(type, (ev: Event) => (ev as PointerEvent).pointerId === pid && fn(ev as PointerEvent), { signal: ac.signal });
    on('pointermove', (ev) => {
      dx = ev.clientX - x0;
      last = [...last.slice(-4), [ev.clientX, ev.timeStamp]];
      el.style.setProperty('--x', `${dx.toFixed(1)}px`);
      el.style.opacity = String(Math.max(0.35, 1 - Math.abs(dx) / 320));
    });
    const end = (canceled: boolean) => {
      ac.abort();
      const [a, b] = [last[0], last[last.length - 1]];
      const v = b[1] > a[1] ? (b[0] - a[0]) / (b[1] - a[1]) : 0;
      el.style.opacity = '';
      if (!canceled && (Math.abs(dx) > 80 || Math.abs(v) > 0.6)) {
        flingRef.current.set(item.id, { dir: (Math.abs(v) > 0.6 ? v : dx) > 0 ? 1 : -1, dx, v });
        close(item);
        return;
      }
      el.removeAttribute('data-drag');
      el.style.setProperty('--x', '0px');
    };
    on('pointerup', () => end(false));
    on('pointercancel', () => end(true));
  };

  // body 직속 포털 + data-keep-live — 모달이 열리면 ModalShell 이 #root 를 inert 로 만드는데, 토스트가
  // 그 안에 있으면 스크림 위에 선명하게 보이면서 닫기·실행 취소가 눌리지 않았다(2026-10-29 시각 QA).
  return createPortal(
    // bottom 은 --toast-bottom 이 있으면 그 값 — 폰은 하단 탭 위로 올린다(styles/mobileShell.css).
    // 하단 고정 컨트롤(TOAST_AVOID)과 겹치면 그 위로(lift).
    <div
      ref={(el) => {
        regionRef.current = el;
      }}
      className="u435"
      role="region"
      aria-label={translate('common.notifications')}
      data-keep-live=""
      onPointerEnter={() => {
        hoverRef.current = true;
        setOpen(true);
      }}
      onPointerLeave={(e) => {
        hoverRef.current = false;
        collapse(e.pointerType === 'touch' ? TOUCH_CLOSE_MS : LEAVE_CLOSE_MS);
      }}
      // 마우스로 눌러도 쓰던 자리의 초점·캐럿을 뺏지 않는다.
      onMouseDown={(e) => e.preventDefault()}
      onFocus={(e) => {
        const from = e.relatedTarget as HTMLElement | null;
        if (from && !e.currentTarget.contains(from)) outsideRef.current = from;
        setOpen(true);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) collapse(0);
      }}
      style={
        isTopMode()
          ? { top: 'var(--toast-top)', left: '50%', translate: '-50% 0' }
          : { bottom: lift ? `max(var(--toast-bottom, ${TOAST_EDGE}), ${lift}px)` : `var(--toast-bottom, ${TOAST_EDGE})`, right: TOAST_EDGE }
      }
    >
      {[...toasts].sort((a, b) => a.id - b.id).map((t) => {
        const undone = t.kind === 'undo' && !!t.undone;
        const extra = t.kind === 'undo' ? t.extraAction : undefined;
        // 종류는 아이콘 색이 말한다(테두리는 중립) — 세 장이 쌓여도 색 테두리 세 겹이 되지 않는다.
        let glyph: keyof typeof GLYPH = 'info';
        let color = 'var(--info)';
        let title = '';
        let message = '';
        if (t.kind === 'error') {
          glyph = 'alert';
          color = errorColor(t.error.code);
          ({ title, message } = formatFriendlyError(t.error));
        } else if (t.kind === 'notice') {
          title = t.message;
        } else if (t.kind === 'progress') {
          glyph = 'dots';
          title = t.label;
        } else {
          title = t.label;
          if (t.isUndo) {
            glyph = 'check';
            color = 'var(--ok)';
          }
        }
        const act = (fn: () => unknown) => () => {
          fn();
          engine.current.dismiss(t.id);
        };
        return (
          <div
            key={t.id}
            ref={(el) => {
              if (el) cardsRef.current.set(t.id, el);
              else cardsRef.current.delete(t.id);
            }}
            className={`u435-t is-in${undone ? ' is-undo' : ''}${extra ? ' has-two' : ''}${t.leaving ? ' is-leaving' : ''}`}
            role={t.kind === 'error' ? 'alert' : 'status'}
            aria-live={t.kind === 'error' ? 'assertive' : 'polite'}
            aria-atomic="true"
            style={{ '--kind': color } as React.CSSProperties}
            onPointerDown={onPointerDown(t)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || t.leaving) return;
              e.preventDefault();
              e.stopPropagation();
              close(t);
            }}
          >
            <span className="u435-ic" aria-hidden="true">
              <span className="ok">
                <svg viewBox="0 0 24 24">
                  <path d={GLYPH[glyph]} />
                </svg>
              </span>
              <span className="bk">
                <svg viewBox="0 0 24 24">
                  <path d="M9 14 4.5 9.5 9 5" />
                  <path d="M4.5 9.5h9a5.5 5.5 0 0 1 0 11H11" />
                </svg>
              </span>
            </span>
            <div className="u435-tx">
              <b aria-hidden={undone || undefined}>
                {title}
                {(t.count ?? 1) > 1 && <span className="u435-n">×{t.count}</span>}
              </b>
              {t.kind === 'undo' && t.isUndo && <b aria-hidden={undone ? undefined : true}>{translate('undo.done')}</b>}
              {message && <span className="u435-msg">{message}</span>}
            </div>
            {t.kind === 'undo' && (
              <div className="u435-ac">
                <button type="button" className="u435-un" disabled={undone} onClick={t.isUndo ? () => engine.current.undo(t.id) : act(t.onUndo)}>
                  {t.actionLabel ?? translate('undo.action')}
                </button>
                {extra && (
                  <button type="button" className="u435-un" onClick={act(extra.onAction)}>
                    {extra.label}
                  </button>
                )}
              </div>
            )}
            <button type="button" className="u435-x" aria-label={t.kind === 'progress' ? translate('common.hide') : closeLabel} onClick={() => close(t)}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
            {t.kind === 'progress' ? (
              <span className="u435-pb toast-progress" aria-hidden="true" />
            ) : (
              t.bar && (
                <span className="u435-pb" aria-hidden="true">
                  <i key={t.bar.n} style={{ animationDuration: `${t.bar.ms}ms` }} />
                </span>
              )
            )}
          </div>
        );
      })}
    </div>,
    // z-ok: 토스트는 모달 위 전역 층이다
    document.body,
  );
};

function toastKey(item: ToastItem): string | null {
  if (item.kind === 'error') return `error:${item.error.code}:${item.error.message}`;
  if (item.kind === 'notice') return `notice:${item.message}`;
  return null;
}
