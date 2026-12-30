// "불러오기"(도구줄)로 가져온 내용을 지금 섹션 본문에 이어 붙이는 규칙. 못 붙이는 조합은 null — 호출자가 새 섹션으로 둔다.
//  - 페이지(HTML) ← 페이지(HTML): 본문 끝에(</body> 앞) 이어 붙인다.
import { isHtmlFamilyKind } from "./sectionKind";
import { HTML_SECTION_MAX_BYTES } from "../components/html/sanitizeHtml";

const bytes = (s: string) => new TextEncoder().encode(s).byteLength;

function appendHtml(target: string, added: string): string {
  const i = target.search(/<\/body>(?![\s\S]*<\/body>)/i);
  return i >= 0 ? target.slice(0, i) + "\n" + added + "\n" + target.slice(i) : target + "\n" + added;
}

export function mergeInto(targetKind: string, targetBody: string, addedKind: string, addedBody: string): string | null {
  if (isHtmlFamilyKind(targetKind) && addedKind === "page") {
    const out = appendHtml(targetBody, addedBody);
    return bytes(out) > HTML_SECTION_MAX_BYTES ? null : out;
  }
  return null;
}
