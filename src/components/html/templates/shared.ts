// 시작 템플릿 공통 — 번역 함수 모양과 이스케이프. 템플릿은 스크립트·외부 그림 없이 앱 색 변수(--text --muted --accent --divider --hover …)만 쓴다:
// 샌드박스 틀이 그 변수를 주입하므로(sanitizeHtml.buildThemeStyleCss) 밝은/어두운 화면에서 둘 다 읽힌다. 굵기는 400·600 만.
export type Tr = (key: string, params?: Record<string, string | number>) => string;

export interface HtmlTemplate {
  id: "compare" | "report" | "mockup" | "intro" | "timeline" | "todo";
  nameKey: string;
  descKey: string;
  build: (tr: Tr) => string;
}

/** 번역 글이 마크업으로 읽히지 않게. */
export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
