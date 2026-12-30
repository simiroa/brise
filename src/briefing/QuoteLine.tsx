/**
 * 브리핑 머리줄 B — 문구(명언·지식·내 노트 인용). PLAN-2026-10-19 §6 · GRILL R4.
 *
 * 소스는 노트북 키 `phrase_sources`(여럿, 없으면 옛 `phrase_pack_id` 하나) — 번들·사용자 팩·문구 노트(시트)·내 노트 인용
 * (lib/phraseSources.ts, PLAN-2026-11-27 B). 여럿이면 **소스마다 같은 확률**로 소스를 먼저 고르고 그 안에서 문구를 뽑는다.
 *
 * **'내 노트 인용'은 서버가 고른다**(briefing_note_quote). 대시보드의 옛 PhraseRow 는 noteIndex 의 snippet 을
 * 읽었는데 트리 요약은 snippet 이 비어 있어 후보가 늘 0 이었고, 그때 **기록 없이** 지식 팩으로 떨어졌다
 * (§2.4 ③ — 한 번도 동작하지 않은 기능). 여기서는 떨어지지 않는다: 인용할 노트가 없으면 그렇다고 말하고
 * reportFallback 을 남긴다(CLAUDE.md 규칙 11). 조회 실패는 오류 상태 + 다시 시도.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../i18n/t";
import { callSilent } from "../lib/invoke";
import { reportFallback } from "../lib/diag";
import { useOpenNote } from "./openNote";
import { displayTitleOf, storedTitleOrEmpty } from "../lib/noteTitle";
import { useSettingsStore } from "../stores/settings";
import { pickPhrase } from "../lib/phrasePacks";
import { effectivePhraseSources, pickSource, resolvePhraseSources, type ResolvedPhraseSources } from "../lib/phraseSources";
import type { BriefingNoteQuoteOutput } from "../lib/commands.gen";
import { CopyIcon, useCopied } from "../components/common/CopyFeedback";
import { IconRefresh } from "../components/icons";

export { NOTE_QUOTES_PACK_ID } from "../lib/phraseSources";

/**
 * "오늘의 한 문장"은 하루 동안 고정한다(W11 N5c) — 예전엔 브리프가 마운트될 때마다(탭을 오갈 때마다) 새로 뽑아 문장이 바뀌었다.
 * 같은 날·같은 팩·같은 노트북이면 localStorage 에 둔 문장을 다시 쓰고, [새로고침] 버튼만 새로 뽑아 덮어쓴다. 저장 실패는 조용히 무시(그냥 새로 뽑는다).
 */
const QUOTE_DAY_KEY = "brise.brief.quote.day";
type PinnedQuote = Extract<QuoteState, { kind: "phrase" } | { kind: "note" }>;
const quoteDay = () => new Date().toLocaleDateString("sv"); // YYYY-MM-DD, 로컬
function readPinned(packId: string, ws: string | null): PinnedQuote | null {
  try {
    const rec = JSON.parse(localStorage.getItem(QUOTE_DAY_KEY) ?? "null") as { day: string; packId: string; ws: string | null; state: PinnedQuote } | null;
    return rec && rec.day === quoteDay() && rec.packId === packId && rec.ws === ws && (rec.state.kind === "phrase" || rec.state.kind === "note") ? rec.state : null;
  } catch {
    return null;
  }
}
function writePinned(packId: string, ws: string | null, state: PinnedQuote): void {
  try {
    localStorage.setItem(QUOTE_DAY_KEY, JSON.stringify({ day: quoteDay(), packId, ws, state }));
  } catch {
    // silent-ok: localStorage 저장 실패 — 문장이 다음 마운트에 바뀔 뿐이다.
  }
}

type QuoteState =
  | { kind: "loading" }
  | { kind: "off" }
  | { kind: "phrase"; text: string; source: string | null }
  | { kind: "note"; text: string; title: string; noteId: string }
  | { kind: "empty" }
  | { kind: "error" };

export function QuoteLine() {
  const openNote = useOpenNote();
  const legacyPackId = useSettingsStore((s) => s.phrasePackId);
  const rawSources = useSettingsStore((s) => s.phraseSources);
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const sources = useMemo(() => effectivePhraseSources(rawSources, legacyPackId), [rawSources, legacyPackId]);
  /** 하루 고정 문장의 열쇠 — 소스 조합이 바뀌면 새로 뽑는다. */
  const packId = sources.join("|");
  const [resolved, setResolved] = useState<ResolvedPhraseSources | null>(null);
  const [state, setState] = useState<QuoteState>({ kind: "loading" });
  const { copied, copy } = useCopied("briefing", "quote_copy_failed");
  const seq = useRef(0); // 늦게 도착한 응답이 새 요청을 덮지 않게
  const lastNoteId = useRef<string | null>(null);
  const resolvedRef = useRef<ResolvedPhraseSources | null>(null);
  resolvedRef.current = resolved;

  useEffect(() => {
    let cancelled = false;
    setResolved(null);
    void resolvePhraseSources(packId ? packId.split("|") : []).then((r) => {
      if (!cancelled) setResolved(r);
    });
    return () => {
      cancelled = true;
    };
  }, [packId]);

  const pick = useCallback(
    async (prevText: string | null, fresh: boolean) => {
      const my = ++seq.current;
      if (!packId) return setState({ kind: "off" });
      if (!fresh) {
        const pinned = readPinned(packId, workspaceId);
        if (pinned) {
          if (pinned.kind === "note") lastNoteId.current = pinned.noteId;
          return setState(pinned);
        }
      }
      const r = resolvedRef.current;
      if (!r) return setState({ kind: "loading" });
      const chosen = pickSource(r);
      if (chosen === null) return setState({ kind: "off" }); // 고른 소스가 다 비었다 — 이 줄을 걷는다.
      if (chosen === "noteQuotes") {
        if (!workspaceId) return; // 설정이 아직 안 실렸다 — 실린 뒤 다시 돈다.
        try {
          const res = await callSilent<BriefingNoteQuoteOutput>("briefing_note_quote", {
            workspace_id: workspaceId,
            ...(lastNoteId.current ? { exclude_note_id: lastNoteId.current } : {}),
          });
          if (my !== seq.current) return;
          if (!res.quote) {
            reportFallback("briefing", "note_quote_empty", "no quotable note in notebook");
            return setState({ kind: "empty" });
          }
          lastNoteId.current = res.quote.note_id;
          const next: PinnedQuote = { kind: "note", text: res.quote.text, title: storedTitleOrEmpty(res.quote.title), noteId: res.quote.note_id };
          writePinned(packId, workspaceId, next);
          setState(next);
        } catch {
          // callSilent 가 이미 진단에 남겼다 — 화면은 오류 + 다시 시도.
          if (my === seq.current) setState({ kind: "error" });
        }
        return;
      }
      const item = pickPhrase(r.packs[chosen], prevText);
      if (!item.text) return setState({ kind: "off" });
      const next: PinnedQuote = { kind: "phrase", text: item.text, source: item.source ?? null };
      writePinned(packId, workspaceId, next);
      setState(next);
    },
    [packId, workspaceId],
  );

  // 소스가 풀리면(파일·문구 노트 읽기) 뽑는다.
  useEffect(() => {
    void pick(null, false);
  }, [pick, resolved]);

  const text = state.kind === "phrase" || state.kind === "note" ? state.text : null;

  if (state.kind === "off") return null;
  return (
    <div className="brf-quote" data-testid="brf-quote" aria-live="polite">
      <p className="brf-quote-text" data-testid="brf-quote-text" title={text ?? undefined /* 줄 수 상한으로 잘려도 전문은 툴팁으로 */}>
        {state.kind === "loading" && <span className="brf-quote-muted">{t("common.loading")}</span>}
        {state.kind === "empty" && <span className="brf-quote-muted" data-testid="brf-quote-empty">{t("briefing.quote_note_empty")}</span>}
        {state.kind === "error" && (
          <span className="brf-quote-muted" role="alert">
            {t("briefing.quote_failed")}{" "}
            <button type="button" className="brf-link-btn" onClick={() => void pick(null, true)}>
              {t("briefing.retry")}
            </button>
          </span>
        )}
        {text && <span>“{text}”</span>}
      </p>
      <span className="brf-quote-meta">
        {state.kind === "phrase" && state.source && <span className="brf-quote-source">— {state.source}</span>}
        {state.kind === "note" && (
          <button
            type="button"
            className="brf-link-btn brf-quote-source"
            data-testid="brf-quote-source"
            title={t("briefing.quote_open_note")}
            onClick={() => void openNote(state.noteId)}
          >
            — {displayTitleOf(state.title)}
          </button>
        )}
        {text && (
          <button type="button" className="icon-btn icon-btn--sm" data-testid="brf-quote-copy" aria-label={t("briefing.quote_copy")} title={t("briefing.quote_copy")} onClick={() => void copy(text)}>
            <CopyIcon copied={copied} />
          </button>
        )}
        {(text || state.kind === "empty") && (
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            data-testid="brf-quote-refresh"
            aria-label={t("briefing.quote_refresh")}
            title={t("briefing.quote_refresh")}
            onClick={() => void pick(text, true)}
          >
            <IconRefresh size={14} />
          </button>
        )}
      </span>
    </div>
  );
}
