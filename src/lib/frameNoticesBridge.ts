import { useMemo } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { isBrowser } from "./env";
import { dismissNotice, runNoticeAction, snoozeNotice, useFrameNotices, type FrameNotice } from "./frameNotices";
import { NOTICE_EVT as EVT, noticeSendFailed as sendFailed, useMirroredNotices, type NoticeView } from "./frameNoticesMirror";

export type { NoticeView };

/**
 * 앱 알림의 창 사이 다리(2026-11-26 벨 ↔ 브리핑 '알림·일정' 통합). **본 창이 유일한 주인**이다 — 생산자·토스트·진행 상태가
 * 전부 본 창에 있으므로, 다른 창(브리핑 독립 창·펫)은 생산자를 다시 돌리지 않고 본 창 목록의 **거울**(lib/frameNoticesMirror.ts)만
 * 갖는다. 행동·닫기는 본 창에 요청해 본 창이 실행한다(노트 열기·백업도 어차피 본 창 몫). 그래서 토스트는 한 번, 닫기는 모든 창에 같이 반영된다.
 */
export function toNoticeView({ onAction, onDismiss: _d, ...rest }: FrameNotice): NoticeView {
  return { ...rest, hasAction: Boolean(onAction) };
}

/** 본 창 — 목록이 바뀔 때마다·다른 창이 물을 때 방송하고, 다른 창의 행동·닫기 요청을 실행한다. 해제 함수를 돌려준다. */
export function installFrameNoticeBroadcast(): () => void {
  if (isBrowser()) return () => {};
  const send = () => void emit(EVT.list, { notices: useFrameNotices.getState().notices.map(toNoticeView) }).catch(sendFailed("list"));
  const unsub = useFrameNotices.subscribe(send);
  let cancelled = false;
  const offs: (() => void)[] = [];
  void Promise.all([
    listen(EVT.request, send),
    listen<{ key: string; op: "action" | "dismiss" | "snooze" }>(EVT.act, (e) => {
      if (e.payload.op === "action") runNoticeAction(e.payload.key);
      else if (e.payload.op === "snooze") snoozeNotice(e.payload.key);
      else dismissNotice(e.payload.key);
    }),
  ])
    .then((us) => (cancelled ? us.forEach((u) => u()) : offs.push(...us)))
    .catch(sendFailed("listen"));
  send(); // 이미 떠 있는 창이 있으면 바로 맞춘다
  return () => {
    cancelled = true;
    unsub();
    offs.forEach((u) => u());
  };
}

export interface NoticeFeed {
  notices: NoticeView[];
  act: (key: string) => void;
  dismiss: (key: string) => void;
  snooze: (key: string) => void;
}

/**
 * 알림 목록 한 벌 — `local`(본 창: 벨·대시보드 브리프 탭)은 스토어를 직접, `mirror`(브리핑 독립 창)는 본 창의 방송을 쓴다. 훅은 둘 다 늘 부른다(훅 순서).
 */
export function useNoticeFeed(source: "local" | "mirror"): NoticeFeed {
  const raw = useFrameNotices((s) => s.notices);
  const local = useMemo(() => raw.map(toNoticeView), [raw]);
  const mirrored = useMirroredNotices(source === "mirror");
  return useMemo<NoticeFeed>(() => {
    if (source === "local") return { notices: local, act: runNoticeAction, dismiss: dismissNotice, snooze: snoozeNotice };
    return {
      notices: mirrored,
      act: (key) => void emit(EVT.act, { key, op: "action" }).catch(sendFailed("act")),
      // 거울은 스스로 지우지 않는다 — 본 창이 지우고 방송하면 모든 창이 같은 목록으로 맞춰진다.
      dismiss: (key) => void emit(EVT.act, { key, op: "dismiss" }).catch(sendFailed("act")),
      snooze: (key) => void emit(EVT.act, { key, op: "snooze" }).catch(sendFailed("act")),
    };
  }, [source, local, mirrored]);
}
