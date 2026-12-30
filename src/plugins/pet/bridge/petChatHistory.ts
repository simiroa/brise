import type { BrainSummary, PetChatView, PetMessage, PetSearchHit, PlannedWrite } from "../../../lib/commands.gen";
import type { ChatAttachPreview } from "./petChatContext";
import type { PetChatItem } from "../PetChat";
import { PET_EVENT } from "./petEvents";
import { parseContextChips, type ContextChip } from "../../../lib/chatContext";
import type { RunDraft, ScheduleDraft, ScheduleDone } from "../../../lib/chatSchedule";
import type { ChatWritesApplied } from "../../../lib/chatWrites";

/** Broadcast after a successful pet_chat / clear / rewind / delete. Both webviews receive it. */
export const PET_CHAT_UPDATED_EVENT = PET_EVENT.chatUpdated;

export type PetChatUpdatedReason = "append" | "clear" | "rewind" | "delete" | "session";

export type PetChatUpdatedPayload = { reason?: PetChatUpdatedReason };

/** 라이브 세션 자체가 바뀌었다(새 세션·세션 열기·전체 지우기) — 대기 중인 턴을 이 화면에 붙이면 안 된다. */
export function isSessionSwitch(reason: PetChatUpdatedReason | undefined): boolean {
  return reason === "session" || reason === "clear";
}

/** 매일 보고서 배달 카드(PLAN-2026-10-30 W6) — Rust 가 어시스턴트 행 meta.report 로 남긴다(본문 없음). */
export interface ChatReportMeta {
  run_id: string;
  note_id: string;
  date: string;
  /** Rust `BrainSummary` 와 같은 구조(+ 보고서만의 점검 숫자) — 그리는 건 `BrainSummaryChips` 하나. */
  counts: Partial<BrainSummary>;
}

/** 예약 실행 배달 카드(PLAN-2026-11-02 W8) — Rust 가 그 턴의 어시스턴트 행 meta.scheduled 로 바꿔 둔다. */
export interface ChatScheduledMeta {
  preset_id: string;
  name: string;
  note_id: string | null;
  date: string;
  status: "ok" | "failed";
  /** 실패 이유 코드 — daily_cap · need_capability 종류(realtime·search_unconfigured…) · 오류 코드. */
  reason: string | null;
}

export type ChatHistoryItem = PetChatItem & {
  report?: ChatReportMeta;
  scheduled?: ChatScheduledMeta;
  persisted?: boolean;
  attaches?: ChatAttachPreview[];
  /** UI label when `text` is a long preset prompt the model still receives. */
  displayText?: string;
  /** 그 턴에 붙었던 칩(프리셋·노트·첨부) — 유저 행 meta.context. */
  context?: ContextChip[];
  /** 본문이 meta 에 안 들어간 만들기 제안의 제목 줄(표시 전용, 영속: meta.section_outline). */
  sectionOutline?: string[];
  /** 섹션 칩을 눌러 만든 결과(영속: meta.section_done) — 칩 자리에 "추가함 · 열기 · 되돌리기"가 남는다. */
  /** newNote — 열린 노트가 없어 받은편지함 메모로 만들었다(되돌리기 = note_delete). */
  sectionDone?: { noteId: string; sectionId: string; newNote?: boolean };
  /** 섹션 넣기·되돌리기 진행 중 — 칩을 비활성으로(세션 한정). */
  chipBusy?: boolean;
  /** add_collect_source 답의 "수집 소스로 등록" 칩 — 누르면 이 글(사용자가 친 글)로 등록한다(세션 한정). */
  collectInput?: string;
  /** 등록 칩을 누른 결과 문구(세션 한정) — 칩 자리에 남는다. */
  collectResult?: string;
  /** need_capability 답 — 없는 기능 종류("realtime"). 안내 문구·대안 칩의 근거(영속: meta.capability). */
  capability?: string;
  /** 학습 지식으로 답한 턴 — "최신 아님" 배지(영속: meta.stale_knowledge). */
  staleKnowledge?: boolean;
  /** 모델이 낸 다음 질문 한 줄 — 빈 입력창 문장 제안(영속: meta.next, W13). 바깥 글을 읽은 턴엔 Rust 가 비운다. */
  next?: string;
  /** 이 턴에 읽기 도구가 돌려준 값 — 보기 칩의 재료(영속: meta.views, 8KB 안으로 잘려 있다). */
  views?: PetChatView[];
  /** 이 턴에 쓴 웹 출처(영속: meta.web_sources) — 섹션 출처 줄의 재료. */
  webSources?: { title: string; url: string }[];
  /** 저장 상한 때문에 뷰를 덜어 냈다(영속: meta.views_truncated). */
  viewsTruncated?: boolean;
  /** 사용자가 친 글에서 결정적으로 뽑은 일정 제안 — "일정 만들기" 칩(세션 한정, 모델 무관). */
  scheduleDraft?: ScheduleDraft;
  /** 일정 칩을 눌러 만든 결과(세션 한정) — 칩 자리에 "추가됨 · 열기 · 되돌리기". */
  scheduleDone?: ScheduleDone;
  /** 반복 실행 요청에서 뽑은 예약 제안 — [예약 만들기] 칩(세션 한정, 모델 무관, W8). */
  runDraft?: RunDraft;
  /** 배경 추출이 낸 기억 후보 — "맥락에 추가" 칩(세션 한정, 저장은 클릭 — 장기 유지 L4·R2). */
  memoryDraft?: string[];
  /** 모델이 쌓은 쓰기 제안(W9, 영속: meta.planned_writes) — 1건 = 칩, 2건 이상 = 묶음 모달. */
  plannedWrites?: PlannedWrite[];
  /** 저장 상한 때문에 args 를 덜어 낸 제안(영속: meta.planned_truncated) — 요약만, 적용 불가(다시 실행 안내). */
  plannedStubs?: PlannedWrite[];
  /** 쓰기 제안을 적용한 기록(영속: meta.writes_applied, C1) — 앱을 다시 켜도 칩이 "적용됨"이고 두 번 적용되지 않는다. */
  writesApplied?: ChatWritesApplied;
  /** 바깥 글(웹·수집 노트)을 읽은 턴의 노트·섹션 칩(영속: meta.from_web, C3) — 배지. */
  fromWeb?: boolean;
  /** 화면 안의 안정 키(영속 안 함) — 같은 행이 다시 읽혀도 React 가 말풍선을 다시 만들지 않게. */
  localId?: string;
};

// Session cache still holds thumbs/attaches (not in meta). Chips/failed/display persist
// on pet_messages.meta; applyHistory lets server meta win. Key includes role — now_iso()
// is ms and a user+assistant pair can share a created_at.
const extrasCache = new Map<string, ChatHistoryItem>();

function cacheKey(createdAt: string, role: string): string {
  return `${createdAt}\t${role}`;
}

function extraFields(src: ChatHistoryItem | undefined): Partial<ChatHistoryItem> {
  if (!src) return {};
  const out: Partial<ChatHistoryItem> = {};
  if (src.action !== undefined) out.action = src.action;
  if (src.noteId !== undefined) out.noteId = src.noteId;
  if (src.noteTitle !== undefined) out.noteTitle = src.noteTitle;
  if (src.hits !== undefined) out.hits = src.hits;
  if (src.planKind !== undefined) out.planKind = src.planKind;
  if (src.planId !== undefined) out.planId = src.planId;
  if (src.visionStatus !== undefined) out.visionStatus = src.visionStatus;
  if (src.imagePreview !== undefined) out.imagePreview = src.imagePreview;
  if (src.attaches !== undefined) out.attaches = src.attaches;
  if (src.displayText !== undefined) out.displayText = src.displayText;
  if (src.context !== undefined) out.context = src.context;
  if (src.failed !== undefined) out.failed = src.failed;
  if (src.sectionTitle !== undefined) out.sectionTitle = src.sectionTitle;
  if (src.sectionBody !== undefined) out.sectionBody = src.sectionBody;
  if (src.sectionInserted !== undefined) out.sectionInserted = src.sectionInserted;
  if (src.sectionDone !== undefined) out.sectionDone = src.sectionDone;
  if (src.collectInput !== undefined) out.collectInput = src.collectInput;
  if (src.collectResult !== undefined) out.collectResult = src.collectResult;
  if (src.capability !== undefined) out.capability = src.capability;
  if (src.staleKnowledge !== undefined) out.staleKnowledge = src.staleKnowledge;
  if (src.next !== undefined) out.next = src.next;
  if (src.views !== undefined) out.views = src.views;
  if (src.webSources !== undefined) out.webSources = src.webSources;
  if (src.viewsTruncated !== undefined) out.viewsTruncated = src.viewsTruncated;
  if (src.scheduleDraft !== undefined) out.scheduleDraft = src.scheduleDraft;
  if (src.scheduleDone !== undefined) out.scheduleDone = src.scheduleDone;
  if (src.runDraft !== undefined) out.runDraft = src.runDraft;
  if (src.memoryDraft !== undefined) out.memoryDraft = src.memoryDraft;
  if (src.plannedWrites !== undefined) out.plannedWrites = src.plannedWrites;
  if (src.plannedStubs !== undefined) out.plannedStubs = src.plannedStubs;
  if (src.writesApplied !== undefined) out.writesApplied = src.writesApplied;
  if (src.fromWeb !== undefined) out.fromWeb = src.fromWeb;
  return out;
}

function hasRenderableExtras(item: ChatHistoryItem): boolean {
  return !!(
    item.action ||
    item.noteId ||
    item.noteTitle ||
    item.hits?.length ||
    item.planKind ||
    item.planId ||
    item.visionStatus ||
    item.imagePreview ||
    item.attaches?.length ||
    item.displayText ||
    item.context?.length ||
    item.failed ||
    item.sectionTitle ||
    item.sectionBody ||
    item.sectionInserted ||
    item.sectionDone ||
    item.collectInput ||
    item.collectResult ||
    item.capability ||
    item.staleKnowledge ||
    item.views?.length ||
    item.webSources?.length ||
    item.scheduleDraft ||
    item.runDraft ||
    item.memoryDraft?.length ||
    item.plannedWrites?.length ||
    item.plannedStubs?.length
  );
}

function asPlanKind(value: unknown): PetChatItem["planKind"] {
  if (value === "fill_note" || value === "rename_plan" || value === "prune_plan") return value;
  return undefined;
}

function asVisionStatus(value: unknown): PetChatItem["visionStatus"] {
  if (value === "used" || value === "fallback_text") return value;
  return undefined;
}

function parseHits(raw: unknown): PetSearchHit[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const hits: PetSearchHit[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const noteId =
      typeof rec.note_id === "string"
        ? rec.note_id
        : typeof rec.id === "string"
          ? rec.id
          : "";
    if (!noteId) continue;
    hits.push({
      note_id: noteId,
      title: typeof rec.title === "string" ? rec.title : "",
      snippet: typeof rec.snippet === "string" ? rec.snippet : "",
    });
  }
  return hits;
}

function parseViews(raw: unknown): PetChatView[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((v) => {
    const rec = v as Record<string, unknown> | null;
    return rec && typeof rec.tool === "string" && rec.data && typeof rec.data === "object" ? [{ tool: rec.tool, data: rec.data }] : [];
  });
}

function rawMetaJson(message: PetMessage): string | undefined {
  return typeof message.meta === "string" && message.meta.trim() ? message.meta : undefined;
}

/** Server `pet_messages.meta` JSON → display fields. Missing keys stay unset. */
export function parsePetMessageMeta(raw: string | undefined | null): Partial<ChatHistoryItem> {
  if (!raw?.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Partial<ChatHistoryItem> = {};
    if (typeof parsed.display_text === "string" && parsed.display_text) {
      out.displayText = parsed.display_text;
    }
    const ctxChips = parseContextChips(parsed.context);
    if (ctxChips) out.context = ctxChips;
    if (typeof parsed.action === "string" && parsed.action) {
      out.action = parsed.action;
    }
    const planKind = asPlanKind(parsed.plan_kind);
    if (planKind) out.planKind = planKind;
    if (typeof parsed.plan_id === "string" && parsed.plan_id) out.planId = parsed.plan_id;
    if (typeof parsed.note_id === "string" && parsed.note_id) out.noteId = parsed.note_id;
    if (typeof parsed.note_title === "string") out.noteTitle = parsed.note_title;
    if (Object.prototype.hasOwnProperty.call(parsed, "hits")) {
      out.hits = parseHits(parsed.hits);
    }
    const vision = asVisionStatus(parsed.vision_status);
    if (vision) out.visionStatus = vision;
    if (parsed.failed === true) out.failed = true;
    if (typeof parsed.capability === "string" && parsed.capability) out.capability = parsed.capability;
    if (parsed.stale_knowledge === true) out.staleKnowledge = true;
    if (typeof parsed.next === "string" && parsed.next) out.next = parsed.next;
    const views = parseViews(parsed.views);
    if (views.length) out.views = views;
    if (Array.isArray(parsed.web_sources)) {
      const ws = (parsed.web_sources as { title?: unknown; url?: unknown }[])
        .filter((w) => w && typeof w.url === "string" && w.url)
        .map((w) => ({ title: typeof w.title === "string" ? w.title : "", url: w.url as string }));
      if (ws.length) out.webSources = ws;
    }
    if (parsed.views_truncated === true) out.viewsTruncated = true;
    if (Array.isArray(parsed.planned_writes)) {
      const ws = (parsed.planned_writes as Partial<PlannedWrite>[]).flatMap((w) =>
        w && typeof w.id === "string" && typeof w.tool === "string"
          ? [{ id: w.id, tool: w.tool, args: w.args ?? null, summary: typeof w.summary === "string" ? w.summary : "", note_id: w.note_id, note_title: w.note_title, from_web: w.from_web === true }]
          : [],
      );
      // 잘린 것(args 없음)은 따로 — 세션 캐시의 전체 args 를 서버 meta 가 덮지 않게.
      if (ws.length) out[parsed.planned_truncated === true ? "plannedStubs" : "plannedWrites"] = ws;
    }
    const wa = parsed.writes_applied as { applied?: unknown; undo_token?: unknown; hunks?: unknown; section_updated_at?: unknown } | undefined;
    if (wa && typeof wa.applied === "number" && typeof wa.undo_token === "string") {
      out.writesApplied = { applied: wa.applied, undoToken: wa.undo_token };
      if (Array.isArray(wa.hunks)) out.writesApplied.hunks = wa.hunks.map((h) => h === true);
      if (typeof wa.section_updated_at === "string") out.writesApplied.sectionUpdatedAt = wa.section_updated_at;
    }
    if (parsed.from_web === true) out.fromWeb = true;
    const sc = parsed.scheduled as Partial<ChatScheduledMeta> | undefined;
    if (sc && typeof sc.preset_id === "string") {
      out.scheduled = {
        preset_id: sc.preset_id,
        name: typeof sc.name === "string" ? sc.name : "",
        note_id: typeof sc.note_id === "string" ? sc.note_id : null,
        date: typeof sc.date === "string" ? sc.date : "",
        status: sc.status === "ok" ? "ok" : "failed",
        reason: typeof sc.reason === "string" ? sc.reason : null,
      };
    }
    const rep = parsed.report as Partial<ChatReportMeta> | undefined;
    if (rep && typeof rep.run_id === "string" && typeof rep.note_id === "string") {
      out.report = {
        run_id: rep.run_id,
        note_id: rep.note_id,
        date: typeof rep.date === "string" ? rep.date : "",
        counts: rep.counts && typeof rep.counts === "object" ? rep.counts : {},
      };
    }
    if (typeof parsed.section_title === "string" && parsed.section_title) {
      out.sectionTitle = parsed.section_title;
    }
    // 만들기 본문(W7) — 8KB 를 넘으면 서버가 제목 줄만 남긴다(표시 전용, 넣기 없음).
    if (typeof parsed.section_body === "string" && parsed.section_body) out.sectionBody = parsed.section_body;
    if (Array.isArray(parsed.section_outline)) out.sectionOutline = parsed.section_outline.filter((x): x is string => typeof x === "string");
    const sd = parsed.section_done as { note_id?: unknown; section_id?: unknown; new_note?: unknown } | undefined;
    if (sd && typeof sd.note_id === "string" && sd.note_id) {
      out.sectionInserted = true;
      out.sectionDone = { noteId: sd.note_id, sectionId: typeof sd.section_id === "string" ? sd.section_id : "", ...(sd.new_note === true ? { newNote: true } : {}) };
    }
    return out;
  } catch {
    return {};
  }
}

export function rememberChatExtras(item: ChatHistoryItem): void {
  if (!item.createdAt) return;
  // 되돌려서 남길 게 없어졌으면 옛 캐시(추가됨 상태)도 같이 지운다.
  if (!hasRenderableExtras(item)) {
    extrasCache.delete(cacheKey(item.createdAt, item.role));
    return;
  }
  extrasCache.set(cacheKey(item.createdAt, item.role), { ...item, chipBusy: undefined });
}

/** 이 세션 캐시에 적힌 "섹션 넣음" 결과 — 창이 달라도 같은 말풍선이 두 번 들어가지 않게 보는 단일 기록. */
export function chatSectionDoneOf(createdAt: string): ChatHistoryItem["sectionDone"] {
  return extrasCache.get(cacheKey(createdAt, "assistant"))?.sectionDone;
}

/** 다른 창(펫)이 넣은 섹션 결과를 이 창 캐시에 합쳐 적는다 — 사이드바 칩이 다음 재조회에서 "추가함 · 되돌리기"로 그려진다. */
export function markChatSectionDone(createdAt: string, done: ChatHistoryItem["sectionDone"]): void {
  const prev = extrasCache.get(cacheKey(createdAt, "assistant"));
  rememberChatExtras({
    role: "assistant",
    text: prev?.text ?? "",
    ...prev,
    createdAt,
    sectionInserted: !!done,
    sectionDone: done,
  });
}

export function resetChatExtrasCache(): void {
  extrasCache.clear();
}

/**
 * Merge persisted history with in-memory extras (search cards, plan chips, thumbs).
 * 1. createdAt + role
 * 2. unused **unsaved** extra with the same role+text
 * 3. from the end: last unused unsaved extra of that role
 * 2·3단계는 아직 저장 안 된(persisted 아닌) 로컬 항목만 — 저장된 항목은 created_at 으로 이미 맞았어야 한다. 안 맞으면 다른
 * 세션의 행이다(다른 창이 세션을 바꿈): 글이나 자리로 붙이면 남의 보기·[적용] 카드가 이 답에 새고 캐시에도 남는다.
 * Then overlay the session cache keyed by created_at+role.
 * Server `meta` JSON wins over cache/extras for display/plan/hits/failed.
 */
export function applyHistory(messages: PetMessage[], extras?: ChatHistoryItem[]): ChatHistoryItem[] {
  const list = extras ?? [];
  const used = new Set<number>();
  const picked: Array<ChatHistoryItem | undefined> = new Array(messages.length);

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const idx = list.findIndex(
      (p, j) => !used.has(j) && p.createdAt === m.created_at && p.role === m.role,
    );
    if (idx >= 0) {
      used.add(idx);
      picked[i] = list[idx];
    }
  }

  for (let i = 0; i < messages.length; i++) {
    if (picked[i]) continue;
    const m = messages[i];
    const idx = list.findIndex(
      (p, j) => !used.has(j) && !p.persisted && p.role === m.role && p.text === m.text,
    );
    if (idx >= 0) {
      used.add(idx);
      picked[i] = list[idx];
    }
  }

  for (let i = messages.length - 1; i >= 0; i--) {
    if (picked[i]) continue;
    const role = messages[i].role;
    for (let j = list.length - 1; j >= 0; j--) {
      if (used.has(j) || list[j].persisted || list[j].role !== role) continue;
      used.add(j);
      picked[i] = list[j];
      break;
    }
  }

  return messages.map((m, i) => {
    const extra = picked[i];
    const cached = extrasCache.get(cacheKey(m.created_at, m.role));
    const item: ChatHistoryItem = {
      role: m.role === "assistant" ? "assistant" : "user",
      text: m.text,
      createdAt: m.created_at,
      persisted: true,
      ...extraFields(cached),
      ...extraFields(extra),
      // Server meta is the remount source of truth; session cache is thumbs/display fallback.
      ...parsePetMessageMeta(rawMetaJson(m)),
      localId: extra?.localId ?? cacheKey(m.created_at, m.role),
    };
    rememberChatExtras(item);
    return item;
  });
}

export function visibleChatText(
  item: ChatHistoryItem,
  presets: Array<{ name: string; prompt: string }>,
): string {
  if (item.displayText) return item.displayText;
  if (item.role === "user" && item.text) {
    const hit = presets.find((p) => p.prompt && p.prompt === item.text);
    if (hit) return hit.name;
  }
  return item.text;
}
