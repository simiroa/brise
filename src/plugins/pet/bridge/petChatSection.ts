import { call, callSilent, emitNotice, flushAll } from "../../../lib/invoke";
import { joinSectionsText } from "../../../lib/sectionPlainText";
import { insertAiSection, withSourceLine, type SectionSource } from "../../../lib/aiSectionBridge";
import { t } from "../../../i18n/t";
import { reportFallback } from "../../../lib/diag";
import { revealChatTargets } from "../../../lib/chatReveal";
import { useNotesStore } from "../../../stores/notes";
import { useAiStore, AI_GLOW_KEYS } from "../../../stores/ai";
import type { NoteDetail } from "../../../lib/commands.gen";

import { PET_EVENT } from "./petEvents";
import { chatSectionDoneOf, markChatSectionDone } from "./petChatHistory";

export const PET_APPLY_CHAT_SECTION_EVENT = PET_EVENT.applyChatSection;
export const PET_APPLY_CHAT_SECTION_RESULT_EVENT = PET_EVENT.applyChatSectionResult;

export interface PetChatSectionRequest {
  title?: string;
  body: string;
  note_id?: string;
  /** 펫 창이 보낼 때만 — 결과 이벤트 짝짓기와 메인 창 세션 캐시 기록용. */
  request_id?: string;
  created_at?: string;
  /** W5 section provenance — insertAiSection 의 opts.aiOrigin 으로 간다. 값은 자유 문자열(Rust 검증 없음, 탭 점 툴팁이
   *  `ai.action_default_name_<값>` 을 찾고 없으면 원문). 챗 칩은 "chat", fill_note 는 BUILTIN_DEFS id "fill_note". */
  aiOrigin?: string;
  /** 이 섹션의 근거(그 턴의 RAG·도구 근거 노트). 배열이면 출처 줄이 붙는다 — 비어 있으면 "근거 없음(모델 지식)". 생략하면 줄 없음. */
  sources?: { note_id: string; title: string }[];
  /** 웹 근거(W7) — 출처 줄에 URL 링크로 함께 붙는다. 둘 다 비면 "근거 없음(모델 지식)". */
  web_sources?: { title: string; url: string }[];
  /** true 면 note_id 가 비어 있을 때 열려 있던 activeNote 로 떨어지지 않고 새 받은편지함 노트로만 만든다(모바일 챗). */
  newNoteOnly?: boolean;
}

/** 근거 노트 → 출처 줄 재료. 링크는 위키링크와 같은 `note://<id>`(에디터가 앱 안 이동으로 처리). */
function sourcesOf(req: PetChatSectionRequest): SectionSource[] | undefined {
  if (!req.sources && !req.web_sources?.length) return undefined;
  const out: SectionSource[] = [
    ...(req.sources ?? []).map((s) => ({ label: s.title || s.note_id, url: `note://${s.note_id}` })),
    ...(req.web_sources ?? []).map((w) => ({ label: w.title || w.url, url: w.url })),
  ];
  return out.length ? out : [{ label: t("search.chat_src_model_knowledge") }];
}

function sectionTitleFrom(body: string, fallback?: string): string {
  const heading = body.match(/^#\s+(.+)$/m)?.[1]?.trim();
  if (heading) return heading.slice(0, 40);
  if (fallback?.trim()) return fallback.trim().slice(0, 40);
  return t("search.chat_section_default_title");
}

/** Immediate secretary write: new section on the open note. Never overwrites a body. */
export async function applyChatSection(req: PetChatSectionRequest): Promise<boolean> {
  return (await applyChatSectionDetailed(req)) !== null;
}

/** 위와 같되 만들어진 곳(노트·섹션 id)을 돌려준다 — 칩이 "추가함 · 열기 · 되돌리기"를 남기는 데 쓴다. */
export async function applyChatSectionDetailed(req: PetChatSectionRequest): Promise<{ noteId: string; sectionId: string; newNote?: boolean } | null> {
  const trimmed = req.body.trim();
  if (!trimmed) return null;
  const src = sourcesOf(req);
  const body = src ? withSourceLine(trimmed, src) : trimmed;
  const noteId = req.note_id || (req.newNoteOnly ? undefined : useNotesStore.getState().activeNote?.note.id);
  if (!noteId) {
    // 열린 노트가 없으면 받은편지함 메모로 — 챗 create_note 가 즉시 저장 대신 이 칩을 거친다(Rust execute_action_prepared).
    // 동적 import — 펫 창이 이 파일의 이벤트 상수를 가져가므로 noteActions(docImport·탭 스토어…)를 거기까지 끌고 가지 않는다.
    const { createInboxMemo } = await import("../../../lib/noteActions");
    const created = await createInboxMemo(body, req.title);
    emitNotice(t("search.chat_saved"));
    return { noteId: created.note_id, sectionId: "", newNote: true };
  }
  const title = sectionTitleFrom(trimmed, req.title);
  const section = await insertAiSection(title, body, noteId, undefined, { aiOrigin: req.aiOrigin });
  if (!section) return null;
  emitNotice(t("search.chat_section_inserted"));
  // 채워진 곳 보이기(chat-answer-ui W4) — 섹션 칩·fill_note·펫 요청이 모두 이 관문을 지난다.
  void revealChatTargets([{ note_id: noteId, section_id: section.id }]);
  return { noteId, sectionId: section.id };
}

/** 넣음(`done`)·되돌림(undefined)을 그 답의 meta 에 남긴다 — 앱을 다시 켜도 카드가 같은 상태고 두 번 넣지 않는다(W7).
 *  실패해도 화면 상태는 세션 캐시가 갖고 있다 — 진단은 callSilent 가 남긴다. */
export async function recordChatSectionDone(createdAt: string | undefined, done: { noteId: string; sectionId: string; newNote?: boolean } | undefined): Promise<void> {
  if (!createdAt) return;
  try {
    await callSilent("pet_chat_section_mark", {
      created_at: createdAt,
      ...(done ? { note_id: done.noteId, section_id: done.sectionId, new_note: !!done.newNote } : {}),
    });
  } catch {
    // silent-ok: callSilent 이 진단에 남겼다 — 다시 켠 뒤에만 [넣기]가 한 번 더 보인다.
  }
}

export interface PetChatSectionResult {
  request_id?: string;
  done: { noteId: string; sectionId: string } | null;
}

const pendingFromPet = new Set<string>();

/**
 * 펫 창의 "섹션 넣기" 요청을 받는 메인 창 쪽 관문 — 사이드바 칩과 같은 applyChatSectionDetailed 를 지나고,
 * 결과는 세션 캐시(markChatSectionDone)에 남겨 어느 창에서 넣었든 완료 상태가 하나다. 이미 넣었거나 진행 중이면 다시 넣지 않는다.
 */
export async function applyChatSectionFromPet(req: PetChatSectionRequest): Promise<PetChatSectionResult> {
  const { request_id, created_at } = req;
  const existing = created_at ? chatSectionDoneOf(created_at) : undefined;
  if (existing) return { request_id, done: existing };
  if (created_at) {
    if (pendingFromPet.has(created_at)) return { request_id, done: null };
    pendingFromPet.add(created_at);
  }
  try {
    const done = await applyChatSectionDetailed(req);
    if (done && created_at) {
      markChatSectionDone(created_at, done);
      await recordChatSectionDone(created_at, done);
    }
    return { request_id, done };
  } catch (e) {
    reportFallback("chat", "pet_section_failed", String((e as { message?: string })?.message ?? e).slice(0, 80));
    return { request_id, done: null };
  } finally {
    if (created_at) pendingFromPet.delete(created_at);
  }
}

/** Legacy fill_note chip: generate a draft and insert it as a new section. */
export async function generateAndInsertFillSection(
  noteId: string | undefined,
  instruction?: string,
): Promise<boolean> {
  const id = noteId || useNotesStore.getState().activeNote?.note.id;
  if (!id) {
    emitNotice(t("search.chat_no_active_note"));
    return false;
  }
  await flushAll();
  let note: NoteDetail;
  try {
    note = await call<NoteDetail>("note_get", { id });
  } catch {
    emitNotice(t("search.chat_no_active_note"));
    return false;
  }
  const fullBody = joinSectionsText(note.sections);
  const glowKey = AI_GLOW_KEYS.editor(note.note.id);
  const aiStore = useAiStore.getState();
  aiStore.addGlow(glowKey);
  try {
    const prompt = [
      "다음 요청에 맞는 새 섹션 본문만 마크다운으로 작성하세요.",
      "기존 노트를 덮어쓰지 않습니다. JSON·설명·인사말 금지.",
      "첫 줄은 '# 섹션 제목' 형식입니다.",
      instruction?.trim()
        ? `요청:\n${instruction.trim()}`
        : "요청: 현재 노트를 바탕으로 보강 초안을 작성하세요.",
      `현재 노트 제목: ${note.note.title || "(제목 없음)"}`,
      `현재 본문:\n${fullBody || "(비어 있음)"}`,
    ].join("\n\n");
    const raw = await aiStore.generateFromPrompt(prompt, null);
    const body = raw?.trim() ?? "";
    if (!body) {
      emitNotice(t("search.chat_plan_empty"));
      return false;
    }
    return applyChatSection({ title: sectionTitleFrom(body), body, note_id: note.note.id, aiOrigin: "fill_note" });
  } finally {
    aiStore.removeGlow(glowKey);
  }
}
