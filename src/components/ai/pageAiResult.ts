import { stripTextFence } from "../../stores/aiPrompts";

// ponytail: sanitizeHtml.ts 의 HTML_SECTION_MAX_BYTES(512KB)의 리터럴 미러 — 그 모듈은 dompurify 를 끌고 와서 여기서 import 하지 않는다.
// 드리프트해도 렌더 쪽(sanitizeHtmlSection)이 최종 판정이라 안내 문구만 어긋난다.
const HTML_MAX_BYTES = 512 * 1024;

// ponytail: Rust transport::PAGE_MAX_OUTPUT_TOKENS(16,000)의 리터럴 미러 — 입력 상한은 이 값에서만 파생한다(숫자를 따로 두지 않는다).
// 통째 수정은 입력 HTML ≈ 출력 HTML 이라 "늘린 출력 상한으로 다시 쓸 수 있는 크기"가 곧 입력 상한. 한글·태그 섞인 HTML 을 토큰당 1.75자로 보수 환산
// (16,000 → 28,000자, 프롬프트 규칙·요청 여유를 두고도 Rust 입력 상한 32,000자 안). 천장 = 모델 출력 한도, 올리는 길 = 장 단위 수정(W-C).
export const PAGE_AI_OUTPUT_TOKENS = 16_000;
export const PAGE_AI_MAX_HTML_CHARS = Math.floor(PAGE_AI_OUTPUT_TOKENS * 1.75);

const CATALOG_MAX_CHARS = 1500;

/**
 * K6 — AI 가 데이터 블록으로 참조할 수 있는 이 노트의 시트·차트·글 섹션 목록(프롬프트에 그대로 들어간다). 없으면 빈 문자열.
 * 시트 본문은 차트 id·제목만 읽는다(JSON 해석 실패는 차트 없이). 상한을 넘으면 뒤를 자른다 — 입력 상한(28,000자)에 여유를 남긴다.
 */
export function pageBlockCatalog(
  sections: readonly { id: string; name: string; kind: string; body_md: string }[],
  provenance?: string | null,
  /** 이 노트의 포인트 — 첨부 행(kind='bookmark', url "<섹션id>#pt-<id>")과 Rust 한 줄 요약(note_ai_points, 값 포함). */
  points?: { attachments?: readonly { kind: string; name?: string | null; url?: string | null }[]; line?: string | null },
): string {
  const lines: string[] = [];
  for (const s of sections) {
    if (s.kind === "sheet") {
      let charts = "";
      try {
        const list = (JSON.parse(s.body_md) as { charts?: { id?: string; title?: string }[] }).charts ?? [];
        charts = list.filter((c) => c.id).map((c) => `${c.id}${c.title ? ` "${c.title}"` : ""}`).join(", ");
      } catch {
        // silent-ok: 깨진 시트 본문은 차트 없이 시트만 나열한다.
      }
      lines.push(`- 시트 ${s.name} (${s.id})${charts ? ` — 차트: ${charts}` : ""}`);
    } else if (s.kind === "text") {
      lines.push(`- 글 섹션 ${s.name} (${s.id})`);
    }
  }
  // 포인트 — `view: point` 의 id. 페이지 앵커(b-/h-)는 포인트가 아니다. 상한은 Rust 한 줄 요약과 같은 8개.
  const ids = (points?.attachments ?? []).filter((a) => a.kind === "bookmark").flatMap((a) => (a.url ? [{ id: /#pt-([A-Za-z0-9_-]+)$/.exec(a.url)?.[1], name: (a.name ?? "").replace(/\s+/g, " ").trim() }] : []));
  for (const p of ids.slice(0, 8)) if (p.id) lines.push(`- 포인트 ${p.name || p.id} (${p.id})`);
  if (!lines.length) return "";
  if (points?.line && ids.length) lines.push(points.line);
  // 출처 한 줄(Rust note_context::ai_brief)은 머리줄에 한 번 — 목록의 모든 섹션이 같은 노트 것이다.
  const out = "[이 노트에서 참조할 수 있는 데이터]" + (provenance ? ` ${provenance}` : "") + "\n" + lines.join("\n");
  return out.length > CATALOG_MAX_CHARS ? out.slice(0, CATALOG_MAX_CHARS) : out;
}

/** AI 가 낸 HTML 결과 정리 — 코드 펜스를 벗긴다. 저장은 이 원문 그대로이고 렌더 때만 정화된다. */
export function cleanPageResult(raw: string): string {
  return stripTextFence(raw);
}

/** 적용 전 한 줄 안내거리(i18n 키). 걷어내는 것 자체는 렌더 sanitizer 의 일이고, 여기는 사용자가 놀라지 않게 알리기만 한다. */
export function pageResultWarnings(html: string): ("ai.page_result_stripped" | "ai.page_result_too_large")[] {
  const out: ("ai.page_result_stripped" | "ai.page_result_too_large")[] = [];
  if (/<script\b|\son[a-z]+\s*=|(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(html) || /url\(\s*["']?\s*(?:https?:)?\/\//i.test(html)) {
    out.push("ai.page_result_stripped");
  }
  if (new TextEncoder().encode(html).byteLength > HTML_MAX_BYTES) out.push("ai.page_result_too_large");
  return out;
}
