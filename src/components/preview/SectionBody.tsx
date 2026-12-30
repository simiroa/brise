import { Suspense } from "react";
import type { Attachment, Section } from "../../lib/commands.gen";
import { parseMap } from "../diagram/model";
import { DiagramStaticSvg } from "../diagram/staticSvg";
import { SheetPreview } from "../sheet/SheetPreview";
import { MarkdownBody } from "./MarkdownBody";
import { HtmlSandboxFrame } from "../../lazySurfaces";
import { isHtmlFamilyKind } from "../../lib/sectionKind";
import { UnknownSectionFallback } from "../common/UnknownSectionFallback";
import { t } from "../../i18n/t";

/**
 * 섹션 하나의 읽기 전용 본문 — kind(text/diagram/sheet/html)로 갈린다. SectionPreview(섹션 미리보기)와
 * NotePreview(연관 노트 첫 섹션)가 **같은 렌더 경로**를 쓰도록 여기 한 곳에 둔다.
 * 스크롤·패딩·헤더는 호출자 몫이다. `noteId` = 그 섹션의 노트 — 본문의 살아 있는 보기를 그 노트의 노트북에서 읽는다.
 */
export function SectionBody({
  section,
  noteId,
  attachments,
}: {
  section: Pick<Section, "kind" | "body_md">;
  noteId?: string;
  attachments?: readonly Attachment[];
}) {
  if (section.kind === "diagram") {
    const model = parseMap(section.body_md);
    return (
      <div data-testid="section-preview-diagram" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
        <div style={{ display: "flex", gap: "var(--space-2)", fontSize: "var(--text-xs)", color: "var(--muted)" }}>
          <span>{t("editor.diagram_count_nodes", { n: model?.nodes.length ?? 0 })}</span>
          <span>•</span>
          <span>{t("editor.diagram_count_edges", { n: model?.edges.length ?? 0 })}</span>
        </div>
        {/* 축소 렌더 — 캔버스와 같은 배치·색(staticSvg). */}
        {model && <DiagramStaticSvg model={model} fit />}
      </div>
    );
  }
  if (section.kind === "sheet") return <SheetPreview bodyMd={section.body_md} />;
  if (isHtmlFamilyKind(section.kind)) {
    return (
      <Suspense fallback={<div style={{ minHeight: 120 }} />}>
        <HtmlSandboxFrame html={section.body_md} kind="page" attachments={attachments} noteId={noteId} />
      </Suspense>
    );
  }
  if (section.kind !== "text") {
    return <UnknownSectionFallback kind={section.kind} />;
  }
  return <MarkdownBody text={section.body_md} liveNoteId={noteId} />;
}
