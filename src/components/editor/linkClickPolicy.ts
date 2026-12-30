/**
 * Exported for testing. 실험적 — 오너가 보고 뺄 수 있다(2026-09-20). linkOpenOnClick 프리퍼런스가
 * 켜졌을 때, "조합키 없는 맨 클릭"으로 http(s) 링크를 열지 결정한다. Ctrl/Cmd+클릭(오너
 * 2026-09-10 규칙)은 이 함수와 무관하게 항상 연다 — 호출부가 그 분기를 별도로 갖는다.
 */
export function shouldOpenLinkOnPlainClick(opts: {
  /** settings.linkOpenOnClick — 꺼져 있으면(기본값) 무조건 false, 오늘까지의 동작 그대로. */
  pref: boolean;
  /** MouseEvent.button — 0(주 버튼)이 아니면 절대 열지 않는다. */
  button: number;
  /** editor.isEditable — 잠긴(content_locked) 노트는 오늘까지의 동작(맨 클릭으로 안 열림)을
   *  그대로 유지한다. */
  editable: boolean;
  /** 이 클릭이 텍스트 드래그 선택을 막 끝낸 mouseup 인가(window.getSelection() 이 비어있지
   *  않음) — 문단 선택 제스처가 이 분기로 새지 않도록. */
  endsTextSelection: boolean;
  /** 클릭 대상이 링크 편집 팝오버(도크의 LinkButton 등, data-editor-pop) 내부인가. */
  onLinkEditUi: boolean;
}): boolean {
  return (
    opts.pref &&
    opts.button === 0 &&
    opts.editable &&
    !opts.endsTextSelection &&
    !opts.onLinkEditUi
  );
}
