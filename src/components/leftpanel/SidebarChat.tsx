import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { emit } from "@tauri-apps/api/event";
import { call, callSilent, emitNotice } from "../../lib/invoke";
import { deleteNote } from "../../lib/noteActions";
import { isBrowser, isPhoneApp } from "../../lib/env";
import { reportFallback } from "../../lib/diag";
import { type ChatFailureKind } from "../../lib/chatFailure";
import { AiProfileSelect } from "../settings/AiProfileSelect";
import type {
  PetChatHistoryOutput,
  PetChatDeleteOutput,
  PetChatReadAttachOutput,
  PetNoteCreateOutput,
  PetMessage,
} from "../../lib/commands.gen";
import { useNotesStore } from "../../stores/notes";
import {
  useAiPresetsStore,
  sidebarChatPresets,
  isSidebarSaveMemoPreset,
} from "../../stores/aiPresets";
import { t } from "../../i18n/t";
import type { PetChatItem } from "../../plugins/pet/PetChat";
import { CHAT_BUBBLE_LABELS } from "../../plugins/pet/ChatBubble";
import { ChatMessage } from "./chat/ChatMessage";
import { ChatComposer } from "../../plugins/pet/ChatComposer";
import {
  excerptFromActiveNote,
  fileToChatAttach,
  imageFileFromClipboard,
  attachFromReadResult,
  transferHasFiles,
  filesFromDataTransfer,
  revokeAttachPreview,
  type ChatAttach,
} from "../../plugins/pet/bridge/petChatContext";
import { PET_REVIEW_CHAT_PLAN_EVENT } from "../../plugins/pet/bridge/petChatPlan";
import { applyChatSectionDetailed, recordChatSectionDone } from "../../plugins/pet/bridge/petChatSection";
import { useSettingsStore } from "../../stores/settings";
import {
  applyHistory,
  isSessionSwitch,
  visibleChatText,
  PET_CHAT_UPDATED_EVENT,
  type ChatHistoryItem,
  type PetChatUpdatedPayload,
} from "../../plugins/pet/bridge/petChatHistory";
import { DropGhost } from "../attachments/DropGhost";
import { useFileDropZone } from "../../lib/useFileDropZone";
import { tileIcon } from "../ai/askAiPresets";
import { LazyChatMemoryExtractModal, LazyChatRichComposer, LazyChatMarkdown } from "../../lazySurfaces";
import { isVisionKnownNo, modelKeyOf } from "../../lib/chatContext";
import { chatPresetChipLabel, chatPresetTooltip, chatPresetIcon, chatPresetLabel, chatPresetNeedsInput, composeChatPreset } from "../../lib/chatPreset";
import { ChatFailureCard } from "./chat/ChatFailureCard";
import { IconBulletList, IconClose, IconImage, IconRefresh as IconRetry, IconSettings, IconThumbsDown, IconCopy, IconFile, IconNote, IconPaperclip, IconRefresh } from "../icons";
import { ChatMessageMenu, type ChatMenuAction } from "./chat/ChatMessageMenu";
import { beginLongPress, cancelLongPress, consumeLongPress, moveLongPress } from "../../lib/longPress";
import { builtinDefault } from "../../stores/aiPrompts";
import { ChatToolMenu, type ChatToolId } from "./chat/ChatToolMenu";
import { proposeChatTidy, restoreContextSection, saveChatMemories, type ContextSectionKey, type TidyCandidate } from "../../lib/chatMemoryExtractor";
import { PromptDialog } from "../PromptDialog";
import { NotebookContextModal, ReportModal } from "../../lazySurfaces";
import { preloadIntentProps } from "../../lib/lazyPreload";
import { showUndoToast } from "../../lib/undo";
import { DECISION_HINT, saveChatDecision } from "../../lib/chatDecision";
import { useChatBrainStatus } from "./chat/useChatBrain";
import { stepLabel } from "./chat/ChatMessage";
import { useChatTurn, listenEvent, lastUserIndexOf, type CtxNote } from "./chat/useChatTurn";
import { useChatSessions } from "./chat/useChatSessions";
import { ChatStatusLine } from "./chat/ChatStatusLine";
import { rememberChatExtras, type ChatReportMeta } from "../../plugins/pet/bridge/petChatHistory";
import { uniqueId } from "../../lib/ids";
import { useChatInbox } from "../../lib/chatInbox";
import { registerCollectFromChat } from "../../lib/chatPipeline";
import type { ScheduleAction } from "./chat/chatParts";
import { ThinkingLoader } from "../common/ThinkingLoader";
import type { Editor } from "@tiptap/react";
import type { CtxItem } from "../ai/composer/AskAiComposer";
import type { ComposerDoc, CtxRef } from "../ai/composer/types";
import { AskAiContextStrip, type CtxListItem } from "../ai/AskAiContextStrip";
import { InternalNotePicker } from "../attachments/InternalNotePicker";
import type { BriefingRecentNotesOutput, NoteDetail, RecentWorkNote } from "../../lib/commands.gen";
import "../../plugins/pet/pet.css";
import { openGuide } from "../../stores/featureBrief";
import { openSettings } from "../../lib/openSettings";

// "AI 가 기억하는 것" 모달을 여는 버튼 — 의도에 미리 받는다(lazySurfaces).
const contextIntent = preloadIntentProps(NotebookContextModal);

/**
 * Sidebar chat body (plan S4) — main surface for the shared pet_chat thread.
 * Send goes through runChatPipeline (pet bubble too); the write gate is shared via chat_write_enabled.
 * Hybrid UI: bubbles + search tool cards inside assistant bubbles + note chips + suggestions live in the frame bell (ReminderBell).
 */

// 펫 제안(검토하기 등)은 여기 카드로 두지 않는다 — 앱 알림(ReminderBell: 토스트 + 벨 메뉴)으로 옮겼다(오너 2026-10-27).

type ChatItem = ChatHistoryItem;

function turnRange(items: ChatItem[], index: number): { start: number; end: number } {
  const item = items[index];
  if (!item) return { start: index, end: index };
  if (item.role === "user") {
    const next = items[index + 1];
    if (next?.role === "assistant") return { start: index, end: index + 1 };
    return { start: index, end: index };
  }
  const prev = items[index - 1];
  if (prev?.role === "user") return { start: index - 1, end: index };
  return { start: index, end: index };
}

function conversationPayload(items: ChatItem[]): PetMessage[] {
  return items
    .filter((item) => item.text.trim().length > 0)
    .map(({ role, text, createdAt }) => ({
      role,
      text,
      created_at: createdAt ?? "",
    }));
}




function PresetIcon({ id, kind }: { id: string; kind?: "text" | "metadata" | "diagram" | "template" | "sheet" | "tool" }) {
  const Icon = tileIcon(chatPresetIcon(id), kind ?? "text");
  return <Icon size={13} strokeWidth={1.8} aria-hidden />;
}

/** 메뉴 행 오른쪽 한 줄 설명 — 키가 없는 사용자 프리셋은 비운다. */
function presetHint(id: string): string {
  return chatPresetIcon(id) ? t(`search.chat_preset_hint_${id}`) : "";
}

export interface SidebarChatProps {
  /** 폰(MobileChatView): 노트 칩/검색 카드를 눌렀을 때의 이동을 호스트가 정한다. 없으면 데스크톱처럼 스토어 selectNote. */
  onOpenNote?: (noteId: string) => void;
}

export function SidebarChat({ onOpenNote }: SidebarChatProps = {}) {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [draft, setDraft] = useState("");
  // 데스크톱 사이드바 = AskAi 입력 상자(PLAN-2026-10-30 W1-4). 폰은 textarea 유지 — 같은 보내기 로직.
  const richComposer = !isPhoneApp();
  const [composerDoc, setComposerDoc] = useState<ComposerDoc>([]);
  const composerEditorRef = useRef<Editor | null>(null);
  const [noteCtxOff, setNoteCtxOff] = useState(false);
  const [ctxNotes, setCtxNotes] = useState<CtxNote[]>([]);
  const [notePicker, setNotePicker] = useState(false);
  // 밖에서 얹은 앱의 것(W8) — 목록은 스토어가 갖는다(챗을 닫았다 열어도 남게).
  const ctxRefs = useChatInbox((s) => s.refs);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeNoteHead = useNotesStore((s) => s.activeNote?.note);
  const [attaches, setAttaches] = useState<ChatAttach[]>([]);
  const [htmlDragOver, setHtmlDragOver] = useState(false);
  const [presetsOpen, setPresetsOpen] = useState(false);
  // 고른 프리셋 칩 — 입력창에 문장을 넣지 않는다. 보낼 때 지시 + 입력을 합친다(lib/chatPreset).
  // `@` 목록의 재료 — 최근 작업 노트(브리핑 카드와 같은 조회)와 이 세션에서 보낸 첨부.
  const [recentNotes, setRecentNotes] = useState<RecentWorkNote[]>([]);
  const recentAttachRef = useRef<ChatAttach[]>([]);
  // 지금 프로바이더/모델 키 — 이미지 칩에 "이 모델은 못 읽는다" 경고를 미리 달 때(lib/chatContext) 비교한다.
  const [modelKey, setModelKey] = useState("");
  const chatReadFiles = useSettingsStore((s) => s.chatReadFiles);
  const [presetChip, setPresetChip] = useState<{ id: string; name: string; prompt: string } | null>(null);
  const [savingConversation, setSavingConversation] = useState(false);
  // 수동 기억 추출(도구 메뉴 › 이 대화에서 기억 추출) — null = 닫힘, 배열 = 후보 목록 모달.
  const [memoryCandidates, setMemoryCandidates] = useState<TidyCandidate[] | null>(null);
  // 메시지 메뉴 "맥락에 추가" — 섹션 고르기 대기 중인 글(L4).
  const [contextPick, setContextPick] = useState<string | null>(null);
  // "AI 가 기억하는 것" 모달(노트북 맥락, L4).
  const [contextOpen, setContextOpen] = useState(false);
  // 결정으로 남긴 응답(createdAt) — 감지 칩을 다시 띄우지 않는다.
  const [decided, setDecided] = useState<Set<string>>(() => new Set());
  const brainStatus = useChatBrainStatus();
  const brainOn = brainStatus?.enabled === true;
  // 👎 이유 칩을 펼친 응답(W7).
  const [downFor, setDownFor] = useState<number | null>(null);
  const [reportOpen, setReportOpen] = useState<ChatReportMeta | null>(null);
  const activeWorkspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const [extractingMemory, setExtractingMemory] = useState(false);
  // 말풍선 메뉴(W2) — 꾹·우클릭·Shift+F10. sel = 메뉴를 연 순간 그 메시지 안에서 선택돼 있던 글자.
  const [menu, setMenu] = useState<{ index: number; x: number; y: number; sel?: string; ask?: HTMLElement } | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const tauriInsideRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const attachesRef = useRef<ChatAttach[]>([]);
  attachesRef.current = attaches;
  /** 밖에서 입력 내용을 갈 때 — 상자는 문서 정체성이 바뀌어야 내용을 갈아 끼운다(AskAiComposer 제어형). */
  const setDraftText = useCallback((text: string) => {
    setDraft(text);
    setComposerDoc(text ? [{ t: "text", v: text }] : []);
  }, []);
  const selectNote = useNotesStore((s) => s.selectNote);
  const presetList = useAiPresetsStore((s) => s.list);
  const presetsLoaded = useAiPresetsStore((s) => s.loaded);
  const loadPresets = useAiPresetsStore((s) => s.load);
  const chatPresets = useMemo(() => sidebarChatPresets(presetList), [presetList]);
  const uiLang = useSettingsStore((s) => s.uiLang);

  const { pending, pendingRef, steps, failure, setFailure, stopped, stopWait, detach, clearTurnUi, send, truncateFrom, regenAt, regenLast, retryFailed } = useChatTurn({
    items, setItems, ctxNotes, setCtxNotes, attaches, setAttaches, noteCtxOff, chatPresets, modelKey, recentAttachRef,
  });
  // 하루 한도 실패 줄에서 고른 프로필("" = 기본) — 다시 보내는 그 한 턴에만 쓰고 저장하지 않는다.
  const [capPick, setCapPick] = useState("");
  const { sessions, refreshSessions, startNewSession, newSessionAsk, setNewSessionAsk, openSession, deleteSession } = useChatSessions({ items, setItems, pending, onSwitched: clearTurnUi });

  const removeAttach = useCallback((id: string) => {
    setAttaches((prev) => {
      const found = prev.find((a) => a.id === id);
      if (found) revokeAttachPreview(found);
      return prev.filter((a) => a.id !== id);
    });
  }, []);

  const addAttaches = useCallback((next: ChatAttach[]) => {
    if (!next.length) return;
    setAttaches((prev) => [...prev, ...next]);
  }, []);

  const addDroppedFiles = useCallback(async (files: File[]) => {
    const next: ChatAttach[] = [];
    for (const file of files) {
      const att = await fileToChatAttach(file);
      if (att) next.push(att);
    }
    addAttaches(next);
  }, [addAttaches]);

  const addDroppedPaths = useCallback(async (paths: string[]) => {
    const next: ChatAttach[] = [];
    for (const path of paths) {
      try {
        const res = await call<PetChatReadAttachOutput>("pet_chat_read_attach", { path });
        next.push(attachFromReadResult(res));
      } catch {
        /* call() 이 AppError 토스트를 이미 표출함 */
      }
    }
    addAttaches(next);
  }, [addAttaches]);

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      void callSilent<{ settings: Record<string, unknown> }>("settings_get_all")
        .then((r) => alive && setModelKey(modelKeyOf(r?.settings)))
        .catch(() => {
          // silent-ok: callSilent 가 진단을 남겼다 — 모델을 모르면 이미지 경고만 못 단다(보낼 때 강등은 Rust 가 그대로 한다).
        });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      alive = false;
      window.removeEventListener("focus", refresh);
    };
  }, []);

  useEffect(() => {
    if (!richComposer) return;
    let alive = true;
    void callSilent<BriefingRecentNotesOutput>("briefing_recent_notes", { limit: 6 })
      .then((r) => alive && setRecentNotes(r?.items ?? []))
      .catch(() => {
        // silent-ok: callSilent 가 진단을 남겼다 — `@` 목록에 최근 노트가 빠질 뿐이다.
      });
    return () => {
      alive = false;
    };
  }, [richComposer, activeWorkspaceId]);

  useEffect(() => {
    void LazyChatMarkdown.preload(); // 답이 오기 전에 마크다운 렌더러를 받아 둔다
    if (richComposer) void LazyChatRichComposer.preload(); // 입력 상자(TipTap)도 — 못 받았으면 아래 Suspense 가 자리만 지킨다
  }, [richComposer]);

  useEffect(() => {
    if (!presetsLoaded) void loadPresets();
  }, [presetsLoaded, loadPresets]);

  useEffect(() => {
    return () => {
      for (const a of attachesRef.current) revokeAttachPreview(a);
    };
  }, []);

  // lib/useFileDropZone.ts 공용 훅 — rect/dpr/구독은 훅이 소유, WebView2 (0,0) 드롭 좌표 보정
  // (직전 "over"가 안이었으면 그대로 받아들인다)만 이 존의 부가 판정으로 남긴다.
  const { dragOver: tauriDragOver } = useFileDropZone(() => rootRef.current, {
    onLeave: () => {
      tauriInsideRef.current = false;
    },
    onOver: (_pos, inside) => {
      tauriInsideRef.current = inside;
    },
    onDrop: (paths, pos, inside) => {
      // WebView2 sometimes reports (0,0) on drop after a valid over. Trust the last over.
      const bogus = pos.x <= 1 && pos.y <= 1;
      const accept = inside || (bogus && tauriInsideRef.current);
      tauriInsideRef.current = false;
      if (!accept) return;
      void addDroppedPaths(paths);
    },
  });

  // Load shared history on mount (and when remounted after leaving the tab).
  useEffect(() => {
    let cancelled = false;
    void callSilent<PetChatHistoryOutput>("pet_chat_history", {})
      .then((res) => {
        if (cancelled) return;
        setItems((prev) => applyHistory(res.messages, prev));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Pet window / settings mutated the shared thread. Skip while this view is sending
  // so the in-flight stamp is not replaced by a raw history refetch.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    // ponytail: 브라우저(폰)에선 SSE 프레임 "pet-chat-updated" 로 데스크톱/다른 기기의 변경을 받는다.
    // SSE 가 끊겨 있으면 마운트 시·자기 전송 뒤 재조회만 동작한다 — 천장. 필요하면 가시성 복귀 시 재조회.
    void listenEvent<PetChatUpdatedPayload>(PET_CHAT_UPDATED_EVENT, (e) => {
      if (cancelled) return;
      // 응답 대기 중 다른 곳(트레이·펫 "새 세션 열기", 폰)이 세션을 바꿨다 — 그 답은 Rust 가 시작
      // 세션에 저장하므로(pet_chat_turn) 이 화면에 붙이지 않는다: 취소하지 않고 떼어 낸 뒤 새 라이브를 다시 읽는다
      // (펫 말풍선 PetBubbleApp 과 같은 처리). 이전 세션의 실패·멈춤 줄도 지운다.
      const switched = isSessionSwitch(e.payload?.reason);
      if (switched) {
        if (pendingRef.current) detach();
        clearTurnUi();
      }
      if (pendingRef.current) return;
      void callSilent<PetChatHistoryOutput>("pet_chat_history", {})
        .then((res) => {
          if (cancelled || pendingRef.current) return;
          setItems((prev) => applyHistory(res.messages, switched ? undefined : prev)); // 다른 세션의 로컬 항목은 넘기지 않는다
        })
        .catch(() => {});
    }).then((un) => {
      if (cancelled) un();
      else unlisten = un;
    }).catch(() => {
      // silent-ok: Tauri IPC 없는 환경(vite/vitest) — 실시간 미러 없이도 마운트 시 재조회가 있다.
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);



  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [items.length, pending]);


  const openNote = useCallback(
    (noteId: string) => {
      if (onOpenNote) onOpenNote(noteId);
      else void selectNote(noteId);
    },
    [selectNote, onOpenNote],
  );

  /** 섹션 넣기·되돌리기가 진행 중인 말풍선(createdAt) — 더블클릭이 두 번 넣거나 두 번 되돌리지 못하게 한다. */
  const sectionLockRef = useRef(new Set<string>());
  const withSectionLock = async (row: ChatHistoryItem, index: number, fn: () => Promise<void>, prefix = "") => {
    const key = `${prefix}${row.createdAt ?? `#${index}`}`;
    if (sectionLockRef.current.has(key)) return;
    sectionLockRef.current.add(key);
    const mark = (busy: boolean) =>
      setItems((prev) => prev.map((r) => (r.createdAt === row.createdAt && r.role === row.role ? { ...r, chipBusy: busy } : r)));
    mark(true);
    try {
      await fn();
    } catch (e) {
      // 호출부는 `void` 로 부른다 — 여기서 붙잡지 않으면 미처리 rejection 이 샌다(함정 8). 토스트는 call() 이 이미 띄웠다.
      reportFallback("chat", "section_chip_failed", String((e as { message?: string })?.message ?? e).slice(0, 80));
    } finally {
      sectionLockRef.current.delete(key);
      mark(false);
    }
  };

  /**
   * 섹션 넣기의 단 하나의 관문 — 칩과 메시지 메뉴가 같이 쓴다(되돌리기 공유).
   * `override` 는 메뉴가 선택 글자/전체를 넣을 때. 이미 넣었으면(sectionDone) 다시 넣지 않는다.
   */
  const insertSectionAt = useCallback(async (index: number, override?: { body: string }) => {
    const item = items[index];
    const body = override?.body ?? item?.sectionBody;
    if (!item || !body || item.sectionDone || (!override && item.sectionInserted)) return;
    await withSectionLock(item, index, async () => {
      const done = await applyChatSectionDetailed({
        title: item.sectionTitle,
        body,
        note_id: item.noteId || useNotesStore.getState().activeNote?.note.id,
        sources: item.hits ?? [],
        web_sources: item.webSources,
        aiOrigin: "chat",
      });
      if (!done) return;
      // 결과는 토스트만이 아니라 칩 자리에도 남긴다 — 추가함 · 열기 · 되돌리기. 다시 불러와도 남게 세션 캐시에도 적는다.
      const next = { ...item, sectionInserted: true, sectionDone: done };
      rememberChatExtras(next);
      await recordChatSectionDone(item.createdAt, done);
      setItems((prev) => prev.map((row) => (row.createdAt === item.createdAt && row.role === item.role ? { ...row, sectionInserted: true, sectionDone: done } : row)));
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  /** 섹션 칩의 되돌리기 — 만든 섹션을 휴지통으로(section_delete 는 휴지통 경유), 칩은 다시 "넣기"로. */
  const undoSectionAt = async (index: number) => {
    const item = items[index];
    const done = item?.sectionDone;
    if (!item || !done) return;
    await withSectionLock(item, index, async () => {
      try {
        // 열린 노트가 없어 받은편지함 메모로 저장됐으면 메모째 휴지통으로(마지막 섹션은 section_delete 가 거부한다). "열기"로 열어 둔 탭도 닫힌다.
        if (done.newNote) await deleteNote(done.noteId);
        else await call("section_delete", { id: done.sectionId });
      } catch {
        return; // call() 이 토스트를 띄웠다 — 섹션은 그대로다.
      }
      if (!done.newNote && useNotesStore.getState().activeNote?.note.id === done.noteId) await useNotesStore.getState().selectNote(done.noteId);
      await recordChatSectionDone(item.createdAt, undefined);
      rememberChatExtras({ ...item, sectionInserted: false, sectionDone: undefined });
      setItems((prev) => prev.map((row) => (row.createdAt === item.createdAt && row.role === item.role ? { ...row, sectionInserted: false, sectionDone: undefined } : row)));
    });
  };

  /** "수집 소스로 등록" 칩 — 누를 때만 등록한다(GRILL 원칙 1). 게이트는 registerCollectFromChat 이 누른 순간 다시 본다. */
  const registerCollectAt = async (index: number) => {
    const item = items[index];
    const input = item?.collectInput;
    if (!item || !input) return;
    await withSectionLock(item, index, async () => {
      const result = await registerCollectFromChat(input);
      rememberChatExtras({ ...item, collectInput: undefined, collectResult: result });
      setItems((prev) => prev.map((row) => (row.createdAt === item.createdAt && row.role === item.role ? { ...row, collectInput: undefined, collectResult: result } : row)));
    }, "collect:");
  };

  /** 일정 칩 — 누를 때만 만든다(GRILL 원칙 1). 결과는 칩 자리에 "추가됨 · 열기 · 되돌리기"로 남고 세션 캐시에도 적는다. */
  const scheduleAt = async (index: number, action: ScheduleAction) => {
    const item = items[index];
    if (!item?.scheduleDraft) return;
    const patch = (next: Partial<ChatHistoryItem>) => {
      rememberChatExtras({ ...item, ...next });
      setItems((prev) => prev.map((row) => (row.createdAt === item.createdAt && row.role === item.role ? { ...row, ...next } : row)));
    };
    if (action === "undo") {
      const done = item.scheduleDone;
      if (!done) return;
      await withSectionLock(item, index, async () => {
        try {
          await (await import("../../lib/chatSchedule")).undoSchedule(done);
        } catch {
          return; // call() 이 토스트를 띄웠다 — 일정은 그대로다.
        }
        patch({ scheduleDone: undefined });
      }, "sched:");
      return;
    }
    if (item.scheduleDone) return;
    // 띠 → "알림 있는 일정으로": 같은 초안을 일정으로 바꿔 같은 관문을 지난다.
    const draft = action === "as_event" ? { ...item.scheduleDraft, kind: "event" as const, remind: true } : item.scheduleDraft;
    await withSectionLock(item, index, async () => {
      const { createScheduleFromChat } = await import("../../lib/chatSchedule"); // 부팅 밖(폰 래칫)
      const done = await createScheduleFromChat(draft);
      emitNotice(t("search.chat_sched_added"));
      patch({ scheduleDraft: draft, scheduleDone: done });
    }, "sched:");
  };

  /** 기능 안내 [일단 응답하기] — 이 안내 바로 앞 사용자 턴을 학습 지식 허용으로 다시 보낸다. */
  const answerAnywayAt = async (index: number) => {
    for (let i = index - 1; i >= 0; i--) {
      if (items[i].role === "user") {
        await regenAt(i, "", { allowModelKnowledge: true });
        return;
      }
    }
  };
  /** 기능 안내 [웹에서 찾기] — 같은 질문을 웹 검색 허용으로 다시(그 턴에만, PLAN-2026-11-02 W7). */
  const searchWebAt = async (index: number) => {
    for (let i = index - 1; i >= 0; i--) {
      if (items[i].role === "user") {
        await regenAt(i, "", { allowWeb: true });
        return;
      }
    }
  };
  /** 기능 안내 [웹 검색 설정] — 설정 > AI 페이지(웹 검색 카드). */
  const openWebSettings = useCallback(async () => {
    await openSettings({ page: "ai" });
  }, []);
  /** 기능 안내 [뉴스 소스 등록] — 설정 > 수집 페이지(수집 소스 추가가 거기 있다). */
  const openCollectSettings = useCallback(async () => {
    await openSettings({ page: "collect" });
  }, []);

  const openPlan = useCallback((item: PetChatItem, index: number) => {
    if (item.sectionBody && !item.sectionInserted) {
      void insertSectionAt(index);
      return;
    }
    if (isBrowser()) {
      // PetChatPlanReviewBridge(검토 모달)는 데스크톱 전용이라 브라우저엔 받는 쪽이 없다.
      reportFallback("chat", "plan_review_unavailable_browser", item.planKind ?? "");
      emitNotice(t("search.chat_plan_desktop_only"));
      return;
    }
    const prevUser = [...items.slice(0, index)].reverse().find((row) => row.role === "user");
    const activeId = useNotesStore.getState().activeNote?.note.id;
    void emit(PET_REVIEW_CHAT_PLAN_EVENT, {
      plan_kind: item.planKind,
      note_id: activeId,
      instruction: prevUser?.text,
    }).catch(() => {});
  }, [items, insertSectionAt]);

  const saveMemo = useCallback(async (text: string) => {
    const body = text.trim();
    if (!body) return;
    try {
      await call<PetNoteCreateOutput>("pet_note_create", { text: body });
      emitNotice(t("search.chat_saved"));
    } catch {
      emitNotice(t("search.chat_failed"));
    }
  }, []);

  /** 프리셋 칩 라벨 `이름: 대상` — 열린 노트가 컨텍스트에 켜져 있고 내용저장이 아니면 대상(제목)을 붙인다. */
  const presetChipText = (chip: { id: string; name: string }) =>
    chatPresetChipLabel(chip.name, activeNoteHead && !noteCtxOff && !chatPresetNeedsInput(chip) ? activeNoteHead.title : undefined);

  const submit = (fn: (text: string) => void) => {
    const text = draft.trim();
    const chip = presetChip;
    if (!text && attaches.length === 0 && !ctxNotes.some((n) => n.active) && !ctxRefs.some((r) => r.active) && !chip) return;
    if (chip && chatPresetNeedsInput(chip) && !text) return;
    setDraftText("");
    setPresetsOpen(false);
    setPresetChip(null);
    if (chip && isSidebarSaveMemoPreset(chip)) {
      void saveMemo(text);
      return;
    }
    if (chip) {
      void send(composeChatPreset(chip, text), {
        displayText: chatPresetLabel(chip.name, text),
        presetLabel: presetChipText(chip),
      });
      return;
    }
    // 정적으로 가져오면 폰 시작 번들에 딸려 간다(폰엔 문장 제안이 없다). 데스크톱은 입력 상자가 이미 받아 둔 청크다.
    // silent-ok: 못 받아도 제안 순서를 한 번 덜 배울 뿐이다.
    if (richComposer) void import("../../lib/ghostRank").then((m) => m.noteGhost(text, m.GHOST_USED)).catch(() => {});
    fn(text);
  };

  const fillComposer = (text: string) => {
    setDraftText(text);
    setPresetsOpen(false);
    if (richComposer) return; // 상자가 새 문서를 받으면 스스로 끝에 캐럿을 두고 포커스한다.
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(0, text.length);
    });
  };

  /** 이 턴을 지우고 사용자 문장을 입력창에 되돌린다(고쳐서 다시 보내기). */
  const rewindAt = async (index: number) => {
    const { start } = turnRange(items, index);
    const anchor = items[start];
    if (!anchor) return;
    if (await truncateFrom(start)) fillComposer(anchor.text);
  };

  const deleteAt = async (index: number) => {
    const item = items[index];
    if (!item || pendingRef.current) return;
    const { start, end } = turnRange(items, index);
    if (item.persisted && item.createdAt) {
      try {
        const res = await call<PetChatDeleteOutput>("pet_chat_delete", {
          created_at: item.createdAt,
          role: item.role,
        });
        setItems((prev) => applyHistory(res.messages, prev));
      } catch {
        emitNotice(t("search.chat_failed"));
        return;
      }
    } else {
      setItems((prev) => prev.filter((_, i) => i < start || i > end));
    }
  };

  const saveConversation = async () => {
    if (savingConversation || pending) return;
    const messages = conversationPayload(items);
    if (!messages.length) return;
    setSavingConversation(true);
    try {
      await call("pet_conversation_save", { messages });
      emitNotice(t("search.chat_conversation_saved"));
    } catch {
      emitNotice(t("search.chat_conversation_save_failed"));
    } finally {
      setSavingConversation(false);
    }
  };

  const copySession = async () => {
    const lines = items
      .filter((item) => item.text.trim().length > 0)
      .map((item) => {
        const role =
          item.role === "user" ? t("search.chat_role_user") : t("search.chat_role_assistant");
        return `${role}: ${item.text}`;
      });
    if (!lines.length) return;
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      emitNotice(t("search.chat_copied"));
    } catch {
      emitNotice(t("search.chat_failed"));
    }
  };

  const openMenu = (index: number, x: number, y: number, el: HTMLElement, at?: EventTarget) => {
    const s = window.getSelection();
    const sel =
      s && !s.isCollapsed && s.anchorNode && el.contains(s.anchorNode) ? s.toString().trim() : "";
    // 카드 줄 위에서 열었으면 그 줄의 이어 묻기 아이콘을 메뉴에서도 — 터치엔 올리기(hover)가 없다(W8).
    const ask = at instanceof Element ? at.closest("[data-chat-ask]")?.querySelector<HTMLElement>("[data-testid=chat-ask]") : null;
    setMenu({ index, x, y, sel: sel || undefined, ask: ask ?? undefined });
  };

  const runMenu = async (action: ChatMenuAction, index: number, sel?: string) => {
    const item = items[index];
    if (!item) return;
    const whole = item.role === "user" ? item.text : visibleChatText(item, chatPresets);
    const text = sel || whole;
    switch (action) {
      case "copy":
        try {
          await navigator.clipboard.writeText(text);
          emitNotice(t("search.chat_copied"));
        } catch {
          emitNotice(t("search.chat_failed"));
        }
        return;
      case "insert_section":
        // 칩과 같은 관문 — 완료 상태·되돌리기·중복 방지를 같이 쓴다. 선택한 글자가 있으면 그것만.
        await insertSectionAt(index, { body: text });
        return;
      case "add_memory":
        // 섹션을 고른 뒤 붙인다(addToContext) — 노트북 맥락(L4).
        setContextPick(text);
        return;
      case "quote":
        setDraftText(`“${[...text].slice(0, 200).join("")}” `);
        return;
      case "regen": {
        const { start } = turnRange(items, index);
        await regenAt(start);
        return;
      }
      case "summarize": {
        const p = builtinDefault("summarize");
        if (p) void send(`${p.prompt}\n\n${whole}`, { skipAttaches: true, displayText: p.name });
        return;
      }
      case "translate":
        void send(`${t("search.chat_menu_translate_prompt")}\n\n${whole}`, {
          skipAttaches: true,
          displayText: t("search.chat_menu_translate"),
        });
        return;
      case "rewind":
        // AI = 여기까지 남기고 뒤를 지운다. 내 메시지 = 이 메시지부터 지운다.
        if (item.role === "assistant") {
          if (index + 1 < items.length) await truncateFrom(index + 1);
        } else await truncateFrom(index);
        return;
      case "edit_resend":
        await rewindAt(index);
        return;
      case "delete":
        await deleteAt(index);
        return;
      case "decision":
        await saveDecisionAt(index, text);
        return;
    }
  };

  /** 꾹 누르기 = 우클릭 = Shift+F10 → 같은 메뉴. 클릭은 글자 선택·링크에 남긴다. */
  const messageProps = (i: number) => ({
    tabIndex: 0,
    onContextMenu: (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      openMenu(i, e.clientX, e.clientY, e.currentTarget, e.target);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.target !== e.currentTarget) return;
      if ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu") {
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        openMenu(i, r.left + 16, r.top + 16, e.currentTarget);
      }
    },
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const el = e.currentTarget;
      const at = e.target;
      const x = e.clientX;
      const y = e.clientY;
      const stop = () => {
        cancelLongPress();
        window.removeEventListener("pointermove", moveLongPress);
        window.removeEventListener("pointerup", stop);
        window.removeEventListener("pointercancel", stop);
      };
      window.addEventListener("pointermove", moveLongPress);
      window.addEventListener("pointerup", stop);
      window.addEventListener("pointercancel", stop);
      beginLongPress(() => openMenu(i, x, y, el, at), undefined, e);
    },
    onClickCapture: (e: React.MouseEvent<HTMLDivElement>) => {
      // 길게 눌러 메뉴가 떴으면 뒤따르는 click 은 삼킨다(칩·링크가 같이 눌리지 않게).
      if (consumeLongPress()) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
  });

  /** 원인별 다음 행동 — 시간 초과는 더 짧게, 키·AI 꺼짐은 설정, 그 밖(일시적)은 그냥 다시. 분류는 `classifyChatFailure`. */
  const failureAction = (kind: ChatFailureKind): "shorter" | "settings" | "retry" =>
    kind === "timeout" ? "shorter" : kind === "auth" || kind === "privacy" ? "settings" : "retry";
  const openProviderSettings = async () => {
    await openSettings({ page: "ai" });
  };

  const extractMemory = async () => {
    if (extractingMemory || pending) return;
    setExtractingMemory(true);
    try {
      const turns = items
        .filter((item) => item.text.trim().length > 0)
        .map((item) => ({ role: item.role === "user" ? ("user" as const) : ("assistant" as const), text: item.text }));
      // null = 실패(call() 이 이미 토스트) → 모달을 열지 않는다. [] = 후보 없음 → 기존처럼 "후보 없음" 모달.
      const candidates = await proposeChatTidy(turns, { decisions: brainOn });
      if (candidates !== null) setMemoryCandidates(candidates);
    } finally {
      setExtractingMemory(false);
    }
  };

  /** 노트북 맥락 한 섹션에 한 줄 — 한 번 클릭 + 되돌리기 토스트(L4). 실패는 call() 이 토스트. */
  const addToContext = async (text: string, section: ContextSectionKey) => {
    try {
      const { added, before } = await saveChatMemories([text], section);
      const undo = async () => {
        try {
          await restoreContextSection(section, before);
        } catch {
          // silent-ok: call() 이 토스트를 띄웠다 — 맥락은 그대로다.
        }
      };
      if (added > 0) showUndoToast(t("search.chat_context_added"), () => void undo());
      else emitNotice(t("search.chat_memory_extract_full"));
    } catch {
      // call() 이 이미 토스트
    }
  };

  const saveExtractedMemory = async (picked: TidyCandidate[]) => {
    const memories = picked.filter((c) => c.kind === "memory").map((c) => c.text);
    const decisions = picked.filter((c) => c.kind === "decision");
    let n = 0;
    if (memories.length) {
      try {
        n = (await saveChatMemories(memories)).added;
      } catch {
        // call() 이 이미 토스트했다 — 모달은 열어 두고 다시 시도하게 한다.
        return;
      }
    }
    // 결정 근거 = 이 대화에서 실제로 근거로 보인 노트(중복 없이).
    const evidence = [...new Set(items.flatMap((it) => it.hits?.map((h) => h.note_id) ?? []))];
    for (const d of decisions) await saveChatDecision({ text: d.text, evidenceNoteIds: evidence });
    if (!decisions.length) {
      emitNotice(n > 0 ? t("search.chat_memory_extract_saved", { n }) : t("search.chat_memory_extract_full"));
    }
    setMemoryCandidates(null);
  };

  const downvote = async (index: number, reason: string) => {
    setDownFor(null);
    try {
      await callSilent("chat_signal_log", {
        kind: "chat_down",
        reason,
        note_ids: items[index]?.hits?.map((h) => h.note_id) ?? [],
      });
      emitNotice(t("search.chat_down_thanks"));
    } catch {
      // callSilent 가 진단을 남겼다 — 신호가 빠질 뿐 대화는 그대로다.
    }
  };

  /** 결정으로 남기기 진행 중인 응답 — 더블클릭이 결정 노트를 두 개 만들지 못하게(sectionLockRef 와 같은 모양). */
  const decisionLockRef = useRef(new Set<string>());
  const saveDecisionAt = async (index: number, text: string) => {
    const item = items[index];
    if (!item) return;
    const key = item.createdAt ?? String(index);
    if (decisionLockRef.current.has(key) || decided.has(key)) return;
    decisionLockRef.current.add(key);
    try {
      const id = await saveChatDecision({
        text,
        createdAt: item.createdAt,
        evidenceNoteIds: item.hits?.map((h) => h.note_id),
      });
      if (id) setDecided((prev) => new Set(prev).add(key));
    } finally {
      decisionLockRef.current.delete(key);
    }
  };

  const runTool = (id: ChatToolId) => {
    if (id === "extract_memory") {
      void extractMemory();
      return;
    }
    if (id === "save_session") {
      void saveConversation();
      return;
    }
    if (id === "copy_session") {
      void copySession();
      return;
    }
    if (id === "regen_last") {
      void regenLast();
      return;
    }
    void emit("pet-suggestions-refresh").catch(() => {});
  };

  const toolDisabled = (id: ChatToolId): boolean => {
    if (id === "save_session") return !hasConversation || pending || savingConversation;
    if (id === "copy_session") return !hasConversation;
    if (id === "regen_last") return lastUserIndexOf(items) < 0 || pending;
    // 모델을 불러야 하므로 AI 가 꺼져 있으면 막는다. 자동 추출 토글(aiChatMemory)과는 무관하다.
    if (id === "extract_memory") return !hasConversation || pending || extractingMemory || !useSettingsStore.getState().aiEnabled;
    return false;
  };

  // 페르소나 편집 = 설정 > AI > 채팅 페이지 맨 위 카드(AiChatSection). 페이지 id 는 SettingsPanel 의 "ai_chat".
  const openChatSettings = async () => {
    await openSettings({ page: "ai_chat" });
  };

  // 프리셋 선택 = 칩 등록. 입력창은 가볍게 비워 둔 채 "이 지시가 적용됐으니 내용을 입력하라"만 알린다.
  const runPreset = (p: { id: string; name: string; prompt: string }) => {
    if (pending) return;
    if (!isSidebarSaveMemoPreset(p) && !p.prompt.trim()) return;
    setPresetChip({ id: p.id, name: p.name, prompt: p.prompt });
    setPresetsOpen(false);
    if (richComposer) composerEditorRef.current?.commands.focus("end");
    else requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const hasConversation = items.some((item) => item.text.trim().length > 0);
  const bubbleLabels = useMemo(
    () => ({
      ...CHAT_BUBBLE_LABELS,
      failed: t("search.chat_failed_label"),
      visionFallback: t("search.chat_vision_fallback"),
      openNote: t("search.chat_open_note"),
      insertSection: t("search.chat_insert_section"),
      planFill: t("search.chat_insert_section"),
      planDetails: t("search.chat_plan_details"),
      planChip: t("search.chat_plan_chip"),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- t() 가 uiLang 을 읽는다
    [uiLang],
  );
  // memo(ChatMessage) 가 실제로 걸리도록 — 말풍선 콜백은 index 를 받는 안정 함수 하나씩, 최신 핸들러는 ref 로.
  // (입력창에 칠 때마다 모든 말풍선이 다시 그려지던 것.)
  const latestRef = useRef({ items, chatPresets, saveDecisionAt, undoSectionAt, insertSectionAt, openPlan, registerCollectAt, answerAnywayAt, searchWebAt, scheduleAt, messageProps, addCtxNote: (_id: string): Promise<void> => Promise.resolve() });
  latestRef.current = { items, chatPresets, saveDecisionAt, undoSectionAt, insertSectionAt, openPlan, registerCollectAt, answerAnywayAt, searchWebAt, scheduleAt, messageProps, addCtxNote: (id: string) => addCtxNote(id) };
  const onAskAt = useCallback((i: number) => {
    const L = latestRef.current;
    const m = L.items[i];
    if (m) void L.saveDecisionAt(i, visibleChatText(m, L.chatPresets));
  }, []);
  const onUndoSectionAt = useCallback((i: number) => void latestRef.current.undoSectionAt(i), []);
  const onRegisterCollectAt = useCallback((i: number) => void latestRef.current.registerCollectAt(i), []);
  const onAnswerAnywayAt = useCallback((i: number) => void latestRef.current.answerAnywayAt(i), []);
  const onSearchWebAt = useCallback((i: number) => void latestRef.current.searchWebAt(i), []);
  const onScheduleAt = useCallback((i: number, a: ScheduleAction) => void latestRef.current.scheduleAt(i, a), []);
  const onOpenPlanAt = useCallback((row: ChatHistoryItem, i: number) => {
    const L = latestRef.current;
    const idx = L.items.indexOf(row);
    const at = idx >= 0 ? idx : i;
    if (row.sectionBody && !row.sectionInserted) void L.insertSectionAt(at);
    else L.openPlan(row, at);
  }, []);
  const rootPropsAt = useCallback((i: number) => latestRef.current.messageProps(i), []);
  // 예약 실행 카드 [이어 묻기](W8) — 보고서 모달의 이어 묻기와 같은 동작(결과 노트를 컨텍스트로 + 입력창 채우기).
  const followupNote = useCallback((id: string, title: string) => {
    void latestRef.current.addCtxNote(id);
    setDraftText(t("search.chat_report_followup_prefill", { title }));
  }, [setDraftText]);
  /** 감지 칩 "결정으로 남길까요?" — 마지막 응답에만, 결정 같은 말이 오갔을 때만(GRILL Q5·§6). 누르지 않으면 안 쓴다. */
  const decisionAsk = (i: number): boolean => {
    const m = items[i];
    if (!brainOn || i !== lastAssistantIndex || !m || m.failed || decided.has(m.createdAt ?? String(i))) return false;
    const prevUser = items[i - 1]?.role === "user" ? items[i - 1].text : "";
    return DECISION_HINT.test(prevUser) || DECISION_HINT.test(m.text);
  };
  const lastAssistantIndex = (() => {
    for (let i = items.length - 1; i >= 0; i--) if (items[i].role === "assistant") return i;
    return -1;
  })();
  const canSend =
    (chatPresetNeedsInput(presetChip ?? { id: "" }) ? !!draft.trim() : !!draft.trim() || attaches.length > 0 || ctxNotes.some((n) => n.active) || ctxRefs.some((r) => r.active) || !!presetChip) && !pending;

  const addCtxNote = async (id: string) => {
    if (ctxNotes.some((n) => n.id === id)) return;
    try {
      const detail = await call<NoteDetail>("note_get", { id });
      const ex = excerptFromActiveNote(detail);
      if (!ex) return;
      setCtxNotes((prev) => [
        ...prev,
        { id, title: ex.active_note_title || t("search.chat_open_note"), excerpt: ex.active_note_excerpt, active: true },
      ]);
    } catch {
      /* call() 이 이미 토스트 */
    }
  };

  // 밖에서 온 노트 칩·글(W8) — 쓰던 글은 지우지 않고 뒤에 붙인다. 보내지는 않는다.
  const inboxStamp = useChatInbox((s) => `${s.noteIds.join()}|${s.draft}`);
  useEffect(() => {
    const { noteIds, draft: add } = useChatInbox.getState().take();
    for (const id of noteIds) void addCtxNote(id);
    if (add) fillComposer(draft.trim() ? `${draft.trimEnd()}\n${add}` : add);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 새로 온 것만 꺼낸다(draft 가 바뀔 때마다가 아니라)
  }, [inboxStamp]);

  // 앱 안 끌기(lib/noteDrag)의 노트 — 칸반 카드·지도·트리 줄을 챗에 놓으면 노트 칩.
  const addCtxNoteRef = useRef(addCtxNote);
  addCtxNoteRef.current = addCtxNote;
  useEffect(() => {
    if (isBrowser()) return; // 폰엔 끌 것이 없다 — 부팅 번들에도 싣지 않는다(동적 import)
    let off: (() => void) | undefined;
    let gone = false;
    void import("../../lib/noteDrag").then(
      ({ registerNoteDropHandler }) => {
        if (gone) return;
        off = registerNoteDropHandler((noteId, targetId) => {
          if (targetId.startsWith("chat:")) void addCtxNoteRef.current(noteId);
        });
      },
      (e) => reportFallback("chat", "note_drag_load_failed", String((e as Error)?.message ?? e).slice(0, 80)),
    );
    return () => {
      gone = true;
      off?.();
    };
  }, []);

  // 컨텍스트 줄: 지금 노트(토글) + `/` 로 더한 노트(토글·✕). 파일 첨부는 아래 썸네일 줄이 그대로 맡는다.
  const stripFiles = richComposer ? attaches.filter((a) => a.kind !== "image") : [];
  // 들어갈 수 없는 칩 미리 표시 — 노트는 "파일 읽기" 권한이 꺼져 있으면, 이미지는 이 모델이 못 읽는다고 알려졌으면.
  const noteWarn = chatReadFiles ? undefined : t("search.chat_ctx_warn_note");
  const imageWarn = isVisionKnownNo(modelKey) ? t("search.chat_ctx_warn_image") : undefined;
  const ctxStrip: CtxListItem[] = [
    ...(activeNoteHead && richComposer ? [{ ref: { k: "body" } as CtxRef, active: !noteCtxOff, warn: noteCtxOff ? undefined : noteWarn }] : []),
    ...ctxNotes.map((n) => ({ ref: { k: "note", id: n.id } as CtxRef, active: n.active, removable: true, warn: n.active ? noteWarn : undefined })),
    ...ctxRefs.map((r, i) => ({ ref: { k: "section", id: String(i) } as CtxRef /* 챗엔 섹션 참조가 없다 — 이 줄에선 얹은 앱의 것(ctxRefs 의 자리)이다 */, active: r.active, removable: true, warn: r.active && r.ref.t !== "text" ? noteWarn : undefined })),
    // 이미지는 아래 썸네일 줄이 맡고, 파일은 컨텍스트 줄 칩으로 — `@`/`/`/붙여넣기/드롭 모두 같은 자리에 붙는다.
    ...stripFiles.map((a) => ({ ref: { k: "file", name: a.name } as CtxRef, active: true, removable: true })),
  ];
  const describeCtx = (ref: CtxRef) =>
    ref.k === "note"
      ? { label: ctxNotes.find((n) => n.id === ref.id)?.title ?? "" }
      : ref.k === "section"
        ? { label: ctxRefs[Number(ref.id)]?.label ?? "" }
      : ref.k === "file"
        ? { label: ref.name }
        : { label: activeNoteHead?.title || t("ai.ctx_item_body") };
  const toggleCtx = (i: number) => {
    const ref = ctxStrip[i]?.ref;
    if (!ref) return;
    if (ref.k === "body") setNoteCtxOff((v) => !v);
    else if (ref.k === "note") setCtxNotes((prev) => prev.map((n) => (n.id === ref.id ? { ...n, active: !n.active } : n)));
    else if (ref.k === "section") useChatInbox.setState({ refs: ctxRefs.map((r, j) => (j === Number(ref.id) ? { ...r, active: !r.active } : r)) });
  };
  const removeCtx = (i: number) => {
    const ref = ctxStrip[i]?.ref;
    if (ref?.k === "note") setCtxNotes((prev) => prev.filter((n) => n.id !== ref.id));
    else if (ref?.k === "section") useChatInbox.setState({ refs: ctxRefs.filter((_, j) => j !== Number(ref.id)) });
    else if (ref?.k === "file") {
      const att = stripFiles[i - (ctxStrip.length - stripFiles.length)];
      if (att) removeAttach(att.id);
    }
  };
  const slashItems: CtxItem[] = [
    { id: "note", icon: IconNote, label: t("ai.ctx_item_note_other"), group: t("ai.ctx_group_notebook"), action: () => setNotePicker(true) },
    { id: "file", icon: IconPaperclip, label: t("ai.ctx_item_file"), group: t("ai.ctx_group_outside"), action: () => fileInputRef.current?.click() },
  ];
  /** `@` — 최근 노트 · 최근 첨부 · 올리기. 고른 것은 글자가 아니라 컨텍스트 줄 칩으로 붙는다(`/` 와 같은 메뉴 경로). */
  const atItems: CtxItem[] = [
    ...recentNotes
      .filter((n) => n.note_id !== activeNoteHead?.id && n.title.trim() && !ctxNotes.some((c) => c.id === n.note_id))
      .map((n) => ({
        id: `note:${n.note_id}`,
        icon: IconNote,
        label: n.title,
        meta: n.folder_name ?? undefined,
        group: t("search.chat_at_group_notes"),
        action: () => void addCtxNote(n.note_id),
      })),
    { id: "note-other", icon: IconNote, label: t("ai.ctx_item_note_other"), group: t("search.chat_at_group_notes"), action: () => setNotePicker(true) },
    ...recentAttachRef.current
      .filter((a) => !attaches.some((x) => x.name === a.name))
      .map((a) => ({
        id: `attach:${a.id}`,
        icon: a.kind === "image" ? IconImage : IconFile,
        label: a.name,
        group: t("search.chat_at_group_attach"),
        action: () =>
          addAttaches([
            {
              ...a,
              id: uniqueId("att"),
              previewUrl: a.kind === "image" && a.base64 ? `data:${a.mime || "image/png"};base64,${a.base64}` : undefined,
            },
          ]),
      })),
    { id: "upload", icon: IconPaperclip, label: t("search.chat_at_upload"), group: t("search.chat_at_group_attach"), action: () => fileInputRef.current?.click() },
  ];
  // 프리셋 칩 = 컨텍스트의 일종 — 같은 줄·같은 모양. 라벨 `이름: 대상`, 호버/포커스하면 실제 프롬프트가 툴팁.
  const presetChipEl = presetChip ? (
    <span className="askai-ctxstrip__chip" data-k="preset">
      <button
        type="button"
        className="askai-ctxstrip__item"
        data-testid="chat-preset-chip"
        title={chatPresetTooltip(presetChip) || undefined}
        aria-label={`${presetChip.name}${chatPresetTooltip(presetChip) ? ` — ${chatPresetTooltip(presetChip)}` : ""}`}
      >
        <PresetIcon id={presetChip.id} />
        <span className="askai-ctxstrip__label">{presetChipText(presetChip)}</span>
      </button>
      <button
        type="button"
        className="askai-ctxstrip__remove"
        data-testid="chat-preset-chip-remove"
        aria-label={t("search.chat_preset_remove", { name: presetChip.name })}
        title={t("search.chat_preset_remove", { name: presetChip.name })}
        onClick={() => setPresetChip(null)}
      >
        <IconClose size={11} strokeWidth={2} />
      </button>
    </span>
  ) : null;
  const focusComposer = () => {
    composerEditorRef.current?.commands.focus("end");
  };
  /** 입력이 비었을 때 Backspace — 지울 수 있는 마지막 칩을 선택(포커스·강조). 한 번 더 누르면 칩 줄이 지운다. */
  const selectLastChip = (): boolean => {
    const chips = Array.from(rootRef.current?.querySelectorAll<HTMLElement>(".pet-chat__composer .askai-ctxstrip__chip") ?? []).filter((c) =>
      c.querySelector(".askai-ctxstrip__remove"),
    );
    const item = chips[chips.length - 1]?.querySelector<HTMLElement>(".askai-ctxstrip__item");
    if (!item) return false;
    item.focus();
    return true;
  };
  const showDropGhost = htmlDragOver || tauriDragOver;

  return (
    <div
      ref={rootRef}
      className="pet-chat pet-chat--sidebar"
      data-testid="view-chat"
      data-note-drop-target="chat:list" // = noteDropTargetProps — lib/noteDrag 를 정적으로 싣지 않으려고 글자로
      style={{
        position: "relative",
        flex: 1,
        minHeight: 0,
        // Sidebar sits on the acrylic sheet — drop floating surface chrome from pet-window.
        background: "transparent",
        border: "none",
        borderRadius: 0,
        boxShadow: "none",
      }}
      onDragEnter={(e) => {
        // Must preventDefault even before types populate, or WebView2 cancels the drop.
        e.preventDefault();
        if (transferHasFiles(e.dataTransfer)) setHtmlDragOver(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        if (transferHasFiles(e.dataTransfer)) setHtmlDragOver(true);
      }}
      onDragLeave={(e) => {
        const next = e.relatedTarget as Node | null;
        if (next && e.currentTarget.contains(next)) return;
        setHtmlDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setHtmlDragOver(false);
        const files = filesFromDataTransfer(e.dataTransfer);
        if (files.length) void addDroppedFiles(files);
      }}
    >
      {showDropGhost ? (
        <DropGhost testid="chat-drop-overlay" label={t("search.chat_drop_hint")} />
      ) : null}
      <ChatToolMenu
        sessions={sessions}
        pending={pending}
        newSessionDisabled={pending || !hasConversation}
        onMenuOpen={() => setPresetsOpen(false)}
        onRunTool={(toolId) => runTool(toolId)}
        onNewSession={() => setNewSessionAsk(true)}
        onLoadSessions={() => void refreshSessions()}
        onOpenSession={(session) => void openSession(session)}
        onDeleteSession={deleteSession}
        onOpenSettings={isBrowser() ? undefined : () => void openChatSettings()}
        onOpenContext={isBrowser() ? undefined : () => setContextOpen(true)}
        contextIntent={contextIntent}
        onHelp={() => openGuide("ai_chat")}
        isToolDisabled={(toolId) => toolDisabled(toolId)}
      />
      <div className="pet-chat__list" ref={listRef}>
        {items.length === 0 && !pending ? (
          <p className="pet-chat__hint">{t("search.chat_empty_hint")}</p>
        ) : null}
        {items.map((m, i) => (
          <ChatMessage
            key={m.localId ?? (m.createdAt ? `${m.createdAt}\t${m.role}` : `#${i}`)}
            item={m}
            index={i}
            askDecision={decisionAsk(i)}
            onAsk={onAskAt}
            onOpenReport={setReportOpen}
            onFollowupNote={followupNote}
            onUndoSection={onUndoSectionAt}
            onRegisterCollect={onRegisterCollectAt}
            onAnswerAnyway={onAnswerAnywayAt}
            onSearchWeb={onSearchWebAt}
            onOpenWebSettings={isBrowser() ? undefined : openWebSettings}
            onSchedule={onScheduleAt}
            onOpenCollectSettings={isBrowser() ? undefined : openCollectSettings}
            text={visibleChatText(m, chatPresets)}
            labels={bubbleLabels}
            onOpenNote={openNote}
            onOpenPlan={onOpenPlanAt}
            selected={menu?.index === i}
            rootProps={rootPropsAt}
            footer={
              // 마지막 AI 응답에만 호버 줄(복사·다시 생성) — 자리는 늘 잡아 두고 보이기만 바꾼다(크기 변화 없음).
              i === lastAssistantIndex && !m.failed ? (
                <div className="chat-msg__hover" data-testid="chat-hover-row">
                  <button
                    type="button"
                    className="pet-chat__icon-btn"
                    aria-label={t("search.chat_copy")}
                    title={t("search.chat_copy")}
                    onClick={() => void runMenu("copy", i)}
                  >
                    <IconCopy size={13} strokeWidth={2} />
                  </button>
                  <button
                    type="button"
                    className="pet-chat__icon-btn"
                    data-testid="chat-down"
                    aria-label={t("search.chat_down")}
                    title={t("search.chat_down")}
                    onClick={() => setDownFor((v) => (v === i ? null : i))}
                  >
                    <IconThumbsDown size={13} strokeWidth={2} />
                  </button>
                  <button
                    type="button"
                    className="pet-chat__icon-btn"
                    aria-label={t("search.chat_menu_regen")}
                    title={t("search.chat_menu_regen")}
                    disabled={pending}
                    onClick={() => void runMenu("regen", i)}
                  >
                    <IconRefresh size={13} strokeWidth={2} />
                  </button>
                </div>
              ) : undefined
            }
            extraFooter={
              downFor === i ? (
                <div className="chat-acts" data-testid="chat-down-reasons">
                  {(["wrong", "no_evidence", "long", "offtopic"] as const).map((r) => (
                    <button key={r} type="button" className="chip-btn" data-testid={`chat-down-${r}`} onClick={() => void downvote(i, r)}>
                      {t(`search.chat_down_${r}`)}
                    </button>
                  ))}
                </div>
              ) : undefined
            }
          />
        ))}
        {pending ? (
          <div className="pet-chat__pending-row">
            <div className="pet-bubble pet-bubble--assistant pet-chat__thinking">
              <ThinkingLoader
                variant="plain"
                phases={[steps.length ? stepLabel(steps[steps.length - 1]) : t("search.chat_waiting")]}
              />
            </div>
            <button
              type="button"
              className="icon-btn icon-btn--sm pet-chat__stop-wait"
              data-testid="chat-stop-wait"
              aria-label={t("search.chat_stop_btn")}
              title={t("search.chat_stop_btn")}
              onClick={stopWait}
            >
              <span className="pet-chat__stop-square" aria-hidden />
            </button>
          </div>
        ) : stopped ? (
          <div className="pet-chat__stopped" data-testid="chat-stopped">
            {t("search.chat_stopped")}
          </div>
        ) : null}
      </div>


      {failure ? (
        <div className="chat-fail-dock">
          <ChatFailureCard
            live
            kind={failure.kind}
            title={failure.kind === "unknown" ? t("search.chat_failed") : t(`search.chat_failure_tag_${failure.kind}`)}
            sentence={failure.kind === "unknown" ? undefined : t(`search.chat_failure_${failure.kind}`)}
            step={failure.failedStep ? t("search.chat_step_failed", { step: stepLabel({ step: failure.failedStep }) }) : undefined}
            raw={failure.raw || failure.detail}
            onDismiss={() => setFailure(null)}
            extra={
              failure.kind === "profile_cap" ? (
                <div style={{ padding: "var(--space-1) var(--space-2)" }} data-testid="chat-failure-cap-pick">
                  <AiProfileSelect value={capPick} onChange={setCapPick} />
                </div>
              ) : undefined
            }
            actions={[
              failure.kind === "profile_cap"
                ? {
                    id: "retry",
                    label: t("search.chat_retry_other_profile"),
                    icon: <IconRetry size={13} strokeWidth={2} />,
                    disabled: pending,
                    onClick: () => retryFailed(failure, false, capPick || undefined),
                  }
                : failureAction(failure.kind) === "settings"
                ? { id: "retry", label: t("search.chat_open_settings"), icon: <IconSettings size={13} strokeWidth={2} />, onClick: () => void openProviderSettings() }
                : {
                    id: "retry",
                    label: t(failureAction(failure.kind) === "shorter" ? "search.chat_retry_shorter" : "search.chat_retry"),
                    icon: <IconRetry size={13} strokeWidth={2} />,
                    disabled: pending,
                    onClick: () => retryFailed(failure, failureAction(failure.kind) === "shorter"),
                  },
            ]}
          />
        </div>
      ) : null}

      {richComposer ? <ChatStatusLine status={brainStatus} workspaceId={activeWorkspaceId} refreshKey={items.length} /> : null}
      {reportOpen ? (
        <Suspense fallback={null}>
        <ReportModal
          runId={reportOpen.run_id}
          noteId={reportOpen.note_id}
          onClose={() => setReportOpen(null)}
          onOpenNote={openNote}
          onFollowup={(id, title) => {
            // 이어 묻기 → 보고서 노트를 컨텍스트로 자동 첨부(W6-4).
            void addCtxNote(id);
            setDraftText(t("search.chat_report_followup_prefill", { title }));
          }}
        />
        </Suspense>
      ) : null}
      <div className="pet-chat__composer" data-note-drop-target="chat:composer">
        {(richComposer ? attaches.some((a) => a.kind === "image") : attaches.length > 0) ? (
          <div className="pet-chat__pending" data-testid="chat-pending-attaches">
            {(richComposer ? attaches.filter((a) => a.kind === "image") : attaches).map((a) => (
              <span
                key={a.id}
                className={a.kind === "image" ? "pet-chat__image-pending" : "pet-chat__file-pending"}
                data-warn={a.kind === "image" && imageWarn ? "true" : undefined}
                title={a.kind === "image" ? imageWarn : undefined}
              >
                {a.kind === "image" && a.previewUrl ? (
                  <img src={a.previewUrl} alt={a.name} />
                ) : (
                  <>
                    <IconFile size={14} strokeWidth={1.8} />
                    <span className="pet-chat__file-pending-name">{a.name}</span>
                  </>
                )}
                <button
                  type="button"
                  className="pet-chat__pending-x"
                  title={t("search.chat_remove_attach")}
                  aria-label={t("search.chat_remove_attach")}
                  onClick={() => removeAttach(a.id)}
                >
                  <IconClose size={12} strokeWidth={2} />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <AskAiContextStrip items={ctxStrip} describeRef={describeCtx} onToggle={toggleCtx} onRemove={removeCtx} leading={presetChipEl} onExit={focusComposer} />
        <ChatComposer
          input={
            richComposer ? (
              <div
                style={{ flex: 1, minWidth: 0 }}
                onPasteCapture={(e) => {
                  const file = imageFileFromClipboard(e.nativeEvent);
                  if (!file) return;
                  e.preventDefault();
                  e.stopPropagation();
                  void addDroppedFiles([file]);
                }}
              >
                <Suspense fallback={<div className="field askai-composer__editor" aria-busy="true" style={{ minHeight: 36 }} />}>
                <LazyChatRichComposer
                  items={items}
                  sessions={sessions}
                  value={composerDoc}
                  onChange={(doc) => setDraft(doc.map((p) => p.v).join(""))}
                  onSubmit={() => {
                    if (canSend) submit((text) => void send(text));
                  }}
                  ctxItems={slashItems}
                  atItems={atItems}
                  onBackspaceEmpty={selectLastChip}
                  placeholder={presetChip ? t("search.chat_preset_placeholder") : t("search.chat_placeholder")}
                  disabled={pending}
                  editorRef={composerEditorRef}
                />
                </Suspense>
              </div>
            ) : undefined
          }
          value={draft}
          onChange={setDraft}
          onSubmit={() => submit((text) => void send(text))}
          pending={pending}
          disabled={pending}
          canSubmit={canSend}
          rows={2}
          placeholder={presetChip ? t("search.chat_preset_placeholder") : t("search.chat_placeholder")}
          sendLabel={t("search.chat_send")}
          stopLabel={t("search.chat_stop_btn")}
          onStop={stopWait}
          inputRef={textareaRef}
          onPaste={(e) => {
            const file = imageFileFromClipboard(e.nativeEvent);
            if (!file) return;
            e.preventDefault();
            void addDroppedFiles([file]);
          }}
          topAction={
            <>
              {presetsOpen ? (
                <div className="overlay pet-chat__presets pet-chat__presets--overlay" data-testid="chat-preset-list">
                  {chatPresets.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="pet-chat__preset"
                      data-testid={`chat-preset-${p.id}`}
                      disabled={pending}
                      onClick={() => runPreset(p)}
                    >
                      <PresetIcon id={p.id} kind={p.kind} />
                      <span className="pet-chat__preset-name">{p.name}</span>
                      {presetHint(p.id) ? <span className="pet-chat__preset-hint">{presetHint(p.id)}</span> : null}
                    </button>
                  ))}
                </div>
              ) : null}
              <button
                type="button"
                className="pet-chat__icon-btn pet-chat__icon-btn--glow"
                data-testid="chat-presets-btn"
                aria-label={t("search.chat_presets")}
                aria-pressed={presetsOpen}
                onClick={() => {
                  setPresetsOpen((open) => !open);
                }}
              >
                <IconBulletList size={14} strokeWidth={2} />
              </button>
            </>
          }
        />
      </div>

      {richComposer ? (
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = "";
            if (files.length) void addDroppedFiles(files);
          }}
        />
      ) : null}
      {notePicker && (
        <InternalNotePicker
          excludeNoteId={activeNoteHead?.id}
          onPick={(id) => {
            setNotePicker(false);
            void addCtxNote(id);
          }}
          onCancel={() => setNotePicker(false)}
        />
      )}
      {contextOpen && (
        <Suspense fallback={null}>
          <NotebookContextModal onClose={() => setContextOpen(false)} onOpenNote={(id) => void useNotesStore.getState().selectNote(id)} />
        </Suspense>
      )}
      {newSessionAsk && (
        <PromptDialog
          title={t("search.chat_new_session_confirm")}
          mode="confirm"
          confirmLabel={t("search.chat_new_session")}
          onCancel={() => setNewSessionAsk(false)}
          onSubmit={() => {
            setNewSessionAsk(false);
            void startNewSession();
          }}
        />
      )}
      {contextPick !== null && (
        <PromptDialog
          title={t("search.chat_menu_add_memory")}
          mode="choice"
          choices={[
            { value: "me", label: t("settings.context_section_me") },
            { value: "standards", label: t("settings.context_section_standards") },
            { value: "ongoing", label: t("settings.context_section_ongoing") },
          ]}
          onCancel={() => setContextPick(null)}
          onSubmit={(value) => {
            const text = contextPick;
            setContextPick(null);
            void addToContext(text, value as ContextSectionKey);
          }}
        />
      )}
      {memoryCandidates && (
        <Suspense fallback={null}>
          <LazyChatMemoryExtractModal
            candidates={memoryCandidates}
            allowDecision={brainOn}
            onSave={saveExtractedMemory}
            onOpenMemory={isBrowser() ? undefined : () => setContextOpen(true)}
            onClose={() => setMemoryCandidates(null)}
          />
        </Suspense>
      )}

      {menu && items[menu.index] ? (
        <ChatMessageMenu
          anchor={{ x: menu.x, y: menu.y }}
          role={items[menu.index].role}
          pending={pending}
          canInsertSection={!!activeNoteHead}
          canDecide={brainOn}
          ask={menu.ask ? { label: menu.ask.dataset.askLabel ?? "", run: () => menu.ask?.click() } : undefined}
          onAction={(action) => void runMenu(action, menu.index, menu.sel)}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}


