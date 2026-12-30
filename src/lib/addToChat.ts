import { getCurrentWindow } from "@tauri-apps/api/window";
import { useSettingsStore } from "../stores/settings";
import { useSearchStore } from "../stores/search";
import { useUiStore } from "../stores/ui";
import { CHAT_REFS_MAX, useChatInbox, type ChatRef } from "./chatInbox";
import { isBrowser, isTauri } from "./env";
import { emitNotice } from "./invoke";
import { t } from "../i18n/t";
import { dayLabel as formatDay } from "../components/home/dateFmt";

/**
 * "챗에 추가"(chat-answer-ui W8) — 칸반 열·날짜·시트 범위·관계도 노드·노트를 사이드바 챗 입력창의 칩으로. 끌어다 놓기와 메뉴가 같은 이 함수를
 * 지난다. 챗이 닫혀 있으면 연다.
 */
function chatHere(): boolean {
  if (isBrowser()) return false; // 폰·브라우저엔 이 화면들 옆에 챗이 없다
  if (!isTauri()) return true; // vite·vitest
  try {
    return getCurrentWindow().label === "main"; // 다른 창(노트 창 등)엔 사이드바가 없다
  } catch {
    return false;
  }
}

/** 챗 보기가 켜져 있고(설정·AI) 이 창에 있을 때만 — 아니면 "챗에 추가" 를 내지 않는다. */
export function useCanAddToChat(): boolean {
  const ai = useSettingsStore((s) => s.aiEnabled);
  const roster = useSettingsStore((s) => s.filterRoster);
  return ai && (roster.find((r) => r.mode === "chat")?.enabled ?? true) && chatHere();
}

export function openChat(): void {
  const ui = useUiStore.getState();
  if (ui.focusMode) ui.toggleFocus();
  if (ui.sidebarCollapsed) ui.toggleSidebarCollapsed();
  ui.revealSidebar();
  useSearchStore.getState().setFilterMode("chat");
}

export function addRefToChat(ref: ChatRef, label: string): void {
  if (!useChatInbox.getState().add({ ref, label })) {
    emitNotice(t("search.chat_ref_full", { n: CHAT_REFS_MAX }));
    return;
  }
  openChat();
}

export function addNoteToChat(noteId: string): void {
  useChatInbox.getState().put({ noteId });
  openChat();
}

/** 칩 이름 — "11월 28일"(앱 언어). */
export function dayLabel(day: string): string {
  const lang = useSettingsStore.getState().uiLang || "ko";
  return formatDay(day, lang, { month: "long", day: "numeric" });
}
