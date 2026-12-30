import "../styles/mobileActionLog.css";
import { useEffect, useState } from "react";
import { t } from "../i18n/t";
import { emitNotice } from "../lib/invoke";
import { MobileModal } from "./MobileModal";
import {
  addMobileBugMark,
  clearMobileActionLogs,
  formatMobileActionReport,
  getMobileActionLogs,
  isErrorLogEntry,
  sendMobileLogDigestToPc,
  subscribeMobileActionLogs,
  type MobileLogEntry,
} from "./mobileActionLog";
import { hasQueueBridge, type QueueStatus } from "./syncQueue";

export type QaTag = "layout" | "touch" | "sync" | "error";
type LogFilter = "all" | "mark" | "error" | "tap";

export const QA_TAGS: ReadonlyArray<{ id: QaTag; labelKey: string }> = [
  { id: "layout", labelKey: "mobile.qa_tag_layout" },
  { id: "touch", labelKey: "mobile.qa_tag_touch" },
  { id: "sync", labelKey: "mobile.qa_tag_sync" },
  { id: "error", labelKey: "mobile.qa_tag_error" },
];

function formatClock(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function matchesFilter(e: MobileLogEntry, filter: LogFilter): boolean {
  if (filter === "all") return true;
  if (filter === "mark") return e.kind === "mark";
  if (filter === "error") return isErrorLogEntry(e);
  return e.kind === "tap" || e.kind === "nav";
}

function entrySummary(e: MobileLogEntry): string {
  if (e.kind === "mark") return String(e.data?.memo ?? e.action);
  if (e.target) return `${e.kind}.${e.action} · ${e.target}`;
  if (e.data) return `${e.kind}.${e.action} · ${JSON.stringify(e.data)}`;
  return `${e.kind}.${e.action}`;
}

/**
 * 폰 QA 행동·버그 로그 시트 — 조작 흐름·레이아웃 스냅샷·오류를 보고 복사/.md 내보내기/PC 전송한다.
 */
export function MobileActionLogSheet({
  status = null,
  appVersion = null,
  onClose,
}: {
  status?: QueueStatus | null;
  appVersion?: string | null;
  onClose: () => void;
}) {
  const [logs, setLogs] = useState<readonly MobileLogEntry[]>(() => getMobileActionLogs());
  const [tag, setTag] = useState<QaTag>("layout");
  const [memo, setMemo] = useState("");
  const [filter, setFilter] = useState<LogFilter>("all");
  const [fallbackReport, setFallbackReport] = useState<string | null>(null);

  useEffect(() => {
    setLogs(getMobileActionLogs());
    return subscribeMobileActionLogs(() => setLogs(getMobileActionLogs()));
  }, []);

  const reportMeta = () => ({
    appVersion,
    hasShell: hasQueueBridge(),
    queue: status
      ? { pending: status.pending, stuck: status.stuck, reachable: status.reachable, lastError: status.lastError }
      : null,
  });

  const saveMark = () => {
    addMobileBugMark(memo.trim() || t(QA_TAGS.find((q) => q.id === tag)?.labelKey ?? "mobile.qa_tag_layout"), tag);
    setMemo("");
    emitNotice(t("mobile.log_marked"));
  };

  const copyReport = async () => {
    const text = formatMobileActionReport(reportMeta());
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(text);
        setFallbackReport(null);
        emitNotice(t("mobile.log_copied"));
        return;
      }
    } catch {
      // silent-ok: WebView 권한 거부 시 아래 수동 복사 상자로 넘긴다
    }
    setFallbackReport(text);
    emitNotice(t("mobile.log_copy_manual"));
  };

  const exportFile = () => {
    const text = formatMobileActionReport(reportMeta());
    const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `brise-mobile-qa-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    emitNotice(t("mobile.log_exported"));
  };

  const sendToPc = () => {
    const n = sendMobileLogDigestToPc();
    emitNotice(t("mobile.log_sent_pc", { n }));
  };

  const markCount = logs.filter((e) => e.kind === "mark").length;
  const errCount = logs.filter((e) => isErrorLogEntry(e)).length;
  const visible = logs.filter((e) => matchesFilter(e, filter)).slice(-120).reverse();

  return (
    <MobileModal
      placement="bottom"
      title={t("mobile.log_title")}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="mobile-text-btn mobile-text-btn--danger mobile-modal-footer-lead"
            data-qa-ui="true"
            data-testid="mobile-log-clear"
            onClick={clearMobileActionLogs}
          >
            {t("mobile.log_clear")}
          </button>
          <button type="button" className="mobile-text-btn" data-qa-ui="true" onClick={onClose}>
            {t("common.close")}
          </button>
        </>
      }
    >
      <div className="mobile-qa-body" data-qa-ui="true" data-testid="mobile-action-log-sheet">
        <div className="mobile-qa-stats">
          <span>{t("mobile.log_summary", { total: logs.length, marks: markCount, errors: errCount })}</span>
        </div>

        <div className="mobile-qa-tags" role="group" aria-label={t("mobile.qa_mark_title")}>
          {QA_TAGS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="mobile-chip"
              aria-pressed={tag === item.id}
              onClick={() => setTag(item.id)}
            >
              {t(item.labelKey)}
            </button>
          ))}
        </div>

        <div className="mobile-qa-composer">
          <input
            className="mobile-modal-input"
            data-testid="mobile-log-memo-input"
            value={memo}
            placeholder={t("mobile.log_memo_placeholder")}
            onChange={(e) => setMemo(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") saveMark();
            }}
          />
          <button type="button" className="mobile-text-btn mobile-text-btn--accent" data-testid="mobile-log-mark-save" onClick={saveMark}>
            {t("mobile.log_mark_save")}
          </button>
        </div>

        <div className="mobile-qa-actions">
          <button type="button" className="mobile-text-btn mobile-text-btn--accent" data-testid="mobile-log-copy" onClick={() => void copyReport()}>
            {t("mobile.log_copy")}
          </button>
          <button type="button" className="mobile-text-btn" data-testid="mobile-log-export" onClick={exportFile}>
            {t("mobile.log_export_file")}
          </button>
          <button type="button" className="mobile-text-btn" data-testid="mobile-log-send-pc" onClick={sendToPc}>
            {t("mobile.log_send_pc")}
          </button>
        </div>

        {fallbackReport !== null && (
          <textarea
            className="mobile-qa-fallback"
            data-testid="mobile-log-fallback"
            rows={5}
            readOnly
            value={fallbackReport}
            onFocus={(e) => e.currentTarget.select()}
          />
        )}

        <div className="mobile-qa-tags" role="tablist" aria-label={t("mobile.log_title")}>
          {(
            [
              ["all", "mobile.log_filter_all"],
              ["mark", "mobile.log_filter_mark"],
              ["error", "mobile.log_filter_error"],
              ["tap", "mobile.log_filter_tap"],
            ] as const
          ).map(([id, key]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={filter === id}
              data-active={filter === id || undefined}
              data-testid={`mobile-log-filter-${id}`}
              className="mobile-chip"
              onClick={() => setFilter(id)}
            >
              {t(key)}
            </button>
          ))}
        </div>

        <div className="mobile-log-list" data-testid="mobile-log-list">
          {visible.length === 0 ? (
            <p className="mobile-log-empty">{t("mobile.log_empty")}</p>
          ) : (
            visible.map((e) => (
              <div key={e.id} className="mobile-log-item" data-testid="mobile-log-item">
                <div className="mobile-log-head">
                  <span className="mobile-log-badge" data-kind={e.kind}>
                    {e.kind}
                  </span>
                  <span className="mobile-log-time">{formatClock(e.ts)}</span>
                  <span className="mobile-log-screen">{e.screen}</span>
                </div>
                <div className="mobile-log-detail">{entrySummary(e)}</div>
                {e.rect && (
                  <div className="mobile-log-sub">{`rect ${e.rect.x},${e.rect.y} ${e.rect.w}x${e.rect.h}`}</div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </MobileModal>
  );
}
