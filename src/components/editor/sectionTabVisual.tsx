import type React from "react";
import type { Section } from "../../lib/commands.gen";
import { isHtmlFamilyKind } from "../../lib/sectionKind";
import { t } from "../../i18n/t";
import { IconGraph, IconLayoutDashboard, IconSheet } from "../icons";

/** 섹션 탭 하나의 최대 폭 — 넘는 이름은 … (노트 탭 TAB_MAX_W 와 같은 규칙, 2026-11-26). */
export const SECTION_TAB_MAX_W = 200;

/** 섹션 탭과 섹션 미리보기 머리줄이 공유하는 탭 스타일(Q4: 한 모양, 한 소스). */
export function sectionTabStyle(on: boolean): React.CSSProperties {
  return {
    // W24: 상하 패딩 제거 + flex 세로 중앙 — 행 높이의 단일 소스는 컨테이너의 height: var(--row-tabs)다.
    display: "flex",
    alignItems: "center",
    padding: "0 var(--space-6)",
    fontSize: "var(--text-md)",
    fontWeight: 600,
    whiteSpace: "nowrap",
    // 노트 탭(TabBar TAB_MAX_W)과 같은 규칙 — 긴 섹션 이름이 탭 줄을 다 먹지 않게 상한에서 … (이름 span 이 말줄임).
    maxWidth: SECTION_TAB_MAX_W,
    flexShrink: 0,
    cursor: "pointer",
    borderRight: "1px solid var(--divider)",
    color: on ? "var(--accent)" : "var(--muted)",
    // Selected section tab: accent tint + bottom bar only.
    background: on ? "var(--sel)" : "transparent",
    boxShadow: on ? "inset 0 -2px 0 var(--accent)" : undefined,
  };
}

/** 섹션 종류 배지 아이콘 — 섹션 탭과 섹션 미리보기 머리줄이 함께 쓴다. */
export function SectionKindIcon({ kind }: { kind: string }) {
  if (kind === "diagram") {
    return <IconGraph size={12} strokeWidth={2} style={{ flex: "none", opacity: 0.75 }} />;
  }
  if (kind === "sheet") {
    return <IconSheet size={12} strokeWidth={2} style={{ flex: "none", opacity: 0.75 }} />;
  }
  if (isHtmlFamilyKind(kind)) {
    return <IconLayoutDashboard size={12} strokeWidth={2} style={{ flex: "none", opacity: 0.75 }} />;
  }
  return null;
}

/** 이름이 유형 기본명(예: "시트", "관계도")과 같으면 "{{kind}} · {{n}}번째 섹션"으로 구분한다(Q4). */
export function formatSectionPreviewTitle(
  section: Pick<Section, "name" | "kind">,
  index: number,
): string {
  const defaults =
    section.kind === "diagram"
      ? [t("editor.new_section_diagram"), t("presets.diagram_name")]
      : section.kind === "sheet"
        ? [t("editor.new_section_sheet"), t("presets.sheet_name")]
        : isHtmlFamilyKind(section.kind)
          ? [t("editor.new_section_page")]
          : [t("editor.new_section_text"), t("presets.new_section_name")];
  const trimmed = section.name.trim();
  if (!trimmed || defaults.includes(trimmed)) {
    return t("attachments.preview_section_default_title", {
      kind: trimmed || defaults[0],
      n: index + 1,
    });
  }
  return section.name;
}
