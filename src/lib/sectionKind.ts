import type { Section } from "./commands.gen";

/** 섹션 종류의 단일 정본(PLAN-2026-12-04-section-kinds-split K1). commands.gen.ts 의 Section["kind"] 에서 파생한다. */
export type SectionKind = Section["kind"];

/** HTML 기반 렌더링(샌드박스·sanitizer·att 치환·메타 CSP)을 쓰는 섹션 종류 — 이제 page 하나(slide 는 2026-12-06 폐기, 아래 정규화). */
export type HtmlFamilyKind = "page";

export const HTML_FAMILY_KINDS: readonly HtmlFamilyKind[] = ["page"] as const;

export const SECTION_KINDS: readonly SectionKind[] = [
  "text",
  "diagram",
  "sheet",
  "slide", // legacy — 2026-12-06 폐기, DB 에 남은 행은 page 로 표시한다(isHtmlFamilyKind)
  "page",
] as const;

/** HTML 계열(page) 여부 — **옛 'slide' 행도 true**. slide 는 폐기됐지만 DB·동기화 호환상 값이 남아 있어, 읽기 쪽 정규화는 여기 한 곳이다(렌더·도구·AI 모두 page 와 똑같이 취급). */
export function isHtmlFamilyKind(v: unknown): v is "page" | "slide" {
  return v === "page" || v === "slide";
}

export function isSectionKind(v: unknown): v is SectionKind {
  return v === "text" || v === "diagram" || v === "sheet" || isHtmlFamilyKind(v);
}

/** HTML 계열 kind 에 대응하는 i18n 라벨 키. */
export function htmlKindLabelKey(_kind: HtmlFamilyKind): "editor.new_section_page" {
  return "editor.new_section_page";
}

/** AI 모달(AskAiTarget) 대상 종류. HTML 계열은 "page" 하나로 접는다. */
export function toAiSectionContextKind(kind: SectionKind): "text" | "diagram" | "sheet" | "page" {
  return kind === "diagram" || kind === "sheet" ? kind : isHtmlFamilyKind(kind) ? "page" : "text";
}
