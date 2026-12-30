// 페이지(HTML) 북마크 앵커 — 북마크를 만드는 순간 그 제목에만 `data-bid` 를 심는다(열 때 일괄로 심지 않는다:
// 열기만 해도 저장이 일어나고, 기기마다 다른 id 가 생겨 동기화가 충돌한다). 앵커 = "b-<bid>~<심을 때의 순번>" —
// AI 수정이 id 를 지워도 순번으로 물러난다. 시작 태그 안에만 속성을 끼우므로 나머지 본문 바이트는 그대로다.
const HEADING_RE = /<h[1-3]\b[^>]*>/gi;
const BID_RE = /\sdata-bid\s*=\s*["']([\w-]+)["']/i;

const newBid = () => Math.random().toString(36).slice(2, 10);

export const bidOf = (startTagOrHtml: string): string | null => BID_RE.exec(startTagOrHtml.slice(0, 400))?.[1] ?? null;

/** index 번째 제목(h1~h3)의 시작 태그에 data-bid 를 심는다(이미 있으면 그대로). 못 찾으면 null. */
export function plantBid(source: string, index: number): { source: string; anchor: string } | null {
  const re = new RegExp(HEADING_RE.source, "gi");
  let i = -1;
  for (let m = re.exec(source); m; m = re.exec(source)) {
    if (++i !== index) continue;
    const have = BID_RE.exec(m[0])?.[1];
    const bid = have ?? newBid();
    const tag = have ? m[0] : m[0].replace(/>$/, ` data-bid="${bid}">`);
    return { source: have ? source : source.slice(0, m.index) + tag + source.slice(m.index + m[0].length), anchor: `b-${bid}~${index}` };
  }
  return null;
}

/** "b-xxxx~3" → { bid, index }. 옛 앵커("h-3")는 index 만. */
export function parseHtmlAnchor(anchor: string): { bid: string | null; index: number } | null {
  const m = /^b-([\w-]+)~(\d+)$/.exec(anchor);
  if (m) return { bid: m[1], index: +m[2] };
  const legacy = /^h-(\d+)$/.exec(anchor);
  return legacy ? { bid: null, index: +legacy[1] } : null;
}
