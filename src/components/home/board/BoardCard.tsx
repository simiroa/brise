/**
 * Board card (collapsed/expanded + todo checklist) — extracted from BoardPane (pure move,
 * same behavior).
 *
 * Card face = pin dot · title · date range · open-checkbox count. No cover thumbnail — removed
 * with its per-card IntersectionObserver and note_cover_images IPC (GRILL-2026-11-10 Q1).
 */
import { memo, useLayoutEffect, useRef, useState } from "react";
import type { BoardNote, BoardTodoItem } from "../../../lib/commands.gen";
import { t } from "../../../i18n/t";
import { formatEventBadge } from "../../titlebar/eventDate";
import { consumeDragClick, startNoteDrag } from "../../../lib/noteDrag";
import { beginLongPress, cancelLongPress, consumeLongPress } from "../../../lib/longPress";
import { afterPressGlow, PRESS_HOLD_MS, pressFxEnd, pressFxStart } from "../../../lib/pressFx";
import { prefetchBoardPreview } from "./BoardCardPreview";
import { displayTitle } from "../../../stores/notes";
import { useSettingsStore } from "../../../stores/settings";
import { IconCheckboxEmpty, IconCaret } from "../../icons";
import type { ClickMods } from "../../../stores/selection";
import { NO_STATUS_TARGET, isPinned } from "./status";
import { BoardCardPreview } from "./BoardCardPreview";

/**
 * Neutral date-range text (start[–end]) — always shown, no urgency coloring. Dashboard Wave 3
 * (2026-08-01): note dates are plain record info; the only "attention" signal left is the pin
 * dot (see isPinned), which is a separate element from this text.
 */
function DateRangeText({ note }: { note: BoardNote }) {
  return (
    <span
      data-testid="board-date-range"
      style={{
        fontSize: "var(--text-2xs)",
        color: "var(--faint)",
        fontVariantNumeric: "tabular-nums",
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      }}
    >
      {formatEventBadge(note.year, note.month, note.day, {
        end_year: note.end_year,
        end_month: note.end_month,
        end_day: note.end_day,
      })}
    </span>
  );
}

export const BoardCard = memo(function BoardCard({
  note,
  columnStatus,
  expanded,
  dim = false,
  selected = false,
  dragLabel,
  onToggleExpand,
  onSelect,
  onOpen,
  onToggleTodo,
  onContextMenu,
  onDragStartCollapse,
}: {
  note: BoardNote;
  columnStatus: string | null;
  expanded: boolean;
  /** True when a dashboard search is active and this note isn't among the hits — dims the card
   *  in place rather than removing it (owner decision: keep card position, less jarring). */
  dim?: boolean;
  /** 열 안 선택(클릭·Ctrl/Shift·빈 곳 끌기) — 테두리로 표시, 열지 않는다. */
  selected?: boolean;
  /** 여러 장 선택 중인 카드면 드래그 고스트 문구("N개") — 놓으면 선택 전체가 옮겨진다(BoardPane). */
  dragLabel?: string;
  onToggleExpand: (noteId: string) => void;
  onSelect: (noteId: string, mods: ClickMods) => void;
  onOpen: (noteId: string) => void;
  onToggleTodo: (note: BoardNote, item: BoardTodoItem) => void;
  onContextMenu: (noteId: string, x: number, y: number) => void;
  onDragStartCollapse: (noteId: string) => void;
}) {
  const hasTodos = note.items.length > 0;
  const doneRatio = hasTodos ? (note.items.length - note.unchecked_count) / note.items.length : 0;

  // 펼친 몸통(미리보기·할 일)은 접힐 때도 미끄러져 닫힌다 — 닫는 애니메이션이 끝날 때까지 붙여 둔다. 애니메이션이 없으면
  // (모션 줄이기, CSS 없는 테스트) 기다리지 않고 바로 뗀다 — animationend 가 안 와서 영영 남는 일이 없게.
  const [listMounted, setListMounted] = useState(expanded);
  if (expanded && !listMounted) setListMounted(true);
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (expanded || !listMounted) return;
    const name = listRef.current ? getComputedStyle(listRef.current).animationName : "";
    if (!name || name === "none") setListMounted(false);
  }, [expanded, listMounted]);
  const pinned = isPinned(note, columnStatus);
  // 새 노트의 저장 제목은 센티널 "Untitled Note" — 트리·탭과 같은 판정으로 "제목 없음"을 그린다.
  const title = displayTitle(note.title);

  // 설정 › 대시보드 › 칸반의 카드 표시 요소.
  const showDate = useSettingsStore((s) => s.boardCardDate);

  return (
    <div
      className="board-card press-fx"
      data-testid="board-card"
      data-note-id={note.id}
      data-status={columnStatus ?? NO_STATUS_TARGET}
      data-expanded={expanded ? "true" : "false"}
      data-search-dim={dim ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      role="button"
      tabIndex={0}
      // 한 번 클릭 = 고르고 펼침/접기(2026-11-10 오너), Ctrl/Cmd = 토글·Shift = 범위 선택(펼치지 않음), 두 번 클릭·길게 누르기 = 열기.
      // 모두 전파를 막는다 — BoardPane 의 빈 곳 클릭(선택 해제)으로 올라가지 않게.
      onClick={(e) => {
        e.stopPropagation();
        // 드래그를 제자리에 놓았거나 길게 눌러 열었을 때 뒤따르는 click 은 삼킨다. 두 번째 click(더블클릭)은 토글하지 않는다 —
        // 첫 click 이 이미 펼쳤고, 이어 onDoubleClick 이 연다(펼쳤다 접히는 깜빡임 방지).
        if (consumeDragClick() || consumeLongPress() || e.detail > 1) return;
        const mods = { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey };
        onSelect(note.id, mods);
        if (!mods.toggle && !mods.range) onToggleExpand(note.id);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onOpen(note.id);
      }}
      onKeyDown={(e) => {
        // Space = 펼침/접기(클릭과 같은 짝), Enter = 열기(두 번 클릭과 같은 짝). 펼친 체크박스에서 온 키는 그쪽 몫.
        if (e.target !== e.currentTarget) return;
        if (e.key === " ") {
          e.preventDefault();
          onToggleExpand(note.id);
        } else if (e.key === "Enter") {
          e.preventDefault();
          onOpen(note.id);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onContextMenu(note.id, e.clientX, e.clientY);
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        // Ctrl/Cmd/Shift 클릭은 선택 제스처 — 드래그를 시작하지 않는다(트리 행과 같은 규칙, TreeListRow).
        // Shift 범위가 글자를 긁지 않도록 텍스트 선택도 막는다.
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
          e.preventDefault();
          return;
        }
        // 체크박스·배지 버튼의 누름은 카드 제스처가 아니다(자기 click 만 처리).
        if ((e.target as Element).closest("button, input, label, [data-no-press]")) return;
        // 누르기만 해선 접지 않는다 — 접힘은 클릭(onClick)이나 임계값을 넘겨 실제 드래그가 시작될 때(Spec §3.2)만.
        // 누르는 순간 미리보기를 미리 읽는다(펼침 뒤 도착해 높이가 튀지 않게). 길게 누르면 열기, 드래그가 시작되면
        // 길게 누르기는 noteDrag 가 취소한다(lib/noteDrag ↔ lib/longPress 한 관문).
        if (!expanded) prefetchBoardPreview(note.id);
        pressFxStart(e, PRESS_HOLD_MS);
        beginLongPress(
          () => {
            pressFxEnd(true);
            afterPressGlow(() => onOpen(note.id));
          },
          PRESS_HOLD_MS,
          e,
        );
        startNoteDrag(e, note.id, dragLabel ?? title, {
          onDragStart: () => {
            pressFxEnd();
            onDragStartCollapse(note.id);
          },
        });
      }}
      onPointerUp={() => {
        cancelLongPress();
        pressFxEnd();
      }}
      onPointerLeave={() => {
        cancelLongPress();
        pressFxEnd();
      }}
      onPointerCancel={() => {
        cancelLongPress();
        pressFxEnd();
      }}
      style={{
        // Dashboard search dim (owner decision): keep the card's column position, just fade it —
        // matches MonthGrid's existing out-of-month-cell opacity (0.35).
        opacity: dim ? 0.35 : 1,
        // 선택 테두리·키보드 포커스 링은 CSS(dashboardList.css .board-card[data-selected] / :focus-visible) —
        // 인라인 outline:none 이 :focus-visible 을 덮어 Tab 으로 카드를 지나가도 아무것도 안 보였다.
      }}
    >
      {pinned && (
        <span
          aria-hidden
          data-testid="board-pin-dot"
          title={t("home.board.pin_tooltip")}
          style={{
            position: "absolute",
            top: 6,
            right: 6,
            width: 7,
            height: 7,
            borderRadius: "50%",
            background: "var(--danger)",
          }}
        />
      )}

      {/* 접힌 카드 높이는 하나로 고정(2026-11-10 오너): 제목은 최대 두 줄(그 이상은 말줄임, 전체는 title 속성), 메타 줄은
          날짜·할 일 배지 유무와 무관하게 늘 같은 높이로 자리를 잡는다 — 늘어나는 건 제목이 두 줄일 때뿐. */}
      <div
        data-testid="board-card-title"
        title={title}
        style={{
          minWidth: 0,
          fontSize: "var(--text-md)",
          lineHeight: 1.4,
          color: "var(--text)",
          wordBreak: "break-word",
          display: "-webkit-box",
          WebkitLineClamp: 2,
          WebkitBoxOrient: "vertical",
          overflow: "hidden",
        }}
      >
        {title}
      </div>

      <div
        data-testid="board-card-meta"
        style={{
          display: "flex",
          alignItems: "center",
          gap: "var(--space-3)",
          marginTop: "var(--space-2)",
          height: 16,
          lineHeight: 1,
          overflow: "hidden",
        }}
      >
        {showDate && <DateRangeText note={note} />}
        {hasTodos && (
          <button
            type="button"
            data-testid="board-unchecked-badge"
            data-expandable="true"
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpand(note.id);
            }}
            onPointerDown={(e) => e.stopPropagation()}
            title={
              expanded
                ? t("home.board.collapse_todos")
                : t("home.board.expand_todos")
            }
            style={{
              marginLeft: "auto",
              flex: "none",
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              // font 축약형을 쓰지 않는다 — 예전 `font: "inherit"` 가 위 fontSize 를 덮어 배지가 본문 크기로 커지고,
              // 할 일 있는 카드만 한 줄 높아졌다.
              fontFamily: "inherit",
              fontSize: "var(--text-2xs)",
              lineHeight: 1,
              color: expanded ? "var(--accent)" : "var(--faint)",
              cursor: "pointer",
              background: "none",
              border: "none",
              padding: 0,
            }}
          >
            <IconCheckboxEmpty size={11} strokeWidth={2} />
            {note.unchecked_count}
            <IconCaret dir={expanded ? "up" : "down"} size={11} />
          </button>
        )}
      </div>

      {/* 체크 달성률 — 접힌 채로도 카드 아래 가장자리에 얕게. 숫자는 배지가 말한다. */}
      {hasTodos && (
        <span aria-hidden data-testid="board-todo-progress" className="board-todo-progress">
          <span style={{ width: `${Math.round(doneRatio * 100)}%` }} />
        </span>
      )}

      {listMounted && (
        <div
          ref={listRef}
          className="board-todo-slide"
          data-state={expanded ? "open" : "closing"}
          onAnimationEnd={(e) => {
            if (e.target === e.currentTarget && !expanded) setListMounted(false);
          }}
        >
        <div inert={!expanded || undefined} style={{ overflow: "hidden", minHeight: 0 }}>
        <BoardCardPreview noteId={note.id} />
        {hasTodos && (
        <div
          data-testid="board-todo-list"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            marginTop: "var(--space-4)",
            borderTop: "1px solid var(--line)",
            paddingTop: "var(--space-3)",
            display: "flex",
            flexDirection: "column",
            gap: "var(--space-2)",
          }}
        >
          {note.items.map((item) => (
            <label
              key={`${item.section_id}:${item.line_index}`}
              data-testid="board-todo-item"
              data-checked={item.checked ? "true" : "false"}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "var(--space-3)",
                fontSize: "var(--text-sm)",
                color: item.checked ? "var(--faint)" : "var(--muted)",
                textDecoration: item.checked ? "line-through" : "none",
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={item.checked}
                onChange={() => onToggleTodo(note, item)}
                style={{
                  width: 14,
                  height: 14,
                  flex: "none",
                  accentColor: "var(--accent)",
                  cursor: "pointer",
                }}
              />
              <span style={{ minWidth: 0, wordBreak: "break-word" }}>{item.text}</span>
            </label>
          ))}
        </div>
        )}
        </div>
        </div>
      )}
    </div>
  );
});
