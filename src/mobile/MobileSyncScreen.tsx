import { useState } from "react";
import { t } from "../i18n/t";
import { useBackClosable } from "./useBackClosable";
import { MobileConnCard } from "./MobileConnCard";
import { hasQueueBridge, queueRemove, queueReopen, queueRetry, type QueueItemV1, type QueueSummary } from "./syncQueue";
import { useQueueStatus } from "./useQueueStatus";

/** 항목 상태 한 줄 — "연결되면 올려요 / 대기 / 일부 올림 n/m / 막힘". */
function itemState(it: QueueSummary, off: boolean): string {
  if (it.blocked) return `${t("mobile.queue_blocked")}${it.lastError ? ` — ${reason(it.lastError)}` : ""}`;
  if (it.noteDone) return t("mobile.queue_partial", { done: it.attDone, total: it.attTotal });
  return off ? t("mobile.queue_waiting") : t("mobile.queue_pending");
}

function reason(code: string): string {
  if (code === "too_large" || code === "http_413") return t("mobile.queue_err_too_large");
  if (code === "auth") return t("mobile.queue_err_auth");
  return t("mobile.queue_err_generic");
}

/**
 * 연결 화면(목업 `sync()`): 상태 카드 · 보낼 노트 목록 · 안내 한 줄. 올리는 주체는 셸 하나라 이 화면은 "지금 올려"만 요청한다.
 * 막힌 항목(영구 오류)만 [다시 시도]·[지우기]를 둔다 — 자동 재시도가 없으므로 사용자가 정할 길이 필요하다.
 */
export function MobileSyncScreen({ onClose, onEdit }: { onClose: () => void; onEdit?: (item: QueueItemV1) => void }) {
  const { status, items, drafts, refresh } = useQueueStatus(true);
  const [editError, setEditError] = useState(false);
  // 올라가기 전 항목만 고칠 수 있다 — 이미 올라가기 시작했으면 셸이 거절한다(그 뒤 고침은 서버 저장 경로).
  const edit = async (id: string) => {
    const r = await queueReopen(id);
    if (r.ok) onEdit?.(r.item);
    else setEditError(true);
  };
  useBackClosable(true, onClose);
  const off = status?.reachable === false || status?.lastError === "auth";
  const noShell = !hasQueueBridge();
  return (
    <>
      <header className="mobile-head mobile-head--sub">
        <button type="button" className="mobile-iconbtn" aria-label={t("mobile.back")} onClick={onClose}>
          <svg className="mobile-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m15 5-7 7 7 7" />
          </svg>
        </button>
        <h1>{t("mobile.sync_title")}</h1>
      </header>
      <div className="mobile-scroll">
        <section aria-label={t("mobile.sync_status_title")}>
          <h2 className="mobile-box-title">{t("mobile.sync_status_title")}</h2>
          <div className="mobile-box">
            <MobileConnCard status={status} noShell={noShell} />
          </div>
        </section>
        <section aria-label={t("mobile.sync_queue_title")}>
          <h2 className="mobile-box-title">
            {t("mobile.sync_queue_title")}
            {items.length + drafts.length > 0 && <span className="mobile-count">{items.length + drafts.length}</span>}
          </h2>
          <div className="mobile-box">
            {items.length + drafts.length === 0 ? (
              <div className="mobile-row mobile-row--static">
                <svg className="mobile-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m5 12 5 5 9-10" />
                </svg>
                <span className="mobile-row-title">
                  <span>{!noShell && (!status || status.pending + status.stuck > 0) ? t("mobile.queue_checking") : t("mobile.sync_queue_empty")}</span>
                </span>
              </div>
            ) : (
              <>
              {drafts.map((d) => (
                <div key={d.id} className="mobile-row mobile-row--static" data-testid="queue-draft">
                  <span className="mobile-row-title">
                    <span>{d.note.title || t("mobile.queue_untitled")}</span>
                    <small>{t("mobile.queue_drafting")}</small>
                  </span>
                  {onEdit && (
                    <button type="button" className="mobile-btn" onClick={() => onEdit(d)}>
                      {t("mobile.queue_continue")}
                    </button>
                  )}
                </div>
              ))}
              {items.map((it) => (
                <div key={it.id} className="mobile-row mobile-row--static" data-testid="queue-item">
                  <span className="mobile-row-title">
                    <span>{it.title || t("mobile.queue_untitled")}</span>
                    <small>{itemState(it, off)}</small>
                  </span>
                  {onEdit && !it.blocked && !it.noteDone && (
                    <button type="button" className="mobile-btn" onClick={() => void edit(it.id)}>
                      {t("mobile.queue_edit")}
                    </button>
                  )}
                  {it.blocked && (
                    <span className="mobile-row-actions">
                      <button type="button" className="mobile-btn" onClick={() => void queueRetry(it.id).then(refresh)}>
                        {t("mobile.queue_retry")}
                      </button>
                      <button type="button" className="mobile-btn" data-danger onClick={() => void queueRemove(it.id).then(refresh)}>
                        {t("mobile.queue_remove")}
                      </button>
                    </span>
                  )}
                </div>
              ))}
              </>
            )}
          </div>
        </section>
        {editError && <p className="mobile-hint" role="alert">{t("mobile.queue_edit_busy")}</p>}
        {!noShell && <p className="mobile-hint">{t("mobile.sync_hint")}</p>}
      </div>
    </>
  );
}
