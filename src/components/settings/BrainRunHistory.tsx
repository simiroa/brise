import { useState } from "react";
import { t } from "../../i18n/t";
import { callSilent, emitNotice } from "../../lib/invoke";
import type { AutomationRunChangesOutput, BrainRun, NoteChange, UndoReport } from "../../lib/commands.gen";
import { NoteChangeList } from "../brain/NoteChangeList";
import { verbHistoryLabel } from "../brain/verbCatalog";
import { Pill } from "../common/Pill";
import { formatDateTime } from "../../lib/dateUtils";
import { useSettingsStore } from "../../stores/settings";

/** 처음에 보이는 실행 수 — 나머지와 변화 없는 실행은 "기록 더 보기" 뒤. */
const VISIBLE_RUNS = 5;

/** 상태 이름 — 정상 완료는 알릴 게 없어 표시하지 않는다. 키는 리터럴로 쓴다(i18n 미사용 키 검사가 동적 키를 못 본다). */
function statusLabel(s: BrainRun["status"]): string | null {
  switch (s) {
    case "running":
      return t("brain.run_status_running");
    case "partial":
      return t("brain.run_status_partial");
    case "failed":
      return t("brain.run_status_failed");
    case "undone":
      return t("brain.run_status_undone");
    case "ok":
      return null;
  }
}

/** 실행한 역할 유형의 이름 — 브레인은 동사 카탈로그(`verbHistoryLabel`)를 우선 쓰고, 수집(`fetch_*`, W6)·질문 답변은 고유 키를 쓴다. */
function runKindLabel(kind: string): string {
  switch (kind) {
    case "report":
      return verbHistoryLabel(kind) ?? t("brain.run_kind_report");
    case "answer":
      return t("roles.kind_answer");
    case "fetch_rss":
      return t("settings.collect_kind_rss");
    case "fetch_web":
      return t("settings.collect_kind_web");
    case "fetch_youtube":
      return t("settings.collect_kind_youtube");
    case "fetch_claude_prompts":
      return t("settings.collect_kind_claude_prompts");
    case "fetch_codex_prompts":
      return t("settings.collect_kind_codex_prompts");
    case "fetch_browser_history":
      return t("settings.collect_kind_browser_history");
    default:
      return verbHistoryLabel(kind) ?? t("brain.run_kind_tidy");
  }
}

// 되돌릴 저널 줄이 남았는가로 판정한다 — applied_count 는 이동·메타만 세서 주제 노트·연결·목차만 쓴 실행, 부분 쓰기 뒤 실패한 실행을 놓친다.
const undoable = (r: BrainRun) => !r.dry_run && r.status !== "running" && r.status !== "undone" && r.pending_undo > 0;

/** 알릴 게 없는 실행 — 정상 끝났고 살펴본 것도 바꾼 것도 없다. */
export function isQuietRun(r: BrainRun): boolean {
  return r.status === "ok" && !r.dry_run && r.applied_count === 0 && r.skipped_count === 0 && r.notes_scanned === 0 && r.pending_undo === 0;
}

function runSummary(r: BrainRun): string {
  if (isQuietRun(r)) return t("brain.run_quiet");
  // 보고서의 applied_count 는 그 보고서가 요약한 정돈의 적용 수다 — 보고서 자신이 옮긴 게 아니다.
  if (r.automation_kind === "report") return t("brain.run_report_written");
  // 빈 노트 휴지통처럼 applied_count 에 안 잡히는 일도 저널에는 남는다.
  const applied = Math.max(r.applied_count, r.pending_undo);
  const parts = [applied > 0 ? t("brain.run_applied", { n: applied }) : t("brain.run_scanned", { n: r.notes_scanned })];
  if (r.skipped_count > 0) parts.push(t("brain.run_skipped", { n: r.skipped_count }));
  if (r.ai_calls > 0) parts.push(t("brain.run_calls", { n: r.ai_calls }));
  return parts.join(" · ");
}

/** 정돈 기록 — 알릴 게 있는 최근 실행만 한 줄씩. "이 실행 되돌리기"는 한 번 더 확인한 뒤 저널을 거꾸로 돌린다. */
export function BrainRunHistory({
  runs,
  onUndo,
}: {
  runs: BrainRun[];
  onUndo: (runId: string, noteIds?: string[]) => Promise<UndoReport | null>;
}) {
  const [all, setAll] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  // 펼친 실행의 노트별 변경 — 펼칠 때 저널을 한 번 읽고, 노트 되돌리기 뒤 다시 읽는다.
  const [openRun, setOpenRun] = useState<string | null>(null);
  const [changes, setChanges] = useState<NoteChange[]>([]);
  const [busy, setBusy] = useState(false);

  const loadChanges = async (runId: string) => {
    try {
      const r = await callSilent<AutomationRunChangesOutput>("automation_run_changes", { run_id: runId });
      setChanges(r?.changes ?? []);
    } catch {
      // silent-ok: callSilent 가 진단을 남겼다 — 목록은 빈 채로 둔다.
      setChanges([]);
    }
  };
  const toggle = (runId: string) => {
    if (openRun === runId) return setOpenRun(null);
    setOpenRun(runId);
    setChanges([]);
    void loadChanges(runId);
  };
  const undoNote = async (c: NoteChange) => {
    setBusy(true);
    try {
      const rep = await onUndo(c.run_id, [c.note_id]);
      if (rep) {
        emitNotice(t("brain.run_undo_done", { n: rep.undone }));
        const left = rep.skipped.length; // 충돌·복원 불가·되돌릴 수 없음 전부(레드팀 U1)
        if (left > 0) emitNotice(t("brain.run_undo_skipped", { n: left }));
      }
      await loadChanges(c.run_id);
    } finally {
      setBusy(false);
    }
  };

  if (runs.length === 0) {
    return (
      <p data-testid="brain-history-empty" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)" }}>
        {t("brain.history_empty")}
      </p>
    );
  }

  const undo = async (id: string) => {
    setConfirming(null);
    const rep = await onUndo(id);
    if (!rep) return; // call() 이 토스트를 띄웠다
    emitNotice(t("brain.run_undo_done", { n: rep.undone }));
    const left = rep.skipped.length; // 충돌·복원 불가·되돌릴 수 없음 전부(레드팀 U1)
    if (left > 0) emitNotice(t("brain.run_undo_skipped", { n: left }));
  };

  const shown = all ? runs : runs.filter((r) => !isQuietRun(r)).slice(0, VISIBLE_RUNS);
  const hidden = runs.length - shown.length;

  return (
    <>
      {shown.length === 0 && (
        <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)" }} data-testid="brain-history-quiet">
          {t("brain.history_quiet")}
        </p>
      )}
      <ul data-testid="brain-history" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
        {shown.map((r) => {
          const status = statusLabel(r.status);
          return (
            <li key={r.id} data-testid="brain-run" data-run-id={r.id} title={r.model_used ?? undefined} style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", minHeight: 28 }}>
                <span style={{ fontSize: "var(--text-sm)", minWidth: 0, flex: 1 }}>
                  <span style={{ color: "var(--muted)" }}>
                    {formatDateTime(r.started_at, useSettingsStore.getState().uiLang, { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })} · {runKindLabel(r.automation_kind)} ·{" "}
                  </span>
                  {runSummary(r)}
                </span>
                {status && <Pill tone={r.status === "failed" ? "soft" : "muted"}>{status}</Pill>}
                {r.dry_run && <Pill tone="soft">{t("brain.run_dry")}</Pill>}
                {!r.dry_run && r.pending_undo > 0 && (
                  <button type="button" className="btn btn--sm" data-testid="brain-run-expand" aria-expanded={openRun === r.id} onClick={() => toggle(r.id)}>
                    {t("brain.run_changes")}
                  </button>
                )}
                {undoable(r) && (
                  <button type="button" className="btn btn--sm" data-testid="brain-run-undo" onClick={() => setConfirming(r.id)}>
                    {t("brain.run_undo")}
                  </button>
                )}
              </div>
              {r.error_code && (
                <span data-testid="brain-run-error" style={{ fontSize: "var(--text-sm)", color: "var(--muted)" }}>
                  {t("brain.run_error", { code: r.error_code })}
                </span>
              )}
              {openRun === r.id && <NoteChangeList changes={changes} onUndo={(c) => void undoNote(c)} busy={busy} />}
              {confirming === r.id && (
                <div role="alertdialog" data-testid="brain-run-undo-confirm" style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
                  <span style={{ fontSize: "var(--text-sm)", color: "var(--muted)" }}>{t("brain.run_undo_confirm")}</span>
                  <button type="button" className="btn btn--sm btn--danger" data-testid="brain-run-undo-yes" onClick={() => void undo(r.id)}>
                    {t("brain.run_undo")}
                  </button>
                  <button type="button" className="btn btn--sm" onClick={() => setConfirming(null)}>
                    {t("common.cancel")}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {(hidden > 0 || all) && (
        <button type="button" className="btn btn--sm" style={{ marginTop: "var(--space-3)" }} data-testid="brain-history-more" onClick={() => setAll(!all)}>
          {all ? t("brain.history_less") : t("brain.history_more", { n: hidden })}
        </button>
      )}
    </>
  );
}
