/**
 * Board status/column-target helpers — extracted from BoardPane (pure move, same behavior).
 * Shared by BoardPane, BoardColumn and BoardCard.
 */
import type { BoardColumn as BoardColumnData, BoardNote } from "../../../lib/commands.gen";
import { t } from "../../../i18n/t";
import { builtInStatusLabel, isBuiltInStatus, isDoneLikeStatus, type StatusStyle } from "../../../lib/status";
import { isoLocal, pad2 } from "../../../lib/dateUtils";

/** Drop target id prefix so tree drop handlers ignore board-column drops (and vice versa). */
export const BOARD_DROP_PREFIX = "board-status:";

/** Encode null status as a sentinel for data attributes / drop target ids. */
export const NO_STATUS_TARGET = "__none__";

export function statusTargetId(status: string | null): string {
  return status === null ? NO_STATUS_TARGET : status;
}

export function parseStatusTarget(targetId: string): string | null {
  return targetId === NO_STATUS_TARGET ? null : targetId;
}

/**
 * Dashboard Wave 3 (docs/DASHBOARD.md §2, 2026-08-01 owner decision): the ONE pin predicate —
 * shared by BoardCard's red dot and BoardColumn's sort so the two can never disagree. A note
 * pins only when the user explicitly opted in (remind=true), the anchor date (end, else start) has full day
 * precision (year-only/year-month never pins), that date is strictly before today (no time-window cutoff —
 * an ancient remind-flagged note still pins, that's the point of an explicit flag), and the
 * column isn't done-like (열 종류 '완료류' — 기본 내보냄·완료, status_style 의 kind 가 덮는다; a finished note is
 * never pinned/dotted — the original complaint this whole model replaces). Mirrors repo::dashboard::is_pinned exactly.
 */
export function isPinned(note: BoardNote, columnStatus: string | null, style?: StatusStyle): boolean {
  if (!note.remind || isDoneLikeStatus(columnStatus, style)) return false;
  const anchor = pinAnchorIso(note.end_year, note.end_month, note.end_day) ?? pinAnchorIso(note.year, note.month, note.day);
  return anchor != null && anchor < isoLocal();
}

/** 기준일 = 종료일, 없으면(또는 정밀도가 모자라면) 시작일 — Rust `pin_anchor_ord` 와 같은 규칙. 풀 정밀도이고
 *  달력상 실재(2월 30일 아님)할 때만 ISO 를 낸다. */
function pinAnchorIso(y: number | null, m: number | null, d: number | null): string | null {
  if (y == null || m == null || d == null) return null;
  const dt = new Date(y, m - 1, d);
  if (dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${pad2(m)}-${pad2(d)}`;
}

export function columnLabel(col: BoardColumnData, style?: StatusStyle): string {
  if (col.status === null) return t("note.no_status");
  if (isBuiltInStatus(col.status)) {
    return builtInStatusLabel(col.status, style);
  }
  // Custom: server sends the workspace name in status_label.
  return col.status_label ?? col.status;
}
