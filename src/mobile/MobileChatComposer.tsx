import { useMemo, useRef, useState } from "react";
import { touchSwipeStep } from "../briefing/dayNav";
import { t } from "../i18n/t";
import { chatPresetLabel, chatPresetNeedsInput, composeChatPreset } from "../lib/chatPreset";
import { cleanLines, exampleLines, followUps } from "../lib/ghostCandidates";
import { matchGhost, type GhostHit } from "../lib/ghostMatch";
import { GHOST_DISMISSED, GHOST_USED, noteGhost, rankGhosts } from "../lib/ghostRank";
import type { ChatHistoryItem } from "../plugins/pet/bridge/petChatHistory";
import type { AiActionPreset } from "../stores/aiPrompts";
import { useNotesStore } from "../stores/notes";
import { useSettingsStore } from "../stores/settings";
import { useTaxonomyStore } from "../stores/taxonomy";

/**
 * 폰 챗 입력 칸(W7, A1 프리셋 칩 + A2 고스트 문장 + §49 대비).
 * - A1: 입력 칸 위 같은 크기의 프리셋 칩 한 줄(`lib/chatPreset.ts` 재사용) — 선택 시 앞에 칩으로 붙고 뒤에 친 말과 합쳐 전송.
 * - A2: `ghostCandidates` · `ghostMatch` · `ghostRank` 재사용(폰은 `pet_recent_questions` 가 `http:false` 이므로
 *   `followUps` + 현재 세션 질문 + 기본 예시). 입력 칸 안 흐린 이어 쓰기 + 오른쪽 `↵ 받기` 칩(높이 ≥ 32px) +
 *   가로 밀기(오른쪽 = 받기, 왼쪽 = 다음 후보).
 */
export function MobileChatComposer({
  draft,
  onDraftChange,
  presets,
  items,
  pending,
  disabled,
  onSend,
  onStop,
}: {
  draft: string;
  onDraftChange: (next: string) => void;
  presets: AiActionPreset[];
  items: ChatHistoryItem[];
  pending: boolean;
  disabled: boolean;
  onSend: (text: string, opts?: { displayText?: string; presetLabel?: string }) => void;
  onStop: () => void;
}) {
  const ghostEnabled = useSettingsStore((s) => s.chatGhostSuggest);
  const statuses = useTaxonomyStore((s) => s.statuses);
  const folders = useNotesStore((s) => s.folders);
  const [activePreset, setActivePreset] = useState<AiActionPreset | null>(null);
  const [composing, setComposing] = useState(false);
  const [ghostIdx, setGhostIdx] = useState(0);
  const swipeStart = useRef<{ x: number; y: number; t: number } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // 고스트 후보 목록: ① 직전 답의 이어 물을 말(item.next 포함) ② 이 세션의 내 질문들 ③ 기본 예시
  const ranked = useMemo(() => {
    const lastAi = [...items].reverse().find((it) => it.role === "assistant");
    const groupFollow = followUps(lastAi, folders, statuses);
    const groupSession = cleanLines(
      [...items]
        .reverse()
        .filter((it) => it.role === "user")
        .map((it) => it.displayText || it.text),
    );
    const groupExamples = exampleLines();
    return rankGhosts([groupFollow, groupSession, groupExamples]);
  }, [items, folders, statuses]);

  // 현재 입력에 맞는 고스트 후보들
  const ghostHits = useMemo<GhostHit[]>(() => {
    if (!ghostEnabled || disabled || pending || activePreset) return [];
    const trimmed = draft.trim();
    if (!trimmed) {
      // 빈 입력: 순위 높은 후보를 그대로 제안(받으면 통째로 입력)
      return ranked.all.slice(0, 8).map((full) => ({ drop: 0, insert: full, rest: full, full }));
    }
    const hits: GhostHit[] = [];
    for (const c of ranked.all) {
      const h = matchGhost(draft, c, composing, 1);
      if (h) hits.push(h);
    }
    return hits;
  }, [ghostEnabled, disabled, pending, activePreset, draft, composing, ranked.all]);

  const currentGhost: GhostHit | null = ghostHits.length > 0 ? ghostHits[ghostIdx % ghostHits.length] : null;

  const acceptGhost = () => {
    if (!currentGhost) return;
    const next = draft.trim()
      ? (currentGhost.drop === 1 ? draft.slice(0, -1) : draft) + currentGhost.insert
      : currentGhost.full;
    noteGhost(currentGhost.full, GHOST_USED);
    onDraftChange(next);
    setGhostIdx(0);
    inputRef.current?.focus();
  };

  const nextGhost = () => {
    if (ghostHits.length < 2) return;
    if (currentGhost) noteGhost(currentGhost.full, GHOST_DISMISSED);
    setGhostIdx((i) => (i + 1) % ghostHits.length);
  };

  const canSend =
    !disabled &&
    !pending &&
    (activePreset ? !chatPresetNeedsInput(activePreset) || draft.trim().length > 0 : draft.trim().length > 0);

  const submit = () => {
    if (!canSend) return;
    const raw = draft.trim();
    if (activePreset) {
      const composed = composeChatPreset(activePreset, raw);
      const label = chatPresetLabel(activePreset.name, raw);
      onSend(composed, { displayText: label, presetLabel: activePreset.name });
      setActivePreset(null);
      onDraftChange("");
      setGhostIdx(0);
      return;
    }
    noteGhost(raw, GHOST_USED);
    onSend(raw);
    onDraftChange("");
    setGhostIdx(0);
  };

  const onFieldTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const touch = e.touches[0];
    if (!touch) return;
    swipeStart.current = { x: touch.clientX, y: touch.clientY, t: Date.now() };
  };

  const onFieldTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeStart.current;
    swipeStart.current = null;
    if (!start || !currentGhost) return;
    const touch = e.changedTouches[0];
    if (!touch) return;
    const step = touchSwipeStep(touch.clientX - start.x, touch.clientY - start.y, Date.now() - start.t);
    // 오른쪽 밀기(dx > 0 → step === -1) = 받기, 왼쪽 밀기(dx < 0 → step === 1) = 다음 후보
    if (step === -1) acceptGhost();
    else if (step === 1) nextGhost();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Tab" && currentGhost) {
      e.preventDefault();
      acceptGhost();
      return;
    }
    if (e.key === "ArrowRight" && currentGhost && inputRef.current && inputRef.current.selectionStart === draft.length) {
      e.preventDefault();
      acceptGhost();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const placeholder = activePreset
    ? chatPresetNeedsInput(activePreset)
      ? t("search.chat_preset_placeholder")
      : t("mobile.chat_preset_input_optional", { name: activePreset.name })
    : currentGhost && !draft
      ? ""
      : t("search.chat_placeholder");

  return (
    <div className="mobile-chat-dock" data-testid="mobile-chat-composer">
      {presets.length > 0 && !disabled && (
        <div className="mobile-chat-presets" role="group" aria-label={t("search.chat_presets")}>
          {presets.map((p) => {
            const selected = activePreset?.id === p.id;
            return (
              <button
                key={p.id}
                type="button"
                className="mobile-chat-preset-chip"
                data-testid={`chat-preset-${p.id}`}
                aria-pressed={selected}
                onClick={() => {
                  setActivePreset((prev) => (prev?.id === p.id ? null : p));
                  inputRef.current?.focus();
                }}
              >
                {p.name}
              </button>
            );
          })}
        </div>
      )}

      {activePreset && (
        <div className="mobile-chat-active-preset" data-testid="chat-active-preset">
          <span className="mobile-chip" data-active="true">
            {activePreset.name}
          </span>
          <button
            type="button"
            className="mobile-iconbtn mobile-chat-preset-clear"
            aria-label={t("search.chat_preset_remove", { name: activePreset.name })}
            onClick={() => setActivePreset(null)}
          >
            <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
      )}

      <div className="mobile-chat-input-row">
        <div
          className="mobile-chat-field"
          data-has-ghost={currentGhost ? "true" : undefined}
          data-testid="chat-ghost-field"
          onTouchStart={onFieldTouchStart}
          onTouchEnd={onFieldTouchEnd}
        >
          <div className="mobile-chat-ghost-wrap">
            {currentGhost && (
              <div className="mobile-chat-ghost-overlay" aria-hidden="true" data-testid="chat-ghost-overlay">
                <span className="mobile-chat-ghost-typed">{draft}</span>
                <span className="mobile-chat-ghost-rest">{currentGhost.rest}</span>
              </div>
            )}
            <textarea
              ref={inputRef}
              className="mobile-chat-textarea"
              rows={1}
              value={draft}
              disabled={disabled}
              placeholder={placeholder}
              aria-label={t("search.chat_placeholder")}
              data-testid="chat-input"
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              onChange={(e) => {
                onDraftChange(e.target.value);
                setGhostIdx(0);
              }}
              onKeyDown={onKeyDown}
            />
          </div>

          {currentGhost && (
            <div className="mobile-chat-ghost-controls">
              <button
                type="button"
                className="mobile-chat-ghost-btn"
                data-testid="chat-ghost-accept"
                aria-label={t("ghost.shown", { text: currentGhost.full })}
                onClick={acceptGhost}
              >
                ↵ {t("mobile.chat_ghost_accept")}
              </button>
              {ghostHits.length > 1 && (
                <button
                  type="button"
                  className="mobile-chat-ghost-next"
                  data-testid="chat-ghost-next"
                  aria-label={t("mobile.chat_ghost_next")}
                  onClick={nextGhost}
                >
                  ›
                </button>
              )}
            </div>
          )}
        </div>

        {pending ? (
          <button
            type="button"
            className="mobile-chat-send is-stop"
            data-testid="chat-stop"
            aria-label={t("search.chat_stop_btn")}
            onClick={onStop}
          >
            <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
              <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />
            </svg>
          </button>
        ) : (
          <button
            type="button"
            className="mobile-chat-send"
            data-testid="chat-send"
            disabled={!canSend}
            aria-label={t("search.chat_send")}
            onClick={submit}
          >
            <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M5 12h14M13 5l7 7-7 7" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}
