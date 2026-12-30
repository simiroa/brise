// docx·hwpx 가져오기(doc_import_html) 결과 → 페이지(page) 섹션 본문. 본문은 K1 의 일반 HTML 이고, 그림은 첨부 참조(att:<id>)다.
// doc_import_html 의 HTML 은 에디터 스키마용(`<img data-rel-path>`)이라 샌드박스가 못 읽는 그림 경로만 바꾸면 된다 —
// 정렬·들여쓰기·표·색은 이미 인라인 style 로 실려 있다.
import type { DocImportImage } from "./commands.gen";

export function importedDocHtml(html: string, images: readonly DocImportImage[]): string {
  const byRel = new Map(images.map((i) => [i.rel_path, i.attachment_id]));
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  tpl.content.querySelectorAll("img").forEach((img) => {
    const id = byRel.get(img.getAttribute("data-rel-path") ?? "");
    if (!id) {
      img.remove(); // 저장 못 한 그림 — 깨진 아이콘을 남기지 않는다(dropped 로 이미 알렸다)
      return;
    }
    img.setAttribute("src", `att:${id}`);
    img.removeAttribute("data-rel-path");
  });
  // 가져오기 HTML 의 표는 테두리 정보가 없다(에디터 스키마에 없다) — 종이 문서에서 격자 없는 표는 읽기 어려우니 얇은 격자를 입힌다.
  tpl.content.querySelectorAll("th,td").forEach((c) => {
    c.setAttribute("style", `${c.getAttribute("style") ?? ""};border:1px solid currentColor;padding:.2em .5em;vertical-align:top`.replace(/^;/, ""));
    c.removeAttribute("colwidth");
  });
  return tpl.innerHTML;
}

/** 글자도 그림도 없으면 빈 문서 — 호출자가 텍스트 추출로 물러난다. */
export function isEmptyDocHtml(html: string): boolean {
  return !html.replace(/<(?!img\b)[^>]*>/gi, "").replace(/&nbsp;|\s/g, "") && !/<img\b/i.test(html);
}
