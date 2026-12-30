/**
 * Settings › 브리프 · 문구 — 문구 **소스 여럿**을 고른다(PLAN-2026-11-27 B, lib/phraseSources.ts). 소스 = 번들 팩(읽기 전용) · AI 로 만든
 * JSON 팩(읽기 전용) · **문구 노트**(시트 섹션 하나가 문구/출처 표 — 노트처럼 만들고 고친다) · 내 노트 인용.
 * 각 행은 문구 수와 첫 몇 줄을 펼쳐 볼 수 있다(옛 드롭다운은 내용을 못 봤다). 읽기 전용 팩은 **노트로 복제** — 선택이 복제본으로
 * 옮겨 간다(원본은 꺼진 채 목록에 남는다, B 그릴 2026-11-26). 새 문구 노트·AI 생성은 '브리프 문구' 폴더에 노트를 만든다.
 * 노트를 열면 본 창에서 열린다(requestOpenNoteInMain).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSettingsStore } from "../../stores/settings";
import { t } from "../../i18n/t";
import { SectionHeader } from "./SectionHeader";
import { Toggle } from "./Toggle";
import { SettingsExpandButton, useSingleOpen } from "./SettingsExpand";
import { IconAi, IconCode, IconCopy, IconExternalLink, IconPlus, IconQuote, IconSearch } from "../icons";
import { parseAiPhraseItems, loadAllPhrasePacks, type PhraseItem, type PhrasePack } from "../../lib/phrasePacks";
import {
  NOTE_QUOTES_PACK_ID,
  createPhraseNote,
  effectivePhraseSources,
  listPhraseFolderNotes,
  loadNotePhrasePack,
  noteIdOfSource,
  noteSourceId,
} from "../../lib/phraseSources";
import { ModalShell } from "../ModalShell";
import { ensureAiAskGate, useAiStore } from "../../stores/ai";
import { reportFallback } from "../../lib/diag";
import { requestOpenNoteInMain } from "../../lib/openNoteInMain";
import { anchorId } from "./settingsAnchor";
import { InternalNotePicker } from "../attachments/InternalNotePicker";
import "./phraseSources.css";

/** 팩 목록 — 실패해도 노트 소스·내 노트 인용으로 계속 고를 수 있으니 토스트 없이 진단에만 남긴다. */
function loadPacksOrEmpty(): Promise<PhrasePack[]> {
  return loadAllPhrasePacks().catch((e: unknown) => {
    reportFallback("phrase_packs", "load_failed", String((e as { message?: string })?.message ?? e).slice(0, 120));
    return [];
  });
}

interface SourceRow {
  id: string;
  name: string;
  kind: "note-quotes" | "bundled" | "user" | "note";
  /** 문구(내 노트 인용은 없음). null = 아직 읽는 중. */
  items: PhraseItem[] | null;
}

/** 문구 소스 목록 — 브리프 블록 표의 "오늘의 한 문장" 줄을 펼친 자리(PLAN-2026-11-27-brief-blocks-table W2). `disabled` = 그 블록이 꺼짐. */
export function PhraseSourcesPanel({ disabled, disabledReason }: { disabled?: boolean; disabledReason?: string } = {}) {
  const legacyPackId = useSettingsStore((s) => s.phrasePackId);
  const rawSources = useSettingsStore((s) => s.phraseSources);
  const setPhraseSources = useSettingsStore((s) => s.setPhraseSources);
  const aiEnabled = useSettingsStore((s) => s.aiEnabled);
  const selected = useMemo(() => effectivePhraseSources(rawSources, legacyPackId), [rawSources, legacyPackId]);
  const [packs, setPacks] = useState<PhrasePack[]>([]);
  const [notes, setNotes] = useState<Map<string, PhrasePack | null>>(new Map());
  const [folderNoteIds, setFolderNoteIds] = useState<string[]>([]);
  const { open, toggle } = useSingleOpen<string>();
  const [busy, setBusy] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [pickOpen, setPickOpen] = useState(false);

  const reload = useCallback(async () => {
    const [p, inFolder] = await Promise.all([loadPacksOrEmpty(), listPhraseFolderNotes()]);
    setPacks(p);
    setFolderNoteIds(inFolder.map((n) => n.id));
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  // 노트 소스 = 고른 노트 + '브리프 문구' 폴더의 노트. 각각 시트를 읽어 수·미리보기를 얻는다.
  const noteIds = useMemo(
    () => [...new Set([...selected.map(noteIdOfSource).filter((x): x is string => !!x), ...folderNoteIds])],
    [selected, folderNoteIds],
  );
  useEffect(() => {
    let alive = true;
    void Promise.all(noteIds.map(async (id) => [id, await loadNotePhrasePack(id)] as const)).then((pairs) => {
      if (alive) setNotes(new Map(pairs));
    });
    return () => {
      alive = false;
    };
  }, [noteIds]);

  const rows: SourceRow[] = [
    { id: NOTE_QUOTES_PACK_ID, name: t("settings.phrase_pack_note_quotes"), kind: "note-quotes", items: [] },
    ...noteIds.map((id) => {
      const p = notes.get(id);
      return { id: noteSourceId(id), name: p?.name ?? "…", kind: "note" as const, items: notes.has(id) ? (p?.items ?? []) : null };
    }),
    ...packs.map((p) => ({ id: p.id, name: p.name, kind: p.origin === "user" ? ("user" as const) : ("bundled" as const), items: p.items })),
  ];

  const setOn = (id: string, on: boolean) =>
    void setPhraseSources(on ? [...selected.filter((x) => x !== id), id] : selected.filter((x) => x !== id));

  /** 읽기 전용 팩 → 문구 노트. 선택은 원본에서 복제본으로 옮긴다. */
  const duplicate = async (row: SourceRow) => {
    if (busy || !row.items?.length) return;
    setBusy(true);
    try {
      const noteId = await createPhraseNote(row.name, row.items);
      const id = noteSourceId(noteId);
      await setPhraseSources([...selected.filter((x) => x !== row.id), id]);
      await reload();
    } catch { // silent-ok: call() 이 이미 토스트를 띄웠다
      // call() 이 토스트를 띄웠다
    } finally {
      setBusy(false);
    }
  };

  const createBlank = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const noteId = await createPhraseNote(t("settings.phrase_source_new_title"), []);
      await setPhraseSources([...selected, noteSourceId(noteId)]);
      await reload();
      void requestOpenNoteInMain(noteId); // 빈 표 — 바로 채우러 간다
    } catch { // silent-ok: call() 이 이미 토스트를 띄웠다
      // call() 이 토스트를 띄웠다
    } finally {
      setBusy(false);
    }
  };

  const kindLabel = (k: SourceRow["kind"]) =>
    t(k === "note" ? "settings.phrase_source_kind_note" : k === "user" ? "settings.phrase_source_kind_user" : k === "bundled" ? "settings.phrase_source_kind_bundled" : "settings.phrase_source_kind_note_quotes");

  return (
    <>
      <div id={anchorId("phrase_sources")} className="phrase-sources" data-testid="settings-phrase-sources" aria-disabled={disabled || undefined} title={disabled ? disabledReason : undefined}>
        {selected.length === 0 && <div className="phrase-sources-empty">{t("settings.phrase_source_none")}</div>}
        {rows.map((r) => {
          const on = selected.includes(r.id);
          const expanded = open === r.id;
          const count = r.kind === "note-quotes" ? null : r.items === null ? "…" : t("settings.phrase_source_count", { n: r.items.length });
          return (
            <div key={r.id} className="phrase-source" data-testid={`phrase-source-${r.id}`} data-on={on || undefined}>
              <div className="phrase-source-row">
                <Toggle checked={on} onChange={(v) => setOn(r.id, v)} disabled={disabled} aria-label={r.name} data-testid={`phrase-source-toggle-${r.id}`} />
                <SettingsExpandButton className="phrase-source-name" open={expanded} disabled={r.kind === "note-quotes"} onToggle={() => toggle(r.id)}>
                  <span className="phrase-source-title">{r.name}</span>
                </SettingsExpandButton>
                <span className="phrase-source-meta">
                  {kindLabel(r.kind)}
                  {count ? ` · ${count}` : ""}
                </span>
                {(r.kind === "bundled" || r.kind === "user") && (
                  <button type="button" className="btn btn-sm" data-testid={`phrase-source-dup-${r.id}`} disabled={busy || !r.items?.length} onClick={() => void duplicate(r)} title={t("settings.phrase_source_duplicate_hint")}>
                    <IconCopy size={12} aria-hidden />
                    {t("settings.phrase_source_duplicate")}
                  </button>
                )}
                {r.kind === "note" && (
                  <button type="button" className="btn btn-sm" data-testid={`phrase-source-open-${r.id}`} onClick={() => void requestOpenNoteInMain(noteIdOfSource(r.id)!)}>
                    <IconExternalLink size={12} aria-hidden />
                    {t("settings.phrase_source_open")}
                  </button>
                )}
              </div>
              {expanded && (
                <ul className="phrase-source-preview" data-testid={`phrase-source-preview-${r.id}`}>
                  {(r.items ?? []).slice(0, 5).map((it, i) => (
                    <li key={i}>
                      “{it.text}”{it.source ? <span className="phrase-source-by"> — {it.source}</span> : null}
                    </li>
                  ))}
                  {r.items && r.items.length === 0 && <li className="phrase-source-by">{t("settings.phrase_source_empty_sheet")}</li>}
                  {r.items && r.items.length > 5 && <li className="phrase-source-by">{t("settings.phrase_source_more", { n: r.items.length - 5 })}</li>}
                </ul>
              )}
            </div>
          );
        })}
        <div className="phrase-sources-actions">
          <button type="button" className="btn" data-testid="phrase-source-new" disabled={busy || disabled} onClick={() => void createBlank()}>
            <IconPlus size={14} aria-hidden />
            {t("settings.phrase_source_new")}
          </button>
          <button type="button" className="btn" data-testid="phrase-source-pick" disabled={disabled} onClick={() => setPickOpen(true)}>
            <IconSearch size={14} aria-hidden />
            {t("settings.phrase_source_pick")}
          </button>
          {aiEnabled && (
            <button
              type="button"
              className="btn"
              data-testid="settings-phrase-pack-ai-btn"
              disabled={disabled}
              onClick={() => void ensureAiAskGate().then((ok) => ok && setAiOpen(true))}
            >
              <IconAi size={14} aria-hidden />
              {t("settings.phrase_pack_ai_btn")}
            </button>
          )}
        </div>
      </div>
      {pickOpen && (
        <InternalNotePicker
          onCancel={() => setPickOpen(false)}
          onPick={(noteId) => {
            setPickOpen(false);
            setOn(noteSourceId(noteId), true);
          }}
        />
      )}
      {aiOpen && (
        <PhrasePackAiModal
          onClose={() => setAiOpen(false)}
          onSaved={async (noteId) => {
            setAiOpen(false);
            await setPhraseSources([...selected, noteSourceId(noteId)]);
            await reload();
          }}
        />
      )}
    </>
  );
}

const AI_LANG_NAMES: Record<string, string> = { ko: "Korean", en: "English", fr: "French" };
const AI_PHRASE_COUNT = 20;

function buildPhrasePrompt(topic: string, uiLang: string): string {
  const lang = AI_LANG_NAMES[uiLang] ?? "English";
  return [
    "You write one-line header phrases shown at the top of the daily briefing window of a note-taking app.",
    `Topic: ${topic}`,
    `Write ${AI_PHRASE_COUNT} distinct phrases in ${lang}. Each must be a single line under 80 characters, with no numbering and no surrounding quotation marks.`,
    'Answer with ONLY a JSON array and nothing else — no prose, no markdown fence:',
    '[{"text":"the phrase","source":"author or work"}]',
    'Omit "source" entirely when there is no real attribution. Never invent one.',
  ].join("\n");
}

/**
 * Topic → AI → preview → save as a user pack.
 * ponytail: preview is read-only in v1. Per-phrase editing/deleting means an items-state editor
 * plus dirty tracking; the escape hatch already exists — the saved file is plain JSON in
 * phrase_packs/, editable by hand. Add in-modal editing when users actually ask to tweak
 * before saving rather than after.
 */
function PhrasePackAiModal({ onClose, onSaved }: { onClose: () => void; onSaved: (noteId: string) => void }) {
  const uiLang = useSettingsStore((s) => s.uiLang);
  const generateFromPrompt = useAiStore((s) => s.generateFromPrompt);

  const [topic, setTopic] = useState("");
  const [pending, setPending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [items, setItems] = useState<PhraseItem[]>([]);
  const [raw, setRaw] = useState("");
  const [error, setError] = useState<string | null>(null);

  const trimmedTopic = topic.trim();

  const handleGenerate = async () => {
    if (!trimmedTopic || pending) return;
    setPending(true);
    setError(null);
    setItems([]);
    setRaw("");
    try {
      // purpose "json" — 답이 JSON 배열이어야 한다(프로바이더가 JSON 모드를 켠다).
      const out = await generateFromPrompt(buildPhrasePrompt(trimmedTopic, uiLang), null, { purpose: "json" });
      if (!out || !out.trim()) {
        setError(t("settings.phrase_pack_ai_failed"));
        return;
      }
      setRaw(out);
      const parsed = parseAiPhraseItems(out);
      setItems(parsed);
      if (parsed.length === 0) setError(t("settings.phrase_pack_ai_parse_failed"));
    } finally {
      setPending(false);
    }
  };

  const handleSave = async () => {
    if (items.length === 0 || saving) return;
    setSaving(true);
    try {
      // 결과는 문구 노트로 만든다(B4) — 만든 뒤에도 노트처럼 고칠 수 있다. 옛 phrase_pack_save(JSON 팩)는 쓰지 않는다.
      onSaved(await createPhraseNote(trimmedTopic.slice(0, 80), items));
    } catch { // silent-ok: call() 이 이미 토스트를 띄웠다
      /* call() already toasted */
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell
      title={t("settings.phrase_pack_ai_title")}
      onClose={onClose}
      width={520}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: "var(--space-2)" }}>
          <button type="button" className="btn" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            data-testid="settings-phrase-pack-ai-save"
            className="btn btn-primary"
            disabled={items.length === 0 || saving}
            onClick={() => void handleSave()}
          >
            {t("settings.phrase_pack_ai_save")}
          </button>
        </div>
      }
    >
      <p
        style={{
          fontSize: "var(--text-sm)",
          color: "var(--muted)",
          margin: "var(--space-3) 0 var(--space-4)",
          lineHeight: 1.45,
        }}
      >
        {t("settings.phrase_pack_ai_hint", { count: AI_PHRASE_COUNT })}
      </p>
      <div style={{ display: "flex", gap: "var(--space-2)" }}>
        <input
          type="text"
          className="field"
          data-testid="settings-phrase-pack-ai-topic"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void handleGenerate();
            }
          }}
          placeholder={t("settings.phrase_pack_ai_topic_placeholder")}
          aria-label={t("settings.phrase_pack_ai_topic_placeholder")}
          disabled={pending}
          style={{ flex: 1 }}
        />
        <button
          type="button"
          data-testid="settings-phrase-pack-ai-generate"
          className="btn btn-primary"
          style={{ minWidth: 84, whiteSpace: "nowrap" }}
          disabled={pending || !trimmedTopic}
          onClick={() => void handleGenerate()}
        >
          {pending
            ? t("settings.phrase_pack_ai_generating")
            : items.length > 0 || raw
              ? t("settings.phrase_pack_ai_regenerate")
              : t("settings.phrase_pack_ai_generate")}
        </button>
      </div>

      {error && (
        <div
          data-testid="settings-phrase-pack-ai-error"
          style={{ color: "var(--danger)", fontSize: "var(--text-sm)", marginTop: "var(--space-3)" }}
        >
          {error}
        </div>
      )}

      {items.length > 0 && (
        <div style={{ marginTop: "var(--space-4)" }}>
          <SectionHeader
            title={t("settings.phrase_pack_ai_preview", { count: items.length })}
            icon={<IconQuote size={14} strokeWidth={2} />}
          />
          <ul
            className="scroll"
            data-testid="settings-phrase-pack-ai-preview"
            style={{
              listStyle: "none",
              margin: 0,
              padding: "var(--space-2) var(--space-3)",
              maxHeight: 260,
              overflowY: "auto",
              border: "1px solid var(--divider)",
              borderRadius: "var(--radius-md)",
            }}
          >
            {items.map((it, i) => (
              <li
                key={`${i}-${it.text}`}
                style={{
                  padding: "var(--space-2) 0",
                  fontSize: "var(--text-sm)",
                  lineHeight: 1.45,
                }}
              >
                {it.text}
                {it.source && (
                  <span style={{ color: "var(--faint)", marginLeft: 6 }}>— {it.source}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Parse failed but the model did answer — show what it said instead of swallowing it. */}
      {items.length === 0 && raw && (
        <div style={{ marginTop: "var(--space-4)" }}>
          <SectionHeader title={t("settings.phrase_pack_ai_raw")} icon={<IconCode size={14} strokeWidth={2} />} />
          <pre
            className="scroll"
            data-testid="settings-phrase-pack-ai-raw"
            style={{
              margin: 0,
              padding: "var(--space-3)",
              maxHeight: 200,
              overflow: "auto",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              fontSize: "var(--text-xs)",
              color: "var(--muted)",
              border: "1px solid var(--divider)",
              borderRadius: "var(--radius-md)",
            }}
          >
            {raw}
          </pre>
        </div>
      )}
    </ModalShell>
  );
}
