import { t } from "../../i18n/t";
import type { DueReminder } from "../../lib/commands.gen";
import { dayAfter, useDaySchedule, useNow, type DayEntry } from "../hooks/useBriefingData";
import { CardShell, CardStatus } from "./CardShell";
import { NoteRow } from "./NoteRow";

const UPCOMING_LIMIT = 5;
const DAY_MIN = 1440;

export interface UpcomingItem {
  key: string;
  noteId: string | null;
  title: string;
  /** 오늘이면 "14:30", 내일이면 null — 카드가 "내일 14:30" 으로 그린다. */
  time: string;
  tomorrow: boolean;
  /** 지금부터 시작까지의 분(0..1440). */
  inMin: number;
  /** 시작 시각(ms, 상대 시각 글자용). */
  atMs: number;
}

const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * 지금부터 24시간 안에 시작하는 일정 — 자정을 넘어 내일 아침 것도 든다(축은 오늘만 보여 준다). 순수 함수:
 * 입력은 useDaySchedule 이 이미 평탄화한 오늘·내일 DayEntry(반복 일정 띠는 알림 없는 배경이라 뺀다), 시각 없는 종일 일정도 뺀다.
 * `skipNoteIds` = 지난 알림 카드가 이미 보여 주는 노트 — 같은 노트가 두 카드에 반복되지 않게 한다. 이른 순 ≤ limit.
 */
export function upcomingItems(today: DayEntry[], tomorrow: DayEntry[], now: Date, skipNoteIds: ReadonlySet<string>, limit = UPCOMING_LIMIT): UpcomingItem[] {
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const out: UpcomingItem[] = [];
  const add = (entries: DayEntry[], dayOffset: 0 | 1) => {
    for (const e of entries) {
      if (e.kind !== "event" || !e.start) continue;
      if (e.noteId && skipNoteIds.has(e.noteId)) continue;
      const inMin = dayOffset * DAY_MIN + toMin(e.start) - nowMin;
      if (inMin < 0 || inMin > DAY_MIN) continue;
      out.push({ key: e.key, noteId: e.noteId, title: e.title, time: e.start, tomorrow: dayOffset === 1, inMin, atMs: now.getTime() + inMin * 60_000 });
    }
  };
  add(today, 0);
  add(tomorrow, 1);
  return out.sort((a, b) => a.inMin - b.inMin).slice(0, limit);
}

/**
 * 다가오는 일정 — 오늘·내일 일정(useDaySchedule: 시간축·지난 알림과 같은 schedule 캐시)에서 다음 24시간 안 것을 이른 순 최대 5개.
 * 행 = 본 창에서 노트 열기(OverdueCard 와 같은 helper). 0건이면 칸 자체가 없다(로딩 중 포함, 오류만 한 줄).
 * 훅은 모두 early return 위.
 */
export function UpcomingCard({ todayIso, overdue }: { todayIso: string; overdue: DueReminder[] }) {
  const now = useNow(60_000);
  const today = useDaySchedule(todayIso);
  const tomorrow = useDaySchedule(dayAfter(todayIso, 1));
  const skip = new Set(overdue.map((r) => r.note_id));
  const items = upcomingItems(today.entries, tomorrow.entries, now, skip);
  if (items.length === 0) {
    if (today.status !== "error" && tomorrow.status !== "error") return null;
    return (
      <CardShell testId="brf-upcoming" title={t("briefing.upcoming_title")}>
        <CardStatus status="error" onRetry={() => (today.reload(), tomorrow.reload())} />
      </CardShell>
    );
  }
  return (
    <CardShell testId="brf-upcoming" className="brf-overdue" title={t("briefing.upcoming_title")}>
      <ul className="brf-overdue-list">
        {items.map((it) => (
          <NoteRow
            key={it.key}
            noteId={it.noteId}
            title={it.title}
            time={it.tomorrow ? t("briefing.upcoming_tomorrow_at", { time: it.time }) : it.time}
            at={it.atMs}
            testId="brf-upcoming-row"
            timeTestId="brf-upcoming-time"
            atTestId="brf-upcoming-rel"
          />
        ))}
      </ul>
    </CardShell>
  );
}
