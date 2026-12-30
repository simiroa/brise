/**
 * 본 창 알림 목록의 거울 — 다른 창(브리핑 독립 창·펫)이 본 창의 방송을 듣는 쪽. **가볍게 유지: 스토어·i18n import 금지**(펫 창은 풀 앱
 * 부팅을 생략한다). 방송·요청 처리는 본 창의 lib/frameNoticesBridge.ts.
 */
import { useEffect, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { isBrowser } from "./env";
import { reportFallback } from "./diag";
import type { FrameNotice } from "./frameNotices";

export const NOTICE_EVT = {
  list: "frame-notices-list",
  request: "frame-notices-request",
  act: "frame-notices-act",
} as const;

/** 창을 건너는 알림 — 함수(onAction·onDismiss)는 못 건너므로 행동 유무만. */
export type NoticeView = Omit<FrameNotice, "onAction" | "onDismiss"> & { hasAction: boolean };

export const noticeSendFailed = (what: string) => (e: unknown) => reportFallback("frame_notices", `${what}_emit_failed`, String(e));

/** 구독이 붙은 **뒤에** 현재 목록을 물어(응답이 구독보다 먼저 와 사라지지 않게) 맞춘다. 해제 함수를 돌려준다. */
export function listenNoticeMirror(onList: (notices: NoticeView[]) => void): () => void {
  if (isBrowser()) return () => {};
  let off: (() => void) | null = null;
  let cancelled = false;
  listen<{ notices: NoticeView[] }>(NOTICE_EVT.list, (e) => {
    if (!cancelled) onList(e.payload.notices ?? []);
  })
    .then((u) => {
      if (cancelled) return u();
      off = u;
      void emit(NOTICE_EVT.request).catch(noticeSendFailed("request"));
    })
    .catch(noticeSendFailed("listen"));
  return () => {
    cancelled = true;
    off?.();
  };
}

export function useMirroredNotices(enabled: boolean): NoticeView[] {
  const [notices, setNotices] = useState<NoticeView[]>([]);
  useEffect(() => (enabled ? listenNoticeMirror(setNotices) : undefined), [enabled]);
  return notices;
}
