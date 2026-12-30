import { useCallback, useEffect, useRef, useState } from "react";
import { reportFallback } from "../lib/diag";
import { QUEUE_EVENT, queueDrafts, queueStatus, type QueueItemV1, type QueueStatus, type QueueSummary } from "./syncQueueRead";

/** 폴링 간격 — 셸이 [QUEUE_EVENT] 로 알려 주므로 이건 "이벤트를 놓쳤을 때"의 안전망이다(앱이 앞에 있을 때만). */
const POLL_MS = 20_000;

let queueModP: Promise<typeof import("./syncQueue")> | null = null;
const loadQueueMod = () =>
  (queueModP ??= import("./syncQueue").catch((e) => {
    queueModP = null;
    throw e;
  }));

/**
 * 상태줄·연결 화면이 같이 보는 셸 대기열 상태 하나. 원천은 `queueStatus` 뿐이다.
 * `status === null` = 셸이 없거나(일반 브라우저) 구형 셸 — 화면은 "대기열 없음"으로 그린다.
 * `withItems` 는 연결 화면처럼 항목 목록이 필요한 쪽만 켠다(상태줄은 숫자만).
 */
export function useQueueStatus(withItems = false): {
  status: QueueStatus | null;
  items: QueueSummary[];
  /** 쓰는 중인 초안(seal 전) — 연결 화면 "보낼 노트" 에 '쓰는 중' 줄로 보인다. */
  drafts: QueueItemV1[];
  refresh: () => Promise<void>;
} {
  const [status, setStatus] = useState<QueueStatus | null>(null);
  const [items, setItems] = useState<QueueSummary[]>([]);
  const [drafts, setDrafts] = useState<QueueItemV1[]>([]);

  // 이벤트·폴링·버튼이 겹쳐 부른다 — 늦게 온 옛 응답이 새 값을 덮지 않게 순번을 본다.
  // ("최신 요청만" 이 아니라 "이미 반영한 것보다 옛것만 버림": 이벤트가 잦아도 화면이 갱신된다.)
  const seqRef = useRef(0);
  const shownRef = useRef({ status: 0, items: 0 });

  const refresh = useCallback(async () => {
    const seq = ++seqRef.current;
    const newer = (k: "status" | "items") => {
      if (seq < shownRef.current[k]) return false;
      shownRef.current[k] = seq;
      return true;
    };
    try {
      const next = await queueStatus();
      if (newer("status")) setStatus(next);
      if (withItems) {
        const [{ queueList }, nextDrafts] = await Promise.all([loadQueueMod(), queueDrafts()]);
        const list = await queueList();
        if (newer("items")) {
          setItems(list);
          setDrafts(nextDrafts);
        }
      }
    } catch (e) {
      reportFallback("mobile-queue", "status_refresh_failed", e instanceof Error ? e.message.slice(0, 60) : "error");
    }
  }, [withItems]);

  useEffect(() => {
    let alive = true;
    const run = () => {
      if (alive && document.visibilityState !== "hidden") void refresh();
    };
    run();
    window.addEventListener(QUEUE_EVENT, run);
    document.addEventListener("visibilitychange", run);
    const timer = setInterval(run, POLL_MS);
    return () => {
      alive = false;
      window.removeEventListener(QUEUE_EVENT, run);
      document.removeEventListener("visibilitychange", run);
      clearInterval(timer);
    };
  }, [refresh]);

  return { status, items, drafts, refresh };
}
