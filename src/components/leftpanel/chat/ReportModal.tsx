import { Suspense, useEffect, useState } from "react";
import { joinSectionsText } from "../../../lib/sectionPlainText";
import { call, callSilent, emitNotice } from "../../../lib/invoke";
import { acceptMerge as acceptMergeAction, acceptRule as acceptRuleAction, dismissRule as dismissRuleAction, markReviewDone } from "../../../lib/brainProposalActions";
import { t } from "../../../i18n/t";
import { ModalShell } from "../../ModalShell";
import { PromptDialog } from "../../PromptDialog";
import { IconCheck, IconClose } from "../../icons";
import { LazyChatMarkdown } from "../../../lazySurfaces";
import { isBrowser } from "../../../lib/env";
import { BrainSummaryChips } from "../../brain/BrainSummaryChips";
import type { BrainRun, BrainSummary, NoteDetail, UndoReport } from "../../../lib/commands.gen";

/**
 * 보고서 모달(PLAN-2026-10-30 W6, GRILL Q3) — 챗 배달 카드를 누르면 연다. 본문은 기록 폴더의 보고서 노트(원본)를
 * 읽기 전용으로 그리고(W1 렌더), 데이터는 `brain_run_get`(report) — 새 저장소 없음.
 * 동작: 상태 바꾸기(보고서 노트 확인함 ↔ 해제) · 노트로 열기 · 이어 묻기 · 이 정돈 되돌리기(`brain_run_undo`).
 * 되돌려도 보고서 노트는 지우지 않는다 — 무엇이 있었는지의 기록이다(Rust spec brain_run_undo 참고).
 */
export function ReportModal({
  runId,
  noteId,
  onClose,
  onOpenNote,
  onFollowup,
  extraActions,
}: {
  runId: string;
  noteId: string;
  onClose: () => void;
  onOpenNote: (noteId: string) => void;
  /** 이어 묻기 — 보고서 노트를 컨텍스트로 붙여 입력창으로. */
  onFollowup: (noteId: string, title: string) => void;
  /** W7 의 "지침에 추가" 같은 보고서별 동작. */
  extraActions?: React.ReactNode;
}) {
  const [note, setNote] = useState<NoteDetail | null>(null);
  const [run, setRun] = useState<BrainRun | null>(null);
  const [busy, setBusy] = useState(false);
  const [suggestionGone, setSuggestionGone] = useState(false);
  // 합치기 칩(L7) — 누른 쌍(keep:drop)은 숨긴다.
  const [mergedPairs, setMergedPairs] = useState<string[]>([]);
  // [확인]한 확인 필요 노트(L10 ③) — 숨긴다.
  const [reviewed, setReviewed] = useState<string[]>([]);
  // 폰(원격 HTTP) — 오늘 할 일·[확인]만. 합치기·정돈 되돌리기·지침 추가는 http:false 라 칩을 그리지 않는다(L10 ⑤).
  const remote = isBrowser();

  useEffect(() => {
    let alive = true;
    void callSilent<NoteDetail>("note_get", { id: noteId })
      .then((n) => alive && setNote(n))
      .catch(() => {
        // silent-ok: 진단은 callSilent 가 남겼다 — 노트가 지워졌으면 본문 자리에 안내 한 줄.
      });
    void callSilent<BrainRun>("brain_run_get", { run_id: runId })
      .then((r) => alive && setRun(r))
      .catch(() => {
        // silent-ok: 위와 같다 — 되돌리기 버튼만 숨는다.
      });
    return () => {
      alive = false;
    };
  }, [noteId, runId]);

  const body = note ? joinSectionsText(note.sections) : "";
  const tidyRuns: string[] = remote ? [] : Array.isArray((run?.report as { tidy_run_ids?: unknown })?.tidy_run_ids)
    ? ((run!.report as { tidy_run_ids: string[] }).tidy_run_ids)
    : [];
  const done = note?.note.status === "done";
  // 반복 교정 지침 제안(W7) — 보고서당 최대 1. 수락 = 폴더 rules 한 줄(+되돌리기), 무시 = 새 근거 전 재제안 없음.
  const sg = remote ? undefined : (run?.report as { suggestion?: { key: string; folder_id: string; reason: string; line: string } | null } | undefined)?.suggestion;

  // 처리 동작은 브리프 제안 덱과 같은 관문(lib/brainProposalActions) — 여기서는 성공했을 때 칩을 치우기만 한다.
  const acceptRule = async () => {
    if (!sg) return;
    if (await acceptRuleAction(sg)) setSuggestionGone(true);
  };

  const dismissRule = async () => {
    if (!sg) return;
    setSuggestionGone(true);
    await dismissRuleAction(sg.key);
  };

  // 병합 제안(장기 유지 L7) — 승인 칩 [합치기] 한 번 = brain_topic_merge(+되돌리기 토스트 = 그 실행 되돌리기).
  type MergeSuggestion = { keep_id: string; keep_title: string; drop_id: string; drop_title: string };
  const merges = (remote ? [] : ((run?.report as { merge_suggestions?: MergeSuggestion[] } | undefined)?.merge_suggestions ?? [])).filter(
    (m) => !mergedPairs.includes(`${m.keep_id}:${m.drop_id}`),
  );
  const acceptMerge = async (m: MergeSuggestion) => {
    if (await acceptMergeAction(m.keep_id, m.drop_id)) setMergedPairs((p) => [...p, `${m.keep_id}:${m.drop_id}`]);
  };

  // 오늘 할 일(L10 ⓪) — 보고서 맨 위 3줄. 나머지 본문은 접는다(배치로 읽히게, R7).
  const report = run?.report as { today?: { kind: string; text: string }[]; needs_review?: { id: string; title: string }[]; revisit?: { note_id: string; title: string; reason: string }[] } | undefined;
  // 다시 볼 기록(W4) — 발행 때 저장된 최대 3줄. 옛 형식 보고서(필드 없음)·빈 목록이면 구역 자체를 그리지 않는다.
  const revisit = report?.revisit ?? [];
  const today = report?.today ?? [];
  const reviews = (report?.needs_review ?? []).filter((r) => !reviewed.includes(r.id));
  const markReviewed = async (id: string) => {
    if (await markReviewDone(id)) setReviewed((x) => [...x, id]);
  };

  // 정리 요청(W4) — 확인·지침·합치기를 한 묶음으로. 접지 않는다: 확인 필요 노트도 같은 줄에 그대로 보인다.
  const maintenanceCount = reviews.length + merges.length + (sg && !suggestionGone ? 1 : 0);

  const toggleStatus = async () => {
    if (!note) return;
    const next = done ? null : "done";
    try {
      await call("note_set_status", { id: noteId, status: next });
      setNote({ ...note, note: { ...note.note, status: next } });
    } catch {
      // call() 이 토스트를 띄웠다 — 화면은 바꾸지 않았다.
    }
  };

  const [confirmUndo, setConfirmUndo] = useState(false); // window.confirm 대신 PromptDialog(감사 D7)
  const undoTidy = async () => {
    if (busy || tidyRuns.length === 0) return;
    setBusy(true);
    let undone = 0;
    let conflicts = 0;
    try {
      for (const id of tidyRuns) {
        const r = await call<UndoReport>("brain_run_undo", { run_id: id });
        undone += r.undone;
        conflicts += r.conflicts;
      }
      emitNotice(t("search.chat_report_undone", { n: undone, c: conflicts }));
    } catch {
      // call() 이 토스트 — 앞서 되돌린 실행은 그대로 되돌려진 상태다(저널 단위로 멱등).
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
    <ModalShell title={note?.note.title ?? t("search.chat_report_title")} onClose={onClose} width={560} busy={busy}>
      <div data-testid="chat-report-modal" style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
        {revisit.length > 0 ? (
          <div data-testid="chat-report-revisit" style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
            <div style={{ fontSize: "var(--text-xs)", color: "var(--muted)" }}>{t("search.chat_report_revisit")}</div>
            {revisit.map((r) => (
              <div key={r.note_id} data-testid="chat-report-revisit-row" data-reason={r.reason} style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", fontSize: "var(--text-sm)" }}>
                <button type="button" className="btn-link" style={{ flex: 1, minWidth: 0, textAlign: "left" }} onClick={() => { onClose(); onOpenNote(r.note_id); }}>
                  {r.title}
                </button>
                <span style={{ fontSize: "var(--text-xs)", color: "var(--muted)" }}>{t(r.reason === "open_item" ? "search.chat_report_revisit_open_item" : "search.chat_report_revisit_related")}</span>
              </div>
            ))}
          </div>
        ) : null}
        <BrainSummaryChips summary={(run?.report as { counts?: Partial<BrainSummary> } | undefined)?.counts} testId="chat-report-modal-chips" />
        {today.length > 0 ? (
          <div data-testid="chat-report-today" style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
            {today.map((it) => (
              <div key={it.kind} data-kind={it.kind} style={{ fontSize: "var(--text-sm)" }}>
                {it.text}
              </div>
            ))}
          </div>
        ) : null}
        {maintenanceCount > 0 ? (
          <div data-testid="chat-report-maintenance" style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
            <div style={{ fontSize: "var(--text-xs)", color: "var(--muted)" }}>{t("search.chat_report_maintenance", { n: maintenanceCount })}</div>
            {reviews.map((r) => (
              <div key={r.id} data-testid="chat-report-review" style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", fontSize: "var(--text-sm)", color: "var(--muted)" }}>
                <button type="button" className="btn-link" style={{ flex: 1, minWidth: 0, textAlign: "left" }} onClick={() => { onClose(); onOpenNote(r.id); }}>
                  {r.title}
                </button>
                <button type="button" className="btn btn--sm" data-testid="chat-review-done" onClick={() => void markReviewed(r.id)}>
                  {t("search.chat_review_done")}
                </button>
              </div>
            ))}
        {sg && !suggestionGone ? (
          <div data-testid="chat-report-suggestion" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-2)", fontSize: "var(--text-sm)", color: "var(--muted)" }}>
            <span style={{ flex: 1, minWidth: 0 }} title={t("search.chat_rule_suggest_tip")}>{t("search.chat_rule_suggest", { line: sg.line })}</span>
            <button type="button" className="icon-btn icon-btn--sm" data-testid="chat-rule-add" aria-label={t("search.chat_rule_add")} title={t("search.chat_rule_add")} onClick={() => void acceptRule()}>
              <IconCheck size={14} strokeWidth={2} />
            </button>
            <button type="button" className="icon-btn icon-btn--sm" data-testid="chat-rule-dismiss" aria-label={t("search.chat_rule_dismiss")} title={t("search.chat_rule_dismiss")} onClick={() => void dismissRule()}>
              <IconClose size={14} strokeWidth={2} />
            </button>
          </div>
        ) : null}
        {merges.map((m) => (
          <div key={`${m.keep_id}:${m.drop_id}`} data-testid="chat-report-merge" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-2)", fontSize: "var(--text-sm)", color: "var(--muted)" }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              {m.keep_title} ← {m.drop_title}
            </span>
            <button type="button" className="btn btn--sm" data-testid="chat-merge-accept" onClick={() => void acceptMerge(m)}>
              {t("search.chat_merge")}
            </button>
          </div>
        ))}
          </div>
        ) : null}
        {/* 본문은 정리 요청 아래 — 펼친 본문(최대 60vh)이 확인 필요 건을 화면 밖으로 밀지 않게. */}
        <details open={today.length === 0} data-testid="chat-report-body">
          <summary style={{ fontSize: "var(--text-xs)", color: "var(--muted)", cursor: "pointer" }}>{t("search.chat_report_details")}</summary>
          <div style={{ maxHeight: "60vh", overflowY: "auto" }}>
            {note ? (
              <Suspense fallback={<span className="chat-msg__plain">{body}</span>}>
                <LazyChatMarkdown text={body} onOpenNote={(id) => { onClose(); onOpenNote(id); }} />
              </Suspense>
            ) : null}
          </div>
        </details>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}>
          <button type="button" className="btn btn--sm" data-testid="chat-report-status" disabled={!note} onClick={() => void toggleStatus()}>
            {t(done ? "search.chat_report_mark_open" : "search.chat_report_mark_done")}
          </button>
          {extraActions}
          <button type="button" className="btn btn--sm" data-testid="chat-report-open" onClick={() => { onClose(); onOpenNote(noteId); }}>
            {t("search.chat_open_note")}
          </button>
          <button
            type="button"
            className="btn btn--sm"
            data-testid="chat-report-followup"
            onClick={() => { onClose(); onFollowup(noteId, note?.note.title ?? ""); }}
          >
            {t("search.chat_report_followup")}
          </button>
          {tidyRuns.length > 0 ? (
            <button type="button" className="btn btn--sm" data-testid="chat-report-undo" disabled={busy} style={{ color: "var(--danger)" }} onClick={() => setConfirmUndo(true)}>
              {t("search.chat_report_undo")}
            </button>
          ) : null}
        </div>
      </div>
    </ModalShell>
    {confirmUndo && (
      <PromptDialog
        title={t("search.chat_report_undo_confirm")}
        mode="confirm"
        danger
        confirmLabel={t("search.chat_report_undo")}
        onCancel={() => setConfirmUndo(false)}
        onSubmit={() => {
          setConfirmUndo(false);
          void undoTidy();
        }}
      />
    )}
    </>
  );
}
