import { openSettings, type SettingsTarget } from "../lib/openSettings";
import { isBrowser } from "../lib/env";

/**
 * 브리프 → 설정 딥링크 목적지 한 벌. 값은 `openSettings` 관문의 목적지(앵커 이름 — 페이지는 설정 검색 색인이 안다 — 또는 `{page}`).
 * 앵커는 그 안 블록(`settings-anchor-<anchor>`; 일부는 도착 시 추가 폼을 1회 연다). 문구로 "설정에서 하세요"만 두지 말고
 * 반드시 이 키로 버튼을 단다.
 */
export const SETTINGS_TARGETS = {
  habits: "habits_add",
  habits_list: "habits",
  schedule: "schedule",
  collect: "add",
  collect_list: { page: "collect" },
  ai: { page: "ai" },
  // 날씨 기본 위치 = 설정 > "지역 및 날씨" 의 MapSection 카드.
  weather: "weather",
  // 시간축 보기 범위 = 설정 > "달력 및 일정" 의 근무 시간 행(바로 위가 익일 구간 행, PLAN-2026-11-26 W2).
  axis_range: "calendar_work_hours",
  // 알림·일정 카드 = 설정 > 대시보드 > 브리프 의 "오른쪽 열 카드"(다가오는 일정·검토할 수집분).
  agenda: "briefing_show_upcoming",
} as const satisfies Record<string, SettingsTarget>;

export type SettingsTargetKey = keyof typeof SETTINGS_TARGETS;

/** 설정 창을 해당 위치로 연다(관문 = lib/openSettings). 브라우저(태블릿) 모드는 OS 창이 없어 아무것도 안 한다. */
export async function openBriefingSettings(key: SettingsTargetKey): Promise<void> {
  // ponytail: 브라우저 모드는 브리프 창 자체가 데스크톱 전용이라 인앱 오버레이 경로를 만들지 않는다.
  if (isBrowser()) return;
  await openSettings(SETTINGS_TARGETS[key]);
}
