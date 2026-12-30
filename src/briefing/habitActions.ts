import { call } from "../lib/invoke";
import { invalidate } from "./requestCache";

/**
 * 습관 상태 쓰기 두 길(PLAN-2026-12-02-body-first-for-mobile B2·B3) — 보관/되살리기 · 오늘 건너뛰기/풀기.
 * 카드(브리프 번들)와 고치기 모달(지연 로드)이 같이 쓰므로 모달 파일 밖에 둔다. 쓰고 나면 habit: 캐시를 비운다.
 */
export async function setHabitArchived(id: string, archived: boolean): Promise<void> {
  await call("habit_set_archived", { id, archived });
  invalidate("habit:");
}

export async function setHabitSkip(habitId: string, day: string, skipped: boolean): Promise<void> {
  await call("habit_skip", { habit_id: habitId, day, skipped });
  invalidate("habit:");
}
