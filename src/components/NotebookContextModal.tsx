import { useEffect, useState } from "react";
import { ModalShell } from "./ModalShell";
import { call, callSilent } from "../lib/invoke";
import { folderDisplayName } from "../lib/folderScope";
import { t } from "../i18n/t";
import type { NotebookContext } from "../lib/commands.gen";

const SECTIONS = ["me", "standards", "ongoing"] as const;

/**
 * "AI 가 기억하는 것" 한 화면(장기 유지 L4·GRILL R9) — 노트북 맥락 세 칸(편집) + 확정된 결정·폴더 지침·위키 목차(모아 보기).
 * 설명 문장 없이 구역으로만 나눈다(R7). 칸은 포커스를 잃을 때 저장 — 쓰기는 사람만(notebook_context_set).
 * 열 곳: 챗 메뉴·설정 › 챗 기억. `onOpenNote` 가 없으면(설정 창) 결정·목차는 이름만 보인다.
 */
export function NotebookContextModal({ onClose, onOpenNote }: { onClose: () => void; onOpenNote?: (noteId: string) => void }) {
  const [ctx, setCtx] = useState<NotebookContext | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});

  useEffect(() => {
    let alive = true;
    void callSilent<NotebookContext>("notebook_context_get", {})
      .then((c) => {
        if (!alive || !c) return;
        setCtx(c);
        setDraft(Object.fromEntries(c.sections.map((s) => [s.section, s.body])));
      })
      .catch(() => {
        // silent-ok: callSilent 가 진단을 남겼다 — 빈 칸으로 열린다.
      });
    return () => {
      alive = false;
    };
  }, []);

  const save = async (section: string) => {
    const body = draft[section] ?? "";
    if (body === (ctx?.sections.find((s) => s.section === section)?.body ?? "")) return;
    try {
      setCtx(await call<NotebookContext>("notebook_context_set", { section, body }));
    } catch {
      // call() 이 토스트 — 칸에는 쓴 글이 남아 다시 저장할 수 있다.
    }
  };

  const open = (id: string) => {
    onOpenNote?.(id);
    onClose();
  };

  return (
    <ModalShell title={t("settings.context_title")} onClose={onClose} width={560}>
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }} data-testid="notebook-context">
        {SECTIONS.map((key) => (
          <label key={key} style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
            <span style={{ fontSize: "var(--text-xs)", color: "var(--muted)" }}>{t(`settings.context_section_${key}`)}</span>
            <textarea
              data-testid={`context-${key}`}
              className="field"
              rows={3}
              style={{ resize: "vertical", minHeight: 60, fontFamily: "inherit" }}
              value={draft[key] ?? ""}
              onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
              onBlur={() => void save(key)}
            />
          </label>
        ))}
        {ctx && ctx.decisions.length > 0 && (
          <section data-testid="context-decisions">
            <div style={{ fontSize: "var(--text-xs)", color: "var(--muted)", marginBottom: "var(--space-1)" }}>{t("settings.context_decisions")}</div>
            {ctx.decisions.map((d) => (
              <button key={d.id} type="button" className="menu-row menu-item" disabled={!onOpenNote} onClick={() => open(d.id)}>
                {d.name}
              </button>
            ))}
          </section>
        )}
        {ctx && ctx.rule_folders.length > 0 && (
          <section data-testid="context-rule-folders">
            <div style={{ fontSize: "var(--text-xs)", color: "var(--muted)", marginBottom: "var(--space-1)" }}>{t("settings.context_rule_folders")}</div>
            {ctx.rule_folders.map((f) => (
              <div key={f.id} className="menu-row">
                {folderDisplayName(f)}
              </div>
            ))}
          </section>
        )}
        {ctx?.wiki_index_note_id && onOpenNote && (
          <button type="button" className="menu-row menu-item" data-testid="context-wiki-index" onClick={() => open(ctx.wiki_index_note_id as string)}>
            {t("settings.context_wiki_index")}
          </button>
        )}
      </div>
    </ModalShell>
  );
}
