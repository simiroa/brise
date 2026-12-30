/** 페이지 본문의 h1~h3 — 상단 "바로가기" 목록. 스크립트·스타일은 DOMParser 가 실행하지 않아 안전하다. */
export function pageHeadings(html: string): { level: number; text: string }[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return [...doc.querySelectorAll("h1,h2,h3")].map((h) => ({ level: +h.tagName[1], text: (h.textContent ?? "").trim() })).filter((h) => h.text).slice(0, 60);
}
