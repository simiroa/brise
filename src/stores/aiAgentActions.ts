import { useAiStore, AI_GLOW_KEYS } from "./ai";
import { call } from "../lib/invoke";
import { useNotesStore } from "./notes";
import { type AgentPlanPresetId } from "./aiPrompts";
import { filterWorkspaceCandidates } from "../lib/workspaceAiFilter";
import { dropAiExcluded } from "../lib/folderScope";
import { noteQueryCollect, hydrateTagNames } from "../lib/noteQuery";
import type { AiPlan, AiPlanSourceNote } from "../lib/aiAgentBridge";
import type { NoteDetail, NoteSummary, NotePlanMeta } from "../lib/commands.gen";
// 플랜 계약의 앱 고정 절반(골격·데이터 경계·출력 계약) — 원문은 specs/ai/prompts/agent/ 가 SSOT.
// 파일은 끝 개행 없이 LF 로 둔다(.gitattributes) — 프롬프트가 바이트 그대로 나간다.
import AGENT_PLAN_SCHEMA_FILE from "../../specs/ai/prompts/agent/plan-schema.json?raw";
import DATA_BOUNDARY_FILE from "../../specs/ai/prompts/agent/data-boundary.md?raw";
import OUTPUT_CONTRACT_FILE from "../../specs/ai/prompts/agent/output-contract.md?raw";

/**
 * Workspace agent scan cap — note_query is paged; we never pull an unbounded corpus
 * (docs/SCALABILITY.md). Candidates are further compressed by filterWorkspaceCandidates.
 */
export const WORKSPACE_AI_SCAN_CAP = 500;

/**
 * Folder agent scan cap — same rationale as WORKSPACE_AI_SCAN_CAP, scoped to one folder via
 * note_query(folder_ids). Before this cap existed, the folder-organize menu action was handed
 * `notesByFolder[folderId]` directly — the left-panel tree's *windowed* cache, i.e. only whatever
 * had scrolled into view (windowLoad.ts). A 100-note folder with 30 loaded rows made the AI judge
 * "no duplicates" from 30 notes while the review UI read as a full-folder verdict — a quietly
 * wrong answer (docs/PLAN-2026-07-31-round2.md N2-1). Folder scope has no candidate-compression
 * pass like workspace (filterWorkspaceCandidates) — raw note list is small enough at this cap that
 * compressing it wasn't judged worth the extra complexity; revisit if folders regularly exceed it.
 */
export const FOLDER_AI_SCAN_CAP = 500;

/** A second pass deliberately stays small: merge drafts must use complete source bodies. */
export const MERGE_DRAFT_MAX_SOURCES = 8;
export const MERGE_DRAFT_MAX_BODY_CHARS = 32_000;
// ponytail: 파서·정규화·상한(20개·제목 80자 …)은 Rust `repo/ai/plan` 으로 옮겼다 — 병합 원본 상한 둘만 남는다
// (모델을 부르기 *전에* 노트북 단위 2차 패스를 접을지 TS 가 알아야 해서). Rust 쪽 같은 상수가 판정의 SSOT 다.

/** Fixed JSON schema contract for agent plans — empty values only (never filled placeholders).
 *  Models copy example content; "Topic 1 Title" / "Content 1" style demos caused placeholder
 *  leakage. Schema field names/types are app-owned; guidance text is the editable half.
 *  원문 SSOT = `specs/ai/prompts/agent/plan-schema.json` (PLAN-2026-10-08 §7 W0 — W2 의 Rust 플랜 엔진이
 *  같은 파일을 include_str! 로 읽는다). 바이트 동일성 고정: aiPromptFiles.test.ts. */
export const AGENT_PLAN_SCHEMA_SKELETON: string = AGENT_PLAN_SCHEMA_FILE;

import { getEngineInstruction, useAiInstructionsStore } from "./aiInstructions";

import { fenceUntrusted } from "../lib/untrustedFence";
export { UNTRUSTED_DATA_OPEN, UNTRUSTED_DATA_CLOSE } from "../lib/untrustedFence";

/**
 * Fixed contract line: anything inside the untrusted delimiters is note data only.
 * Kept as a constant so tests can assert the wording is present and not user-editable.
 * 원문 SSOT = `specs/ai/prompts/agent/data-boundary.md` (PLAN-2026-10-08 §7 W0).
 */
export const UNTRUSTED_DATA_CONTRACT: string = DATA_BOUNDARY_FILE;

/** 출력 계약 한 줄 — 골격 바로 앞에 붙는다. 원문 SSOT = `specs/ai/prompts/agent/output-contract.md`. */
export const AGENT_PLAN_OUTPUT_CONTRACT: string = OUTPUT_CONTRACT_FILE;

/** Build full model prompt: user-editable guidance + isolated note data + fixed empty schema. */
export function buildAgentPlanPrompt(guidance: string, contextBlock: string): string {
  return (
    `${guidance.trim()}\n\n` +
    `${UNTRUSTED_DATA_CONTRACT}\n` +
    `${fenceUntrusted(contextBlock)}\n\n` +
    `${AGENT_PLAN_OUTPUT_CONTRACT}\n` +
    AGENT_PLAN_SCHEMA_SKELETON
  );
}

function noteMeta(n: Pick<NoteSummary, "id" | "folder_id" | "title" | "updated_at">): NotePlanMeta {
  return { id: n.id, folder_id: n.folder_id, title: n.title, updated_at: n.updated_at };
}

/**
 * 모델 원시 출력 → 검토 가능한 계획. 파서·정규화·목적지·적용 범위(`workspaceId` 포함)는 전부 Rust
 * (`ai_plan_finalize`, repo/ai/plan) 가 판정한다 — 여기서는 호출만 한다(PLAN-2026-10-08 W2).
 */
async function finalizePlan(
  raw: string,
  kind: "split" | "fill" | "folder" | "workspace" | "merge_pair",
  notes: NotePlanMeta[],
  allowedIds: string[],
  extra: { folder_id?: string; source_notes?: AiPlanSourceNote[] } = {},
): Promise<AiPlan | null> {
  return call<AiPlan | null>("ai_plan_finalize", { raw, kind, allowed_note_ids: allowedIds, notes_meta: notes, ...extra });
}

function noteBody(detail: NoteDetail): string {
  return detail.sections.map((section) => section.body_md).join("\n\n");
}

/**
 * Load the exact bodies used by a merge draft. We refuse a merge rather than truncate its
 * sources: a summary-derived merge is not reviewable enough to approve.
 */
async function hydrateMergeSources(
  ids: readonly string[],
  titlesById: ReadonlyMap<string, string>,
): Promise<AiPlanSourceNote[] | null> {
  if (ids.length > MERGE_DRAFT_MAX_SOURCES) return null;
  const sources: AiPlanSourceNote[] = [];
  let bodyChars = 0;
  try {
    for (const id of ids) {
      const detail = await call<NoteDetail>("note_get", { id });
      const bodyMd = noteBody(detail);
      bodyChars += bodyMd.length;
      if (bodyChars > MERGE_DRAFT_MAX_BODY_CHARS) return null;
      sources.push({ id, title: detail.note.title || titlesById.get(id) || "", bodyMd });
    }
  } catch {
    return null;
  }
  return sources;
}

function buildMergeDraftPrompt(guidance: string, sources: readonly AiPlanSourceNote[]): string {
  const context = sources
    .map((source) => `노트 id: ${source.id}\n제목: ${source.title || "(제목 없음)"}\n전체 본문:\n${source.bodyMd}`)
    .join("\n\n---\n\n");
  return buildAgentPlanPrompt(
    `${guidance}\n\n[2단계 병합 초안] 아래에 제공된 전체 본문을 근거로 merge_notes만 작성하세요. ` +
      "sourceNoteIds는 제공된 ID만 사용하고, bodyMd에는 병합 결과 전문을 반드시 넣으세요.",
    context,
  );
}

/**
 * Replace summary-stage merge candidates with drafts derived from the exact loaded sources. IO(원본 읽기·모델 호출)만
 * 여기 있고 어떤 병합을 살릴지의 판정은 Rust(`ai_plan_merge_draft`)가 한다. 병합 후보가 없으면 그대로 돌려준다.
 */
async function draftHydratedMerges(
  candidate: AiPlan,
  allowed: readonly string[],
  notes: readonly NoteSummary[],
): Promise<AiPlan | null> {
  const ids = [...new Set(candidate.actions.flatMap((a) => (a.type === "merge_notes" ? a.payload.sourceNoteIds ?? [] : [])))];
  if (ids.length === 0) return candidate;

  const titles = new Map(notes.map((n) => [n.id, n.title] as const));
  const sources = await hydrateMergeSources(ids, titles);
  const draftRaw = sources
    ? await useAiStore.getState().generateFromPrompt(buildMergeDraftPrompt(guidanceFor("agent_merge"), sources), null)
    : null;
  return call<AiPlan | null>("ai_plan_merge_draft", {
    base_plan: candidate,
    ...(draftRaw ? { draft_raw: draftRaw } : {}),
    ...(sources ? { source_notes: sources } : {}),
    allowed_note_ids: [...allowed],
    notes_meta: notes.map(noteMeta),
  });
}

async function ensureAgentPresetsLoaded(): Promise<void> {
  const s = useAiInstructionsStore.getState();
  if (!s.loaded) await s.load();
}

function guidanceFor(id: AgentPlanPresetId): string {
  return getEngineInstruction(id);
}

/**
 * Backend gates ai_organize_note per-note, but the workspace scan below builds its own prompt text via
 * ai_generate_from_prompt — the backend has no visibility into that scope, so the ai_excluded cut has to
 * happen here before notes reach the prompt. (폴더 정리는 Rust 가 수집하므로 거기서 자른다.)
 */
function excludeAiFolders(notes: NoteSummary[]): NoteSummary[] {
  // 유효값(부모 상속 포함) — 자기 칸만 보면 AI 제외 부모의 하위 폴더 노트가 프롬프트로 샜다.
  return dropAiExcluded(useNotesStore.getState().folders, notes);
}

/**
 * Scope 1: Note-Level (Split Note).
 * Proposes N new notes from body topics + explicit original disposition (keep/trash).
 */
/** `guidance` 가 있으면 agent_split 프리셋 prompt 대신 그것이 간다(AskAi 컴포저의 요청문, D10). */
export async function generateSplitNotePlan(note: NoteDetail, guidance?: string): Promise<AiPlan | null> {
  const fullBody = note.sections.map((s) => s.body_md).join("\n\n");
  if (!fullBody.trim()) return null;

  const glowKey = AI_GLOW_KEYS.note(note.note.id);
  const aiStore = useAiStore.getState();
  aiStore.addGlow(glowKey);

  try {
    await ensureAgentPresetsLoaded();
    const effectiveGuidance = guidance?.trim() ? guidance : guidanceFor("agent_split");
    const context =
      `원본 noteId: ${note.note.id}\n` +
      `원본 제목: ${note.note.title || "(제목 없음)"}\n` +
      `원본 folderId: ${note.note.folder_id}\n` +
      `본문:\n${fullBody}`;

    const prompt = buildAgentPlanPrompt(effectiveGuidance, context);
    const raw = await aiStore.generateFromPrompt(prompt, null);
    if (!raw) return null;

    // Only the note the user asked to split is in scope — injected ids cannot reach update/delete.
    return await finalizePlan(raw, "split", [noteMeta(note.note)], [note.note.id]);
  } finally {
    aiStore.removeGlow(glowKey);
  }
}

/**
 * Chat "이 노트에 반영" — one update_note for the scoped note. pet_chat never writes;
 * the review modal + executeApprovedPlan do. Delete/rename/merge from the model are dropped.
 */
export async function generateFillNotePlan(
  note: NoteDetail,
  instruction?: string,
): Promise<AiPlan | null> {
  const fullBody = note.sections.map((s) => s.body_md).join("\n\n");
  const glowKey = AI_GLOW_KEYS.note(note.note.id);
  const aiStore = useAiStore.getState();
  aiStore.addGlow(glowKey);

  try {
    await ensureAgentPresetsLoaded();
    const guidance =
      "활성 노트 본문을 사용자 요청에 맞게 다듬어 반영하는 계획만 작성하세요. " +
      "type 은 update_note 만 허용한다. delete_note / merge_notes / create_note 는 넣지 마세요. " +
      "payload.noteId 는 제공된 원본 id 만 쓰고, bodyMd 에 반영할 본문 전체를 넣으세요.";
    const extra = instruction?.trim() ? `\n사용자 요청:\n${instruction.trim()}` : "";
    const context =
      `원본 noteId: ${note.note.id}\n` +
      `원본 제목: ${note.note.title || "(제목 없음)"}\n` +
      `원본 folderId: ${note.note.folder_id}\n` +
      `본문:\n${fullBody || "(비어 있음)"}` +
      extra;

    const prompt = buildAgentPlanPrompt(guidance, context);
    const raw = await aiStore.generateFromPrompt(prompt, null);
    if (!raw) return null;

    return await finalizePlan(raw, "fill", [noteMeta(note.note)], [note.note.id]);
  } finally {
    aiStore.removeGlow(glowKey);
  }
}

/**
 * Scope 2: Folder-Level (Merge, Clean, Delete).
 * 수집(note_query 상한 500)·프롬프트·모델 호출·판정·병합 2차 패스까지 Rust(`ai_plan_folder`)가 한 번에 한다 —
 * 폴더 메뉴 3곳과 세컨드 브레인 워커가 같은 길이다. `folderName` 은 호출자 호환용(Rust 가 DB 에서 읽는다).
 */
export async function generateFolderOrganizePlan(
  folderId: string,
  _folderName?: string,
): Promise<AiPlan | null> {
  const glowKey = AI_GLOW_KEYS.folder(folderId);
  const aiStore = useAiStore.getState();
  aiStore.addGlow(glowKey);

  try {
    // call() 이 실패를 토스트로 알리고 던진다 — 여기서는 "계획 없음"으로 접어 호출자의 null 처리를 그대로 쓴다.
    return await call<AiPlan | null>("ai_plan_folder", { folder_id: folderId });
  } catch {
    return null;
  } finally {
    aiStore.removeGlow(glowKey);
  }
}

/**
 * P2 2단계 후행 제안(docs/PLAN-2026-08-07-second-brain.md Q5) — 펫이 이미 겹침을 감지해 넘긴
 * "정확히 이 두 노트" 쌍만 평가한다(agent_folder 처럼 후보를 스캔하지 않는다). 호출자는 두 노트
 * 모두 flushAll() 이후 note_get 으로 새로 읽어서 넘겨야 한다(CLAUDE.md 함정 4 — activeNote.sections
 * 는 캐럿 보호로 갱신을 미룬다).
 */
export async function generateMergeSuggestionPlan(
  noteA: NoteDetail,
  noteB: NoteDetail,
): Promise<AiPlan | null> {
  const bodyA = noteA.sections.map((s) => s.body_md).join("\n\n");
  const bodyB = noteB.sections.map((s) => s.body_md).join("\n\n");
  if (!bodyA.trim() && !bodyB.trim()) return null;

  const glowKey = AI_GLOW_KEYS.note(noteA.note.id);
  const aiStore = useAiStore.getState();
  aiStore.addGlow(glowKey);

  try {
    await ensureAgentPresetsLoaded();
    const guidance = guidanceFor("agent_merge");
    const context =
      `노트 A — id: ${noteA.note.id}, 제목: ${noteA.note.title || "(제목 없음)"}, 폴더: ${noteA.note.folder_id}\n` +
      `본문 A:\n${bodyA}\n\n` +
      `노트 B — id: ${noteB.note.id}, 제목: ${noteB.note.title || "(제목 없음)"}\n` +
      `본문 B:\n${bodyB}`;

    const prompt = buildAgentPlanPrompt(guidance, context);
    const raw = await aiStore.generateFromPrompt(prompt, null);
    if (!raw) return null;

    // 이 쌍의 두 노트 밖은 스코프가 아니다 — 다른 noteId 를 참조하는 액션은 버려진다. 두 본문은 이미 손에 있으니
    // 검토용으로 붙이고 2차 요청은 하지 않는다.
    return await finalizePlan(raw, "merge_pair", [noteMeta(noteA.note), noteMeta(noteB.note)], [noteA.note.id, noteB.note.id], {
      folder_id: noteA.note.folder_id,
      source_notes: [
        { id: noteA.note.id, title: noteA.note.title, bodyMd: bodyA },
        { id: noteB.note.id, title: noteB.note.title, bodyMd: bodyB },
      ],
    });
  } finally {
    aiStore.removeGlow(glowKey);
  }
}

/**
 * Scope 3: Workspace-Level (Structure Refactoring).
 * Loads a **bounded** workspace page via note_query (not expanded-folder cache),
 * compresses with filterWorkspaceCandidates, then asks AI for a plan.
 */
export async function generateWorkspaceRefactorPlan(
  /** Optional preloaded notes — tests inject these. Production entry passes nothing. */
  preloadedNotes?: NoteSummary[],
): Promise<AiPlan | null> {
  const aiStore = useAiStore.getState();
  let glowKey: string | null = null;
  try {
    const s = await call<{ settings: Record<string, unknown> }>("settings_get_all");
    const activeWsId = (s.settings.active_workspace_id as string) || "";
    if (activeWsId) glowKey = AI_GLOW_KEYS.workspace(activeWsId);
  } catch {
    /* fallback to no glowKey */
  }

  if (glowKey) aiStore.addGlow(glowKey);

  try {
    let notes: NoteSummary[];
    let scanTruncated = 0;

    if (preloadedNotes) {
      notes = preloadedNotes;
    } else {
      const collected = await noteQueryCollect(
        { sort: "updated_desc" },
        { maxNotes: WORKSPACE_AI_SCAN_CAP },
      );
      notes = excludeAiFolders(await hydrateTagNames(collected.notes));
      scanTruncated = Math.max(0, collected.total - collected.notes.length);
    }

    const filterResult = filterWorkspaceCandidates(notes);
    if (filterResult.candidates.length === 0) return null;

    await ensureAgentPresetsLoaded();
    const guidance = guidanceFor("agent_workspace");
    const candidateSummary = filterResult.candidates
      .map((c) => `- [${c.noteId}] "${c.title}" (Signal: ${c.reason})`)
      .join("\n");
    const context =
      `평가한 노트 수: ${filterResult.totalEvaluated}` +
      // = 노트북 (내부 filterWorkspaceCandidates / agent_workspace id 유지)
      (scanTruncated > 0 ? ` (노트북 전체 ${filterResult.totalEvaluated + scanTruncated} 중 상위 스캔)` : "") +
      `\n압축 후보:\n${candidateSummary}`;

    const prompt = buildAgentPlanPrompt(guidance, context);
    const raw = await aiStore.generateFromPrompt(prompt, null);
    if (!raw) return null;

    const allowed = filterResult.candidates.map((c) => c.noteId);
    const plan = await finalizePlan(raw, "workspace", notes.map(noteMeta), allowed);
    if (!plan) return null;
    const reviewed = await draftHydratedMerges(plan, allowed, notes);
    if (!reviewed || reviewed.actions.length === 0) return null;
    reviewed.truncatedCount = (filterResult.truncatedCount || 0) + scanTruncated;
    return reviewed;
  } finally {
    if (glowKey) aiStore.removeGlow(glowKey);
  }
}
