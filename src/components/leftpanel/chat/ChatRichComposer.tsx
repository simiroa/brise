import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AskAiComposer, type AskAiComposerProps } from "../../ai/composer/AskAiComposer";
import type { SuggestSource } from "../../ai/composer/GhostSuggest";
import type { ChatHistoryItem } from "../../../plugins/pet/bridge/petChatHistory";
import { PET_CHAT_UPDATED_EVENT } from "../../../plugins/pet/bridge/petChatHistory";
import type { PetRecentQuestionsOutput } from "../../../lib/commands.gen";
import { cleanLines, exampleLines, followUps } from "../../../lib/ghostCandidates";
import { firstGhost } from "../../../lib/ghostMatch";
import { GHOST_DISMISSED, GHOST_USED, noteGhost, rankGhosts } from "../../../lib/ghostRank";
import { callSilent } from "../../../lib/invoke";
import { listenShared } from "../../../lib/tauriListen";
import { isTauri } from "../../../lib/env";
import { useNotesStore } from "../../../stores/notes";
import { useSettingsStore } from "../../../stores/settings";
import { useTaxonomyStore } from "../../../stores/taxonomy";

/** 사이드바 챗의 요청문 상자 — AskAi 상자에 문장 제안(W11)의 출처를 붙인다(지연 로드, 폰은 textarea 라 오지 않는다). */
export function ChatRichComposer({ items, sessions, ...rest }: AskAiComposerProps & { items: ChatHistoryItem[]; sessions: unknown }) {
  const on = useSettingsStore((s) => s.chatGhostSuggest);
  const suggest = useSuggestSource(on, items, sessions, !!rest.disabled);
  return <AskAiComposer {...rest} suggest={on ? suggest : null} />;
}

function useSuggestSource(on: boolean, items: ChatHistoryItem[], sessions: unknown, pending: boolean): SuggestSource {
  const ws = useSettingsStore((s) => s.activeWorkspaceId);
  const lang = useSettingsStore((s) => s.uiLang);
  const folders = useNotesStore((s) => s.folders);
  const statuses = useTaxonomyStore((s) => s.statuses);
  const [asked, setAsked] = useState<string[]>([]);
  const fresh = useRef(false);
  const gen = useRef(0);
  const focused = useRef(false);

  const load = useCallback(() => {
    if (!on || fresh.current || !isTauri()) return;
    fresh.current = true;
    const mine = ++gen.current;
    void callSilent<PetRecentQuestionsOutput>("pet_recent_questions", { limit: 100 })
      .then((r) => {
        if (mine === gen.current) setAsked(cleanLines(r?.questions ?? []));
      })
      .catch(() => {
        // silent-ok: callSilent 이 진단에 남겼다 — 지난 질문만 제안에 빠진다.
      });
  }, [on]);
  // 노트북 전환·지운 대화의 질문이 나오지 않게 — 바뀐 순간 비우고, 상자를 쓰는 중이면 다시 읽는다.
  const drop = useCallback(() => {
    gen.current++;
    fresh.current = false;
    setAsked((p) => (p.length ? [] : p));
    if (focused.current) load();
  }, [load]);
  useEffect(() => drop(), [drop, ws, items.length, sessions]);
  useEffect(() => (on && isTauri() ? listenShared(PET_CHAT_UPDATED_EVENT, drop) : undefined), [on, drop]);

  const last = items[items.length - 1];
  return useMemo<SuggestSource>(() => {
    const next = on && !pending ? followUps(last, folders, statuses) : [];
    // 순서는 출처가 바뀔 때(새 답·다시 읽기)만 다시 매긴다 — 쓰는 중에 뒤바뀌지 않게.
    const { all, first } = rankGhosts(on ? [next, asked, exampleLines()] : []);
    const key = last?.createdAt ?? last?.localId ?? String(items.length);
    return {
      find: (typed, composing) => firstGhost(typed, all, composing),
      has: (full) => all.includes(full),
      empty: first ? { key, text: first } : null,
      prepare: () => {
        focused.current = true;
        load();
      },
      onTake: (full) => noteGhost(full, GHOST_USED),
      onDismiss: (full) => noteGhost(full, GHOST_DISMISSED),
    };
    // lang: 문장이 언어를 따라간다. items.length: 답 키의 마지막 보루.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, pending, last, folders, statuses, asked, load, lang, items.length]);
}
