import "../styles/mobileNote.css";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { t } from "../i18n/t";
import { emitNotice } from "../lib/invoke";
import { preloadIntentProps } from "../lib/lazyPreload";
import { useSearchStore } from "../stores/search";
import { MobileAiCreateSheet } from "./lazyTabSheets";
import { MobileModal } from "./MobileModal";
import { MobileNotesTree } from "./MobileNotesTree";
import { listViewed, type RecentViewed } from "./recentViewed";
import { queueReopen, type QueueItemV1, type QueueStatus } from "./syncQueue";
import { useMobileAiAvailability } from "./useMobileAiAvailability";
import { useQueueStatus } from "./useQueueStatus";
import { syncAgoOf as syncAgo } from "./syncAgo";

/**
 * 노트 탭(W5a) — 맨 위 검색 칸 · 보낼 것(쓰는 중 초안·대기 항목, 연결 화면과 같은 문구) · 폴더 트리.
 * PC 가 안 닿으면(상태줄의 reachable=false 이거나 폴더를 못 받았을 때) **최근에 본 노트만 읽기 전용**으로 보여 주고 "마지막으로 받은 시각"을 말한다
 * (빈칸 금지 — 사본이 없으면 이유를 말하는 안내). 열기는 부모(MobileApp)가 맡는다: 온라인 `openNote`, 사본 `openCached`.
 */
export function MobileNotesTab({
  status,
  syncRev = 0,
  onOpenNote,
  onOpenCached,
  onOpenDraft,
  onOpenSettings,
}: {
  status: QueueStatus | null;
  syncRev?: number;
  onOpenNote: (id: string) => void;
  onOpenCached: (id: string) => void;
  onOpenDraft: (item: QueueItemV1) => void;
  onOpenSettings?: () => void;
}) {
  const [loadFailed, setLoadFailed] = useState(false);
  const [aiCreateMode, setAiCreateMode] = useState<"closed" | "gate" | "sheet">("closed");
  const reopeningRef = useRef(false);
  const offline = status?.reachable === false || loadFailed;
  const { aiEnabled, aiReachable, hint: aiDisabledHint, probeNow } = useMobileAiAvailability({ offline });
  const onLoadFailed = useCallback(() => setLoadFailed(true), []);
  useEffect(() => {
    if (status?.reachable) setLoadFailed(false);
  }, [status?.reachable]);
  const query = useSearchStore((s) => s.query);
  const { items, drafts } = useQueueStatus(true);
  const pendingItems = items.filter((it) => !it.noteDone);

  // 이 화면을 떠나도 검색어가 눌어붙지 않게 — 탭 이동·노트 열기 뒤 돌아오면 깨끗한 목록(검색 흐름은 이 칸이 시작한다).
  useEffect(() => () => useSearchStore.getState().setQuery(""), []);

  const openQueued = async (id: string) => {
    if (reopeningRef.current) return;
    reopeningRef.current = true;
    try {
      const r = await queueReopen(id); // 아직 올라가기 전이면 다시 초안으로(쓰기 화면)
      if (r.ok) return onOpenDraft(r.item);
      emitNotice(t("mobile.recent_uploading"));
    } finally {
      reopeningRef.current = false;
    }
  };

  const openAiCreate = () => {
    if (offline || !aiEnabled || aiReachable === false) {
      if (!offline && aiEnabled && aiReachable === false) probeNow();
      setAiCreateMode("gate");
      return;
    }
    setAiCreateMode("sheet");
  };

  return (
    <div className="mobile-notes-tab">
      <div className="mobile-write-meta">
        <input
          className="mobile-search-input"
          type="search"
          value={query}
          placeholder={t("mobile.search_placeholder")}
          aria-label={t("mobile.search_placeholder")}
          enterKeyHint="search"
          onChange={(e) => useSearchStore.getState().setQuery(e.target.value)}
        />
        {aiEnabled && (
          <button
            type="button"
            className="mobile-iconbtn"
            data-testid="notes-ai-create"
            aria-label={t("mobile.ai_create_title")}
            title={t("mobile.ai_create_title")}
            {...(offline || aiReachable === false ? {} : preloadIntentProps(MobileAiCreateSheet))}
            onClick={openAiCreate}
          >
            <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z" />
            </svg>
          </button>
        )}
      </div>

      {(drafts.length > 0 || pendingItems.length > 0) && !query.trim() && (
        <div className="mobile-box mobile-notes-queue" data-testid="notes-queue">
          {drafts.map((d) => (
            <button key={d.id} type="button" className="mobile-row mobile-row--static" onClick={() => onOpenDraft(d)}>
              <span className="mobile-row-title"><span>{d.note.title || t("mobile.queue_untitled")}</span><small>{t("mobile.queue_drafting")}</small></span>
            </button>
          ))}
          {pendingItems.map((it) => (
            <button key={it.id} type="button" className="mobile-row mobile-row--static" onClick={() => void openQueued(it.id)}>
              <span className="mobile-row-title"><span>{it.title || t("mobile.queue_untitled")}</span><small>{it.blocked ? t("mobile.queue_blocked") : offline ? t("mobile.queue_waiting") : t("mobile.queue_pending")}</small></span>
            </button>
          ))}
        </div>
      )}

      {offline ? (
        <OfflineList status={status} syncRev={syncRev} onOpenCached={onOpenCached} />
      ) : (
        <MobileNotesTree syncRev={syncRev} onOpenNote={onOpenNote} onLoadFailed={onLoadFailed} />
      )}
      {aiCreateMode === "gate" && (
        <MobileModal
          title={t("mobile.ai_create_title")}
          placement="bottom"
          onClose={() => setAiCreateMode("closed")}
          footer={
            <>
              <button type="button" className="mobile-text-btn" onClick={() => setAiCreateMode("closed")}>
                {t("common.close")}
              </button>
              {onOpenSettings && (
                <button
                  type="button"
                  className="mobile-btn"
                  data-primary=""
                  data-testid="ai-gate-open-settings"
                  onClick={() => {
                    setAiCreateMode("closed");
                    onOpenSettings();
                  }}
                >
                  {t("search.chat_open_settings")}
                </button>
              )}
            </>
          }
        >
          <p className="mobile-offline-banner" role="status" data-testid="ai-create-gate-hint">
            {offline ? t("mobile.offline_ai_create_hint") : aiDisabledHint}
          </p>
        </MobileModal>
      )}
      {aiCreateMode === "sheet" && (
        <Suspense fallback={null}>
          <MobileAiCreateSheet
            offline={offline}
            onClose={() => setAiCreateMode("closed")}
            onOpenSettings={onOpenSettings}
            onSaved={(id) => {
              if (!offline) onOpenNote(id);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}

/** 읽기용 사본 목록 — 최근에 본 노트(셸 ReadCache `recent:meta`). 고칠 수 없는 이유와 마지막으로 받은 시각을 말한다. */
function OfflineList({ status, syncRev = 0, onOpenCached }: { status: QueueStatus | null; syncRev?: number; onOpenCached: (id: string) => void }) {
  const [items, setItems] = useState<RecentViewed[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    void listViewed()
      .then((list) => {
        if (!cancelled) setItems(list);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [syncRev]);
  return (
    <div className="mobile-scroll" data-testid="notes-offline">
      <p className="mobile-hint" role="status">
        {t("mobile.offline_notes_hint")} {t("mobile.offline_last_received", { when: syncAgo(status?.lastOkAt ?? 0) })}
      </p>
      {items && items.length === 0 ? (
        <div className="mobile-void"><p>{t("mobile.offline_notes_empty")}</p></div>
      ) : (
        <div className="mobile-box">
          {(items ?? []).map((it) => (
            <button key={it.id} type="button" className="mobile-row mobile-row--static" data-testid="cached-note" disabled={it.offline === false} onClick={() => onOpenCached(it.id)}>
              <span className="mobile-row-title"><span>{it.title || t("mobile.queue_untitled")}</span>{it.offline === false && <small>{t("mobile.online_only")}</small>}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
