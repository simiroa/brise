/**
 * OS 알림용 한 줄 요약 — 카드와 같은 조회(scheduleCache·habit_week)와 같은 순수 계산(buildDayEntries·todayHabitStats)을
 * 본 창에서 재사용한다. 새 조회 없음. 실패하면 null → 호출자가 창으로 폴백한다.
 */
import { t } from "../i18n/t";
import { holidaysForYear } from "../lib/holidays";
import { callSilent } from "../lib/invoke";
import type { HabitWeek } from "../lib/commands.gen";
import { useSettingsStore, type HolidayRegion } from "../stores/settings";
import { scheduleMonth, scheduleRoutines } from "./scheduleCache";
import { buildDayEntries, dayAfter, todayHabitStats } from "./hooks/useBriefingData";
import type { BriefingKind } from "./shouldShowBriefing";
import { isoLocal } from "../lib/dateUtils";

async function dayCount(workspaceId: string, day: string, region: HolidayRegion): Promise<number> {
  const [y, m] = day.split("-").map(Number);
  const [routines, items] = await Promise.all([scheduleRoutines(workspaceId), scheduleMonth(workspaceId, y, m)]);
  return buildDayEntries(day, routines, items, holidaysForYear(region, y).has(day)).length;
}

export async function buildBriefingSummary(now: Date, kind: BriefingKind): Promise<{ title: string; body: string } | null> {
  const st = useSettingsStore.getState();
  const ws = st.activeWorkspaceId; // = 노트북
  if (!ws) return null;
  try {
    const today = isoLocal(now);
    const week = await callSilent<HabitWeek>("habit_week", {
      workspace_id: ws,
      day: today,
      // 습관 카드(useHabitWeek)와 같은 창·같은 목표 주 경계 — "오늘 갚아야 하는가"(due_today)가 카드와 어긋나지 않게.
      week_start: null,
      goal_week_start: st.weekStart,
    });
    const { done, total } = todayHabitStats(week);
    if (kind === "evening") {
      const n = await dayCount(ws, dayAfter(today, 1), st.holidayRegion);
      return { title: t("briefing.notify_title_evening"), body: t("briefing.notify_body_evening", { done, total, n }) };
    }
    const n = await dayCount(ws, today, st.holidayRegion);
    return { title: t("briefing.notify_title"), body: t("briefing.notify_body", { done, total, n }) };
  } catch {
    // callSilent 가 이미 진단에 남겼다 — 요약을 못 만들면 호출자가 창으로 폴백한다.
    return null;
  }
}
