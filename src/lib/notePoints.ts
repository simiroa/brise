// 노트에 "포인트 목록"으로 보여 줄 것이 있나 — 직접 찍은 것(kind='bookmark') · 각주 · 형광펜 중 하나라도.
// 하단 첨부 바의 "포인트" 합성 타일과 미리보기 해석(previewResolver)이 같이 쓴다. 형광펜은 본문에서 파생(저장 없음).
import type { Attachment, Section } from "./commands.gen";
import { collectHighlights } from "./mdHighlights";
import { isFootnoteKind } from "../components/attachments/tileIcon";

export const madePointsOf = (attachments: readonly Attachment[] | undefined) => (attachments ?? []).filter((a) => a.kind === "bookmark");

export interface NotePointCounts {
  made: number;
  footnotes: number;
  highlights: number;
}

export function notePointCounts(note: { attachments: readonly Attachment[]; sections: readonly Pick<Section, "kind" | "body_md">[] }): NotePointCounts {
  return {
    made: madePointsOf(note.attachments).length,
    footnotes: note.attachments.filter((a) => isFootnoteKind(a.kind)).length,
    highlights: note.sections.reduce((n, s) => n + (s.kind === "text" && s.body_md.includes("==") ? collectHighlights(s.body_md).length : 0), 0),
  };
}
