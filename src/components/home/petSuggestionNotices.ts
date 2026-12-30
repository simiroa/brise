import { listen } from "@tauri-apps/api/event";
import { useNotesStore, displayTitle } from "../../stores/notes";
import { t } from "../../i18n/t";
import { isBrowser } from "../../lib/env";
import { pushNotice, removeNotice, useFrameNotices } from "../../lib/frameNotices";
import type { Suggestion } from "../../lib/commands.gen";
import { PET_EVENT } from "../../plugins/pet/bridge/petEvents";
import {
  formatSuggestionCardText,
  pickRenderableSuggestion,
  type PendingSuggestion,
} from "../../plugins/pet/bridge/petSuggestionCards";
import { emitSuggestionAccept, emitSuggestionDismiss, emitSuggestionsRefresh } from "../../plugins/pet/petSuggestionActions";
import type { PetSuggestionCard } from "../../plugins/pet/PetChat";

/**
 * 펫 제안 알림의 생산자(메인 창) — 펫 창과 같은 브로드캐스트(petSuggestionsBridge.ts)를 듣고 가장 오래된 렌더 가능한 제안 하나를 알림으로
 * 올린다. 브라우저에선 이 이벤트가 오지 않고(SSE 미중계) 펫 브리지도 없다 — 제안은 데스크톱 전용.
 * 알림 key = `suggestion-<제안 id>` — 수락·무시는 **그 key 만** 지운다(예전엔 조건 없이 비워 더 새 제안까지 지웠다).
 */
const KEY_PREFIX = "suggestion-";
const keyOf = (s: PendingSuggestion) => `${KEY_PREFIX}${s.id}`;

// 카드는 표시 전용 데이터라 노트 제목을 여기서 한 번 displayTitle 로 거른다 — 새 노트의 저장 제목
// 센티널 "Untitled Note" 가 '"Untitled Note" × "Untitled Note"' 로 새던 자리. 펫 창(PetChat)은 스토어를
// 싣지 않으므로 이 판정은 메인 창 전용인 이 어댑터에 둔다(petSuggestionCards.ts 는 펫 창도 쓰는 순수 헬퍼).
function toCard(s: PendingSuggestion): PetSuggestionCard {
  if (s.kind === "link") {
    return {
      kind: "link",
      id: s.id,
      title: s.title,
      summary: s.summary,
      url: s.url,
      // 비었으면(null·"") 포맷터의 "새 노트로" 분기라 그대로 둔다.
      targetNoteTitle: s.targetNoteTitle ? displayTitle(s.targetNoteTitle) : s.targetNoteTitle,
    };
  }
  if (s.kind === "theme") {
    return { kind: "theme", id: s.id, noteTitle: displayTitle(s.noteTitle), othersCount: s.othersCount };
  }
  return {
    kind: "overlap",
    id: s.id,
    noteTitle: displayTitle(s.noteTitle),
    relatedNoteTitle: displayTitle(s.relatedNoteTitle),
  };
}

/** 이 제안을 메인 창에서 수락한다. 알림은 **이 제안의 것만** 지운다. */
function acceptSuggestion(s: PendingSuggestion): void {
  removeNotice(keyOf(s));
  void emitSuggestionAccept(s);
  if (s.kind === "overlap") void useNotesStore.getState().selectNote(s.noteId);
}

function dismissSuggestion(s: PendingSuggestion): void {
  void emitSuggestionDismiss(s.id);
}

function noticeActionLabel(kind: PendingSuggestion["kind"]): string {
  if (kind === "overlap") return t("home.notice_suggest_review");
  if (kind === "link") return t("home.notice_suggest_add");
  return t("home.notice_suggest_collect");
}

function publish(s: PendingSuggestion): void {
  const card = toCard(s);
  const meta =
    card.kind === "overlap"
      ? {
          title: t("search.suggest_overlap_title"),
          detail: `${card.noteTitle || t("note.untitled_note")} · ${card.relatedNoteTitle || t("note.untitled_note")}`,
        }
      : card.kind === "link"
        ? { title: t("search.suggest_link_title") }
        : { title: t("search.suggest_theme_title") };
  pushNotice({
    key: keyOf(s),
    kind: "suggestion",
    text: formatSuggestionCardText(card),
    // 벨·브리프 행에서는 모든 제안이 제목 + 설명 두 단. 토스트는 text 문장 그대로.
    ...meta,
    actionLabel: noticeActionLabel(s.kind),
    dismissLabel: t("search.chat_dismiss"),
    onAction: () => acceptSuggestion(s),
    // 닫기 = 펫 쪽에 무시를 알린다. 지우는 것은 dismissNotice 가 한다.
    onDismiss: () => dismissSuggestion(s),
  });
}

/** 브로드캐스트가 고른 제안 하나로 알림을 맞춘다 — 다른 제안의 알림은 지운다. */
function sync(next: PendingSuggestion | null): void {
  const nextKey = next ? keyOf(next) : null;
  for (const n of useFrameNotices.getState().notices) {
    if (n.key.startsWith(KEY_PREFIX) && n.key !== nextKey) removeNotice(n.key);
  }
  if (next) publish(next);
}

export function installPetSuggestionNotices(): () => void {
  if (isBrowser()) return () => {};
  let cancelled = false;
  let unlisten: (() => void) | undefined;
  void listen<{ suggestions: Suggestion[] }>(PET_EVENT.suggestionsPending, (e) => {
    if (!cancelled) sync(pickRenderableSuggestion(e.payload.suggestions));
  })
    .then((un) => {
      if (cancelled) un();
      else unlisten = un;
    })
    .catch(() => {
      // silent-ok: Tauri IPC 없는 환경(vite/vitest) — 제안 알림 없음.
    });
  void emitSuggestionsRefresh();
  return () => {
    cancelled = true;
    unlisten?.();
  };
}
