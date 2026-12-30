import "../styles/mobileChat.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconRefresh } from "../components/icons";
import { ChatFailureCard } from "../components/leftpanel/chat/ChatFailureCard";
import { ChatMessage, stepLabel } from "../components/leftpanel/chat/ChatMessage";
import type { ChatItemWithParts, ChatStep } from "../components/leftpanel/chat/chatParts";
import { useChatSessions } from "../components/leftpanel/chat/useChatSessions";
import { lastUserIndexOf, listenEvent, useChatTurn, type CtxNote } from "../components/leftpanel/chat/useChatTurn";
import { t } from "../i18n/t";
import type { PetChatHistoryOutput } from "../lib/commands.gen";
import { reportFallback } from "../lib/diag";
import { exampleLines } from "../lib/ghostCandidates";
import { call, callSilent, emitNotice } from "../lib/invoke";
import { deleteNote } from "../lib/noteActions";
import type { ChatAttach } from "../plugins/pet/bridge/petChatContext";
import {
  applyHistory,
  isSessionSwitch,
  PET_CHAT_UPDATED_EVENT,
  rememberChatExtras,
  visibleChatText,
  type ChatHistoryItem,
  type PetChatUpdatedPayload,
} from "../plugins/pet/bridge/petChatHistory";
import { applyChatSectionDetailed, recordChatSectionDone } from "../plugins/pet/bridge/petChatSection";
import { sidebarChatPresets, useAiPresetsStore } from "../stores/aiPresets";
import { useMobileAiAvailability } from "./useMobileAiAvailability";
import { MobileChatComposer } from "./MobileChatComposer";
import { MobileChatSessionSheet } from "./MobileChatSessionSheet";
import { MobileModal } from "./MobileModal";
import type { QueueStatus } from "./syncQueue";

function hasPcOnlyActions(item: ChatItemWithParts): boolean {
  if (item.role !== "assistant") return false;
  if ((item.plannedWrites?.length ?? 0) > 1) return true;
  if (item.planKind || item.planId) return true;
  if (item.runDraft) return true;
  return false;
}

function stepsOf(item: ChatItemWithParts): ChatStep[] {
  const found = item.parts?.find((p): p is { kind: "step"; steps: ChatStep[]; seconds: number } => p.kind === "step");
  return (found?.steps ?? []).filter((s) => s.step !== "done");
}

/**
 * 챗 탭(W7, 목업 §37~§39, A1~A5).
 * - 머리 줄: 세션 이름(`▾`, 탭하면 세션 목록 시트) + 오른쪽 [새 세션] 버튼(MobileApp 은 챗 탭에서 중복 머리를 생략한다).
 * - 본체 `useChatSessions` · `useChatTurn` · `ChatMessage` · `WriteParts`(단건 적용/되돌리기) 재사용.
 * - A1 프리셋 칩 · A2 고스트 문장 · A3 도구/근거 바텀 시트 · A4 단건 쓰기 적용 · A5 PC 전용 동작 안내.
 * - 오프라인 / AI 비활성 시 빈 화면 금지, 이유 안내 문구 표시.
 */
export function MobileChatTab({
  status,
  onOpenNote,
}: {
  status: QueueStatus | null;
  onOpenNote: (noteId: string) => void;
}) {
  const offline = status?.reachable === false;
  const { availability, hint: aiDisabledHint } = useMobileAiAvailability({ probe: true, offline, cooldownMs: 0 });
  const presetList = useAiPresetsStore((s) => s.list);
  const presetsLoaded = useAiPresetsStore((s) => s.loaded);
  const loadPresets = useAiPresetsStore((s) => s.load);

  const [items, setItems] = useState<ChatItemWithParts[]>([]);
  const [draft, setDraft] = useState("");
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [inspectItem, setInspectItem] = useState<ChatItemWithParts | null>(null);
  const [ctxNotes, setCtxNotes] = useState<CtxNote[]>([]);
  const [attaches, setAttaches] = useState<ChatAttach[]>([]);
  const recentAttachRef = useRef<ChatAttach[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sectionLockRef = useRef(new Set<string>());

  const presets = useMemo(() => sidebarChatPresets(presetList), [presetList]);

  const { pending, pendingRef, steps, failure, stopped, stopWait, detach, clearTurnUi, send, regenAt, retryFailed } =
    useChatTurn({
      items,
      setItems,
      ctxNotes,
      setCtxNotes,
      attaches,
      setAttaches,
      noteCtxOff: true,
      chatPresets: presets,
      modelKey: "",
      recentAttachRef,
    });

  const { sessions, refreshSessions, startNewSession, openSession, deleteSession } = useChatSessions({
    items,
    setItems,
    pending,
    onSwitched: clearTurnUi,
  });

  useEffect(() => {
    if (!presetsLoaded && !offline) void loadPresets();
  }, [presetsLoaded, offline, loadPresets]);

  // 대화 기록·세션 목록 초기 로드
  useEffect(() => {
    if (offline) return;
    let cancelled = false;
    void callSilent<PetChatHistoryOutput>("pet_chat_history", {})
      .then((res) => {
        if (!cancelled) setItems((prev) => applyHistory(res.messages ?? [], prev));
      })
      .catch(() => {
        // silent-ok: callSilent 가 진단을 남겼다 — 빈 목록/안내로 폴백
      });
    void refreshSessions();
    return () => {
      cancelled = true;
    };
  }, [offline, refreshSessions]);

  // 데스크톱/다른 기기 변경 실시간 반영(SSE pet-chat-updated)
  useEffect(() => {
    if (offline) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void listenEvent<PetChatUpdatedPayload>(PET_CHAT_UPDATED_EVENT, (e) => {
      if (cancelled) return;
      const switched = isSessionSwitch(e.payload?.reason);
      if (switched) {
        if (pendingRef.current) detach();
        clearTurnUi();
      }
      if (pendingRef.current) return;
      void callSilent<PetChatHistoryOutput>("pet_chat_history", {})
        .then((res) => {
          if (cancelled || pendingRef.current) return;
          setItems((prev) => applyHistory(res.messages ?? [], switched ? undefined : prev));
        })
        .catch(() => {
          // silent-ok: 재조회 실패 시 기존 화면 유지
        });
      void refreshSessions();
    })
      .then((un) => {
        if (cancelled) un();
        else unlisten = un;
      })
      .catch(() => {
        // silent-ok: 이벤트 브리지 없는 테스트 환경
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [offline, detach, clearTurnUi, pendingRef, refreshSessions]);

  // 턴 완료 시 세션 제목 반영 + 스크롤 하단 이동
  const prevPending = useRef(false);
  useEffect(() => {
    if (prevPending.current && !pending && !offline) void refreshSessions();
    prevPending.current = pending;
  }, [pending, offline, refreshSessions]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items.length, pending]);

  const withSectionLock = useCallback(async (row: ChatHistoryItem, index: number, fn: () => Promise<void>) => {
    const key = `${row.createdAt ?? `#${index}`}`;
    if (sectionLockRef.current.has(key)) return;
    sectionLockRef.current.add(key);
    const mark = (busy: boolean) =>
      setItems((prev) =>
        prev.map((r) => (r.createdAt === row.createdAt && r.role === row.role ? { ...r, chipBusy: busy } : r)),
      );
    mark(true);
    try {
      await fn();
    } catch (e) {
      reportFallback("mobile-chat", "section_chip_failed", String((e as { message?: string })?.message ?? e).slice(0, 80));
    } finally {
      sectionLockRef.current.delete(key);
      mark(false);
    }
  }, []);

  const insertSectionAt = useCallback(
    async (index: number) => {
      const item = items[index];
      if (!item || !item.sectionBody || item.sectionDone || item.sectionInserted) return;
      await withSectionLock(item, index, async () => {
        // 백엔드(section_result)는 note_id 를 비워 보낸다. 모바일 챗은 직전에 닫은 activeNote 로 떨어지지 않게 noteId 가 없으면 새 노트 경로만 탄다.
        const done = await applyChatSectionDetailed({
          title: item.sectionTitle,
          body: item.sectionBody!,
          note_id: item.noteId,
          newNoteOnly: !item.noteId,
          sources: item.hits ?? [],
          web_sources: item.webSources,
          aiOrigin: "chat",
        });
        if (!done) return;
        const next = { ...item, sectionInserted: true, sectionDone: done };
        rememberChatExtras(next);
        await recordChatSectionDone(item.createdAt, done);
        setItems((prev) =>
          prev.map((row) =>
            row.createdAt === item.createdAt && row.role === item.role
              ? { ...row, sectionInserted: true, sectionDone: done }
              : row,
          ),
        );
      });
    },
    [items, withSectionLock],
  );

  const undoSectionAt = useCallback(
    async (index: number) => {
      const item = items[index];
      const done = item?.sectionDone;
      if (!item || !done) return;
      await withSectionLock(item, index, async () => {
        try {
          if (done.newNote) await deleteNote(done.noteId);
          else await call("section_delete", { id: done.sectionId });
        } catch {
          return;
        }
        await recordChatSectionDone(item.createdAt, undefined);
        rememberChatExtras({ ...item, sectionInserted: false, sectionDone: undefined });
        setItems((prev) =>
          prev.map((row) =>
            row.createdAt === item.createdAt && row.role === item.role
              ? { ...row, sectionInserted: false, sectionDone: undefined }
              : row,
          ),
        );
      });
    },
    [items, withSectionLock],
  );

  const aiBlocked = !offline && availability !== "ready";
  const inputDisabled = offline || aiBlocked;
  const hasConversation = items.some((it) => it.text.trim().length > 0);
  const liveSession = sessions.find((s) => s.live);
  const sessionTitle =
    liveSession?.title?.trim() ||
    (pending && items.length > 0 ? t("mobile.ai_pending") : t("search.chat_new_session"));

  const suggestions = useMemo(() => exampleLines().slice(0, 4), []);
  const lastStep = steps[steps.length - 1];

  return (
    <div className="mobile-chat-tab" data-testid="mobile-chat-tab">
      <header className="mobile-head">
        <button
          type="button"
          className="mobile-chat-head-title"
          data-testid="chat-session-trigger"
          aria-haspopup="dialog"
          onClick={() => {
            if (!offline) void refreshSessions();
            setSessionsOpen(true);
          }}
        >
          <span>{sessionTitle}</span>
          <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>

        <button
          type="button"
          className="mobile-iconbtn"
          data-testid="chat-new-session"
          disabled={pending || offline || !hasConversation}
          aria-label={t("search.chat_new_session")}
          onClick={() => void startNewSession()}
        >
          <svg className="mobile-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </header>

      {offline && (
        <p className="mobile-offline-banner" role="status" data-testid="chat-offline">
          {t("mobile.offline_chat_hint")}
        </p>
      )}
      {aiBlocked && (
        <p className="mobile-offline-banner" role="status" data-testid="chat-ai-disabled">
          {aiDisabledHint}
        </p>
      )}

      <div ref={scrollRef} className="mobile-scroll mobile-chat-log" data-testid="chat-log">
        {items.length === 0 ? (
          <div className="mobile-chat-empty" data-testid="chat-empty">
            <svg className="mobile-chat-empty-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z" />
            </svg>
            <p>{t("search.chat_empty_hint")}</p>
            <div className="mobile-chat-suggs" role="group" aria-label={t("search.chat_empty_hint")}>
              {suggestions.map((q) => (
                <button
                  key={q}
                  type="button"
                  className="mobile-chat-sugg"
                  data-testid="chat-suggestion"
                  disabled={inputDisabled || pending}
                  onClick={() => void send(q)}
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="mobile-chat-list">
            {items.map((item, idx) => {
              const itemSteps = stepsOf(item);
              const hitCount = item.hits?.length ?? 0;
              const canInspect = item.role === "assistant" && (itemSteps.length > 0 || hitCount > 0);
              const pcOnly = hasPcOnlyActions(item);
              return (
                <ChatMessage
                  key={item.createdAt ? `${item.role}-${item.createdAt}-${idx}` : `${item.role}-${idx}`}
                  item={item}
                  index={idx}
                  text={visibleChatText(item, presets)}
                  onOpenNote={onOpenNote}
                  hidePlanChip
                  onOpenPlan={(row, i) => {
                    if (row.sectionBody && !row.sectionDone) void insertSectionAt(i);
                    else if (row.planKind || row.planId) emitNotice(t("mobile.chat_pc_only_hint"));
                  }}
                  onUndoSection={(i) => void undoSectionAt(i)}
                  onAnswerAnyway={(i) => {
                    const ui = lastUserIndexOf(items.slice(0, i + 1));
                    if (ui >= 0) void regenAt(ui, "", { allowModelKnowledge: true });
                  }}
                  onSearchWeb={(i) => {
                    const ui = lastUserIndexOf(items.slice(0, i + 1));
                    if (ui >= 0) void regenAt(ui, "", { allowWeb: true });
                  }}
                  footer={
                    canInspect ? (
                      <div className="mobile-chat-msg-foot">
                        <button
                          type="button"
                          className="mobile-chat-inspect-btn"
                          data-testid={`chat-inspect-${idx}`}
                          onClick={() => setInspectItem(item)}
                        >
                          {t("mobile.chat_inspect_steps", { steps: itemSteps.length, hits: hitCount })}
                        </button>
                      </div>
                    ) : undefined
                  }
                  extraFooter={
                    pcOnly ? (
                      <p className="mobile-chat-pc-hint" data-testid={`chat-pc-only-${idx}`}>
                        {t("mobile.chat_pc_only_hint")}
                      </p>
                    ) : undefined
                  }
                />
              );
            })}

            {pending && (
              <div className="mobile-chat-pending" role="status" data-testid="chat-pending">
                <span>{lastStep ? stepLabel(lastStep) : t("mobile.ai_pending")}</span>
              </div>
            )}

            {stopped && !pending && (
              <p className="mobile-hint" role="status">
                {t("search.chat_stopped")}
              </p>
            )}

            {failure && !pending && (
              <ChatFailureCard
                title={failure.detail}
                actions={[{ id: "retry", label: t("briefing.retry"), icon: <IconRefresh size={14} strokeWidth={1.8} aria-hidden />, onClick: () => retryFailed(failure) }]}
              />
            )}
          </div>
        )}
      </div>

      <MobileChatComposer
        draft={draft}
        onDraftChange={setDraft}
        presets={presets}
        items={items}
        pending={pending}
        disabled={inputDisabled}
        onSend={(text, opts) => void send(text, opts)}
        onStop={stopWait}
      />

      {sessionsOpen && (
        <MobileChatSessionSheet
          sessions={sessions}
          hasConversation={hasConversation}
          pending={pending}
          offline={offline}
          onOpenSession={openSession}
          onNewSession={startNewSession}
          onDeleteSession={deleteSession}
          onClose={() => setSessionsOpen(false)}
        />
      )}

      {inspectItem && (
        <MobileModal
          title={t("mobile.chat_inspect_title")}
          placement="bottom"
          onClose={() => setInspectItem(null)}
        >
          <div className="mobile-chat-inspect" data-testid="chat-inspect-sheet">
            {stepsOf(inspectItem).length > 0 && (
              <div className="mobile-chat-inspect-sec">
                <h3>{t("search.chat_tools")}</h3>
                <ol className="mobile-chat-step-list">
                  {stepsOf(inspectItem).map((s, i) => (
                    <li key={i}>
                      <span>{stepLabel(s)}</span>
                      {s.detail?.tool && <small>{s.detail.tool}</small>}
                      {s.detail?.query && <small>{s.detail.query}</small>}
                      {s.detail?.notes && s.detail.notes.length > 0 && (
                        <div className="mobile-chat-step-notes">
                          {s.detail.notes.map((n) => (
                            <button
                              key={n.id}
                              type="button"
                              className="mobile-chip"
                              onClick={() => {
                                setInspectItem(null);
                                onOpenNote(n.id);
                              }}
                            >
                              {n.title || t("mobile.queue_untitled")}
                            </button>
                          ))}
                        </div>
                      )}
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {(inspectItem.hits?.length ?? 0) > 0 && (
              <div className="mobile-chat-inspect-sec">
                <h3>{t("mobile.chat_inspect_evidence")}</h3>
                {(inspectItem.hits ?? []).map((h) => (
                  <button
                    key={h.note_id}
                    type="button"
                    className="mobile-row"
                    data-testid={`chat-inspect-note-${h.note_id}`}
                    onClick={() => {
                      setInspectItem(null);
                      onOpenNote(h.note_id);
                    }}
                  >
                    <span className="mobile-row-title">
                      <span>{h.title || t("mobile.queue_untitled")}</span>
                      {h.snippet && <small>{h.snippet}</small>}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </MobileModal>
      )}
    </div>
  );
}
