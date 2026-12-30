/**
 * 읽기용 사본 — 이 폰에서 열어 본 노트를 셸 `ReadCache` 에 남겨 PC 가 안 닿을 때 **읽기 전용**으로 보여 준다(계획 §3.2·§8: 최근 본 50개).
 * 키(셸 SyncEngine 과 같은 규약): `note:<id>` = note_get 응답 JSON, `recent:ids` = 최근 본 id 배열 JSON — **백그라운드 작업이 이 목록으로
 * 노트를 미리 받는다**(앱이 닫혀 있어도 최신으로 유지), `recent:meta` = 목록 표시용 {id,title,at}.
 * 셸이 없으면(일반 브라우저) 조용히 아무것도 안 한다.
 */
import type { NoteDetail } from "../lib/commands.gen";
import { reportFallback } from "../lib/diag";
import { getNativeBridge } from "../lib/nativeBridge";
import { cacheGet, cachePut, readableNoteIds } from "./syncQueue";

export const RECENT_MAX = 50;
export const KEY_RECENT_IDS = "recent:ids";
export const KEY_RECENT_META = "recent:meta";
export const noteCacheKey = (id: string) => `note:${id}`;

interface RecentMeta { id: string; title: string; at: number }
export interface RecentViewed extends RecentMeta { offline: boolean }

// Each Android WebView bridge is bound to one SyncEngine and its PC-specific cache.
const queues = new Map<ReturnType<typeof getNativeBridge>, Promise<void>>();
function serialized<T>(task: (current: () => boolean) => Promise<T>): Promise<T> {
  const bridge = getNativeBridge();
  const next = (queues.get(bridge) ?? Promise.resolve()).then(() => task(() => bridge === getNativeBridge()));
  const tail = next.then(() => {}, () => {});
  queues.set(bridge, tail);
  void tail.then(() => { if (queues.get(bridge) === tail) queues.delete(bridge); });
  return next;
}

async function readMeta(): Promise<RecentMeta[]> {
  const r = await cacheGet(KEY_RECENT_META, true);
  if (!r) return [];
  try {
    const v = JSON.parse(r.value);
    return Array.isArray(v) ? (v as RecentMeta[]).filter(x => x && typeof x.id === "string" && typeof x.title === "string").slice(0, RECENT_MAX) : [];
  } catch (e) {
    reportFallback("mobile-readcache", "recent_meta_bad", e instanceof Error ? e.message.slice(0, 40) : "error");
    return [];
  }
}

/** 노트를 열 때마다 — 본문 사본과 "최근 본" 목록(최대 50)을 갱신한다. 실패해도 노트 열기는 막지 않는다. */
export async function rememberViewed(detail: NoteDetail): Promise<void> {
  const { id, title } = detail.note;
  const at = Date.now();
  await serialized(async current => {
    if (!current() || !await cachePut(noteCacheKey(id), JSON.stringify(detail))) return;
    if (!current()) return;
    const rest = (await readMeta()).filter(x => x.id !== id);
    const meta = [{ id, title: title ?? "", at }, ...rest].slice(0, RECENT_MAX);
    if (!current() || !await cachePut(KEY_RECENT_META, JSON.stringify(meta))) return;
    if (current()) await writeIds(meta);
  }).catch(() => reportFallback("mobile-readcache", "remember_failed", "cache"));
}

async function writeIds(meta: RecentMeta[]) {
  if (!await cachePut(KEY_RECENT_IDS, JSON.stringify(meta.map(m => m.id)))) {
    reportFallback("mobile-readcache", "recent_ids_failed", "cache");
  }
}

export async function listViewed(): Promise<RecentViewed[]> {
  return serialized(async current => {
    if (!current()) return [];
    const meta = await readMeta();
    if (!current() || !meta.length) return [];
    const ids = meta.map(m => m.id);
    const mirror = await cacheGet(KEY_RECENT_IDS);
    if (!current()) return [];
    if (mirror?.value !== JSON.stringify(ids)) await writeIds(meta);
    if (!current()) return [];
    const readable = await readableNoteIds(ids);
    const rows: RecentViewed[] = [];
    for (const entry of meta) {
      if (!current()) return [];
      const offline = readable ? readable.has(entry.id) : !!await readCachedNote(entry.id);
      rows.push({ ...entry, offline });
    }
    return current() ? rows : [];
  }).catch(() => {
    reportFallback("mobile-readcache", "list_failed", "cache");
    return [];
  });
}

/** 사본으로 노트를 연다 — {detail, savedAt(마지막으로 받은 시각)}; 없으면 null. */
export async function readCachedNote(id: string): Promise<{ detail: NoteDetail; savedAt: number } | null> {
  const bridge = getNativeBridge();
  const r = await cacheGet(noteCacheKey(id));
  if (!r || bridge !== getNativeBridge()) return null;
  try {
    const detail = JSON.parse(r.value) as NoteDetail;
    if (detail?.note?.id !== id || !Array.isArray(detail.sections)) return null;
    return { detail, savedAt: r.savedAt };
  } catch (e) {
    reportFallback("mobile-readcache", "note_cache_bad", e instanceof Error ? e.message.slice(0, 40) : "error");
    return null;
  }
}
