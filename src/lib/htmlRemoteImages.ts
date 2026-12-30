/**
 * 페이지 섹션 HTML 의 원격 그림(`<img src="http(s)://...">` 또는 `//...`) 개수를 센다.
 * Rust `repo/doc_import/html_import.rs::collect_img_src_ranges` 와 같은 규칙으로
 * 주석·`<script>`·`<style>` 안은 건너뛴다.
 */
function isRemoteImageSrc(raw: string): boolean {
  const s = raw.trim().toLowerCase();
  return s.startsWith("http://") || s.startsWith("https://") || s.startsWith("//");
}

function isSpace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function parseImgSrc(html: string, start: number): { end: number; src: string | null } {
  let i = start;
  let src: string | null = null;
  const n = html.length;
  while (i < n) {
    while (i < n && (isSpace(html[i]) || html[i] === "/")) i++;
    if (i >= n) return { end: n, src };
    if (html[i] === ">") return { end: i + 1, src };

    const ns = i;
    while (i < n && !isSpace(html[i]) && html[i] !== "=" && html[i] !== ">" && html[i] !== "/") i++;
    const nameIsSrc = html.slice(ns, i).toLowerCase() === "src";

    let j = i;
    while (j < n && isSpace(html[j])) j++;
    if (j < n && html[j] === "=") {
      j++;
      while (j < n && isSpace(html[j])) j++;
      let vs = j;
      let ve = j;
      let next = j;
      if (j < n && (html[j] === '"' || html[j] === "'")) {
        const q = html[j];
        vs = j + 1;
        const close = html.indexOf(q, vs);
        ve = close >= 0 ? close : n;
        next = Math.min(ve + 1, n);
      } else {
        while (ve < n && !isSpace(html[ve]) && html[ve] !== ">") ve++;
        next = ve;
      }
      if (nameIsSrc && src === null && ve > vs) {
        src = html.slice(vs, ve);
      }
      i = next;
    } else if (j === i && ns === i) {
      i++;
    } else {
      i = j;
    }
  }
  return { end: n, src };
}

export function countRemoteImages(html: string): number {
  if (!html) return 0;
  const lower = html.toLowerCase();
  const n = html.length;
  let count = 0;
  let i = 0;
  while (i < n) {
    if (html[i] !== "<") {
      i++;
      continue;
    }
    if (lower.startsWith("<!--", i)) {
      const end = lower.indexOf("-->", i + 4);
      i = end >= 0 ? end + 3 : n;
      continue;
    }
    if (lower.startsWith("<script", i)) {
      const end = lower.indexOf("</script", i + 7);
      i = end >= 0 ? end + 1 : n;
      continue;
    }
    if (lower.startsWith("<style", i)) {
      const end = lower.indexOf("</style", i + 6);
      i = end >= 0 ? end + 1 : n;
      continue;
    }
    if (lower.startsWith("<img", i)) {
      const ch = lower[i + 4];
      if (ch && (isSpace(ch) || ch === "/" || ch === ">")) {
        const { end, src } = parseImgSrc(html, i + 4);
        if (src && isRemoteImageSrc(src)) count++;
        i = end;
        continue;
      }
    }
    i++;
  }
  return count;
}
