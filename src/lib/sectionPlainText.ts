import { isHtmlFamilyKind } from "./sectionKind";

/**
 * 섹션 본문 → AI·발췌·템플릿으로 나가는 평문. Rust `sheet::section_text` 와 짝 — HTML 계열(slide·page)은
 * 원문(<style>·태그)이 아니라 사람이 읽는 글만 내보낸다. 원문 `body_md` 를 직접 이어 붙이는 자리는 전부 여기를 지난다
 * (AUDIT-2026-12-05 §2). */
export function htmlToPlainText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script,style,noscript,template").forEach((n) => n.remove());
  return (doc.body.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** kind 를 아는 섹션 하나의 평문. HTML 계열이 아니면 body_md 그대로. */
export function sectionPlainText(s: { kind?: string; body_md: string }): string {
  return isHtmlFamilyKind(s.kind) ? htmlToPlainText(s.body_md) : s.body_md;
}

/** 여러 섹션을 빈 줄로 이어 붙인 평문. */
export function joinSectionsText(sections: readonly { kind?: string; body_md: string }[]): string {
  return sections.map(sectionPlainText).join("\n\n");
}
