/**
 * Board column (header + card list) — extracted from BoardPane (pure move, same behavior).
 * Header also owns per-column find (client-side title filter) and sort (schedule/recent/title),
 * both local state — session-only, reset on remount, no store persistence needed (spec).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { BoardColumn as BoardColumnData, BoardNote, BoardTodoItem } from "../../../lib/commands.gen";
import { t } from "../../../i18n/t";
import { statusColorVar, useStatusStyle } from "../../../lib/status";
import { StatusEditModal } from "./StatusEditModal";
import { consumeDragClick, noteDropTargetProps, startNoteDrag } from "../../../lib/noteDrag";
import { IconChat, IconArrowUp, IconClose, IconPlus, IconSearch, IconSort } from "../../icons";
import { useNotesStore } from "../../../stores/notes";
import { StatusDot } from "../../titlebar/StatusControl";
import { NumberTicker } from "../../common/NumberTicker";
import { BoardCard } from "./BoardCard";
import { useBoardMarquee } from "./useBoardMarquee";
import type { ClickMods } from "../../../stores/selection";
import { BOARD_DROP_PREFIX, columnLabel, isPinned, statusTargetId } from "./status";
import { addRefToChat, useCanAddToChat } from "../../../lib/addToChat";
import { ContextMenuShell } from "../../common/ContextMenuShell";

type SortMode = "schedule" | "recent" | "title";
const SORT_MODES: SortMode[] = ["schedule", "recent", "title"];

/**
 * Dashboard Wave 3 (docs/DASHBOARD.md §2, 2026-08-01): pinned notes (isPinned — remind flag +
 * past full-precision end, done column exempt) always float to the top regardless of sort mode;
 * only the non-pinned tail actually re-sorts by the picked mode. "schedule" is the server's
 * default order (pin → open-checkbox → end-date asc → updated_at desc) — returning it unchanged
 * for that mode keeps the server and client in agreement instead of re-deriving the same
 * ordering twice. Recent/title modes do not apply checkbox priority: they only keep pins on
 * top, then re-sort the rest by updated_at / title (server checkbox tier is intentionally dropped).
 */
function sortNotes(notes: BoardNote[], mode: SortMode, columnStatus: string | null): BoardNote[] {
  // schedule mode: preserve server order (includes checkbox priority). Recent/title: re-sort.
  if (mode === "schedule") return notes;
  const pinned = notes.filter((n) => isPinned(n, columnStatus));
  const rest = notes.filter((n) => !isPinned(n, columnStatus));
  const sortedRest =
    mode === "recent"
      ? [...rest].sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      : [...rest].sort((a, b) => (a.title || "").localeCompare(b.title || ""));
  return [...pinned, ...sortedRest];
}

export function BoardColumn({
  col,
  expandedIds,
  searchHits,
  selectedIds,
  onToggleExpand,
  onSelect,
  onMarqueeSelect,
  onClearSelection,
  onPruneSelection,
  onOpen,
  onToggleTodo,
  onContextMenu,
  onDragStartCollapse,
}: {
  col: BoardColumnData;
  expandedIds: Set<string>;
  /** Global dashboard search hit ids (HomeTab), or null when no query is active. */
  searchHits: Set<string> | null;
  /** 선택된 카드 id — 선택은 한 열 안에만 있다(BoardPane). */
  selectedIds: ReadonlySet<string>;
  onToggleExpand: (noteId: string) => void;
  /** `orderedIds` = 이 열에 지금 보이는 순서(열 검색·정렬 반영) — Shift 범위의 좌표. */
  onSelect: (colKey: string, noteId: string, mods: ClickMods, orderedIds: readonly string[]) => void;
  onMarqueeSelect: (colKey: string, ids: string[]) => void;
  onClearSelection: () => void;
  /** 보이는 목록이 바뀌면 선택을 거기에 맞춘다 — 선택은 보이는 카드만(BoardPane). */
  onPruneSelection: (colKey: string, visibleIds: readonly string[]) => void;
  onOpen: (noteId: string) => void;
  onToggleTodo: (note: BoardNote, item: BoardTodoItem) => void;
  onContextMenu: (noteId: string, x: number, y: number) => void;
  onDragStartCollapse: (noteId: string) => void;
}) {
  const statusStyle = useStatusStyle();
  const accent = statusColorVar(col.status, statusStyle);
  const [editing, setEditing] = useState(false);
  const label = columnLabel(col, statusStyle);
  const dropProps = noteDropTargetProps(
    `${BOARD_DROP_PREFIX}${statusTargetId(col.status)}`,
  );

  const [filterOpen, setFilterOpen] = useState(false);
  const [filterQuery, setFilterQuery] = useState("");
  const [sortMode, setSortMode] = useState<SortMode>("schedule");

  const filtered = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    return q ? col.notes.filter((n) => (n.title || "").toLowerCase().includes(q)) : col.notes;
  }, [col.notes, filterQuery]);
  const visibleNotes = useMemo(
    () => sortNotes(filtered, sortMode, col.status),
    [filtered, sortMode, col.status],
  );

  // Match count is over the column's full note set (col.notes), not the local title-filtered
  // `visibleNotes` — these are two independent filters (per-column find vs. the dashboard-wide
  // search box); counting the post-filter set would double them up and read as wrong.
  const matchCount = useMemo(
    () => (searchHits ? col.notes.filter((n) => searchHits.has(n.id)).length : null),
    [searchHits, col.notes],
  );

  const colKey = statusTargetId(col.status);
  const visibleIds = useMemo(() => visibleNotes.map((n) => n.id), [visibleNotes]);
  const selectCard = useCallback(
    (noteId: string, mods: ClickMods) => onSelect(colKey, noteId, mods, visibleIds),
    [onSelect, colKey, visibleIds],
  );
  useEffect(() => onPruneSelection(colKey, visibleIds), [onPruneSelection, colKey, visibleIds]);
  const selectedHere = useMemo(() => visibleIds.filter((id) => selectedIds.has(id)), [visibleIds, selectedIds]);
  const marquee = useBoardMarquee(
    useCallback(() => selectedHere, [selectedHere]),
    useCallback((ids: string[]) => onMarqueeSelect(colKey, ids), [onMarqueeSelect, colKey]),
  );
  // 여러 장 선택이면 그중 아무 카드나 끌어도 전부 옮겨진다 — 고스트가 개수를 말한다.
  const multiDragLabel = selectedHere.length >= 2 ? t("selection.n_selected", { n: selectedHere.length }) : undefined;

  // 한 화면 넘게 내려가면 열 아래에 "맨 위로" — 상태가 바뀔 때만 다시 그린다(같은 값이면 React 가 건너뛴다).
  const [scrolledFar, setScrolledFar] = useState(false);
  const onListScroll = (e: React.UIEvent<HTMLDivElement>) =>
    setScrolledFar(e.currentTarget.scrollTop > e.currentTarget.clientHeight);

  const toggleFilter = () => {
    setFilterOpen((open) => {
      if (open) setFilterQuery(""); // closing resets — no filter silently applied while hidden
      return !open;
    });
  };
  const cycleSort = () =>
    setSortMode((m) => SORT_MODES[(SORT_MODES.indexOf(m) + 1) % SORT_MODES.length]);

  const canChat = useCanAddToChat();
  const [chatMenu, setChatMenu] = useState<{ x: number; y: number } | null>(null);
  const addToChat = () => addRefToChat({ t: "column", status: col.status }, t("search.chat_ref_column", { name: label }));

  const Tag = col.status === null ? "span" : "button";
  const tagProps =
    col.status === null
      ? { tabIndex: canChat ? 0 : undefined }
      : { type: "button" as const, onClick: () => { if (!consumeDragClick()) setEditing(true); }, "aria-label": t("home.board.edit_aria", { name: label }), "data-testid": "board-column-title" };

  return (
    <section
      data-testid="board-column"
      data-status={statusTargetId(col.status)}
      {...dropProps}
      style={{
        flex: "1 1 200px",
        minWidth: 200,
        maxWidth: 320,
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
      }}
    >
      <header
        data-testid="board-column-header"
        // 열 머리를 챗에 끌어다 놓으면 이 열이 맥락이 된다. 우클릭·메뉴 키 = 같은 것(챗이 닫혀 있으면 연다).
        onPointerDown={(e) => {
          if (canChat && e.pointerType !== "touch" && !(e.target as HTMLElement).closest(".icon-btn")) startNoteDrag(e, "", label, { onChatDrop: addToChat });
        }}
        onContextMenu={(e) => {
          if (!canChat) return;
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          setChatMenu({ x: e.clientX || r.left + 16, y: e.clientY || r.bottom });
        }}
        style={{
          display: "flex",
          alignItems: "center",
          gap: "var(--space-2)",
          minHeight: 26,
          padding: "0 var(--space-2) var(--space-3)",
          borderBottom: "1px solid var(--divider)",
          flex: "none",
        }}
      >
        {/* 제목 유닛 — 점·이름·갯수는 한 덩어리로 세로 중앙 정렬(헤더 전체 align-items:center).
            예전엔 헤더가 baseline 정렬이라 26px 정렬 버튼이 줄 높이를 키우고, 점/버튼만
            alignSelf:center 라 글자만 위로 떠 보였다. */}
        <span style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", minWidth: 0, flex: "1 1 auto" }}>
          <StatusDot color={accent} size={7} />
          {/* 이름을 누르면 열 편집 모달 — "상태 없음" 열은 편집할 게 없어 평범한 글자 */}
          <Tag
            {...tagProps}
            title={label}
            style={{
              fontFamily: "var(--font-heading)",
              fontSize: "var(--text-xs)",
              textTransform: "uppercase",
              letterSpacing: "0.08em",
              color: "var(--text)",
              fontWeight: 600,
              lineHeight: 1,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              ...(col.status === null ? null : { background: "none", border: "none", padding: 0, cursor: "pointer", textAlign: "left" as const }),
            }}
          >
            {label}
          </Tag>
          <span
            style={{
              fontSize: "var(--text-2xs)",
              color: "var(--faint)",
              fontVariantNumeric: "tabular-nums",
              lineHeight: 1,
              flex: "none",
            }}
          >
            {/* 캡에 걸리면 열에 보이는 카드보다 실제 노트가 많다 — 머리 수는 실제 총수(Rust total). */}
            <NumberTicker value={col.total ?? col.notes.length} />
          </span>
          {matchCount !== null && (
            <span
              data-testid="board-column-match-count"
              style={{
                fontSize: "var(--text-2xs)",
                color: "var(--accent)",
                fontWeight: 600,
                lineHeight: 1,
                flex: "none",
              }}
            >
              {t("home.board.match_count", { n: matchCount })}
            </span>
          )}
          {/* 여러 장 선택 표시 — 몇 장인지·푸는 법·우클릭으로 한꺼번에 할 수 있다는 것을 여기서 알린다
              (트리는 하단 바가 그 일을 한다; 1장은 카드 테두리로 충분 — 트리와 같은 2장 문턱). */}
          {selectedHere.length >= 2 && (
            <span
              data-testid="board-column-selection"
              title={t("home.board.selection_hint")}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "var(--space-2xs)",
                fontSize: "var(--text-2xs)",
                color: "var(--accent)",
                fontWeight: 600,
                lineHeight: 1,
                flex: "none",
                whiteSpace: "nowrap",
              }}
            >
              {t("selection.n_selected", { n: selectedHere.length })}
              <button
                type="button"
                data-testid="board-column-selection-clear"
                className="icon-btn icon-btn--sm"
                aria-label={t("selection.clear")}
                title={t("selection.clear")}
                onClick={(e) => {
                  e.stopPropagation();
                  onClearSelection();
                }}
                style={{ width: 18, height: 18, color: "inherit" }}
              >
                <IconClose size={11} strokeWidth={2.2} />
              </button>
            </span>
          )}
        </span>
        <span style={{ display: "flex", gap: "var(--space-2xs)", flex: "none" }}>
          {/* 정렬이 앞, 검색이 오른쪽 끝 — 정렬 라벨(일정·최근·제목) 폭이 바뀌어도 검색 아이콘 자리는 그대로(2026-11-10 오너). */}
          <button
            type="button"
            data-testid="board-column-sort-toggle"
            data-sort-mode={sortMode}
            className="icon-btn icon-btn--sm icon-btn--glow"
            data-active={sortMode !== "schedule" ? "true" : undefined}
            title={`${t("home.board.sort")}: ${t(`home.board.sort_${sortMode}`)}`}
            aria-label={`${t("home.board.sort")}: ${t(`home.board.sort_${sortMode}`)}`}
            onClick={cycleSort}
            style={{
              width: "auto",
              height: "auto",
              minHeight: 26,
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "0 var(--space-2)",
            }}
          >
            <IconSort size={13} strokeWidth={2} />
            <span
              style={{
                fontSize: "var(--text-2xs)",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
                maxWidth: 72,
              }}
            >
              {t(`home.board.sort_${sortMode}`)}
            </span>
          </button>
          <button
            type="button"
            data-testid="board-column-filter-toggle"
            className="icon-btn icon-btn--sm icon-btn--glow"
            data-active={filterOpen || filterQuery ? "true" : undefined}
            title={t("home.board.filter")}
            aria-label={t("home.board.filter")}
            onClick={toggleFilter}
          >
            <IconSearch size={13} strokeWidth={2} />
          </button>
        </span>
      </header>
      <ContextMenuShell anchor={chatMenu} onClose={() => setChatMenu(null)} minWidth={160} testId="board-column-menu" autoFocusFirst>
        <button
          type="button"
          role="menuitem"
          className="menu-row menu-item"
          data-testid="board-column-add-chat"
          onClick={() => {
            setChatMenu(null);
            addToChat();
          }}
        >
          <IconChat size={14} />
          <span>{t("search.chat_add_to")}</span>
        </button>
      </ContextMenuShell>

      {filterOpen && (
        <div style={{ padding: "var(--space-3) var(--space-2) 0", flex: "none" }}>
          <input
            data-testid="board-column-filter-input"
            autoFocus
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") toggleFilter();
            }}
            placeholder={t("home.board.filter_placeholder")}
            style={{
              width: "100%",
              background: "transparent",
              border: "1px solid var(--line)",
              borderRadius: "var(--radius-sm)",
              padding: "var(--space-2) var(--space-3)",
              fontSize: "var(--text-sm)",
              color: "var(--text)",
              outline: "none",
            }}
          />
        </div>
      )}

      {/* 스크롤러를 감싼 relative 상자 — "맨 위로" 버튼이 내용과 같이 흘러가지 않고 열 아래에 붙는다. */}
      <div style={{ position: "relative", flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      <div
        className="scroll"
        data-testid="board-column-list"
        onPointerDown={marquee.onPointerDown}
        onScroll={onListScroll}
        style={{
          overflowY: "auto",
          padding: "var(--space-4) var(--space-1)",
          display: "flex",
          flexDirection: "column",
          gap: "var(--space-3)",
          flex: 1,
          minHeight: 0,
        }}
      >
        {visibleNotes.length === 0 ? (
          <div
            data-testid="board-column-empty"
            style={{
              padding: "var(--space-5) var(--space-3)",
              color: "var(--faint)",
              fontSize: "var(--text-sm)",
              textAlign: "center",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: "var(--space-3)",
            }}
          >
            <span>{t(col.notes.length === 0 ? "home.board.column_empty" : "home.board.filter_empty")}</span>
            {col.notes.length === 0 && (
              <button
                type="button"
                className="ghost-add"
                data-testid="board-column-empty-add"
                title={t("home.board.column_empty_add")}
                aria-label={t("home.board.column_empty_add")}
                onClick={() => {
                  void (async () => {
                    await useNotesStore.getState().newNote();
                    if (col.status) {
                      await useNotesStore.getState().setStatus(col.status);
                    }
                  })();
                }}
              >
                <IconPlus size={16} strokeWidth={1.8} />
              </button>
            )}
          </div>
        ) : (
          visibleNotes.map((note) => (
            <BoardCard
              key={note.id}
              note={note}
              columnStatus={col.status}
              expanded={expandedIds.has(note.id)}
              dim={searchHits !== null && !searchHits.has(note.id)}
              selected={selectedIds.has(note.id)}
              dragLabel={selectedIds.has(note.id) ? multiDragLabel : undefined}
              onToggleExpand={onToggleExpand}
              onSelect={selectCard}
              onOpen={onOpen}
              onToggleTodo={onToggleTodo}
              onContextMenu={onContextMenu}
              onDragStartCollapse={onDragStartCollapse}
            />
          ))
        )}
      </div>
      {scrolledFar && (
        <button
          type="button"
          data-testid="board-column-to-top"
          className="overlay"
          title={t("home.board.to_top")}
          aria-label={t("home.board.to_top")}
          onClick={(e) => {
            e.currentTarget.parentElement?.querySelector<HTMLElement>("[data-testid=board-column-list]")?.scrollTo({ top: 0, behavior: "smooth" });
          }}
          style={{
            position: "absolute",
            left: "50%",
            bottom: "var(--space-3)",
            transform: "translateX(-50%)",
            display: "inline-flex",
            alignItems: "center",
            gap: "var(--space-1)",
            padding: "var(--space-1) var(--space-3)",
            borderRadius: "var(--radius-pill)",
            boxShadow: "var(--shadow-md)",
            fontSize: "var(--text-2xs)",
            color: "var(--muted)",
            cursor: "pointer",
          }}
        >
          <IconArrowUp size={12} strokeWidth={2} />
          {t("home.board.to_top")}
        </button>
      )}
      </div>
      {marquee.box && (
        <div
          aria-hidden
          data-testid="board-marquee"
          style={{
            position: "fixed",
            left: marquee.box.left,
            top: marquee.box.top,
            width: marquee.box.right - marquee.box.left,
            height: marquee.box.bottom - marquee.box.top,
            border: "1px solid var(--accent)",
            background: "color-mix(in srgb, var(--accent) 12%, transparent)",
            borderRadius: "var(--radius-sm)",
            pointerEvents: "none",
          }}
        />
      )}
      {editing && col.status !== null && <StatusEditModal statusKey={col.status} onClose={() => setEditing(false)} />}
    </section>
  );
}
