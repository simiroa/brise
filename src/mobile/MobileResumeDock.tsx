import { useEffect, useState } from "react";
import { t } from "../i18n/t";
import { QUEUE_EVENT, queueDrafts, type QueueItemV1 } from "./syncQueueRead";

/** 칩이 가리키는 곳 — 쓰던 초안이 있으면 그것(이어 쓰기), 없으면 가장 최근에 연 노트. key 는 닫기(x) 기억용 — 새 노트를 열면 key 가 달라져 다시 뜬다. */
type Target =
  | { kind: "draft"; key: string; title: string; item: QueueItemV1 }
  | { kind: "note"; key: string; title: string; id: string; offline?: boolean };

async function findTarget(): Promise<Target | null> {
  const drafts = await queueDrafts();
  const d = drafts[drafts.length - 1];
  if (d) {
    const title = d.note.title?.trim() || d.note.bodyMd?.trim().split("\n")[0]?.slice(0, 60) || t("mobile.queue_untitled");
    return { kind: "draft", key: `draft:${d.id}`, title, item: d };
  }
  const { listViewed } = await import("./recentViewed");
  const n = (await listViewed())[0];
  return n ? { kind: "note", key: `note:${n.id}:${n.at}`, title: n.title.trim() || t("mobile.queue_untitled"), id: n.id, offline: n.offline } : null;
}

/**
 * 하단 도킹 칩(2026-12-04 M2 안1) — 탭 줄 바로 위 44px. 돌아갈 곳이 없으면 자리를 차지하지 않는다(렌더 null).
 * 노트·쓰기 화면에서는 MobileApp 이 다른 트리를 그려 이 컴포넌트가 아예 없다. 키보드가 열리면 CSS 가 탭 줄과 함께 숨긴다.
 */
export function MobileResumeDock({ dismissed, onDismiss, offline, refreshKey = 0, onOpenNote, onOpenCached, onOpenDraft }: {
  dismissed: string | null;
  onDismiss: (key: string) => void;
  offline: boolean;
  refreshKey?: number;
  onOpenNote: (id: string) => void;
  onOpenCached: (id: string) => void;
  onOpenDraft: (item: QueueItemV1) => void;
}) {
  const [target, setTarget] = useState<Target | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      void findTarget().then((x) => { if (alive) setTarget(x); }, () => { /* silent-ok: 돌아갈 곳을 못 찾으면 칩이 없을 뿐 */ });
    };
    const onVis = () => { if (document.visibilityState === "visible") load(); };
    load();
    window.addEventListener(QUEUE_EVENT, load);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      alive = false;
      window.removeEventListener(QUEUE_EVENT, load);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [refreshKey, offline]);
  if (!target || target.key === dismissed || (offline && target.kind === "note" && target.offline === false)) return null;
  const open = () => (target.kind === "draft" ? onOpenDraft(target.item) : offline ? onOpenCached(target.id) : onOpenNote(target.id));
  return (
    <div className="mobile-dock" data-testid="resume-dock">
      <button type="button" className="mobile-dock-main" onClick={open}>
        <span className="mobile-dock-lab">{t(target.kind === "draft" ? "mobile.resume_draft" : "mobile.resume_note")}</span>
        <span className="mobile-dock-ttl">{target.title}</span>
      </button>
      <button type="button" className="mobile-dock-x" aria-label={t("mobile.resume_close")} onClick={() => onDismiss(target.key)}>
        <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
      </button>
    </div>
  );
}
