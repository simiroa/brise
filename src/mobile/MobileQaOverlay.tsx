import "../styles/mobileActionLog.css";
import { useRef, useState } from "react";
import { t } from "../i18n/t";
import { emitNotice } from "../lib/invoke";
import { MobileActionLogSheet, QA_TAGS, type QaTag } from "./MobileActionLogSheet";
import { MobileModal } from "./MobileModal";
import { addMobileBugMark, captureLayoutSnapshot, type MobileLayoutSnapshot } from "./mobileActionLog";
import type { QueueStatus } from "./syncQueue";

/**
 * QA 모드일 때 모든 화면 좌하단에 뜨는 [버그 메모] 오버레이 — 현재 화면 레이아웃 좌표를 즉시 캡처해 메모를 남긴다.
 */
export function MobileQaOverlay({
  status = null,
  appVersion = null,
}: {
  status?: QueueStatus | null;
  appVersion?: string | null;
}) {
  const [quickOpen, setQuickOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [tag, setTag] = useState<QaTag>("layout");
  const [memo, setMemo] = useState("");
  const snapshotRef = useRef<MobileLayoutSnapshot | null>(null);

  const openQuick = () => {
    snapshotRef.current = captureLayoutSnapshot();
    setQuickOpen(true);
  };

  const saveQuickMark = () => {
    addMobileBugMark(
      memo.trim() || t(QA_TAGS.find((q) => q.id === tag)?.labelKey ?? "mobile.qa_tag_layout"),
      tag,
      snapshotRef.current ?? undefined,
    );
    setMemo("");
    setQuickOpen(false);
    emitNotice(t("mobile.log_marked"));
  };

  return (
    <>
      <button
        type="button"
        className="mobile-qa-pill"
        data-qa-ui="true"
        data-testid="mobile-qa-pill"
        onClick={openQuick}
      >
        {t("mobile.qa_pill")}
      </button>

      {quickOpen && (
        <MobileModal
          title={t("mobile.qa_mark_title")}
          onClose={() => setQuickOpen(false)}
          footer={
            <>
              <button
                type="button"
                className="mobile-text-btn mobile-modal-footer-lead"
                data-qa-ui="true"
                data-testid="mobile-qa-open-log"
                onClick={() => {
                  setQuickOpen(false);
                  setSheetOpen(true);
                }}
              >
                {t("mobile.qa_open_log")}
              </button>
              <button type="button" className="mobile-text-btn" data-qa-ui="true" onClick={() => setQuickOpen(false)}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="mobile-text-btn mobile-text-btn--accent"
                data-qa-ui="true"
                data-testid="mobile-qa-save-mark"
                onClick={saveQuickMark}
              >
                {t("mobile.log_mark_save")}
              </button>
            </>
          }
        >
          <div className="mobile-qa-body" data-qa-ui="true" data-testid="mobile-qa-modal">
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
            <input
              className="mobile-modal-input"
              data-testid="mobile-qa-memo-input"
              value={memo}
              placeholder={t("mobile.log_memo_placeholder")}
              onChange={(e) => setMemo(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") saveQuickMark();
              }}
            />
          </div>
        </MobileModal>
      )}

      {sheetOpen && (
        <MobileActionLogSheet status={status} appVersion={appVersion} onClose={() => setSheetOpen(false)} />
      )}
    </>
  );
}
