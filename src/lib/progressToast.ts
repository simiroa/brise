// Progress toast: an in-place-updating toast for a long-running sequential batch (e.g. importing
// many files as sections one at a time — runBatch's onProgress callback had no listener before
// this). Modeled on undo.ts's onUndoToast/onUndoToastDismiss module-level handler pair — same
// "component subscribes, lib module emits" shape, no new plumbing invented.
//
// Unlike the undo toast, there is no ttl here: the toast does not expire on its own. The caller
// owns its lifecycle and MUST clear it (emitProgress(key, null)) when the batch ends, success or
// failure — see noteActions.ts's importFilesAsSections, which does this in a `finally`.

import { t } from '../i18n/t';
import { pushNotice, removeNotice } from './frameNotices';

export interface ProgressToast {
  key: string;
  label: string;
}

let toastHandler: ((p: ProgressToast) => void) | null = null;
let dismissHandler: ((key: string) => void) | null = null;

/** onProgressToast: Toast.tsx subscribes to know when to show/update a progress toast. */
export const onProgressToast = (fn: (p: ProgressToast) => void) => {
  toastHandler = fn;
};

/** onProgressToastDismiss: Toast.tsx subscribes to know when to remove a progress toast by key. */
export const onProgressToastDismiss = (fn: (key: string) => void) => {
  dismissHandler = fn;
};

// 숨긴 진행 — 토스트의 × 는 "숨기기"다(그릴 2026-10-29 Q3): 배치는 계속 돌고, 진행 상태는 벨 메뉴의
// 알림 행(lib/frameNotices.ts)으로 남아 "보기"로 토스트를 되살린다. 벨 행까지 닫으면(muted) 끝날 때까지 조용하다.
const hidden = new Set<string>();
const muted = new Set<string>();
const labels = new Map<string, string>();
const noticeKey = (key: string) => `progress:${key}`;

function showInPanel(key: string): void {
  if (muted.has(key)) return;
  pushNotice(
    {
      key: noticeKey(key),
      kind: 'progress',
      title: labels.get(key) || t('common.notifications'),
      text: labels.get(key) ?? '',
      actionLabel: t('common.show'),
      onAction: () => {
        hidden.delete(key);
        removeNotice(noticeKey(key));
        const label = labels.get(key);
        if (label !== undefined && toastHandler) toastHandler({ key, label });
      },
      onDismiss: () => muted.add(key),
    },
    { toast: false },
  );
}

/** hideProgress: 토스트의 × — 토스트만 내리고 진행은 벨 메뉴에 남긴다. */
export function hideProgress(key: string): void {
  hidden.add(key);
  if (dismissHandler) dismissHandler(key);
  showInPanel(key);
}

/**
 * emitProgress: show/update the progress toast for `key` with `label`, or remove it when `label`
 * is null. Repeated calls with the same key update the existing toast in place (Toast.tsx keys
 * its progress toasts by `key`, not by a fresh id each time) instead of stacking new ones.
 */
export function emitProgress(key: string, label: string | null): void {
  if (label === null) {
    labels.delete(key);
    if (hidden.delete(key) || muted.delete(key)) removeNotice(noticeKey(key));
    if (dismissHandler) dismissHandler(key);
    return;
  }
  labels.set(key, label);
  if (hidden.has(key)) showInPanel(key);
  else if (toastHandler) toastHandler({ key, label });
}
