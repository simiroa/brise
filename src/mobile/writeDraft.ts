/**
 * 새 노트 초안 → 대기열 항목 변환(W3). 화면(MobileNote)과 테스트가 같은 규칙을 쓰도록 순수 함수로 뺐다.
 * 제목 규칙(목업 §26.3): 제목 칸이 비어 있으면 **첫 글 섹션의 본문 첫 줄**이 제목이다(서버 기본 "Untitled Note" 로 새지 않게 폰이 정한다).
 * 섹션 규칙: 글 섹션 하나뿐이고 이름이 없으면 단일 본문(`bodyMd`), 아니면 `sections` 배열 — 서버는 둘을 같이 받지 않는다.
 */
import { QUEUE_SCHEMA_VERSION, type QueueItemV1, type QueueSection } from "./syncQueue";
import { diagramBody } from "../components/diagram/starters";
import { emptySheet, serializeSheet } from "../lib/sheet/types";
import { starterHtmlForKind } from "../components/html/starter";
import type { HtmlFamilyKind } from "../lib/sectionKind";

const TITLE_MAX = 80;

/** 쓰는 중인 섹션 하나. body = 글은 마크다운, 관계도·시트는 데스크톱과 같은 직렬화(폰에선 만들기만 — D3). */
export interface WSection {
  key: string;
  kind: QueueSection["kind"];
  title: string;
  body: string;
}

let keySeq = 0;
export const newSection = (kind: WSection["kind"] = "text", body = "", title = ""): WSection => ({ key: `s${++keySeq}`, kind, title, body });

/** 관계도·시트·페이지 섹션의 시작 본문 — 데스크톱 "＋" 의 것과 같은 함수. */
export const starterBody = (kind: "diagram" | "sheet" | HtmlFamilyKind): string =>
  kind === "diagram" ? diagramBody() : kind === "sheet" ? serializeSheet(emptySheet()) : starterHtmlForKind(kind);

/** 마크다운 첫 줄에서 서식 기호(#·>·목록·체크박스)를 걷어 제목으로 쓸 글자만 남긴다. 없으면 "". */
export function titleFromBody(bodyMd: string): string {
  for (const raw of bodyMd.split(/\r?\n/)) {
    const line = raw
      .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "")
      .replace(/[*_`~]+/g, "")
      .trim();
    if (line) return line.slice(0, TITLE_MAX);
  }
  return "";
}

/** 비어 있나 — 제목·글·첨부가 없고 만든 관계도·시트 섹션도 없으면 노트를 만들지 않는다(§25: 빈 노트를 남기지 않는 규칙은 한 곳). */
export function isEmptyDraft(title: string, sections: WSection[], attCount = 0): boolean {
  return !title.trim() && attCount === 0 && sections.every((s) => s.kind === "text" && !s.body.trim() && !s.title.trim());
}

export function buildNote(opts: {
  workspaceId?: string | null;
  folderId?: string | null;
  title: string;
  sections: WSection[];
  createdAt: Date;
  date?: { year: number; month?: number | null; day?: number | null } | null;
  region?: { name: string; lat: number; lng: number } | null;
}): QueueItemV1["note"] {
  const { createdAt: d, sections, date } = opts;
  const firstText = sections.find((s) => s.kind === "text")?.body ?? "";
  const note: QueueItemV1["note"] = {
    title: opts.title.trim() || titleFromBody(firstText),
    // 노트의 날짜는 **적은 날** — 며칠 뒤 올라가도 PC 의 오늘로 찍히지 않게(서버는 안 주면 올리는 날로 채운다).
    // 사용자가 날짜 제안 말풍선으로 고른 날짜가 있으면 그 값을 쓴다.
    year: date ? date.year : d.getFullYear(),
    ...(date ? (date.month != null ? { month: date.month } : {}) : { month: d.getMonth() + 1 }),
    ...(date ? (date.day != null ? { day: date.day } : {}) : { day: d.getDate() }),
  };
  if (sections.length === 1 && sections[0].kind === "text" && !sections[0].title.trim()) note.bodyMd = sections[0].body;
  else note.sections = sections.map((s) => ({ kind: s.kind, ...(s.title.trim() ? { title: s.title.trim() } : {}), body: s.body }));
  if (opts.workspaceId) note.workspaceId = opts.workspaceId;
  if (opts.folderId) note.folderId = opts.folderId;
  if (opts.region) note.region = opts.region;
  return note;
}

/** 셸 초안의 노트 필드 → 화면 섹션(이어 쓰기). */
export function sectionsFromNote(note: QueueItemV1["note"]): WSection[] {
  if (note.sections?.length) return note.sections.map((s) => newSection(s.kind, s.body, s.title ?? ""));
  return [newSection("text", note.bodyMd ?? "")];
}

export function newDraftItem(id: string, note: QueueItemV1["note"], createdAt: Date): QueueItemV1 {
  return { v: QUEUE_SCHEMA_VERSION, id, createdAt: createdAt.toISOString(), note, atts: [] };
}
