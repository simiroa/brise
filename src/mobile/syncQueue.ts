/**
 * 보낼 것 대기열·읽기용 사본의 **웹 쪽 전체 관문**(docs/PLAN-2026-11-28-mobile-restart.md §3.3 · W2 설계).
 * 부팅 경로(`MobileApp`, `MobileResumeDock`, `useQueueStatus`)는 경량 읽기 전용인 `syncQueueRead.ts` 만 정적 import 하고,
 * 쓰기·목록·재열기·사본 캐시 경로만 이 파일을 사용한다.
 *
 * 항목 스키마 [QueueItemV1] 는 셸 QueueStore.kt 머리말과 **같은 JSON** 이다 — 필드를 바꾸면 `v` 를 올리고 양쪽을 같이 고친다.
 * 쓰는 순서: `queueEnqueue` 가 put(메타) → attach(첨부 바이트 청크) → seal 을 한 번에 한다. seal 된 항목만 올라가므로
 * 화면이 도중에 죽어도 반쪽 항목이 PC 로 나가지 않는다.
 */
import {
  askQueue,
  hasQueueBridge,
  QUEUE_EVENT,
  QUEUE_SCHEMA_VERSION,
  queueDrafts,
  queueStatus,
  type QueueAttMeta,
  type QueueItemV1,
  type QueueSection,
  type QueueStatus,
  type QueueSummary,
} from "./syncQueueRead";

export {
  QUEUE_SCHEMA_VERSION,
  QUEUE_EVENT,
  hasQueueBridge,
  queueStatus,
  queueDrafts,
  type QueueItemV1,
  type QueueSection,
  type QueueAttMeta,
  type QueueStatus,
  type QueueSummary,
};

/** 첨부 청크 크기(원본 바이트). base64 로 ~512KB — WebMessage 한 번에 싣기에 무리 없는 크기. */
export const ATTACH_CHUNK_BYTES = 384 * 1024;

/**
 * RFC-4122 UUIDv4 — `crypto.randomUUID()` 는 비보안 컨텍스트(`http://100.x`)에 없다.
 * 있으면 그대로 쓰고, 없으면 `crypto.getRandomValues` 로 표준 v4 형식을 만든다.
 */
export function newUuid(): string {
  const c = typeof crypto !== "undefined" ? crypto : undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const b = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // variant RFC 4122
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function queueList(): Promise<QueueSummary[]> {
  const r = await askQueue("queueList");
  if (!r?.ok || !Array.isArray(r.items)) return [];
  return (r.items as Record<string, unknown>[]).map((x) => ({
    id: String(x.id ?? ""),
    title: String(x.title ?? ""),
    createdAt: String(x.createdAt ?? ""),
    noteDone: x.noteDone === true,
    attTotal: Number(x.attTotal) || 0,
    attDone: Number(x.attDone) || 0,
    blocked: typeof x.blocked === "string" ? x.blocked : null,
    lastError: typeof x.lastError === "string" ? x.lastError : null,
    tries: Number(x.tries) || 0,
  }));
}

/** "지금 올려" — 셸에 요청만 하고 바로 돌아온다. 진행은 [QUEUE_EVENT] 로 알려 온다. */
export async function queueFlush(): Promise<boolean> {
  return (await askQueue("queueFlush"))?.ok === true;
}

export async function queueRemove(itemId: string): Promise<boolean> {
  return (await askQueue("queueRemove", { itemId }))?.ok === true;
}

/** 막힘 해제 — 실패한 첨부·노트를 다시 시도 대상으로 돌리고 올리기를 요청한다. */
export async function queueRetry(itemId: string): Promise<boolean> {
  return (await askQueue("queueRetry", { itemId }))?.ok === true;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  const step = 0x8000; // String.fromCharCode 인자 수 한도 아래로 쪼갠다
  for (let i = 0; i < bytes.length; i += step) s += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(s);
}

export type EnqueueResult = { ok: true } | { ok: false; error: string };

/**
 * 초안(seal 전)을 셸에 쓴다: put(메타) → 첨부마다 attach(청크). **아직 올리지 않는다** — 쓰는 중인 항목이다.
 * `files` 는 `item.atts` 의 id 와 1:1 이어야 한다(크기는 선언한 `size` 와 같아야 seal 이 통과한다).
 * 같은 id 로 다시 부르면 처음부터 다시 쓴다(첨부 포함) — 글만 바뀐 자동 저장은 [editDraftNote] 를 쓴다.
 */
export async function putDraft(item: QueueItemV1, files: Record<string, Blob> = {}): Promise<EnqueueResult> {
  if (item.atts.some((a) => a.size <= 0)) return { ok: false, error: "empty_file" };
  const put = await askQueue("queuePut", { item });
  if (!put) return { ok: false, error: "unavailable" };
  if (!put.ok) return { ok: false, error: put.error ?? "put_failed" };
  for (const att of item.atts) {
    const blob = files[att.id];
    if (!blob || blob.size !== att.size) return { ok: false, error: "att_size_mismatch" };
    for (let offset = 0; offset < blob.size; offset += ATTACH_CHUNK_BYTES) {
      const bytes = new Uint8Array(await blob.slice(offset, offset + ATTACH_CHUNK_BYTES).arrayBuffer());
      const r = await askQueue("queueAttach", { itemId: item.id, attId: att.id, offset, data: bytesToBase64(bytes) }, 30_000);
      if (!r) return { ok: false, error: "unavailable" };
      if (!r.ok) return { ok: false, error: r.error ?? "attach_failed" };
    }
  }
  return { ok: true };
}

/** 초안에 첨부 하나를 더한다 — 메타(addAtt) → 바이트 청크(attach). 초안은 이미 셸에 있어야 한다(없으면 no_item). */
export async function addDraftAtt(itemId: string, att: QueueAttMeta, blob: Blob): Promise<EnqueueResult> {
  if (blob.size !== att.size) return { ok: false, error: "att_size_mismatch" };
  if (!blob.size) return { ok: false, error: "empty_file" };
  let complete = false;
  try {
    const r = await askQueue("queueAddAtt", { itemId, att });
    if (!r) return { ok: false, error: "unavailable" };
    if (!r.ok) return { ok: false, error: r.error ?? "add_att_failed" };
    for (let offset = 0; offset < blob.size; offset += ATTACH_CHUNK_BYTES) {
      const bytes = new Uint8Array(await blob.slice(offset, offset + ATTACH_CHUNK_BYTES).arrayBuffer());
      const a = await askQueue("queueAttach", { itemId, attId: att.id, offset, data: bytesToBase64(bytes) }, 30_000);
      if (!a) return { ok: false, error: "unavailable" };
      if (!a.ok) return { ok: false, error: a.error ?? "attach_failed" };
    }
    complete = true;
    return { ok: true };
  } finally {
    // 응답이 유실됐더라도 셸에는 메타가 남을 수 있다. 정리가 실패해도 같은 id로 재시도한다.
    if (!complete) await dropDraftAtt(itemId, att.id);
  }
}

export async function dropDraftAtt(itemId: string, attId: string): Promise<EnqueueResult> {
  const r = await askQueue("queueDropAtt", { itemId, attId });
  if (!r) return { ok: false, error: "unavailable" };
  return r.ok ? { ok: true } : { ok: false, error: r.error ?? "drop_att_failed" };
}

/** 초안의 노트 필드(제목·본문·폴더…)만 바꾼다 — 첨부 바이트는 다시 보내지 않는다. seal 된 항목이면 `sealed`. */
export async function editDraftNote(itemId: string, note: QueueItemV1["note"]): Promise<EnqueueResult> {
  const r = await askQueue("queueEditNote", { itemId, note });
  if (!r) return { ok: false, error: "unavailable" };
  return r.ok ? { ok: true } : { ok: false, error: r.error ?? "edit_failed" };
}

/** 초안을 올리기 대상으로 — 첨부가 선언한 크기로 다 왔는지 셸이 확인하고, 되면 바로 올리기를 시작한다. */
export async function sealDraft(itemId: string): Promise<EnqueueResult> {
  const r = await askQueue("queueSeal", { itemId });
  if (!r) return { ok: false, error: "unavailable" };
  return r.ok ? { ok: true } : { ok: false, error: r.error ?? "seal_failed" };
}

/** 항목 하나를 한 번에 넣는다: [putDraft] → [sealDraft]. */
export async function enqueue(item: QueueItemV1, files: Record<string, Blob> = {}): Promise<EnqueueResult> {
  const put = await putDraft(item, files);
  return put.ok ? sealDraft(item.id) : put;
}

/**
 * 올라가기 전 항목을 초안으로 되돌려 다시 연다(대기 중 노트 고치기). 이미 올리기를 시작했으면 `already_uploading` —
 * 그 뒤의 고침은 서버 저장 경로(`expected_updated_at`)다.
 */
export async function queueReopen(itemId: string): Promise<{ ok: true; item: QueueItemV1 } | { ok: false; error: string }> {
  const r = await askQueue("queueReopen", { itemId });
  if (!r) return { ok: false, error: "unavailable" };
  return r.ok && r.item ? { ok: true, item: r.item as QueueItemV1 } : { ok: false, error: r.error ?? "reopen_failed" };
}

// ---- 읽기용 사본 ----

export async function cachePut(key: string, value: string): Promise<boolean> {
  return (await askQueue("cachePut", { key, value }, 30_000))?.ok === true;
}

/** @returns 사본이 있으면 `{value, savedAt}`, 없거나 셸이 없으면 null. */
export async function cacheGet(key: string, strict = false): Promise<{ value: string; savedAt: number } | null> {
  const r = await askQueue("cacheGet", { key }, 30_000);
  if (strict && !r?.ok) throw new Error("cache_read_failed");
  if (!r?.ok || typeof r.value !== "string") return null;
  return { value: r.value, savedAt: Number(r.savedAt) || 0 };
}

/** 사용자 화면에 보이는 한 줄 표시용: 마지막 연결 이후 지난 분. */
export function minutesSince(ts: number, now = Date.now()): number {
  return Math.max(0, Math.floor((now - ts) / 60_000));
}

/** Older shells lack this batch request. Their callers verify each local note instead. */
export async function readableNoteIds(ids: string[]): Promise<Set<string> | null> {
  const r = await askQueue("cacheReadableNotes", { ids }, 30_000);
  return r?.ok && Array.isArray(r.ids) ? new Set(r.ids.filter((id): id is string => typeof id === "string")) : null;
}
