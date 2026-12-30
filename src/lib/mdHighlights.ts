// 형광펜(`==글==`) 수집·고정 — 순수 문자열 함수(PLAN-2026-12-07-points P7). 저장은 에디터 마크 그대로이고, 포인트 목록이 열 때 본문에서 모은다(파생).

// @tiptap/core 를 정적으로 끌어오면 부팅 번들에 편집기(prosemirror ~300KB)가 들어온다 — 첨부 바 타일이 이 파일을 쓴다. 필요한 엔티티만 직접 푼다.
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decodeHtmlEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const cp = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : m;
    }
    return ENT[e.toLowerCase()] ?? m;
  });
}

/** 본문의 형광펜(`==글==`) 하나 — 파생값(저장 안 함). index = 문서 순서, pinned = 이미 포인트 span 안에 있다. */
export interface MdHighlight {
  index: number;
  text: string;
  start: number;
  end: number;
  pinned: boolean;
}

/** 형광펜을 문서 순서로 모은다. 코드 블록·인라인 코드 안은 건너뛴다(자리만 공백으로 가려 오프셋을 유지). */
export function collectHighlights(body: string): MdHighlight[] {
  const mask = (m: string) => m.replace(/[^\n]/g, " ");
  const masked = body.replace(/(```|~~~)[\s\S]*?(\1|$)/g, mask).replace(/`[^`\n]*`/g, mask);
  const raw: MdHighlight[] = [];
  // 에디터(@tiptap/extension-highlight 의 마크다운 규칙 `==([^=]+)==`)와 같은 규칙 — 안쪽 공백·단락 안 줄바꿈 허용, 빈 줄은 못 건넌다.
  // 맞닿은 둘(`==a====b==`)은 에디터가 한 덩어리 마크로 합치므로 여기서도 합친다. index 는 에디터 findHighlightRange 의 N번째와 같아야 한다(pointMark.test 가 대조).
  for (const m of masked.matchAll(/==((?:(?!\n[ \t]*\n)[^=])+)==/g)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const text = decodeHtmlEntities(body.slice(start + 2, end - 2).replace(/<[^>]+>/g, "").replace(/\\(.)/g, "$1").replace(/[*_~`]/g, "")).replace(/\s+/g, " ").trim();
    const prev = raw[raw.length - 1];
    if (prev && prev.end === start) {
      prev.text = (prev.text + text).trim();
      prev.end = end;
      continue;
    }
    raw.push({ index: raw.length, text, start, end, pinned: /<span data-point="[^"]*">$/.test(body.slice(0, start)) || /^==<span data-point="[^"]*">/.test(body.slice(start, end)) });
  }
  return raw.filter((h) => h.text); // 빈 글 덩어리는 목록에서만 뺀다 — index 는 에디터의 N번째와 맞춰 건너뛴 채 둔다
}

/** index 번째 형광펜의 글을 포인트 span 으로 감싼다(형광펜은 그대로 — 안쪽을 마크다운으로 읽는 섬이라 왕복된다). 없거나 이미 포인트면 null. */
export function pinHighlightInBody(body: string, index: number, id: string): string | null {
  const h = collectHighlights(body)[index];
  if (!h || h.pinned) return null;
  const safe = id.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  // 포인트가 바깥 — 에디터가 저장하는 정규형과 같아(BrisePoint priority) 다음 저장에서 모양이 바뀌지 않는다.
  return `${body.slice(0, h.start)}<span data-point="${safe}">${body.slice(h.start, h.end)}</span>${body.slice(h.end)}`;
}
