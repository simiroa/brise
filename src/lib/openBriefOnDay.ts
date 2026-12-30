/**
 * "이 날을 브리프(시간표)로 열기"(W12 D1·D4) — 메인 창의 홈 탭으로 가서 대시보드의 브리프 탭을 연 뒤 그 날을 Brief 의 `picked` 로 넘긴다.
 * 달력 월 격자의 D-day 표지가 쓴다(달력 하루 상세의 [시간표로 열기]는 PLAN-2026-11-25 E7 에서 사라졌다). 단발 신호는 `uiStore.briefPickDay`(Brief 가 소비해 비운다).
 */
import { HOME_TAB_ID, useTabsStore } from "../stores/tabs";
import { useUiStore } from "../stores/ui";

export function openBriefOnDay(day: string): void {
  void useTabsStore.getState().setActiveTab(HOME_TAB_ID);
  useUiStore.getState().requestBriefDay(day);
}
