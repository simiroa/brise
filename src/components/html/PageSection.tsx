import { HtmlSection, type HtmlSectionProps } from "./HtmlSection";

/** 자유 레이아웃 페이지 섹션(`kind="page"`; 옛 slide 행도 이 컴포넌트가 그린다). 공용 HTML 샌드박스·sanitizer·보기/코드 편집 기반을 쓴다. */
export function PageSection(props: HtmlSectionProps) {
  return <HtmlSection {...props} />;
}
