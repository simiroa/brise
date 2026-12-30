import { useEffect, useState } from "react";
import { useUiStore } from "../../stores/ui";
import { call, flushAll } from "../../lib/invoke";
import type { Attachment, NoteDetail, Section } from "../../lib/commands.gen";
import { navigateToSection } from "../../lib/presetBridge";
import { IconArrowRight } from "../icons";
import { SectionKindIcon, formatSectionPreviewTitle, sectionTabStyle } from "../editor/sectionTabVisual";
import { centeredHintStyle } from "./shared";
import { SectionBody } from "./SectionBody";
import { t } from "../../i18n/t";

interface SectionPreviewProps {
  noteId: string;
  sectionId: string;
}

export function SectionPreview({ noteId, sectionId }: SectionPreviewProps) {
  const setPreviewItem = useUiStore((s) => s.setPreviewItem);
  const sectionSaveTick = useUiStore((s) =>
    s.sectionSaveEvent?.sectionId === sectionId ? s.sectionSaveEvent.tick : null
  );

  const [sectionData, setSectionData] = useState<Section | null>(null);
  const [sectionIndex, setSectionIndex] = useState(0);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Load section content directly from DB via note_get after flushAll
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setError(null);
      try {
        await flushAll();
        const detail = await call<NoteDetail>("note_get", { id: noteId });
        if (cancelled) return;
        const idx = detail?.sections?.findIndex((s) => s.id === sectionId) ?? -1;
        const sec = idx >= 0 ? detail.sections[idx] : undefined;
        if (!sec) {
          // Section was deleted or not found — automatically release preview
          setPreviewItem(null);
          return;
        }
        setSectionData(sec);
        setSectionIndex(idx);
        setAttachments(detail?.attachments ?? []);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [noteId, sectionId, sectionSaveTick, setPreviewItem]);

  const handleNavigate = () => {
    void navigateToSection(sectionId);
  };

  if (loading && !sectionData) {
    return <div style={centeredHintStyle}>{t("attachments.preview_select_hint")}</div>;
  }

  if (error || !sectionData) {
    return <div style={centeredHintStyle}>{error || t("attachments.preview_select_hint")}</div>;
  }

  const displayTitle = formatSectionPreviewTitle(sectionData, sectionIndex);

  return (
    <div
      data-testid="section-preview-container"
      style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}
    >
      {/* Header bar — 섹션 탭 모양을 공유(Q4) */}
      <div
        data-testid="section-preview-header"
        style={{
          display: "flex",
          alignItems: "stretch",
          justifyContent: "space-between",
          height: "var(--row-tabs)",
          boxSizing: "border-box",
          borderBottom: "1px solid var(--divider)",
          flex: "none",
        }}
      >
        <div
          data-testid="section-preview-tab"
          style={{
            ...sectionTabStyle(true),
            cursor: "default",
            maxWidth: "none",
            minWidth: 0,
            flex: "0 1 auto",
            gap: "var(--space-3)",
          }}
        >
          <SectionKindIcon kind={sectionData.kind} />
          <span title={displayTitle} style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
            {displayTitle}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", padding: "0 var(--space-3)", flex: "none" }}>
          <button
            type="button"
            data-testid="section-preview-go-to"
            className="icon-btn icon-btn--glow"
            onClick={handleNavigate}
            title={t("attachments.go_to_section")}
            aria-label={t("attachments.go_to_section")}
          >
            <IconArrowRight size={14} strokeWidth={1.9} />
          </button>
        </div>
      </div>

      {/* Body content */}
      <div className="scroll" style={{ flex: 1, padding: "var(--space-4)", overflow: "auto" }}>
        <SectionBody section={sectionData} noteId={noteId} attachments={attachments} />
      </div>
    </div>
  );
}

