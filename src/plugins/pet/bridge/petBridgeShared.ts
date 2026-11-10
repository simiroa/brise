import { emit } from "@tauri-apps/api/event";
import { callSilent } from "../../../lib/invoke";
import { reportFallback } from "../../../lib/diag";
import type { SearchNotesOutput } from "../../../lib/commands.gen";
import { appendSectionWithBody, createInboxMemo } from "../../../lib/noteActions";
import { PET_EVENT } from "./petEvents";

/** Notify the pet window. Failures are silent — the pet window may already be closed. */
export function petSignal(kind: string): void {
  void emit(PET_EVENT.signal, { kind }).catch(() => {});
}

/** Preview length for the 260px pet bubble. */
export const PREVIEW_CHARS = 180;
/** Search query cap — clipboard/screenshot bodies can be a whole document. */
export const QUERY_CHARS = 300;

export async function searchTopHit(query: string): Promise<{ id: string; title: string } | null> {
  const q = query.trim();
  if (!q) return null;
  const hit = await callSilent<SearchNotesOutput>("search_notes", { query: q.slice(0, QUERY_CHARS) })
    .then((r) => r.results[0] ?? null)
    .catch(() => null);
  return hit ? { id: hit.id, title: hit.title } : null;
}

export async function saveToTargetOrInbox(opts: {
  choice: string;
  targetNoteId: string | null;
  targetTitle: string | null;
  title?: string;
  body: string;
}): Promise<{ noteId: string; noteTitle: string }> {
  if (opts.choice === "append" && opts.targetNoteId) {
    await appendSectionWithBody(opts.targetNoteId, opts.title, opts.body);
    await markCollected(opts.targetNoteId);
    return { noteId: opts.targetNoteId, noteTitle: opts.targetTitle ?? "" };
  }
  const created = await createInboxMemo(opts.body, opts.title);
  await markCollected(created.note_id);
  return { noteId: created.note_id, noteTitle: created.title };
}

/**
 * 클립보드·화면 저장으로 들어온 글은 믿을 수 없는 바깥 글이다 — 오염 표식(taint='collected', 세컨드 브레인 R4).
 * 두 다리(petClipboardBridge·petScreenshotBridge)가 이 한 함수를 지나므로 표식도 여기 한 곳에서 찍는다.
 * 표식이 실패해도 저장은 이미 끝났다 — 저장을 되돌리지 않고 진단만 남긴다.
 */
async function markCollected(noteId: string): Promise<void> {
  try {
    await callSilent("note_mark_collected", { note_id: noteId });
  } catch (e) {
    reportFallback("pet-save", "taint_mark_failed", e instanceof Error ? e.message : String(e));
  }
}
