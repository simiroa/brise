import { useEffect, useMemo, useRef, useState, Suspense } from "react";
import { useShallow } from "zustand/react/shallow";
import { useNotesStore, displayTitle } from "../stores/notes";
import { useSettingsStore } from "../stores/settings";
import { HOME_TAB_ID, isHomeTab, isNoteTabId, useTabsStore } from "../stores/tabs";
import { usePresetsStore } from "../stores/presets";
import { IconClose, IconHome, IconPlus, IconAi } from "./icons";
import { NoteIcon } from "./leftpanel/NoteIconControl";
import type { NoteDetail } from "../lib/commands.gen";
import { ContextMenuShell } from "./common/ContextMenuShell";
import { FluidHoverHighlight, useFluidHover } from "./common/FluidHover";
import { ScrollEdgeNav } from "./common/ScrollEdgeNav";
import { call, flushAll } from "../lib/invoke";
import { t } from "../i18n/t";
import { ensureAiAskGate, useAiGlow, AI_GLOW_KEYS } from "../stores/ai";
import type { AskAiTarget } from "./AskAiModal";
import { followPreviewToNote } from "./attachments/useRelatedClickPreview";
import { AskAiModal, EditorPanel } from "../lazySurfaces";
import { preloadIntentProps } from "../lib/lazyPreload";
import { prefersReducedMotion } from "../lib/ui";

// 노트 탭·새 노트 버튼 = 에디터를 여는 의도 — 대시보드에서 처음 노트로 갈 때 대기 화면을 피한다.
const editorIntent = preloadIntentProps(EditorPanel);
/** 노트 탭 하나의 최대 폭 — 넘는 제목은 … (오너 2026-11-26: 긴 제목이 탭 줄을 다 먹었다). */
const TAB_MAX_W = 240;
const SCROLL_ACTIVE_PAD = 40;

function activateHome() {
  useNotesStore.getState().discardDraft();
  useNotesStore.setState({ activeNote: null, activeDraft: false });
  void useTabsStore.getState().setActiveTab(HOME_TAB_ID);
}

export function TabBar() {
  const openTabs = useTabsStore((s) => s.openTabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const closeTab = useTabsStore((s) => s.closeTab);
  const closeAllTabs = useTabsStore((s) => s.closeAllTabs);
  const closeOtherTabs = useTabsStore((s) => s.closeOtherTabs);
  const setActiveTab = useTabsStore((s) => s.setActiveTab);
  const recentClosedTabs = useTabsStore((s) => s.recentClosedTabs);
  const reopenClosedTab = useTabsStore((s) => s.reopenClosedTab);
  const noteIndex = useNotesStore((s) => s.noteIndex);
  const activeNoteMeta = useNotesStore(
    useShallow((s) =>
      s.activeNote
        ? {
            id: s.activeNote.note.id,
            title: s.activeNote.note.title,
            icon: s.activeNote.note.icon,
          }
        : null
    )
  );
  const selectNote = useNotesStore((s) => s.selectNote);
  const newNote = useNotesStore((s) => s.newNote);
  const ensureNoteSummaries = useNotesStore((s) => s.ensureNoteSummaries);
  const aiEnabled = useSettingsStore((s) => s.aiEnabled);

  const [tabCtx, setTabCtx] = useState<{ id: string; x: number; y: number } | null>(null);
  const [askAiTarget, setAskAiTarget] = useState<AskAiTarget | null>(null);

  // 유동 hover — 가로 탭 스트립. 스트립 자체가 스크롤 컨테이너이자 항목의 직계 부모라
  // fh-host 를 여기 바로 단다(별도 내부 래퍼 없음 → 스크롤 중에도 하이라이트가 따라온다).
  const stripRef = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(stripRef, { axis: "x", itemSelector: "[data-fh-item]" });

  const handleCloseAll = () => {
    closeAllTabs();
    // After close-all, active is home — clear editor (no note selected).
    useNotesStore.getState().discardDraft();
    useNotesStore.setState({ activeNote: null, activeDraft: false });
    setTabCtx(null);
  };

  const handleCloseOthers = (keepId: string) => {
    closeOtherTabs(keepId);
    if (isHomeTab(keepId)) {
      activateHome();
    } else {
      followPreviewToNote(keepId);
      void selectNote(keepId);
    }
    setTabCtx(null);
  };

  const saveAsPreset = usePresetsStore((s) => s.saveFromNote);
  const handleSaveAsPreset = async (id: string) => {
    await flushAll();
    try {
      const detail = await call<NoteDetail>("note_get", { id });
      await saveAsPreset(detail.note.title, (detail.sections.find((s) => s.kind === "text") ?? detail.sections[0])?.body_md ?? "");
    } catch {
      /* call() 이 이미 토스트를 띄웠다 */
    }
  };

  const titleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const id of openTabs) {
      const found = noteIndex.get(id);
      if (found) map.set(id, displayTitle(found.title));
    }
    if (activeNoteMeta) {
      map.set(activeNoteMeta.id, displayTitle(activeNoteMeta.title));
    }
    return map;
  }, [openTabs, noteIndex, activeNoteMeta]);

  const lastTitlesRef = useRef<Map<string, string>>(new Map());
  const shownTitleById = useMemo(() => {
    const prev = lastTitlesRef.current;
    const next = new Map<string, string>();
    for (const id of openTabs) {
      const title = titleById.get(id) ?? prev.get(id);
      if (title !== undefined) next.set(id, title);
    }
    lastTitlesRef.current = next;
    return next;
  }, [openTabs, titleById]);

  const iconById = useMemo(() => {
    const map = new Map<string, string | null>();
    for (const id of openTabs) {
      const found = noteIndex.get(id);
      if (found) map.set(id, found.icon);
    }
    if (activeNoteMeta) map.set(activeNoteMeta.id, activeNoteMeta.icon);
    return map;
  }, [openTabs, noteIndex, activeNoteMeta]);

  const openAskAi = (id: string) => {
    const target: AskAiTarget = { kind: "note", noteId: id, noteTitle: shownTitleById.get(id) ?? t("note.untitled_note") };
    setTabCtx(null);
    void (async () => {
      if (!(await ensureAiAskGate())) return;
      setAskAiTarget(target);
    })();
  };

  const missingKey = useMemo(
    () => openTabs.filter((id) => !titleById.has(id)).join(","),
    [openTabs, titleById]
  );
  const inFlightRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!missingKey) return;
    const missing = missingKey.split(",").filter((id) => !inFlightRef.current.has(id));
    if (missing.length === 0) return;
    for (const id of missing) inFlightRef.current.add(id);
    void ensureNoteSummaries(missing).finally(() => {
      for (const id of missing) inFlightRef.current.delete(id);
    });
  }, [missingKey, ensureNoteSummaries]);

  const homeOn = isHomeTab(activeTabId);

  // 활성 노트 탭으로 전환되면 가장자리 페이드 안쪽으로 부드럽게 스크롤한다.
  useEffect(() => {
    if (homeOn) return;
    const strip = stripRef.current;
    if (!strip) return;
    const activeEl = strip.querySelector<HTMLElement>(`[data-tab="${activeTabId}"]`);
    if (!activeEl) return;
    const sRect = strip.getBoundingClientRect();
    const tRect = activeEl.getBoundingClientRect();
    if (sRect.width === 0 || tRect.width === 0) return;
    let delta = 0;
    if (tRect.left < sRect.left + SCROLL_ACTIVE_PAD) delta = tRect.left - (sRect.left + SCROLL_ACTIVE_PAD);
    else if (tRect.right > sRect.right - SCROLL_ACTIVE_PAD) delta = tRect.right - (sRect.right - SCROLL_ACTIVE_PAD);
    if (Math.abs(delta) > 1) {
      if (typeof strip.scrollBy === "function") {
        strip.scrollBy({ left: delta, behavior: prefersReducedMotion() ? "auto" : "smooth" });
      } else {
        strip.scrollLeft += delta;
      }
    }
  }, [activeTabId, homeOn, openTabs.length]);

  const tabStyle = (on: boolean) =>
    ({
      display: "flex",
      alignItems: "center",
      gap: "var(--space-4)",
      padding: "0 var(--space-6)",
      cursor: "pointer",
      borderRight: "1px solid var(--divider)",
      whiteSpace: "nowrap",
      maxWidth: TAB_MAX_W,
      flexShrink: 0,
      position: "relative",
      background: on ? "var(--sel)" : "transparent",
      boxShadow: on ? "inset 0 -2px 0 var(--accent)" : undefined,
      color: on ? undefined : "var(--muted)",
    }) as const;

  return (
    <div
      style={{
        display: "flex",
        alignItems: "stretch",
        height: "var(--row-doctabs)",
        borderBottom: "1px solid var(--divider)",
      }}
    >
      {/* 고정 대시보드(홈) 탭 — ScrollEdgeNav 바깥에 두어 노트 탭이 넘쳐도 항상 맨 왼쪽에 남는다. */}
      <div
        data-tab="home"
        role="button"
        aria-label={t("tabs.home")}
        onClick={() => activateHome()}
        style={{ ...tabStyle(homeOn), flex: "none" }}
        title={t("tabs.home")}
      >
        <IconHome
          size={16}
          strokeWidth={2}
          aria-hidden="true"
          style={{ color: homeOn ? "var(--accent)" : undefined }}
        />
        {homeOn && (
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: -2,
              height: 2,
              background: "var(--accent)",
            }}
          />
        )}
      </div>

      <ScrollEdgeNav
        axis="x"
        scrollRef={stripRef}
        startLabel={t("tabs.scroll_left")}
        endLabel={t("tabs.scroll_right")}
        deps={[openTabs, activeTabId, shownTitleById]}
        style={{ flex: 1, minWidth: 0, height: "100%" }}
      >
        <div
          ref={stripRef}
          className="scroll noscroll fh-host"
          style={{ display: "flex", overflowX: "auto", flex: 1, minWidth: 0, height: "100%" }}
          {...hover.handlers}
        >
          <FluidHoverHighlight hover={hover} />
          {openTabs.map((id) => {
            const on = id === activeTabId;
            const title = shownTitleById.get(id) ?? t("note.untitled_note");
            const icon = iconById.get(id) ?? null;
            return (
              <TabRow
                key={id}
                id={id}
                on={on}
                title={title}
                icon={icon}
                tabStyle={tabStyle(on)}
                onClick={() => {
                  void setActiveTab(id);
                  followPreviewToNote(id);
                  void selectNote(id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setTabCtx({ id, x: e.clientX, y: e.clientY });
                }}
                onClose={(e) => {
                  e.stopPropagation();
                  const wasActive = id === activeTabId;
                  closeTab(id);
                  if (wasActive) {
                    const next = useTabsStore.getState().activeTabId;
                    if (isNoteTabId(next)) {
                      followPreviewToNote(next);
                      void selectNote(next);
                    } else {
                      useNotesStore.getState().discardDraft();
                      useNotesStore.setState({ activeNote: null, activeDraft: false });
                    }
                  }
                }}
              />
            );
          })}
        </div>
      </ScrollEdgeNav>

      <button
        type="button"
        className="tab-new-btn"
        {...editorIntent}
        onClick={() => newNote().catch(console.error)}
        title={t("note.new_note")}
      >
        <IconPlus size={16} strokeWidth={2.2} />
      </button>

      <ContextMenuShell
        anchor={tabCtx}
        onClose={() => setTabCtx(null)}
        minWidth={160}
      >
        <button
          type="button"
          className="menu-row menu-item"
          onClick={() => handleCloseOthers(tabCtx!.id)}
          style={{ color: "inherit" }}
        >
          <span>{t("tabs.close_others")}</span>
        </button>
        <button
          type="button"
          className="menu-row menu-item"
          onClick={handleCloseAll}
          style={{ color: "inherit" }}
        >
          <span>{t("tabs.close_all")}</span>
        </button>
        {recentClosedTabs.length > 0 && (
          <button
            type="button"
            className="menu-row menu-item"
            onClick={() => {
              setTabCtx(null);
              const id = reopenClosedTab();
              if (id) {
                followPreviewToNote(id);
                void selectNote(id);
              }
            }}
            style={{ color: "inherit" }}
          >
            <span>{t("tabs.reopen_closed")}</span>
          </button>
        )}
        <button
          type="button"
          className="menu-row menu-item"
          onClick={() => {
            if (!tabCtx) return;
            const id = tabCtx.id;
            setTabCtx(null);
            void handleSaveAsPreset(id);
          }}
          style={{ color: "inherit" }}
        >
          <span>{t("presets.save_as_preset")}</span>
        </button>
        {aiEnabled && (
          <button
            type="button"
            className="menu-row menu-item"
            onClick={() => {
              if (tabCtx) openAskAi(tabCtx.id);
            }}
            style={{ color: "inherit" }}
          >
            <IconAi size={15} strokeWidth={1.8} />
            <span>{t("ai.ask_ai")}</span>
          </button>
        )}
      </ContextMenuShell>

      {askAiTarget && (
        <Suspense fallback={null}>
          <AskAiModal target={askAiTarget} onClose={() => setAskAiTarget(null)} />
        </Suspense>
      )}
    </div>
  );
}

function TabRow({
  id,
  on,
  title,
  icon,
  tabStyle,
  onClick,
  onContextMenu,
  onClose,
}: {
  id: string;
  on: boolean;
  title: string;
  icon: string | null;
  tabStyle: React.CSSProperties;
  onClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onClose: (e: React.MouseEvent) => void;
}) {
  const isGlow = useAiGlow(AI_GLOW_KEYS.note(id));
  return (
    <div
      data-tab={id}
      data-fh-item="true"
      data-ai-glow={isGlow || undefined}
      data-ai-glow-inset="true"
      {...editorIntent}
      onClick={onClick}
      onContextMenu={onContextMenu}
      style={tabStyle}
    >
      <NoteIcon icon={icon} size={14} />
      <span
        title={title}
        style={{
          fontSize: "var(--text-md)",
          fontWeight: 600,
          color: on ? "var(--accent)" : undefined,
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {title}
      </span>
      <button
        type="button"
        className="tab-close"
        onClick={onClose}
        aria-label={t("tabs.close_tab", { title })}
        title={t("tabs.close_tab", { title })}
        style={{ marginLeft: "var(--space-2xs)" }}
      >
        <IconClose size={13} strokeWidth={2} aria-hidden="true" />
      </button>
      {on && (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: -2,
            height: 2,
            background: "var(--accent)",
          }}
        />
      )}
    </div>
  );
}
