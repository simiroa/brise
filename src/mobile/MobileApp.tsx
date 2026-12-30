import { Component, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { useShareIn } from "./useShareIn";
import { useQuickAction } from "./useQuickAction";
import type { ImportPlan } from "./mobileImport";
import { MobileAiResultSheet, MobileBriefTab, MobileChatTab, MobileHabitsTab, MobileNote, MobileNotesTab, MobileQaOverlay, MobileSettings, MobileSyncScreen, tryRecoverChunkError } from "./lazyMobile";
import { bumpNoteQueryVersion } from "../lib/noteQuery";

type MobileActionLogMod = typeof import("./mobileActionLog");
import { useBackClosable } from "./useBackClosable";
import { useNotesStore } from "../stores/notes";
import { emitNotice, flushAll } from "../lib/invoke";
import { runGuarded } from "./runGuarded";
import { preloadIntentProps } from "../lib/lazyPreload";
import { queueDrafts, type QueueItemV1 } from "./syncQueueRead";
import "../styles/tokens.css";
import "../styles/mobileShell.css";
import { t } from "../i18n/t";
import { useSettingsStore } from "../stores/settings";
import { useKeyboardOpen } from "./useKeyboardOpen";
import { useMobileBoot } from "./useMobileBoot";
import type { MobileNoteHandle } from "./MobileNote";
import { MobileStatusBar } from "./MobileStatusBar";
import { MobileTabBar, TAB_LABEL_KEY } from "./MobileTabBar";
import { MobileResumeDock } from "./MobileResumeDock";
import type { MobileTab } from "./mobileScreens";
import { useQueueStatus } from "./useQueueStatus";
import { useChatTabVisible } from "./useChatTabVisible";

/**
 * 폰 껍데기(W1 뼈대 + W2 상태 표시, docs/PLAN-2026-11-28-mobile-restart.md): 상태줄 32 + 머리 줄 56 + 탭 화면 + 하단 탭 다섯.
 * 노트 탭에만 우하단 쓰기 버튼. 브리프·습관·노트·챗 화면 내용은 다음 웨이브 — 지금은 빈 자리와 제목뿐.
 * 상태줄을 누르면 연결 화면(하위 화면 — 탭 줄 없이 머리에 뒤로).
 * tokens.css 를 여기서 직접 불러온다 — 데스크톱 App 밑에 얹힌다는 보장이 없어 이 트리가 혼자 칠할 수 있어야 한다.
 */
interface NoteViewState {
  id: string;
  capture?: boolean;
  offlineSavedAt?: number;
  queueDraft?: QueueItemV1 | null;
  seed?: ImportPlan | null;
  autoOpen?: "voice";
}

const FAB_LONG_PRESS_MS = 400;
const FAB_MOVE_SLOP_PX = 10;

class MobileScreenBoundary extends Component<{ resetKey: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err: unknown) {
    tryRecoverChunkError(err, this.props.resetKey);
  }
  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="mobile-void">
        <p>{t("mobile.queue_err_generic")}</p>
        <button type="button" className="mobile-btn" onClick={() => window.location.reload()}>
          {t("mobile.save_retry")}
        </button>
      </div>
    );
  }
}

export function MobileApp() {
  // t() 는 스토어를 구독하지 않는 일반 함수 — load() 가 uiLang 을 채운 뒤 셸이 다시 그려지게 구독한다.
  useSettingsStore((s) => s.uiLang);
  const [tab, setTab] = useState<MobileTab>("brief");
  // 챗 탭은 최초 진입 전까지 지연 로드(lazyPreload)를 지키고, 한 번 열리면 탭을 바꿔도 언마운트하지 않아 진행 중인 턴 상태를 유지한다.
  const [chatMounted, setChatMounted] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  /** 열린 노트(보기·고치기·새 노트·대기열 초안·공유 가져오기 모두 한 화면 — MobileNote). */
  const [noteView, setNoteView] = useState<NoteViewState | null>(null);
  const [syncRev, setSyncRev] = useState(0);
  const [dockRefreshKey, setDockRefreshKey] = useState(0);
  // 열린 노트 화면의 손잡이 — useMobileBoot 가 원격 쓰기 알림(K1)을, 나가기 관문이 저장 실패 확인을 이 ref 로 한다.
  const noteRef = useRef<MobileNoteHandle>(null);
  const openSeq = useRef(0);
  const busyRef = useRef(new Set<string>()); // runGuarded 의 진행 중 key — 이동 동작 공용
  /** 하단 칩을 닫은 대상의 key — 새 노트를 열거나 초안이 바뀌면 key 가 달라져 다시 뜬다. */
  const [dockDismissed, setDockDismissed] = useState<string | null>(null);
  useMobileBoot(noteRef);
  const keyboardOpen = useKeyboardOpen();
  const { status } = useQueueStatus();
  const chatVisible = useChatTabVisible(status);
  const [qaMode, setQaMode] = useState(() => {
    try {
      return localStorage.getItem("brise_mobile_qa_mode") === "1";
    } catch {
      return false; // silent-ok: 저장소 접근 불가 시 기본 끔
    }
  });
  const screenId = noteView ? (noteView.capture ? "view:write" : "view:note") : syncOpen ? "view:sync" : `tab:${tab}`;
  const screenRef = useRef(screenId);
  screenRef.current = screenId;
  const logModRef = useRef<MobileActionLogMod | null>(null);
  const lastQueueSigRef = useRef("");
  const prevNetRef = useRef<{ reachable: boolean | null; pending: number } | null>(null);
  const fabHoldRef = useRef<{ timer: number | null; x: number; y: number; fired: boolean }>({
    timer: null,
    x: 0,
    y: 0,
    fired: false,
  });

  const clearFabHold = () => {
    if (fabHoldRef.current.timer !== null) {
      window.clearTimeout(fabHoldRef.current.timer);
      fabHoldRef.current.timer = null;
    }
  };

  useEffect(() => {
    clearFabHold();
    fabHoldRef.current.fired = false;
    return clearFabHold;
  }, [tab, noteView]);

  useEffect(() => {
    let dead = false;
    let uninst: (() => void) | null = null;
    let unsub: (() => void) | null = null;
    void import("./mobileActionLog")
      .then((m) => {
        if (dead) return;
        // QA 모드일 때만 기록한다 — 설치(click·fetch·console 패치·MutationObserver)도, logModRef 를 통한 행동 기록도.
        const sync = () => {
          const on = m.getMobileQaMode();
          setQaMode(on);
          if (on && !uninst) {
            logModRef.current = m;
            uninst = m.installMobileActionLog();
            m.setMobileLogScreen(screenRef.current);
          } else if (!on && uninst) {
            logModRef.current = null;
            uninst();
            uninst = null;
          }
        };
        sync();
        unsub = m.subscribeMobileQaMode(sync);
      })
      .catch(() => {
        // silent-ok: QA 로거 지연 로드 실패 시 부팅은 계속 진행
      });
    return () => {
      dead = true;
      unsub?.();
      uninst?.();
    };
  }, []);

  useEffect(() => {
    logModRef.current?.setMobileLogScreen(screenId);
  }, [screenId]);

  useEffect(() => {
    if (!status) return;
    const prev = prevNetRef.current;
    prevNetRef.current = { reachable: status.reachable, pending: status.pending };
    if (prev) {
      const reconnected = prev.reachable === false && status.reachable === true;
      const queueDrained = prev.pending > 0 && status.pending < prev.pending && status.reachable !== false;
      if (reconnected || queueDrained) {
        bumpNoteQueryVersion();
        setSyncRev((r) => r + 1);
        setDockRefreshKey((r) => r + 1);
      }
    }
    const sig = `${status.reachable}|${status.pending}|${status.stuck}|${status.lastError ?? ""}`;
    if (sig === lastQueueSigRef.current) return;
    lastQueueSigRef.current = sig;
    logModRef.current?.logMobileAction("state", "queue", {
      reachable: status.reachable,
      pending: status.pending,
      stuck: status.stuck,
      ...(status.lastError ? { err: status.lastError } : {}),
    });
  }, [status]);
  // 챗 탭에 있는데 탭이 접히면 브리프로 — 챗 화면은 마운트된 채라 돌아오면 입력·진행 표시가 남아 있다.
  useEffect(() => { if (!chatVisible) setTab((cur) => (cur === "chat" ? "brief" : cur)); }, [chatVisible]);

  const startDraftView = async (extra: Omit<NoteViewState, "id" | "capture">) => {
    void MobileNote.preload();
    const st = useNotesStore.getState();
    st.discardDraft?.();
    await st.newNote();
    setNoteView({ id: "__draft__", capture: true, ...extra });
  };

  // 공유해 온 사진·글, 열려 온 .md → 새 노트(MobileNote) 시드. 노트 화면이 닫혀 있을 때만 받는다.
  // key 에 importId — 셸 배치는 한 번만 당겨 오므로(useShareIn seen) 다른 이동이 도는 중이어도 버리지 않는다.
  useShareIn(!noteView, (seed) => { void runGuarded(busyRef.current, `share:${seed.importId}`, () => startDraftView({ seed }), t("mobile.open_failed")); });
  // 바로가기·빠른 설정 타일: 새 메모(또는 음성 메모로 바로 열기). 이미 쓰는 중이면 그 화면을 그대로 둔다.
  useQuickAction(true, (k) => { if (!noteView) void openDraftScreen(() => startDraftView(k === "voice" ? { autoOpen: "voice" } : {})); });
  /** 새 쓰기 화면을 여는 길들은 key 하나를 나눠 쓴다 — 연타로 newNote 가 두 번 불리지 않게. */
  function openDraftScreen(fn: () => Promise<unknown>) {
    return runGuarded(busyRef.current, "new", fn, t("mobile.open_failed"));
  }

  // 쓰기 버튼: 이어 쓸 셸 초안이 있어도 새 노트와 똑같이 MobileNote 한 화면으로 연다.
  const openWrite = () => openDraftScreen(async () => {
    const drafts = await queueDrafts();
    if (drafts.length > 0) {
      logModRef.current?.logMobileAction("nav", "open_write", { resumeDraft: true });
      await startDraftView({ queueDraft: drafts[drafts.length - 1] });
      return;
    }
    logModRef.current?.logMobileAction("nav", "open_new_note", { offline: status?.reachable === false });
    await startDraftView({});
  });

  const openVoiceWrite = () => openDraftScreen(async () => {
    logModRef.current?.logMobileAction("nav", "open_voice_note", { offline: status?.reachable === false });
    await startDraftView({ autoOpen: "voice" });
  });

  const openDraft = (item: QueueItemV1) => openDraftScreen(async () => {
    logModRef.current?.logMobileAction("nav", "open_draft_resume");
    await startDraftView({ queueDraft: item });
  });

  /** 노트 열기 — 쓰던 글을 먼저 모으고 스토어에 노트를 올린 뒤 화면을 바꾼다(첫 await 전에 청크를 받기 시작한다). */
  // key 에 노트 id — 같은 노트 연타만 버린다(다른 노트를 이어 누르면 selectNote 의 순번이 마지막 것을 이긴다).
  const openNote = (id: string) => runGuarded(busyRef.current, `open:${id}`, async () => {
    logModRef.current?.logMobileAction("nav", "open_note");
    void MobileNote.preload();
    const seq = ++openSeq.current;
    await flushAll(); // selectNote가 기존 초안을 정리하기 전에 편집기를 먼저 비운다.
    if (seq !== openSeq.current) return;
    const result = await useNotesStore.getState().selectNoteWithResult(id);
    if (seq !== openSeq.current || result === "superseded") return;
    const opened = useNotesStore.getState().activeNote;
    if (result !== "opened" || opened?.note.id !== id) {
      emitNotice(t("mobile.open_failed"));
      return;
    }
    void import("./recentViewed").then((m) => m.rememberViewed(opened)); // 읽기용 사본 — 최근 본 50개(셸이 백그라운드로 최신 유지)
    setNoteView({ id });
  }, t("mobile.open_failed"));
  /** PC 가 안 닿을 때 최근에 본 노트를 **읽기 전용**으로 연다 — 스토어에는 내용 잠금 사본을 올려 모든 편집 길이 막힌다. */
  const openCached = (id: string) => runGuarded(busyRef.current, `open:${id}`, async () => {
    logModRef.current?.logMobileAction("nav", "open_cached");
    const { readCachedNote } = await import("./recentViewed");
    const c = await readCachedNote(id);
    if (!c) { emitNotice(t("mobile.offline_notes_empty")); return; }
    useNotesStore.setState({ activeNote: { ...c.detail, note: { ...c.detail.note, content_locked: true } }, activeDraft: false, savedState: "saved" } as never);
    setNoteView({ id, offlineSavedAt: c.savedAt });
  }, t("mobile.open_failed"));
  /** 노트 나가기 — 오프라인·대기열 초안은 셸 대기열에 seal 하고, 일반 노트는 V5 관문으로 확인한다. */
  const leaveNote = async (force: boolean) => {
    const queued = () => !!noteRef.current?.isQueueDraftActive?.();
    if (!queued()) await noteRef.current?.flushAndMeasure();
    // 저장 못 한 초안도 같은 길(leaveQueueDraft)로 대기열에 넘긴다. 셸 브리지가 없으면 "not_queue" — 아래 V5 관문으로.
    const unsentDraft = !force && useNotesStore.getState().activeDraft && !!noteRef.current?.hasUnsavedFailure?.();
    if (queued() || unsentDraft) {
      const qRes = await noteRef.current?.leaveQueueDraft?.();
      if (qRes !== "not_queue") {
        if (qRes === "closed" || force) {
          if (force) useNotesStore.getState().discardDraft?.();
          logModRef.current?.logMobileAction("nav", "close_note", { queueDraft: true, force });
          setDockRefreshKey((k) => k + 1);
          setNoteView(null);
        } else if (noteRef.current?.hasUnsavedFailure?.()) {
          noteRef.current.showLeaveBlocked?.(() => void closeNote(true)); // 대기열도 못 받았다 — 보관하고 나갈 길을 연다
        }
        return;
      }
    }
    if (!force && noteRef.current?.hasUnsavedFailure?.()) {
      logModRef.current?.logMobileAction("state", "close_note_blocked");
      noteRef.current.showLeaveBlocked?.(() => void closeNote(true));
      return;
    }
    logModRef.current?.logMobileAction("nav", "close_note", { force });
    setDockRefreshKey((k) => k + 1);
    setNoteView(null);
  };
  /** 뒤로·하드웨어 뒤로·설정 이동의 공용 입구 — 연타는 한 번만 돌고, 실패는 새지 않고 화면에 남는다. */
  const closeNote = (force = false): Promise<void> =>
    runGuarded(busyRef.current, "close", () => leaveNote(force), t("mobile.write_leave_failed"));
  useBackClosable(!!noteView, () => void closeNote());

  const qaOverlay = qaMode ? (
    <Suspense fallback={null}>
      <MobileQaOverlay status={status} />
    </Suspense>
  ) : null;

  const openSettings = () => {
    setSyncOpen(false);
    setTab("settings");
  };

  if (noteView) {
    return (
      <div className="mobile-app" data-kbd={keyboardOpen ? "open" : undefined}>
        <MobileScreenBoundary resetKey={screenId}>
          <Suspense fallback={null}>
            <MobileNote
              ref={noteRef}
              capture={noteView.capture}
              offline={status?.reachable === false}
              offlineSavedAt={noteView.offlineSavedAt}
              queueDraft={noteView.queueDraft}
              seed={noteView.seed}
              autoOpen={noteView.autoOpen}
              onBack={() => void closeNote()}
              onOpenNote={(id) => void openNote(id)}
              onOpenSettings={() => void closeNote().then(openSettings)}
            />
          </Suspense>
        </MobileScreenBoundary>
        <Suspense fallback={null}>
          <MobileAiResultSheet />
        </Suspense>
        {qaOverlay}
      </div>
    );
  }

  if (syncOpen) {
    return (
      <div className="mobile-app" data-kbd={keyboardOpen ? "open" : undefined}>
        <MobileScreenBoundary resetKey="view:sync">
          <Suspense fallback={null}>
            <MobileSyncScreen onClose={() => setSyncOpen(false)} onEdit={(item) => { setSyncOpen(false); void openDraft(item); }} />
          </Suspense>
        </MobileScreenBoundary>
        {qaOverlay}
      </div>
    );
  }

  const selectTab = (next: MobileTab) => {
    if (next === "chat") setChatMounted(true);
    setTab(next);
  };
  const fabPreload = preloadIntentProps(MobileNote);

  return (
    <div className="mobile-app" data-kbd={keyboardOpen ? "open" : undefined}>
      <MobileStatusBar status={status} onOpenSync={() => setSyncOpen(true)} />
      {tab !== "habits" && tab !== "chat" && tab !== "settings" && (
        <header className="mobile-head">
          <h1>{t(TAB_LABEL_KEY[tab])}</h1>
        </header>
      )}

      {tab !== "chat" && (
        <main className="mobile-pane" key={tab}>
          <MobileScreenBoundary resetKey={tab}>
            {tab === "brief" ? (
              <Suspense fallback={null}>
                <MobileBriefTab status={status} syncRev={syncRev} onOpenNote={(id) => void openNote(id)} />
              </Suspense>
            ) : tab === "habits" ? (
              <Suspense fallback={null}>
                <MobileHabitsTab status={status} />
              </Suspense>
            ) : tab === "settings" ? (
              <Suspense fallback={null}>
                <MobileSettings status={status} onOpenSync={() => setSyncOpen(true)} />
              </Suspense>
            ) : tab === "notes" ? (
              <Suspense fallback={null}>
                <MobileNotesTab status={status} syncRev={syncRev} onOpenNote={(id) => void openNote(id)} onOpenCached={(id) => void openCached(id)} onOpenDraft={(item) => void openDraft(item)} onOpenSettings={openSettings} />
              </Suspense>
            ) : (
              <div className="mobile-void">
                <p>{t("mobile.shell_empty")}</p>
              </div>
            )}
          </MobileScreenBoundary>
        </main>
      )}

      {chatMounted && (
        <main className="mobile-pane" hidden={tab !== "chat"} data-testid="mobile-chat-pane">
          <MobileScreenBoundary resetKey="tab:chat">
            <Suspense fallback={null}>
              <MobileChatTab status={status} onOpenNote={(id) => void openNote(id)} />
            </Suspense>
          </MobileScreenBoundary>
        </main>
      )}

      {tab === "notes" && (
        <button
          type="button"
          className="mobile-fab"
          aria-label={t("mobile.write_button")}
          title={t("mobile.write_button")}
          onPointerEnter={fabPreload.onPointerEnter}
          onFocus={fabPreload.onFocus}
          onPointerDown={(e) => {
            fabPreload.onPointerDown?.();
            if (e.pointerType === "mouse" && e.button !== 0) return;
            clearFabHold();
            fabHoldRef.current = {
              x: e.clientX,
              y: e.clientY,
              fired: false,
              timer: window.setTimeout(() => {
                fabHoldRef.current.timer = null;
                fabHoldRef.current.fired = true;
                try {
                  navigator.vibrate?.(15);
                } catch {
                  /* silent-ok: vibration blocked/unsupported */
                }
                void openVoiceWrite();
              }, FAB_LONG_PRESS_MS),
            };
          }}
          onPointerMove={(e) => {
            const h = fabHoldRef.current;
            if (h.timer !== null && Math.hypot(e.clientX - h.x, e.clientY - h.y) > FAB_MOVE_SLOP_PX) clearFabHold();
          }}
          onPointerUp={clearFabHold}
          onPointerCancel={clearFabHold}
          onPointerLeave={clearFabHold}
          onContextMenu={(e) => e.preventDefault()}
          onClick={() => {
            if (fabHoldRef.current.fired) {
              fabHoldRef.current.fired = false;
              return;
            }
            void openWrite();
          }}
        >
          <svg className="mobile-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 20h4L19 9l-4-4L4 16z" />
            <path d="m13.5 6.5 4 4" />
          </svg>
        </button>
      )}

      <MobileResumeDock
        dismissed={dockDismissed}
        onDismiss={setDockDismissed}
        offline={status?.reachable === false}
        refreshKey={dockRefreshKey}
        onOpenNote={(id) => void openNote(id)}
        onOpenCached={(id) => void openCached(id)}
        onOpenDraft={(item) => void openDraft(item)}
      />
      <MobileTabBar tab={tab} onTab={selectTab} chat={chatVisible} />
      {qaOverlay}
    </div>
  );
}
