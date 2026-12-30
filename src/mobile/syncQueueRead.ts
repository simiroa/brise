/**
 * 보낼 것 대기열의 경량 읽기 표면(MobileApp · MobileResumeDock · useQueueStatus 전용).
 * 쓰기·첨부 청크·재열기·로컬 사본 캐시(`syncQueue.ts`)를 부팅 번들(`boot_mobile_js`)에서 분리한다.
 */
import { getNativeBridge, nativeRequest, NativeRequestError } from "../lib/nativeBridge";
import type { SectionKind } from "../lib/sectionKind";
import { reportFallback } from "../lib/diag";

/** v2: `note.workspaceId`. v3(W3b): `note.sections`(여러 섹션). 셸은 v1·v2 항목(필드 없음)도 받는다. */
export const QUEUE_SCHEMA_VERSION = 3;
/** 셸이 상태·진행이 바뀔 때마다 window 에 쏘는 이벤트(데이터 없음 — `queueStatus` 로 당겨 간다). */
export const QUEUE_EVENT = "brise-queue-changed";

/** 폰이 만든 새 노트 하나. id = 노트 id(UUIDv4) — 서버 `note_create_queued` 의 멱등 키라 같은 항목을 두 번 올려도 노트는 하나다. */
export interface QueueItemV1 {
  v: typeof QUEUE_SCHEMA_VERSION;
  id: string;
  /** RFC3339 — 폰이 적은 시각. 노트 created_at 에 그대로 남는다. */
  createdAt: string;
  /** workspaceId = 적을 때의 노트북(= 내부 식별자 workspace) — 올리는 순간 PC 의 활성 노트북이 아니라 이 노트북에 들어간다. */
  note: {
    workspaceId?: string;
    folderId?: string;
    /** 적을 때의 위치(위치 모드 auto) — 노트가 만들어진 뒤 셸이 대표 지역·좌표로 단다(노트 안 지역이 비었을 때 같은 값이라 되풀이해도 안전). */
    region?: { name: string; lat: number; lng: number };
    title?: string;
    /** 단일 본문(섹션이 하나인 노트). `sections` 와 같이 보내지 않는다 — 서버가 거절한다. */
    bodyMd?: string;
    /** 여러 섹션(배열 순서 = 섹션 순서). 첫 섹션이 노트와 함께 선다. 폰에선 관계도·시트를 프리셋으로 만들기만(D3). */
    sections?: QueueSection[];
    year?: number;
    month?: number;
    day?: number;
  };
  atts: QueueAttMeta[];
}

export interface QueueSection {
  kind: SectionKind;
  title?: string;
  body: string;
}

export interface QueueAttMeta {
  /** 첨부 id(UUID) — 서버 업로드 멱등 키(`x-upload-id`). */
  id: string;
  name: string;
  mime: string;
  size: number;
  recordedAt?: string;
  lat?: number;
  lng?: number;
}

export interface QueueStatus {
  /** 올라갈 차례를 기다리는 항목 수(막힌 것 제외). */
  pending: number;
  /** 막힌 항목 수(영구 오류 — 사용자가 다시 시도하거나 지운다). */
  stuck: number;
  hasConn: boolean;
  /** 마지막 확인에서 PC 가 답했나. null = 아직 확인 전. */
  reachable: boolean | null;
  running: boolean;
  /** epoch ms. 0 = 없음. */
  lastOkAt: number;
  lastTryAt: number;
  lastError: string | null;
}

export interface QueueSummary {
  id: string;
  title: string;
  createdAt: string;
  noteDone: boolean;
  attTotal: number;
  attDone: number;
  blocked: string | null;
  lastError: string | null;
  tries: number;
}

export function hasQueueBridge(): boolean {
  return !!getNativeBridge();
}

export async function askQueue(type: string, payload: Record<string, unknown> = {}, timeoutMs = 10_000) {
  if (!hasQueueBridge()) return null;
  try {
    const r = await nativeRequest(type, payload, timeoutMs);
    // 구형 셸(대기열 이전)은 모르는 type 에 unknown_type — "대기열 없음"과 같다.
    if (!r.ok && r.error === "unknown_type") return null;
    return r;
  } catch (e) {
    reportFallback("mobile-queue", `${type}_failed`, e instanceof NativeRequestError ? e.code : "error");
    return null;
  }
}

/** @returns 셸이 없거나 구형이거나 응답이 없으면 null. */
export async function queueStatus(): Promise<QueueStatus | null> {
  const r = await askQueue("queueStatus");
  if (!r?.ok) return null;
  return {
    pending: Number(r.pending) || 0,
    stuck: Number(r.stuck) || 0,
    hasConn: r.hasConn === true,
    reachable: typeof r.reachable === "boolean" ? r.reachable : null,
    running: r.running === true,
    lastOkAt: Number(r.lastOkAt) || 0,
    lastTryAt: Number(r.lastTryAt) || 0,
    lastError: typeof r.lastError === "string" ? r.lastError : null,
  };
}

/** seal 전(쓰는 중이던) 초안들 — 화면이 열릴 때 이어 쓸 것을 복구한다. */
export async function queueDrafts(): Promise<QueueItemV1[]> {
  const r = await askQueue("queueDrafts");
  return r?.ok && Array.isArray(r.items) ? (r.items as QueueItemV1[]) : [];
}
