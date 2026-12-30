import type { HtmlFamilyKind } from "../../lib/sectionKind";

/**
 * 새 슬라이드·페이지 섹션의 시작 본문 — 비어 있다. 예시를 넣지 않는다(오너 2026-12-04): 빈 섹션은 어시스트 시작 모드가
 * "무엇을 만들까요?"·코드 붙여넣기로 맞는다. 세 호출처(데스크톱 "+" 메뉴·AI 삽입 브리지·모바일 새 글)가 이 한 함수를 거친다.
 */
export function starterHtmlForKind(_kind: HtmlFamilyKind): string {
  return "";
}
