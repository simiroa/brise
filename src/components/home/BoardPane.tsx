/**
 * Home → 작업 (board) tab — kanban of notes by status with a "알려줘" (remind) pin + checkbox items.
 * Spec: docs/DASHBOARD.md §3.2. Data: dashboard_board / todo_toggle / note_set_status.
 * Layout reference only: docs/mockups/dashboard-home-tab.html — tokens only, no mockup CSS.
 *
 * DnD: reuses pointer-based noteDrag (HTML5 DnD is blocked by Tauri dragDropEnabled for OS
 * file drops — see lib/noteDrag.ts). Drop target prefix `board-status:` so tree handlers ignore us.
 *
 * This file is assembly only — card/column rendering lives in board/BoardCard.tsx and
 * board/BoardColumn.tsx, status/target helpers in board/status.ts.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { call } from "../../lib/invoke";
import type {
  BoardColumn as BoardColumnData,
  BoardNote,
  BoardResult,
  BoardTodoItem,
  TodoToggleResult,
} from "../../lib/commands.gen";
import { setNoteStatus, setNotesStatus } from "../../lib/noteActions";
import { applyClick, EMPTY_SELECTION, pruneSelection, selectSingle, type ClickMods, type Selection } from "../../stores/selection";
import { useNoteQueryVersion } from "../../lib/noteQuery";
import { useSettingsStore } from "../../stores/settings";
import { useNotesStore } from "../../stores/notes";
import { useUiStore } from "../../stores/ui";
import { useFolderFilter } from "../../lib/useFolderFilter";
import { t } from "../../i18n/t";
import { usePendingDelay } from "../../lib/usePendingDelay";
import { PendingIndicator } from "../common/PendingIndicator";
import { registerNoteDropHandler } from "../../lib/noteDrag";
import { BoardColumn } from "./board/BoardColumn";
import { BOARD_DROP_PREFIX, parseStatusTarget, statusTargetId } from "./board/status";
import { useDashboardSearchHits } from "./useDashboardSearchHits";
import { useDashboardReveal } from "./useDashboardReveal";
import { useTaxonomyStore } from "../../stores/taxonomy";
import { useEscapeConsumer } from "../../lib/overlayStack";
import { IconPlus } from "../icons";

export function BoardPane({ active = true }: { active?: boolean }) {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const selectNote = useNotesStore((s) => s.selectNote);
  const openCtx = useUiStore((s) => s.openCtx);
  const customStatuses = useTaxonomyStore((s) => s.statuses);
  // 열 종류(완료류 = 핀 면제)는 서버 정렬에도 들어간다 — 종류가 바뀌면 다시 읽는다. 이름·색 변경엔 안 읽게 종류만 뽑은 문자열.
  const kindsKey = useSettingsStore((s) =>
    Object.entries(s.statusStyle)
      .filter(([, e]) => e.kind)
      .map(([k, e]) => `${k}:${e.kind}`)
      .sort()
      .join(","),
  );
  // New-status entry point (2026-09-08 owner): a narrow slot at the far right of the column row,
  // not a nav-row button — it's a board concern. Hidden by the status_add_locked setting.
  const addStatus = useTaxonomyStore((s) => s.addStatus);
  const statusAddLocked = useSettingsStore((s) => s.statusAddLocked);
  const doneAutohide = useSettingsStore((s) => s.boardDoneAutohide);
  const [addingStatus, setAddingStatus] = useState(false);
  const [statusDraft, setStatusDraft] = useState("");
  const cancelAddStatus = useCallback(() => {
    setAddingStatus(false);
    setStatusDraft("");
  }, []);
  const commitAddStatus = useCallback(() => {
    const name = statusDraft.trim();
    cancelAddStatus();
    if (name) void addStatus(name);
  }, [statusDraft, addStatus, cancelAddStatus]);
  // Global dashboard search (HomeTab) — dim non-matching cards, never filter them out.
  const searchHits = useDashboardSearchHits();
  // Dashboard-wide folder filter (nav row dot control, stores/ui.ts) — unlike search, this
  // actually narrows the card list (see `displayColumns` below). BoardNote itself carries no
  // folder_id (dashboard_board doesn't return one — see commands.gen.ts), so folder is resolved
  // per-card through the note index loadTree() already populated for the whole workspace.
  const { scope: folderScope } = useFolderFilter();
  const noteIndex = useNotesStore((s) => s.noteIndex);

  const [columns, setColumns] = useState<BoardColumnData[] | null>(null);
  // Mirror for the drop handler (registered once) so it reads columns without a setState updater.
  const columnsLatest = useRef<BoardColumnData[] | null>(null);
  columnsLatest.current = columns;
  const colKeyOf = (noteId: string) => {
    const col = columnsLatest.current?.find((c) => c.notes.some((n) => n.id === noteId));
    return col ? statusTargetId(col.status) : "";
  };
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  // 카드 선택 — 한 열 안에서만(2026-11-10 오너): 클릭 1장, Ctrl/Cmd 토글, Shift 범위, 빈 여백 끌기.
  // 순수 리듀서는 트리와 같은 것(stores/selection.ts)이지만 상태는 여기 로컬이다 — 트리의 공용
  // 스토어(useSelectionStore.notes)에 두면 트리가 자기 행 기준으로 prune 해 칸반 선택을 지우고,
  // 2장 이상이면 왼쪽 패널에 트리 선택 바까지 뜬다. 더블클릭은 그대로 열기(onOpen).
  // 빈 곳 클릭·Esc 로 해제. `col` = statusTargetId(열 상태).
  const [selection, setSelection] = useState<{ col: string; sel: Selection } | null>(null);
  const selectionLatest = useRef(selection);
  selectionLatest.current = selection;
  const selectedIds = useMemo(() => new Set(selection?.sel.ids ?? []), [selection]);
  const showPending = usePendingDelay(loading, 150);
  // Bumped to re-fetch without a second load path (e.g. todo_toggle's CONFLICT recovery below) —
  // same reloadToken convention as CalendarTab.
  const [reloadToken, setReloadToken] = useState(0);
  const batchMoving = useRef(0);
  // Live refresh (GRILL-2026-11-10 B2): any note write elsewhere (editor, tree, context menu,
  // approved agent write, sync) routes through patchNoteSummary/loadTree → bumpNoteQueryVersion.
  // This pane stays mounted once visited (HomeTab), so only follow the signal while visible —
  // same gate as CalendarTab; a write made while hidden is picked up on the next show.
  // ponytail: full dashboard_board re-read per (250ms-coalesced) bump; patch per note only if
  // bench:app shows lag near the 1000-card cap.
  const liveNoteQueryVersion = useNoteQueryVersion();
  const seenNoteQueryVersion = useRef(liveNoteQueryVersion);
  if (active) seenNoteQueryVersion.current = liveNoteQueryVersion;
  const noteQueryVersion = seenNoteQueryVersion.current;

  // Wave E reveal handler: scroll focused note card into center view. Consumption/tab-guard
  // ordering lives in useDashboardReveal (see that file — fixes stale replay on tab switch).
  // Scoped to this pane, never `document`: the sidebar's own note rows (TagsExpandedNoteRow) and
  // the timeline canvas carry the same data-note-id, and the sidebar renders BEFORE the dashboard
  // in App.tsx — a document-wide lookup scrolls whichever one happens to come first in the DOM.
  const paneRef = useRef<HTMLDivElement>(null);
  useDashboardReveal("board", useCallback((noteId: string) => {
    setSelection({ col: colKeyOf(noteId), sel: selectSingle(noteId) });
    requestAnimationFrame(() => {
      const el = paneRef.current?.querySelector(`[data-note-id="${noteId}"]`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
      }
    });
  }, []));

  // Stale-response guard (dashboard audit P1 #1): a rapid notebook switch can let an in-flight
  // dashboard_board for the OLD notebook resolve after the new notebook's request and overwrite
  // its board. Same `let cancelled = false` pattern as CalendarTab/TimelineTab/HomeMapPane.
  useEffect(() => {
    if (!workspaceId) {
      setColumns([]);
      return;
    }
    // 여러 장 이동이 도는 동안엔 다시 읽지 않는다 — 한 장씩 쓰는 사이에 읽으면 아직 안 쓴 카드가 원래
    // 열로 튀었다가 다시 온다. 배치가 끝나면 reloadToken 으로 한 번 읽는다(아래 드롭 핸들러).
    if (batchMoving.current > 0) return;
    let cancelled = false;
    setLoading(true);
    setError(false);
    void (async () => {
      try {
        const res = await call<BoardResult>("dashboard_board", {
          workspace_id: workspaceId,
        });
        if (cancelled) return;
        // Server sort order (pinned → schedule asc → updated_at desc) is kept as-is.
        // res.total_matched/cap/capped are no longer surfaced in the UI (QA: the
        // "showing top N of M" banner was noise) — BoardResult still carries them.
        setColumns(res.columns);
      } catch {
        if (cancelled) return;
        setError(true);
        setColumns([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspaceId, reloadToken, customStatuses, noteQueryVersion, kindsKey]);


  // Drop → setNoteStatus (shared mover). Optimistic column move, rolled back when it reports failure.
  useEffect(
    () =>
      registerNoteDropHandler((noteId, targetId) => {
        if (!targetId.startsWith(BOARD_DROP_PREFIX)) return;
        const raw = targetId.slice(BOARD_DROP_PREFIX.length);
        const nextStatus = parseStatusTarget(raw);

        // Compute the move from the latest committed columns, then do side effects OUTSIDE any
        // setState updater — updaters must be pure (StrictMode runs them twice, which used to send
        // note_set_status twice per drop in dev; GRILL-2026-11-10 B1).
        const prev = columnsLatest.current;
        if (!prev) return;
        const fromColIx = prev.findIndex((c) => c.notes.some((n) => n.id === noteId));
        if (fromColIx < 0 || prev[fromColIx].status === nextStatus) return;
        const toColIx = prev.findIndex((c) => (c.status ?? null) === nextStatus);
        if (toColIx < 0) return;
        // 여러 장 선택 중인 카드를 끌었으면 선택 전체가 옮겨진다(선택은 한 열 안에만 있다).
        const cur = selectionLatest.current;
        const fromNotes = prev[fromColIx].notes;
        const moving = new Set(
          cur && cur.sel.ids.length >= 2 && cur.sel.ids.includes(noteId)
            ? cur.sel.ids.filter((id) => fromNotes.some((n) => n.id === id))
            : [noteId],
        );
        const moved = fromNotes.filter((n) => moving.has(n.id));

        // Optimistic move: append to target (server re-sorts on the next reload, which the
        // summary patch inside setNoteStatus triggers via noteQueryVersion).
        const next = prev.map((c, i) =>
          i === fromColIx
            ? { ...c, notes: c.notes.filter((n) => !moving.has(n.id)) }
            : i === toColIx
              ? { ...c, notes: [...c.notes, ...moved] }
              : c,
        );
        columnsLatest.current = next;
        setColumns(next);
        if (moving.size === 1) {
          // Shared mover: seq guard, summary rollback, undo toast (Q3). false = this write failed.
          void setNoteStatus(noteId, nextStatus).then((ok) => {
            if (!ok) setColumns(prev);
          });
          return;
        }
        // 선택이 카드를 따라간다 — 옮긴 묶음을 이어서 또 옮길 수 있게.
        if (cur) setSelection({ col: raw, sel: cur.sel });
        // 되돌리기 토스트는 배치에 한 번(setNotesStatus). 끝나면 서버 상태로 한 번 다시 읽는다 — 일부
        // 실패도 여기서 맞춰진다(call() 이 실패마다 이미 알렸다).
        batchMoving.current += 1;
        void setNotesStatus([...moving], nextStatus).finally(() => {
          batchMoving.current -= 1;
          setReloadToken((n) => n + 1);
        });
      }),
    [],
  );

  // Deliberately unfiltered — this is "does the workspace have any notes at all" (drives the
  // board-workspace-empty banner below), which must stay true even when a folder filter narrows
  // every column to zero cards (that's a filter result, not an empty workspace).
  const totalNotes = useMemo(
    () => (columns ?? []).reduce((n, c) => n + c.notes.length, 0),
    [columns],
  );

  // Folder filter narrows the rendered card list (AND'd with the existing search dim above —
  // search never removes cards, so nothing to conflict with; a card must simply belong to the
  // active folder to render at all).
  const displayColumns = useMemo(() => {
    if (!columns) return columns;
    // 완료 카드 자동 숨김(설정 › 대시보드 › 칸반): 완료 열에서 updated_at 이 기준일보다 오래된 카드는 안 그린다.
    // ponytail: '완료' 키 하나만 본다 — W3(GRILL-2026-11-10 Q7a)가 열별 노출 정책(status_at 기준, 서버 쿼리)으로 이 전역 설정을 대체한다.
    // totalNotes(빈 노트북 판정)는 columns 원본을 읽으므로 숨겨도 "노트가 없다" 안내가 뜨지 않는다.
    const days = doneAutohide === "7d" ? 7 : doneAutohide === "30d" ? 30 : 0;
    const cutoff = days > 0 ? Date.now() - days * 86_400_000 : 0;
    if (!folderScope && cutoff === 0) return columns;
    return columns.map((col) => ({
      ...col,
      notes: col.notes.filter((n) => {
        if (folderScope && !folderScope.has(noteIndex.get(n.id)?.folder_id ?? "")) return false;
        if (cutoff > 0 && col.status === "done") {
          const at = Date.parse(n.updated_at);
          if (Number.isFinite(at) && at < cutoff) return false;
        }
        return true;
      }),
    }));
  }, [columns, folderScope, noteIndex, doneAutohide]);

  // Horizontal scroll overflow tracking & edge fade (Wave KANBAN, docs/HANDOFF-2026-10-18-board-easy.md)
  const columnsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = columnsRef.current;
    if (!el) return;

    let rafId = 0;
    const updateFade = () => {
      rafId = 0;
      const { scrollLeft, scrollWidth, clientWidth } = el;
      const hasOverflow = scrollWidth > clientWidth;
      const canScrollLeft = hasOverflow && scrollLeft > 1;
      const canScrollRight = hasOverflow && scrollLeft < scrollWidth - clientWidth - 1;

      if (canScrollLeft) {
        el.setAttribute("data-fade-left", "true");
      } else {
        el.removeAttribute("data-fade-left");
      }

      if (canScrollRight) {
        el.setAttribute("data-fade-right", "true");
      } else {
        el.removeAttribute("data-fade-right");
      }
    };

    const scheduleUpdate = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(updateFade);
    };

    updateFade();

    el.addEventListener("scroll", scheduleUpdate, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(scheduleUpdate);
      ro.observe(el);
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      el.removeEventListener("scroll", scheduleUpdate);
      ro?.disconnect();
    };
  }, [displayColumns, addingStatus]);

  const onToggleExpand = useCallback((noteId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(noteId)) next.delete(noteId);
      else next.add(noteId);
      return next;
    });
  }, []);

  const onDragStartCollapse = useCallback((noteId: string) => {
    setExpandedIds((prev) => {
      if (!prev.has(noteId)) return prev;
      const next = new Set(prev);
      next.delete(noteId);
      return next;
    });
  }, []);

  const onOpen = useCallback(
    (noteId: string) => {
      void selectNote(noteId);
    },
    [selectNote],
  );

  const onSelect = useCallback(
    (col: string, noteId: string, mods: ClickMods, orderedIds: readonly string[]) =>
      setSelection((prev) => ({
        col,
        // 다른 열을 누르면 그 열에서 새로 시작한다 — 선택은 한 열 안에만.
        sel: applyClick(prev?.col === col ? prev.sel : EMPTY_SELECTION, noteId, mods, orderedIds),
      })),
    [],
  );
  const clearSelection = useCallback(() => setSelection(null), []);
  const onMarqueeSelect = useCallback(
    (col: string, ids: string[]) =>
      setSelection(ids.length ? { col, sel: { ids, anchor: ids[0], anchorIndex: null } } : null),
    [],
  );

  // 선택은 **보이는 카드만** — 열이 자기 보이는 목록(이동·보관·삭제·폴더 필터·열 검색 반영)이 바뀔 때마다
  // 부른다(BoardColumn). 가려진 카드가 선택에 남으면 여러 장 메뉴의 삭제·보관이 화면에 없는 카드까지 쳤다.
  // 트리도 필터된 행 기준으로 prune 한다(notetree/index.tsx) — 같은 규칙. 바뀐 게 없으면 같은 객체라 다시 안 그린다.
  const pruneSelectionTo = useCallback(
    (col: string, visibleIds: readonly string[]) =>
      setSelection((prev) => {
        if (!prev || prev.col !== col) return prev;
        const sel = pruneSelection(prev.sel, visibleIds);
        if (sel === prev.sel) return prev;
        return sel.ids.length ? { col, sel } : null;
      }),
    [],
  );

  // Esc = 해제 — 앱의 Escape 체인에 한 단계로 올린다(lib/overlayStack). 맨 위 한 장만 닫히므로, 선택한 채
  // 연 우클릭 메뉴·대화상자에서 Esc 를 누르면 그것만 닫히고 선택은 남는다(전역 keydown 이던 때는 둘 다 사라졌다).
  useEscapeConsumer(selection !== null && active, () => setSelection(null));

  const onContextMenu = useCallback(
    (noteId: string, x: number, y: number) => {
      // 선택된 카드(2장 이상)를 우클릭 = 여러 장 메뉴(트리와 같은 메뉴·같은 실행, useNoteBatchActions).
      // 선택 밖 카드는 그 한 장만 고르고 한 장 메뉴 — 탐색기 관례.
      const cur = selectionLatest.current;
      if (cur && cur.sel.ids.length >= 2 && cur.sel.ids.includes(noteId)) {
        openCtx(noteId, x, y, cur.sel.ids);
        return;
      }
      setSelection({ col: colKeyOf(noteId), sel: selectSingle(noteId) });
      openCtx(noteId, x, y);
    },
    [openCtx],
  );

  const onToggleTodo = useCallback(
    async (note: BoardNote, item: BoardTodoItem) => {
      try {
        const result = await call<TodoToggleResult>("todo_toggle", {
          note_id: note.id,
          section_id: item.section_id,
          line_index: item.line_index,
          expected_checked: item.checked,
        });
        // Local patch only — no full board refresh on success.
        setColumns((prev) => {
          if (!prev) return prev;
          return prev.map((col) => ({
            ...col,
            notes: col.notes.map((n) => {
              if (n.id !== note.id) return n;
              const items = n.items.map((it) =>
                it.section_id === item.section_id && it.line_index === item.line_index
                  ? { ...it, checked: result.checked }
                  : it,
              );
              return {
                ...n,
                items,
                unchecked_count: items.filter((it) => !it.checked).length,
                updated_at: result.updated_at,
              };
            }),
          }));
        });
        // Desktop remoteNoteWrite drops this window's own echo; reselect so open editor reloads body.
        if (useNotesStore.getState().activeNote?.note.id === note.id) {
          void useNotesStore.getState().selectNote(note.id);
        }
      } catch (e) {
        const code = (e as { code?: string } | null)?.code;
        // CONFLICT / NOT_FOUND / VALIDATION: refresh board (call() already toasted AppError).
        if (code === "CONFLICT" || code === "NOT_FOUND" || code === "VALIDATION") {
          setReloadToken((n) => n + 1);
        }
      }
    },
    [],
  );

  if (!workspaceId) {
    return (
      <div
        data-testid="board-pane"
        style={{
          flex: 1,
          minHeight: 0,
          display: "grid",
          placeItems: "center",
          color: "var(--faint)",
          fontSize: "var(--text-md)",
          padding: "var(--space-7)",
        }}
      >
        {t("home.board.no_workspace")}
      </div>
    );
  }

  return (
    <div
      ref={paneRef}
      data-testid="board-pane"
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        position: "relative",
        overflow: "hidden",
      }}
    >
      <PendingIndicator active={showPending} />

      {error && (
        <div
          data-testid="board-error"
          style={{
            flex: "none",
            padding: "var(--space-3) var(--space-4)",
            color: "var(--danger)",
            fontSize: "var(--text-sm)",
          }}
        >
          {t("home.board.load_failed")}
        </div>
      )}

      {columns && totalNotes === 0 && !loading && !error && (
        <div
          data-testid="board-workspace-empty"
          style={{
            flex: "none",
            padding: "var(--space-4) var(--space-4) 0",
            color: "var(--faint)",
            fontSize: "var(--text-sm)",
          }}
        >
          {t("home.board.workspace_empty")}
        </div>
      )}

      <div
        ref={columnsRef}
        data-testid="board-columns"
        className="board-columns"
        // Empty-space click clears the selection — cards themselves stopPropagation on click
        // (BoardCard), and a finished marquee swallows its trailing click (useBoardMarquee).
        // 컨트롤(열 머리 정렬·검색 버튼, 검색칸, 열 이름)은 빈 곳이 아니다 — 고른 채 열 검색을 열면 선택이 날아갔다.
        onClick={(e) => {
          if (e.target instanceof Element && e.target.closest("button, input, textarea, a, header")) return;
          setSelection(null);
        }}
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          gap: "var(--space-6)",
          overflowX: "auto",
          alignItems: "stretch",
          // W24: 좌우 10px→8px — 칼럼 내부 좌 패딩(BoardColumn, --space-2=6px)과 합쳐 첫 칼럼
          // 텍스트가 헤더 제목과 같은 14px 라인에서 시작한다(에디터 컬럼 좌측 시작점 통일과
          // 같은 원칙).
          padding: "var(--space-4) var(--space-3)",
        }}
      >
        {(displayColumns ?? []).map((col, i) => (
          <Fragment key={statusTargetId(col.status)}>
            {i > 0 && (
              <div
                aria-hidden
                style={{ flex: "none", width: 1, alignSelf: "stretch", background: "var(--line)" }}
              />
            )}
            <BoardColumn
              col={col}
              expandedIds={expandedIds}
              searchHits={searchHits}
              selectedIds={selectedIds}
              onToggleExpand={onToggleExpand}
              onSelect={onSelect}
              onMarqueeSelect={onMarqueeSelect}
              onClearSelection={clearSelection}
              onPruneSelection={pruneSelectionTo}
              onOpen={onOpen}
              onToggleTodo={onToggleTodo}
              onContextMenu={onContextMenu}
              onDragStartCollapse={onDragStartCollapse}
            />
          </Fragment>
        ))}
        {!statusAddLocked && (
          <div
            data-testid="board-add-status-slot"
            // Clicks here must not clear the card selection the way empty board space does.
            onClick={(e) => e.stopPropagation()}
            style={{
              flex: "none",
              width: addingStatus ? 140 : "var(--ctrl-h-sm)",
              display: "flex",
              alignItems: "flex-start",
              // Same top offset as a column header so the "+" lines up with the status names.
              paddingTop: "var(--space-1)",
            }}
          >
            {addingStatus ? (
              <input
                data-testid="board-add-status-input"
                autoFocus
                value={statusDraft}
                onChange={(e) => setStatusDraft(e.target.value)}
                onBlur={commitAddStatus}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitAddStatus();
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    cancelAddStatus();
                  }
                }}
                placeholder={t("search.status_add_placeholder")}
                className="field"
                style={{
                  height: "var(--ctrl-h-sm)",
                  width: "100%",
                  fontSize: "var(--text-xs)",
                  padding: "0 var(--space-2)",
                }}
              />
            ) : (
              <button
                type="button"
                data-testid="board-add-status-btn"
                className="icon-btn icon-btn--sm"
                title={t("search.status_add")}
                aria-label={t("search.status_add")}
                onClick={() => setAddingStatus(true)}
                style={{ color: "var(--faint)" }}
              >
                <IconPlus size={14} strokeWidth={2} />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
