// 노트 제목 표시 판정 — 스토어를 싣지 않는 창(펫·브리핑)도 쓰는 순수 헬퍼.
// 새 노트의 저장 제목은 센티널 "Untitled Note" 다(stores/notesActive.ts 가 만든다). 메인 창은
// notesActive.displayTitle 이 이것을 '제목 없음' 으로 바꾸지만, 펫·브리핑 창은 그 스토어를 싣지 않아
// '"Untitled Note" 와 …' 처럼 원문이 새고 있었다(2026-10-18 화면 보드 리뷰).
// 센티널 판정은 이 파일의 storedTitleOrEmpty 하나, 화면 문구는 displayTitleOf 하나다(감사 2026-11-09 X2). 원문 비교를 새로 만들지 마라.

import { t } from "../i18n/t";

export const UNTITLED_NOTE_SENTINEL = "Untitled Note";

/** 저장 제목이 비었거나 센티널이면 "" — 화면은 각자의 '제목 없음' 문구로 채워 그린다. */
export function storedTitleOrEmpty(title: string | null | undefined): string {
  if (!title || !title.trim() || title === UNTITLED_NOTE_SENTINEL) return "";
  return title;
}

/** 화면에 그릴 제목 — 센티널·빈 값이면 앱 전체 공통 라벨(`note.untitled_note`). 제목 문구의 유일한 관문. */
export function displayTitleOf(title: string | null | undefined): string {
  return storedTitleOrEmpty(title) || t("note.untitled_note");
}
