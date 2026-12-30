import { useEffect, useState } from "react";
import { BrainSummaryChips, type BrainSummaryLike } from "../components/brain/BrainSummaryChips";
import { t } from "../i18n/t";
import type { BrainRun, BrainRunsListOutput, BrainSummary } from "../lib/commands.gen";
import { callSilent } from "../lib/invoke";
import { useSettingsStore } from "../stores/settings";
import { MobileModal } from "./MobileModal";

interface ReportNoteRef {
  note_id?: string;
  id?: string;
  title?: string;
  summary?: string;
}

function formatRunTime(iso: string, uiLang: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(uiLang || "ko", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(d);
  } catch {
    return iso.slice(0, 16).replace("T", " ");
  }
}

function extractReportNotes(report: unknown): ReportNoteRef[] {
  if (!report || typeof report !== "object") return [];
  const rec = report as Record<string, unknown>;
  const raw = Array.isArray(rec.items) ? rec.items : Array.isArray(rec.changes) ? rec.changes : Array.isArray(rec.notes) ? rec.notes : [];
  return raw
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    .map((x) => ({
      note_id: typeof x.note_id === "string" ? x.note_id : typeof x.id === "string" ? x.id : undefined,
      title: typeof x.title === "string" ? x.title : undefined,
      summary: typeof x.summary === "string" ? x.summary : typeof x.moved_to_folder_name === "string" ? x.moved_to_folder_name : undefined,
    }))
    .filter((x) => x.note_id || x.title)
    .slice(0, 12);
}

/**
 * 어젯밤 정돈 보고 시트(W6, 목업 §35) — `brain_runs_list` + `brain_run_get` 으로 최근 정돈 실행을 좌우로 넘겨 본다.
 */
export function MobileBrainReportSheet({
  workspaceId,
  summary,
  onClose,
  onOpenNote,
}: {
  workspaceId: string | null;
  summary: BrainSummary | null;
  onClose: () => void;
  onOpenNote: (noteId: string) => void;
}) {
  const uiLang = useSettingsStore((s) => s.uiLang) || "ko";
  const [runs, setRuns] = useState<BrainRun[]>([]);
  const [index, setIndex] = useState(0);
  const [detail, setDetail] = useState<BrainRun | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    if (!workspaceId) {
      setStatus("ready");
      return;
    }
    let cancelled = false;
    setStatus("loading");
    callSilent<BrainRunsListOutput>("brain_runs_list", { workspace_id: workspaceId, limit: 10 })
      .then((res) => {
        if (cancelled) return;
        setRuns(res.runs ?? []);
        setIndex(0);
        setStatus("ready");
      })
      .catch(() => {
        // silent-ok: callSilent 가 진단을 남겼다 — 시트 안내 문구로 대체
        if (!cancelled) setStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  const currentRunId = runs[index]?.id ?? null;
  useEffect(() => {
    if (!currentRunId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    callSilent<BrainRun>("brain_run_get", { run_id: currentRunId })
      .then((run) => {
        if (!cancelled) setDetail(run);
      })
      .catch(() => {
        // silent-ok: 목록 행의 요약 정보를 그대로 폴백 표시
        if (!cancelled) setDetail(runs[index] ?? null);
      });
    return () => {
      cancelled = true;
    };
  }, [currentRunId, index, runs]);

  const shown = detail ?? runs[index] ?? null;
  const counts: BrainSummaryLike | null =
    shown?.report && typeof shown.report === "object" && "counts" in shown.report
      ? (shown.report as { counts?: BrainSummaryLike }).counts ?? summary
      : summary;
  const reportText =
    shown?.report && typeof shown.report === "object" && typeof (shown.report as { summary?: unknown }).summary === "string"
      ? (shown.report as { summary: string }).summary
      : null;
  const reportNotes = extractReportNotes(shown?.report);

  return (
    <MobileModal title={t("mobile.brief_report_title")} placement="bottom" onClose={onClose}>
      <div className="mobile-report" data-testid="mobile-brain-report">
        {runs.length > 0 && (
          <div className="mobile-report-nav">
            <button
              type="button"
              className="mobile-iconbtn"
              disabled={index >= runs.length - 1}
              aria-label={t("mobile.brief_report_older")}
              onClick={() => setIndex((i) => Math.min(runs.length - 1, i + 1))}
            >
              <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M15 6l-6 6 6 6" />
              </svg>
            </button>
            <div className="mobile-report-when">
              <b>{shown ? formatRunTime(shown.started_at, uiLang) : ""}</b>
              <span>
                {index + 1} / {runs.length}
              </span>
            </div>
            <button
              type="button"
              className="mobile-iconbtn"
              disabled={index <= 0}
              aria-label={t("mobile.brief_report_newer")}
              onClick={() => setIndex((i) => Math.max(0, i - 1))}
            >
              <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 6l6 6-6 6" />
              </svg>
            </button>
          </div>
        )}

        {status === "loading" && <p className="mobile-hint">{t("briefing.loading")}</p>}
        {status === "error" && <p className="mobile-hint">{t("briefing.load_failed")}</p>}
        {status === "ready" && !shown && <p className="mobile-hint">{t("mobile.brief_report_empty")}</p>}

        {shown && (
          <>
            <div className="mobile-report-chips">
              <BrainSummaryChips summary={counts} />
            </div>
            <div className="mobile-report-meta">
              <span>{t("mobile.brief_report_scanned", { n: shown.notes_scanned })}</span>
              <span>{t("mobile.brief_report_applied", { n: shown.applied_count })}</span>
              {shown.skipped_count > 0 && <span>{t("mobile.brief_report_skipped", { n: shown.skipped_count })}</span>}
            </div>
            {reportText && <p className="mobile-report-text">{reportText}</p>}
            {reportNotes.length > 0 && (
              <div className="mobile-report-notes">
                {reportNotes.map((n, i) => (
                  <button
                    key={n.note_id ?? `${i}`}
                    type="button"
                    className="mobile-row"
                    disabled={!n.note_id}
                    onClick={() => {
                      if (!n.note_id) return;
                      onClose();
                      onOpenNote(n.note_id);
                    }}
                  >
                    <span className="mobile-row-title">
                      <span>{n.title || t("mobile.queue_untitled")}</span>
                      {n.summary && <small>{n.summary}</small>}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </MobileModal>
  );
}
