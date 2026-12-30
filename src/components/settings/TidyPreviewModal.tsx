import { useEffect, useState } from "react";
import { ModalShell } from "../ModalShell";
import { call, callSilent, emitNotice } from "../../lib/invoke";
import { requestOpenNoteInMain } from "../../lib/openNoteInMain";
import { t } from "../../i18n/t";
import type { TidyApplyResult, TidyPreview, TidyPreviewItem, UndoReport } from "../../lib/commands.gen";

/** 미리보기가 도는 동안 다시 읽는 간격(ms). ponytail: 짧은 폴링 — 미리보기는 최대 10개라 몇 초면 끝난다. 길어지면 `brain-run-finished` 를 듣는다. */
const POLL_MS = 1500;

// 키는 리터럴로 쓴다(i18n 미사용 키 검사가 동적 키를 못 본다).
const REASON: Record<string, string> = {
  unsettled: "tidyPreview.reason_unsettled",
  empty_body: "tidyPreview.reason_empty_body",
  empty_hold: "tidyPreview.reason_empty_hold",
  duplicate_twin: "tidyPreview.reason_duplicate_twin",
  invalid_output: "tidyPreview.reason_invalid_output",
  not_reached: "tidyPreview.reason_not_reached",
  decision_note: "tidyPreview.hold_decision_note",
  role_trial: "tidyPreview.hold_role_trial",
  grade_review: "tidyPreview.hold_grade_review",
  changed: "tidyPreview.skip_changed",
  excluded: "tidyPreview.skip_excluded",
  held: "tidyPreview.skip_held",
  not_in_plan: "tidyPreview.skip_changed",
};
const reasonText = (code: string) => (REASON[code] ? t(REASON[code]) : code);

function Change({ label, before, after }: { label: string; before: string; after: string | null }) {
  if (after === null || after === before) return null;
  return (
    <div style={{ fontSize: "var(--text-sm)" }}>
      <span style={{ color: "var(--muted)" }}>{label} </span>
      {before || "—"} → <strong>{after}</strong>
    </div>
  );
}

/**
 * 첫 정돈 변경 미리보기(PLAN-2026-12-14-brain-reuse W2) — dry 실행의 계획을 노트마다 전→후로 보이고, 고른 항목만 `brain_tidy_apply` 로 적용한다.
 * 적용 뒤 = 적용·건너뜀·실패 수 · 노트 열기 · 되돌리기(`brain_run_undo`). [앞으로 자동 정돈 켜기]는 따로 고르는 선택이다.
 */
export function TidyPreviewModal({
  runId,
  autoOn,
  onEnableAuto,
  onUndo,
  onClose,
}: {
  runId: string;
  /** 자동 정돈이 이미 켜져 있다(정돈 액션이 켜짐이고 '직접'이 아님 — 처음 시작은 '직접'으로 선다, W5). */
  autoOn: boolean;
  onEnableAuto: () => Promise<boolean>;
  onUndo: (runId: string) => Promise<UndoReport | null>;
  onClose: () => void;
}) {
  const [view, setView] = useState<TidyPreview | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TidyApplyResult | null>(null);
  const [undone, setUndone] = useState(false);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const v = await callSilent<TidyPreview>("brain_tidy_preview_get", { run_id: runId });
        if (!alive) return;
        setView(v);
        if (v.status === "running") timer = setTimeout(() => void load(), POLL_MS);
      } catch {
        if (alive) setLoadError(true);
      }
    };
    void load();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [runId]);

  const selectable = (it: TidyPreviewItem) => !it.hold && !it.stale;
  const chosen = (view?.items ?? []).filter((it) => selectable(it) && !unchecked.has(it.note_id)).map((it) => it.note_id);
  const toggle = (id: string) =>
    setUnchecked((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const apply = async () => {
    setBusy(true);
    try {
      setResult(await call<TidyApplyResult>("brain_tidy_apply", { run_id: runId, item_ids: chosen }));
    } catch {
      // call() 이 토스트 — 창은 남기고 다시 누를 수 있다(만료·이중 적용이면 서버가 다시 거절한다).
    } finally {
      setBusy(false);
    }
  };

  const undo = async () => {
    if (!result) return;
    setBusy(true);
    const rep = await onUndo(result.run_id);
    setBusy(false);
    if (!rep) return;
    emitNotice(t("brain.run_undo_done", { n: rep.undone }));
    if (rep.skipped.length > 0) emitNotice(t("brain.run_undo_skipped", { n: rep.skipped.length }));
    setUndone(true);
  };

  const autoRow = !autoOn && (
    <button type="button" className="btn" data-testid="tidy-preview-auto-on" disabled={busy} onClick={() => void onEnableAuto()}>
      {t("tidyPreview.auto_on")}
    </button>
  );

  if (result) {
    const appliedIds = chosen.filter((id) => !result.skipped.some((s) => s.note_id === id));
    const titleOf = (id: string) => view?.items.find((it) => it.note_id === id)?.title || t("tidyPreview.untitled");
    return (
      <ModalShell title={t("tidyPreview.title")} onClose={onClose} width={520} busy={busy}>
        <div data-testid="tidy-preview-result" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
          <p style={{ margin: 0, fontSize: "var(--text-sm)" }}>{t("tidyPreview.result", { applied: result.applied, skipped: result.skipped.length, failed: result.failed })}</p>
          {result.applied > 0 && (
            <ul style={{ margin: 0, paddingLeft: "var(--space-4)", fontSize: "var(--text-sm)" }}>
              {appliedIds.map((id) => (
                <li key={id}>
                  {titleOf(id)}{" "}
                  <button type="button" className="btn btn--sm" data-testid="tidy-preview-open" onClick={() => void requestOpenNoteInMain(id)}>
                    {t("tidyPreview.open")}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {result.skipped.map((s) => (
            <div key={s.note_id} style={{ fontSize: "var(--text-sm)", color: "var(--muted)" }}>
              {titleOf(s.note_id)} — {reasonText(s.reason)}
            </div>
          ))}
          <div style={{ display: "flex", gap: "var(--space-2)", justifyContent: "flex-end", flexWrap: "wrap" }}>
            {autoRow}
            {result.applied > 0 && !undone && (
              <button type="button" className="btn" data-testid="tidy-preview-undo" disabled={busy} onClick={() => void undo()}>
                {t("tidyPreview.undo")}
              </button>
            )}
            <button type="button" className="btn btn-primary" onClick={onClose}>
              {t("tidyPreview.close")}
            </button>
          </div>
        </div>
      </ModalShell>
    );
  }

  const running = !view || view.status === "running";
  const blocked = view?.expired || !!view?.applied_run_id || (view != null && view.status === "failed");
  return (
    <ModalShell
      title={t("tidyPreview.title")}
      onClose={onClose}
      width={560}
      busy={busy}
      footer={
        <div style={{ display: "flex", gap: "var(--space-2)", justifyContent: "flex-end" }}>
          <button type="button" className="btn" data-testid="tidy-preview-cancel" onClick={onClose}>
            {t("tidyPreview.cancel")}
          </button>
          <button type="button" className="btn btn-primary" data-testid="tidy-preview-apply" disabled={busy || running || blocked || chosen.length === 0} onClick={() => void apply()}>
            {t("tidyPreview.apply", { n: chosen.length })}
          </button>
        </div>
      }
    >
      <div data-testid="tidy-preview" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
        {loadError ? (
          <p role="alert" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--danger)" }}>{t("tidyPreview.load_failed")}</p>
        ) : running ? (
          <p data-testid="tidy-preview-running" style={{ margin: 0, fontSize: "var(--text-sm)" }}>{t("tidyPreview.running")}</p>
        ) : (
          <>
            <p data-testid="tidy-preview-cost" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)" }}>
              {t("tidyPreview.cost", { n: view.ai_calls })}
            </p>
            {view.status === "failed" && <p role="alert" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--danger)" }}>{t("tidyPreview.failed")}</p>}
            {view.expired && <p role="alert" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--danger)" }}>{t("tidyPreview.expired")}</p>}
            {view.applied_run_id && <p role="alert" style={{ margin: 0, fontSize: "var(--text-sm)" }}>{t("tidyPreview.applied_once")}</p>}
            <p style={{ margin: 0, fontSize: "var(--text-sm)" }}>{view.items.length ? t("tidyPreview.count", { n: view.items.length }) : t("tidyPreview.none")}</p>
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
              {view.items.map((it) => {
                const can = selectable(it);
                const note = it.hold ? reasonText(it.hold) : it.stale ? t("tidyPreview.stale") : null;
                return (
                  <li key={it.note_id} data-testid="tidy-preview-item" style={{ display: "flex", gap: "var(--space-2)", alignItems: "flex-start" }}>
                    <input
                      type="checkbox"
                      aria-label={it.title || t("tidyPreview.untitled")}
                      data-testid={`tidy-preview-check-${it.note_id}`}
                      checked={can && !unchecked.has(it.note_id)}
                      disabled={!can || busy}
                      onChange={() => toggle(it.note_id)}
                      style={{ marginTop: "var(--space-1)" }}
                    />
                    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)", minWidth: 0 }}>
                      <span style={{ fontWeight: 600 }}>{it.title || t("tidyPreview.untitled")}</span>
                      <Change label={t("tidyPreview.folder")} before={it.folder_before} after={it.folder_after} />
                      <Change label={t("tidyPreview.tags")} before={it.tags_before.join(", ")} after={it.tags_after.length ? it.tags_after.join(", ") : null} />
                      <Change label={t("tidyPreview.date")} before={it.date_before ?? ""} after={it.date_after} />
                      <Change label={t("tidyPreview.region")} before={it.region_before ?? ""} after={it.region_after} />
                      {it.role && <span style={{ fontSize: "var(--text-xs)", color: "var(--muted)" }}>{t("tidyPreview.role", { name: it.role })}</span>}
                      {it.topic_hint && <span style={{ fontSize: "var(--text-xs)", color: "var(--muted)" }}>{t("tidyPreview.topic", { name: it.topic_hint })}</span>}
                      {note && <span style={{ fontSize: "var(--text-xs)", color: "var(--muted)" }}>{note}</span>}
                    </div>
                  </li>
                );
              })}
            </ul>
            {view.excluded.length > 0 && (
              <details data-testid="tidy-preview-excluded">
                <summary style={{ fontSize: "var(--text-sm)" }}>{t("tidyPreview.excluded", { n: view.excluded.length })}</summary>
                {view.excluded.map((e) => (
                  <div key={e.note_id} style={{ fontSize: "var(--text-sm)", color: "var(--muted)" }}>
                    {e.title || t("tidyPreview.untitled")} — {reasonText(e.reason)}
                  </div>
                ))}
              </details>
            )}
          </>
        )}
      </div>
    </ModalShell>
  );
}
