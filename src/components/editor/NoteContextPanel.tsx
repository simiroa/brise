import { useState } from "react";
import { ModalShell } from "../ModalShell";
import { InternalNotePicker } from "../attachments/InternalNotePicker";
import { call } from "../../lib/invoke";
import { t } from "../../i18n/t";
import { formatDateTime } from "../../lib/dateUtils";
import { useSettingsStore } from "../../stores/settings";
import type { UndoReport } from "../../lib/commands.gen";
import { useNoteContext } from "./useNoteContext";

/** 확인·수명 쓰기는 TitleBar 가 이미 들고 있는 useNoteKnowledge 를 그대로 쓴다(두 번째 구현 금지). */
export interface NoteContextActions {
  setVerified: (verified: boolean) => Promise<void>;
  /** 성공 여부 — 실패하면(토스트는 이미 떴다) 대체 노트 고르기를 열지 않는다. */
  setLifecycle: (lifecycle: "draft" | "current" | "past", supersededBy?: string) => Promise<boolean | void>;
}

/** "작성·확인 N개월 전 기준" 용 — 한 달 미만이면 일 단위. */
function agoText(iso: string, lang: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return "";
  const rtf = new Intl.RelativeTimeFormat(lang || "en", { numeric: "auto" });
  const days = Math.floor(ms / 86_400_000);
  return days >= 30 ? rtf.format(-Math.floor(days / 30), "month") : rtf.format(-days, "day");
}

const row = { display: "flex", gap: "var(--space-4)", alignItems: "center", flexWrap: "wrap" } as const;
const label = { minWidth: 72, color: "var(--text-muted)", fontSize: "var(--text-sm)" } as const;

export function NoteContextPanel({ noteId, actions, onClose }: { noteId: string; actions: NoteContextActions; onClose: () => void }) {
  const { ctx, reload } = useNoteContext(noteId);
  const lang = useSettingsStore((s) => s.uiLang);
  const [picker, setPicker] = useState(false);
  const [showView, setShowView] = useState(false);
  const [undoNote, setUndoNote] = useState<string | null>(null);

  const afterWrite = async <T,>(fn: () => Promise<T>): Promise<T> => {
    const r = await fn();
    reload();
    return r;
  };

  const undo = async (runId: string) => {
    setUndoNote(null);
    try {
      const rep = await call<UndoReport>("brain_run_undo", { run_id: runId, note_ids: [noteId] });
      if (rep.undone === 0) setUndoNote(t("noteContext.undo_conflict"));
    } catch {
      // call() 이 토스트를 띄웠다.
    }
    reload();
  };

  const body = !ctx ? (
    <p>{t("noteContext.loading")}</p>
  ) : (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }} data-testid="note-context">
      {ctx.signals.length > 0 && (
        <section aria-label={t("noteContext.signals_title")} style={row} data-testid="nc-signals">
          {ctx.signals.map((s) => (
            <span key={s} className="badge" data-tone="warn">
              {t(`noteContext.signal.${s}`)}
            </span>
          ))}
        </section>
      )}

      <section style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
        <div style={row}>
          <span style={label}>{t("noteContext.row_author")}</span>
          <span data-testid="nc-author">
            {t(`noteContext.author_${ctx.origin.author_kind}`, { model: ctx.origin.model ?? "", name: ctx.origin.generated_by.replace(/^[a-z]+:/, "") })}
          </span>
        </div>
        <div style={row}>
          <span style={label}>{t("noteContext.row_external")}</span>
          <span data-testid="nc-external">{t(`noteContext.external_${ctx.origin.external ?? "none"}`)}</span>
        </div>
        <div style={row}>
          <span style={label}>{t("noteContext.row_verify")}</span>
          <span data-testid="nc-verify">
            {t(`noteContext.trust_${ctx.verification.trust}`)}
            {ctx.verification.verified_at ? ` · ${formatDateTime(ctx.verification.verified_at, lang)}` : ""}
          </span>
          {ctx.verification.changed_since_verify && <span className="badge" data-tone="warn">{t("noteContext.badge_changed")}</span>}
          {ctx.verification.ai_edited_after_verify && <span className="badge" data-tone="warn">{t("noteContext.badge_ai_edited")}</span>}
          {ctx.verification.trust !== "authored" && (
            <button type="button" className="btn btn-sm" data-testid="nc-verify-btn" onClick={() => void afterWrite(() => actions.setVerified(ctx.verification.trust !== "reviewed"))}>
              {ctx.verification.trust === "reviewed" ? t("note.verify_undo") : t("note.verify")}
            </button>
          )}
        </div>
        <div style={row}>
          <span style={label}>{t("noteContext.row_sources")}</span>
          <span data-testid="nc-sources">
            {ctx.origin.source_count === 0 ? t("noteContext.sources_none") : t("noteContext.sources_count", { n: ctx.origin.source_count, u: ctx.origin.source_url_count })}
          </span>
        </div>
        <div style={row}>
          <span style={label}>{t("noteContext.row_basis")}</span>
          <span data-testid="nc-basis">
            {ctx.freshness.basis_at ? t("noteContext.basis_ago", { ago: agoText(ctx.freshness.basis_at, lang) }) : t("noteContext.basis_none")}
          </span>
        </div>
        {/* 수명은 작은 한 줄 — 화면에는 현행/지난 글 둘뿐(저장된 draft 는 현행으로 보인다). */}
        <div style={row}>
          <span style={label}>{t("noteContext.row_lifecycle")}</span>
          {(["current", "past"] as const).map((v) => {
            const on = (ctx.knowledge.lifecycle === "past") === (v === "past");
            return (
              <button
                key={v}
                type="button"
                className="btn btn-sm"
                aria-pressed={on}
                data-testid={`nc-lifecycle-${v}`}
                onClick={() => {
                  if (on) return;
                  void afterWrite(() => actions.setLifecycle(v)).then((ok) => v === "past" && ok !== false && setPicker(true));
                }}
              >
                {t(`noteContext.lifecycle_${v}`)}
              </button>
            );
          })}
          {ctx.knowledge.lifecycle === "past" && (
            <button type="button" className="btn-link" data-testid="nc-superseded-pick" onClick={() => setPicker(true)}>
              {ctx.knowledge.superseded_by_title ? t("noteContext.superseded_to", { title: ctx.knowledge.superseded_by_title }) : t("noteContext.superseded_pick")}
            </button>
          )}
        </div>
      </section>

      <section>
        <h3 style={{ fontSize: "var(--text-md)", margin: 0 }}>{t("noteContext.trace_title")}</h3>
        {ctx.trace.length === 0 ? (
          <p style={{ color: "var(--text-muted)" }}>{t("noteContext.trace_empty")}</p>
        ) : (
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }} data-testid="nc-trace">
            {ctx.trace.map((r, i) => (
              <li key={`${r.at}-${i}`} style={{ ...row, padding: "var(--space-2) 0" }} data-testid="nc-trace-row">
                <span style={{ color: "var(--text-muted)", fontSize: "var(--text-sm)" }}>{formatDateTime(r.at, lang)}</span>
                {r.automation_name && <span className="chip">{r.automation_name}</span>}
                <span>
                  {t(`noteContext.action.${r.action}`)} — {t(`noteContext.reason.${r.reason}`)}
                  {r.n > 1 ? ` ×${r.n}` : ""}
                </span>
                {r.undoable && r.run_id && (
                  <button type="button" className="btn btn-sm" data-testid="nc-undo" onClick={() => void undo(r.run_id as string)}>
                    {t("noteContext.undo")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {undoNote && <p role="status" style={{ color: "var(--danger)" }}>{undoNote}</p>}
      </section>

      <section>
        <div style={row}>
          <h3 style={{ fontSize: "var(--text-md)", margin: 0 }}>{t("noteContext.ai_view_title")}</h3>
          {!ctx.ai_excluded && (
            <button type="button" className="btn-link" data-testid="nc-view-toggle" onClick={() => setShowView((v) => !v)}>
              {showView ? t("noteContext.ai_view_hide") : t("noteContext.ai_view_show")}
            </button>
          )}
        </div>
        {ctx.ai_excluded ? (
          <p data-testid="nc-ai-excluded">{t("noteContext.ai_excluded")}</p>
        ) : (
          <>
            <p style={{ color: "var(--text-muted)", fontSize: "var(--text-sm)" }}>{t("noteContext.ai_view_hint")}</p>
            {showView && (
              <pre data-testid="nc-ai-view" style={{ whiteSpace: "pre-wrap", fontSize: "var(--text-sm)", maxHeight: 260, overflow: "auto" }}>
                {ctx.ai_view}
              </pre>
            )}
          </>
        )}
      </section>
    </div>
  );

  return (
    <>
      <ModalShell title={t("noteContext.title")} onClose={onClose} width={560}>
        {body}
      </ModalShell>
      {picker && (
        <InternalNotePicker
          excludeNoteId={noteId}
          onCancel={() => setPicker(false)}
          onPick={(id) => {
            setPicker(false);
            void afterWrite(() => actions.setLifecycle("past", id));
          }}
        />
      )}
    </>
  );
}
