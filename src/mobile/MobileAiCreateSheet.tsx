import "../styles/mobileChat.css";
import { useEffect, useRef, useState } from "react";
import { SectionBody } from "../components/preview/SectionBody";
import { t } from "../i18n/t";
import { emitNotice } from "../lib/invoke";
import { useSettingsStore } from "../stores/settings";
import { useWorkspacesStore } from "../stores/workspaces";
import {
  cancelAiCreateRequest,
  generateAiNoteSections,
  saveGeneratedAiNote,
  type AiCreateKind,
  type GeneratedSection,
} from "./mobileAiCreate";
import { MobileModal } from "./MobileModal";
import { newUuid } from "./syncQueue";
import { useMobileAiAvailability } from "./useMobileAiAvailability";

const ALL_KINDS: AiCreateKind[] = ["text", "diagram", "sheet"];

const QUICK_PROMPTS: { id: string; labelKey: string; kinds: AiCreateKind[] }[] = [
  { id: "plan", labelKey: "mobile.ai_create_preset_plan", kinds: ["text", "diagram", "sheet"] },
  { id: "map", labelKey: "mobile.ai_create_preset_map", kinds: ["text", "diagram"] },
  { id: "table", labelKey: "mobile.ai_create_preset_table", kinds: ["text", "sheet"] },
];

/**
 * AI로 만들기 바텀 시트(W7, PLAN-2026-11-28-mobile-restart §6 W7).
 * 프롬프트 + 섹션 구성(글·관계도·시트) → 생성(중단 가능) → 섹션별 읽기 전용 미리보기(`SectionBody`) → [노트로 저장].
 */
export function MobileAiCreateSheet({
  offline = false,
  folderId = null,
  onClose,
  onSaved,
  onOpenSettings,
}: {
  offline?: boolean;
  folderId?: string | null;
  onClose: () => void;
  onSaved?: (noteId: string) => void;
  onOpenSettings?: () => void;
}) {
  const { availability, ready, hint: aiDisabledHint } = useMobileAiAvailability({ probe: true, offline, cooldownMs: 0 });
  const workspaceId = useWorkspacesStore((s) => s.activeId) ?? useSettingsStore((s) => s.activeWorkspaceId);

  const [prompt, setPrompt] = useState("");
  const [kinds, setKinds] = useState<AiCreateKind[]>(["text", "diagram", "sheet"]);
  const [phase, setPhase] = useState<"input" | "generating" | "preview">("input");
  const [progressKind, setProgressKind] = useState<AiCreateKind>("text");
  const [sections, setSections] = useState<GeneratedSection[]>([]);
  const [failedKinds, setFailedKinds] = useState<AiCreateKind[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const runSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const activeReqRef = useRef<string | null>(null);
  // 저장 이중 탭 방지(동기 ref 잠금) + 시트가 열린 동안 같은 id 를 재사용해 재시도 멱등 보장
  const savingRef = useRef(false);
  const noteIdRef = useRef<string>(newUuid());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runSeqRef.current += 1;
      if (activeReqRef.current) void cancelAiCreateRequest(activeReqRef.current);
    };
  }, []);

  const blocked = offline || !ready;

  const toggleKind = (kind: AiCreateKind) => {
    setKinds((prev) => {
      if (prev.includes(kind)) {
        return prev.length > 1 ? prev.filter((k) => k !== kind) : prev;
      }
      return ALL_KINDS.filter((k) => prev.includes(k) || k === kind);
    });
  };

  const runGenerate = async () => {
    if (blocked || !prompt.trim() || kinds.length === 0) return;
    const runId = ++runSeqRef.current;
    activeReqRef.current = null;
    setError(null);
    setPhase("generating");
    setProgressKind(kinds[0]);

    try {
      const res = await generateAiNoteSections(prompt, kinds, {
        onProgress: (k) => {
          if (mountedRef.current && runSeqRef.current === runId) setProgressKind(k);
        },
        onRequestId: (id) => {
          if (mountedRef.current && runSeqRef.current === runId) activeReqRef.current = id;
        },
        isCancelled: () => !mountedRef.current || runSeqRef.current !== runId,
      });
      if (runSeqRef.current === runId) activeReqRef.current = null;
      if (!mountedRef.current || runSeqRef.current !== runId) return;

      if (res.sections.length === 0) {
        setError(t("mobile.ai_create_failed"));
        setPhase("input");
        return;
      }

      setSections(res.sections);
      setFailedKinds(res.failedKinds);
      setTitle(res.suggestedTitle);
      setActiveIdx(0);
      setPhase("preview");
    } catch {
      if (runSeqRef.current === runId) activeReqRef.current = null;
      if (!mountedRef.current || runSeqRef.current !== runId) return;
      setError(t("mobile.ai_create_failed"));
      setPhase("input");
    }
  };

  const cancelGenerate = () => {
    runSeqRef.current += 1;
    void cancelAiCreateRequest(activeReqRef.current);
    activeReqRef.current = null;
    setPhase("input");
  };

  const handleSave = async () => {
    if (savingRef.current || sections.length === 0) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const saved = await saveGeneratedAiNote({
        id: noteIdRef.current,
        workspaceId,
        folderId,
        title,
        sections,
      });
      if (!saved.ok) {
        setError(t("mobile.save_failed"));
        return;
      }
      emitNotice(t("mobile.ai_create_saved"));
      onSaved?.(saved.id);
      onClose();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const currentSection = sections[activeIdx] ?? sections[0] ?? null;

  const footer =
    phase === "input" ? (
      <>
        <button type="button" className="mobile-text-btn" onClick={onClose}>
          {t("common.cancel")}
        </button>
        {blocked && onOpenSettings ? (
          <button
            type="button"
            className="mobile-btn"
            data-primary=""
            data-testid="ai-create-open-settings"
            onClick={() => {
              onClose();
              onOpenSettings();
            }}
          >
            {t("search.chat_open_settings")}
          </button>
        ) : !blocked ? (
          <button
            type="button"
            className="mobile-btn"
            data-primary=""
            data-testid="ai-create-submit"
            disabled={!prompt.trim()}
            onClick={() => void runGenerate()}
          >
            {t("briefing.draft_create")}
          </button>
        ) : null}
      </>
    ) : phase === "generating" ? (
      <button
        type="button"
        className="mobile-btn"
        data-testid="ai-create-cancel"
        onClick={cancelGenerate}
      >
        {t("search.chat_stop_btn")}
      </button>
    ) : (
      <>
        <button
          type="button"
          className="mobile-text-btn"
          disabled={saving}
          onClick={() => setPhase("input")}
        >
          {t("briefing.retry")}
        </button>
        <button
          type="button"
          className="mobile-btn"
          data-primary=""
          data-testid="ai-create-save"
          disabled={saving || sections.length === 0}
          onClick={() => void handleSave()}
        >
          {t("mobile.save_button")}
        </button>
      </>
    );

  return (
    <MobileModal title={t("mobile.ai_create_title")} placement="bottom" onClose={() => { if (!saving) onClose(); }} footer={footer}>
      <div className="mobile-ai-create" data-testid="mobile-ai-create-sheet">
        {offline ? (
          <p className="mobile-offline-banner" role="status" data-testid="ai-create-offline">
            {t("mobile.offline_ai_create_hint")}
          </p>
        ) : availability !== "ready" ? (
          <p className="mobile-offline-banner" role="status" data-testid="ai-create-disabled">
            {aiDisabledHint}
          </p>
        ) : null}

        {phase === "input" && !blocked && (
          <>
            <div className="mobile-ai-create-sec">
              <span className="mobile-ai-create-label">{t("mobile.ai_create_sections_label")}</span>
              <div className="mobile-ai-create-kinds" role="group" aria-label={t("mobile.ai_create_sections_label")}>
                {ALL_KINDS.map((k) => {
                  const on = kinds.includes(k);
                  return (
                    <button
                      key={k}
                      type="button"
                      className="mobile-chip"
                      data-active={on ? "true" : undefined}
                      aria-pressed={on}
                      data-testid={`ai-create-kind-${k}`}
                      onClick={() => toggleKind(k)}
                    >
                      {t(`mobile.write_kind_${k}`)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mobile-ai-create-sec">
              <span className="mobile-ai-create-label">{t("search.chat_presets")}</span>
              <div className="mobile-ai-create-kinds">
                {QUICK_PROMPTS.map((q) => (
                  <button
                    key={q.id}
                    type="button"
                    className="mobile-chip"
                    onClick={() => {
                      setPrompt(t(q.labelKey));
                      setKinds(q.kinds);
                    }}
                  >
                    {t(q.labelKey)}
                  </button>
                ))}
              </div>
            </div>

            <textarea
              className="mobile-ai-create-input"
              rows={4}
              value={prompt}
              disabled={blocked}
              placeholder={t("mobile.ai_create_placeholder")}
              aria-label={t("mobile.ai_create_placeholder")}
              data-testid="ai-create-prompt"
              onChange={(e) => {
                setPrompt(e.target.value);
                if (error) setError(null);
              }}
            />

            {error && (
              <p className="mobile-write-error" role="alert" data-testid="ai-create-error">
                {error}
              </p>
            )}
          </>
        )}

        {phase === "generating" && (
          <div className="mobile-ai-create-busy" role="status" data-testid="ai-create-busy">
            <p>{t("mobile.ai_create_progress", { kind: t(`mobile.write_kind_${progressKind}`) })}</p>
          </div>
        )}

        {phase === "preview" && currentSection && (
          <div className="mobile-ai-create-preview" data-testid="ai-create-preview">
            <input
              type="text"
              className="mobile-modal-input"
              value={title}
              placeholder={t("mobile.write_title_placeholder")}
              aria-label={t("mobile.write_title_placeholder")}
              data-testid="ai-create-title"
              onChange={(e) => setTitle(e.target.value)}
            />

            {sections.length > 1 && (
              <div className="mobile-section-strip" role="tablist" aria-label={t("mobile.write_sections")}>
                {sections.map((s, i) => (
                  <button
                    key={s.key}
                    type="button"
                    role="tab"
                    className="mobile-section-tab"
                    data-active={i === activeIdx}
                    aria-selected={i === activeIdx}
                    data-testid={`ai-create-tab-${s.kind}`}
                    onClick={() => setActiveIdx(i)}
                  >
                    {s.title}
                  </button>
                ))}
              </div>
            )}

            <div className="mobile-ai-create-body" data-testid={`ai-create-body-${currentSection.kind}`}>
              <SectionBody section={{ kind: currentSection.kind, body_md: currentSection.body }} />
            </div>

            {failedKinds.length > 0 && (
              <p className="mobile-hint" role="status">
                {t("mobile.ai_create_partial_warn", {
                  kinds: failedKinds.map((k) => t(`mobile.write_kind_${k}`)).join(", "),
                })}
              </p>
            )}
            {error && (
              <p className="mobile-write-error" role="alert">
                {error}
              </p>
            )}
          </div>
        )}
      </div>
    </MobileModal>
  );
}
