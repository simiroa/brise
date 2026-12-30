import { t } from "../i18n/t";
import { call, callSilent } from "../lib/invoke";
import { useAiStore } from "../stores/ai";
import { DIAGRAM_PROMPT, SHEET_CREATE_PROMPT } from "../stores/aiPrompts";
import { useNotesStore } from "../stores/notes";
import { generateDiagramWithRepair, generateSheetWithRepair } from "../stores/runAiAction";
import { hasQueueBridge, newUuid, putDraft, sealDraft } from "./syncQueue";
import { buildNote, newDraftItem, newSection, titleFromBody, type WSection } from "./writeDraft";

export type AiCreateKind = "text" | "diagram" | "sheet";

export interface GeneratedSection {
  key: string;
  kind: AiCreateKind;
  title: string;
  body: string;
}

export interface AiCreateResult {
  sections: GeneratedSection[];
  failedKinds: AiCreateKind[];
  suggestedTitle: string;
}

const KIND_ORDER: AiCreateKind[] = ["text", "diagram", "sheet"];

function defaultSectionTitle(kind: AiCreateKind): string {
  if (kind === "text") return t("mobile.write_tab_body");
  if (kind === "diagram") return t("mobile.write_kind_diagram");
  return t("mobile.write_kind_sheet");
}

function deriveSuggestedTitle(prompt: string, sections: GeneratedSection[]): string {
  const firstText = sections.find((s) => s.kind === "text")?.body ?? "";
  const fromBody = titleFromBody(firstText);
  if (fromBody) return fromBody;
  const line = prompt.trim().split(/\r?\n/)[0]?.trim() ?? "";
  return line.slice(0, 40) || t("mobile.queue_untitled");
}

/**
 * AI로 만들기 생성 관문(W7) — 본체 `ai_generate_from_prompt` 와 수리 루프(`generateDiagramWithRepair` · `generateSheetWithRepair`)
 * 한 길을 그대로 사용해 요청 한 번으로 글·관계도·시트 섹션을 만들고 미리보기 데이터로 돌려준다.
 */
export async function generateAiNoteSections(
  prompt: string,
  selectedKinds: readonly AiCreateKind[],
  opts?: {
    onProgress?: (kind: AiCreateKind) => void;
    onRequestId?: (requestId: string) => void;
    isCancelled?: () => boolean;
  },
): Promise<AiCreateResult> {
  const trimmed = prompt.trim();
  const ordered = KIND_ORDER.filter((k) => selectedKinds.includes(k));
  const sections: GeneratedSection[] = [];
  const failedKinds: AiCreateKind[] = [];

  for (const kind of ordered) {
    if (opts?.isCancelled?.()) break;
    opts?.onProgress?.(kind);
    const requestId = newUuid();
    opts?.onRequestId?.(requestId);

    if (kind === "text") {
      const generated = await useAiStore.getState().generateFromPrompt(trimmed, null, {
        requestId,
        purpose: "generate",
      });
      if (opts?.isCancelled?.()) break;
      if (generated && generated.trim()) {
        sections.push({
          key: `ai-text-${requestId}`,
          kind: "text",
          title: defaultSectionTitle("text"),
          body: generated.trim(),
        });
      } else {
        failedKinds.push("text");
      }
      continue;
    }

    if (kind === "diagram") {
      const res = await generateDiagramWithRepair(
        `${DIAGRAM_PROMPT}\n\n요청:\n${trimmed}`,
        null,
        2,
        undefined,
        requestId,
        "diagram",
      );
      if (opts?.isCancelled?.()) break;
      if (res.ok && res.json) {
        sections.push({
          key: `ai-diagram-${requestId}`,
          kind: "diagram",
          title: defaultSectionTitle("diagram"),
          body: res.json,
        });
      } else {
        failedKinds.push("diagram");
      }
      continue;
    }

    if (kind === "sheet") {
      const res = await generateSheetWithRepair(
        `${SHEET_CREATE_PROMPT}\n\n요청:\n${trimmed}`,
        null,
        2,
        undefined,
        requestId,
        "sheet",
      );
      if (opts?.isCancelled?.()) break;
      if (res.ok && res.json) {
        sections.push({
          key: `ai-sheet-${requestId}`,
          kind: "sheet",
          title: defaultSectionTitle("sheet"),
          body: res.json,
        });
      } else {
        failedKinds.push("sheet");
      }
    }
  }

  return {
    sections,
    failedKinds,
    suggestedTitle: deriveSuggestedTitle(trimmed, sections),
  };
}

export async function cancelAiCreateRequest(requestId: string | null): Promise<void> {
  if (!requestId) return;
  await callSilent("ai_cancel_call", { request_id: requestId }).catch(() => {
    // silent-ok: callSilent 가 진단을 남겼다 — 화면은 이미 취소 상태로 돌아갔다
  });
}

/**
 * 미리본 AI 생성 섹션들을 새 노트로 저장 — `MobileNote` 와 같은 대기열/서버 한 길(`putDraft`+`sealDraft` / `note_create_queued`).
 */
export async function saveGeneratedAiNote({
  id: passedId,
  workspaceId,
  folderId,
  title,
  sections,
}: {
  id?: string;
  workspaceId: string | null;
  folderId?: string | null;
  title: string;
  sections: GeneratedSection[];
}): Promise<{ ok: true; id: string } | { ok: false }> {
  if (sections.length === 0) return { ok: false };
  const id = passedId || newUuid();
  const createdAt = new Date();
  const wSections: WSection[] = sections.map((s) => newSection(s.kind, s.body, s.title));
  const note = buildNote({
    workspaceId,
    folderId: folderId ?? null,
    title,
    sections: wSections,
    createdAt,
  });

  if (hasQueueBridge()) {
    const put = await putDraft(newDraftItem(id, note, createdAt));
    if (!put.ok) return { ok: false };
    const sealed = await sealDraft(id);
    return sealed.ok ? { ok: true, id } : { ok: false };
  }

  try {
    await call("note_create_queued", {
      id,
      workspace_id: note.workspaceId,
      folder_id: note.folderId,
      title: note.title,
      created_at: createdAt.toISOString(),
      body_md: note.bodyMd,
      sections: note.sections,
      year: note.year,
      month: note.month,
      day: note.day,
    });
    void useNotesStore
      .getState()
      .loadTree()
      .catch(() => {
        // silent-ok: 트리 재적재 실패는 다음 진입 때 보충된다
      });
    return { ok: true, id };
  } catch {
    return { ok: false };
  }
}
