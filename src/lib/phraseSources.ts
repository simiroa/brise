import { call, callSilent } from "./invoke";
import { createNoteIn, noRefresh } from "./createNote";
import { reportFallback } from "./diag";
import { parseSheet, serializeSheet } from "./sheet/types";
import { refKey } from "./sheet/a1";
import { sheetFromMatrix } from "./sheet/fromMatrix";
import { t } from "../i18n/t";
import { PHRASE_PACK_OFF, loadAllPhrasePacks, type PhraseItem, type PhrasePack } from "./phrasePacks";
import type { Folder, FolderListMetaOutput, NoteDetail, NoteQueryOutput, NoteSummary, Section } from "./commands.gen";

/**
 * 브리프 문구 **소스**(PLAN-2026-11-27 B) — 문구를 뽑는 곳은 이제 여럿이다(설정 `phrase_sources`, 노트북 키):
 *  - `bundled:*` 앱 번들 팩(읽기 전용) · `user:*` data_dir 의 JSON 팩(옛 AI 생성, 읽기 전용) — 고치려면 "노트로 복제"
 *  - `note:<id>` **문구 노트** — 그 노트의 첫 시트 섹션이 문구·출처 표다(B1). 어느 폴더의 노트든 된다.
 *  - `bundled:note-quotes` 내 노트 인용(서버가 고른다, briefing_note_quote)
 * 여러 소스면 **소스마다 같은 확률**로 먼저 소스를 고르고 그 안에서 문구를 뽑는다(B3 — 작은 내 노트가 큰 번들에 묻히지 않게).
 */
export const NOTE_QUOTES_PACK_ID = "bundled:note-quotes";
export const NOTE_SOURCE_PREFIX = "note:";
export const noteSourceId = (noteId: string) => `${NOTE_SOURCE_PREFIX}${noteId}`;
export const noteIdOfSource = (id: string) => (id.startsWith(NOTE_SOURCE_PREFIX) ? id.slice(NOTE_SOURCE_PREFIX.length) : null);

/** 설정 → 실제 소스 목록. `phrase_sources` 가 없으면(이 기능 전 노트북) 옛 단일 키 `phrase_pack_id` 를 한 개짜리 목록으로 읽는다. */
export function effectivePhraseSources(sources: string[] | null, legacyPackId: string): string[] {
  if (sources) return sources;
  return legacyPackId && legacyPackId !== PHRASE_PACK_OFF ? [legacyPackId] : [];
}

const QUOTE_HEAD = /^(문구|명언|quotes?|phrases?|text|citations?|texte)$/i;
const SOURCE_HEAD = /^(출처|저자|source|author|by|auteur)$/i;

/**
 * 시트 본문(JSON) → 문구. 첫 행에 "문구/출처"(quote/source …) 머리글이 있으면 그 열을 2행부터, 없으면 A열=문구·B열=출처를 1행부터(B2·
 * 오너 2026-11-26). 수식 셀(=…)은 계산값이 저장되지 않으므로 건너뛴다. 빈 문구 행은 건너뛴다.
 */
export function phrasesFromSheetBody(body: string): PhraseItem[] {
  const doc = parseSheet(body);
  if (!doc) return [];
  const raw = (col: number, row: number) => {
    const v = doc.cells[refKey(col, row)]?.raw?.trim() ?? "";
    return v.startsWith("=") ? "" : v;
  };
  const colCount = Math.max(doc.cols.length, 2);
  let qCol = -1;
  let sCol = -1;
  for (let c = 0; c < colCount; c++) {
    const head = raw(c, 0);
    if (qCol < 0 && QUOTE_HEAD.test(head)) qCol = c;
    else if (sCol < 0 && SOURCE_HEAD.test(head)) sCol = c;
  }
  const start = qCol >= 0 ? 1 : 0;
  if (qCol < 0) {
    qCol = 0;
    sCol = 1;
  }
  const out: PhraseItem[] = [];
  for (let r = start; r < doc.rows; r++) {
    const text = raw(qCol, r);
    if (!text) continue;
    const source = sCol >= 0 ? raw(sCol, r) : "";
    out.push(source ? { text, source } : { text });
  }
  return out;
}

/** 문구 노트 하나 → 팩 모양(이름 = 노트 제목). 노트가 없거나(지워짐) 시트가 없으면 null — 기록을 남긴다(규칙 11). */
export async function loadNotePhrasePack(noteId: string): Promise<PhrasePack | null> {
  try {
    const d = await callSilent<NoteDetail>("note_get", { id: noteId });
    const sheet = d.sections.find((s) => s.kind === "sheet");
    if (!sheet) {
      reportFallback("phrases", "note_source_no_sheet", "skipped");
      return null;
    }
    return { id: noteSourceId(noteId), name: d.note.title, items: phrasesFromSheetBody(sheet.body_md), origin: "note" };
  } catch {
    // callSilent 가 진단에 남겼다(지워진 노트 등) — 그 소스만 빠진다.
    return null;
  }
}

export interface ResolvedPhraseSources {
  /** 문구가 있는 팩·노트 소스(빈 것은 빠진다). */
  packs: PhrasePack[];
  /** 내 노트 인용(서버 고름)이 소스에 들어 있다. */
  noteQuotes: boolean;
}

/** 소스 id 들 → 뽑을 수 있는 것들. 파일 팩은 한 번 읽고, 문구 노트는 병렬로 읽는다. */
export async function resolvePhraseSources(ids: string[]): Promise<ResolvedPhraseSources> {
  const wantsFiles = ids.some((id) => id.startsWith("bundled:") && id !== NOTE_QUOTES_PACK_ID) || ids.some((id) => id.startsWith("user:"));
  const files = wantsFiles ? await loadAllPhrasePacks() : [];
  const notes = await Promise.all(ids.map((id) => noteIdOfSource(id)).filter((x): x is string => !!x).map(loadNotePhrasePack));
  const byId = new Map<string, PhrasePack>([...files, ...notes.filter((p): p is PhrasePack => !!p)].map((p) => [p.id, p]));
  const packs = ids.map((id) => byId.get(id)).filter((p): p is PhrasePack => !!p && p.items.length > 0);
  return { packs, noteQuotes: ids.includes(NOTE_QUOTES_PACK_ID) };
}

/** 소스마다 같은 확률로 하나를 고른다 — 인덱스(0..packs.length-1) 또는 "noteQuotes". 고를 게 없으면 null. */
export function pickSource(r: ResolvedPhraseSources, rand: () => number = Math.random): number | "noteQuotes" | null {
  const n = r.packs.length + (r.noteQuotes ? 1 : 0);
  if (n === 0) return null;
  const i = Math.floor(rand() * n);
  return i < r.packs.length ? i : "noteQuotes";
}

// ── 문구 노트 만들기(설정 창 — 새 문구 노트 · 노트로 복제 · AI 생성 공용) ─────────────────────────────────────────────

/** 문구 표 시트 JSON — 머리글(문구/출처) + 행. 노트 프리셋 '브리프 문구'와 같은 모양(B2 의 머리글 규칙에 걸린다). */
export function phraseSheetJson(items: PhraseItem[]): string {
  const matrix = [[t("settings.phrase_head_quote"), t("settings.phrase_head_source")], ...items.map((i) => [i.text, i.source ?? ""])];
  return serializeSheet(sheetFromMatrix(matrix).doc);
}

/** '브리프 문구' 폴더(보통 폴더, 특수 역할 없음 — B1). 없으면 만든다. 이름으로 찾는다.
 *  ponytail: UI 언어를 바꾸면 다른 이름으로 하나 더 생길 수 있다 — 문구 노트는 어느 폴더에 있어도 소스가 되니 해는 없다. */
export async function ensurePhraseFolder(): Promise<Folder> {
  const name = t("settings.phrase_folder_name");
  const meta = await call<FolderListMetaOutput>("folder_list_meta", {});
  return meta.folders.find((f) => f.name === name) ?? (await call<Folder>("folder_create", { name }));
}

/** '브리프 문구' 폴더의 노트들 — 설정의 소스 목록이 "고를 수 있는 것"으로 보여 준다(폴더가 없으면 빈 목록, 만들지 않는다). */
export async function listPhraseFolderNotes(): Promise<NoteSummary[]> {
  try {
    const meta = await callSilent<FolderListMetaOutput>("folder_list_meta", {});
    const folder = meta.folders.find((f) => f.name === t("settings.phrase_folder_name"));
    if (!folder) return [];
    return (await callSilent<NoteQueryOutput>("note_query", { folder_ids: [folder.id] })).notes;
  } catch {
    return []; // callSilent 가 진단에 남겼다
  }
}

/** 문구 노트 하나를 만든다 — 시트 섹션 하나(기본 개요 섹션은 지운다). 만든 노트 id. 실패는 call() 토스트 뒤 던진다. */
export async function createPhraseNote(title: string, items: PhraseItem[]): Promise<string> {
  const folder = await ensurePhraseFolder();
  const note = await createNoteIn({ folderId: folder.id, title, afterWrite: noRefresh }); // 설정 창은 트리를 싣지 않는다
  await call<Section>("section_create_with_body", { note_id: note.id, name: t("settings.phrase_sheet_name"), body_md: phraseSheetJson(items), kind: "sheet" });
  const overview = note.sections[0];
  // 빈 기본 섹션은 치운다 — 못 지워도 문구 소스로는 그대로 동작한다(첫 시트 섹션을 읽는다).
  if (overview) await callSilent("section_delete", { id: overview.id }).catch(() => {}); // silent-ok: callSilent 가 진단에 남겼다
  return note.id;
}
