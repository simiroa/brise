import { t } from "../../i18n/t";
import { dayAfter, type DayEntry } from "../hooks/useBriefingData";
import { parseHhmm } from "../../lib/dateUtils";
import { dayLabel } from "../../components/home/dateFmt";

const DAY_MIN = 1440;

/** 범위 이름(설정 선택지·빈 칸 문구가 같은 글자). */
export const UPCOMING_RANGE_KEY = {
  24: "settings.briefing_upcoming_24",
  72: "settings.briefing_upcoming_72",
  168: "settings.briefing_upcoming_168",
} as const;

export interface UpcomingItem {
  key: string;
  noteId: string | null;
  title: string;
  /** "HH:MM" — null 이면 종일. */
  time: string | null;
  /** 오늘 0, 내일 1, … */
  dayOffset: number;
  /** 지금부터 시작까지의 분(종일·이미 시작한 종일은 그 날 0시 기준, 오늘이면 0). */
  inMin: number;
  /** 시작 시각(ms, 상대 시각 글자용) — 종일이면 null(상대 시각을 그리지 않는다). */
  atMs: number | null;
}

/**
 * 지금부터 `hours` 시간 안에 시작하는 일정 — 순수 함수. `days[i]` = 오늘+i 의 DayEntry(useScheduleDays).
 * 반복 일정 띠는 알림 없는 배경이라 뺀다. 종일 일정은 그 날 0시를 시작으로 보고(오늘 종일 = 지금) 든다 — 여러 날 걸친 일정은 key 로 첫날 한 번만.
 * `skipNoteIds` = 지난 알림 칸이 이미 보여 주는 노트. 이른 순 ≤ limit(24시간 5개, 그보다 넓으면 8개).
 */
export function upcomingItems(days: DayEntry[][], now: Date, skipNoteIds: ReadonlySet<string>, hours = 24): UpcomingItem[] {
  const limit = hours <= 24 ? 5 : 8;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const out: UpcomingItem[] = [];
  const seen = new Set<string>();
  days.forEach((entries, dayOffset) => {
    for (const e of entries) {
      if (e.kind !== "event" || seen.has(e.key)) continue;
      if (e.noteId && skipNoteIds.has(e.noteId)) continue;
      const startMin = parseHhmm(e.start);
      const inMin = Math.max(0, dayOffset * DAY_MIN + (startMin ?? 0) - nowMin);
      if (startMin !== null && dayOffset * DAY_MIN + startMin - nowMin < 0) continue; // 오늘 이미 지난 시각
      if (inMin > hours * 60) continue;
      seen.add(e.key);
      out.push({
        key: e.key,
        noteId: e.noteId,
        title: e.title,
        time: e.start,
        dayOffset,
        inMin,
        atMs: e.start ? now.getTime() + inMin * 60_000 : null,
      });
    }
  });
  return out.sort((a, b) => a.inMin - b.inMin).slice(0, limit); // 안정 정렬 — 같은 분이면 날짜·입력 순
}

/** 행 왼쪽 글자 — 오늘 "14:30"/"종일", 내일 "내일 14:30", 그 뒤 "11/30 (토) 14:30". */
export function upcomingLabel(it: UpcomingItem, todayIso: string, uiLang: string): string {
  const time = it.time ?? t("briefing.upcoming_all_day");
  if (it.dayOffset === 0) return time;
  if (it.dayOffset === 1) return t("briefing.upcoming_tomorrow_at", { time });
  const day = dayLabel(dayAfter(todayIso, it.dayOffset), uiLang, { month: "numeric", day: "numeric", weekday: "short" });
  return t("briefing.upcoming_day_at", { day, time });
}
