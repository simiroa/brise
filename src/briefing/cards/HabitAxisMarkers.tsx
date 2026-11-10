import type { CSSProperties } from "react";
import { t } from "../../i18n/t";
import { habitColorCss } from "../../lib/ui";
import { timeToMinutes } from "../hooks/useBriefingData";
import { IconCheck } from "../../components/icons";
import { countAchieved, isCountHabit, isMaxHabit } from "./habitCount";
import type { HabitWeek } from "../../lib/commands.gen";

/** 마커 한 줄 높이(px) — 같은 시각대 마커는 이만큼씩 아래로 밀어 겹치지 않게 한다. */
const MARKER_H = 20;

export interface AxisHabitMarker {
  id: string;
  title: string;
  icon: string | null;
  habit: HabitWeek["rows"][number]["habit"];
  min: number;
  done: boolean;
  /** 횟수형이면 오늘 횟수(체크형은 null) — 표지를 누르면 1 늘린다. */
  count: number | null;
}

/**
 * 시간축에 얹을 습관 알림 시각 표지(GRILL-2026-11-03 후속) — 오늘 보는 중일 때만, `remind_at` 이 있는 습관 중
 * 오늘 갚아야 하는데 아직 안 한 것(owed)과 이미 체크한 것(done)만. 갚을 필요가 없고 안 한 것(목표 채움·쉬는 요일)은 없다.
 * 순수 함수로 빼서 테스트한다.
 */
export function habitAxisMarkers(week: HabitWeek | null, viewedDay: string): AxisHabitMarker[] {
  if (!week || viewedDay !== week.today) return [];
  const out: AxisHabitMarker[] = [];
  for (const row of week.rows) {
    const min = timeToMinutes(row.habit.remind_at);
    if (min == null) continue;
    const done = row.days.find((d) => d.day === week.today)?.done === true;
    if (row.habit.kind === "dday") continue; // D-day 는 체크가 없다 — 축 표지 없음
    // 횟수형은 "갚을 몫"일 때만 — 이상인데 아직 못 채운 동안. 이하는 기본이 달성이라 표지가 없고, 채우면 사라진다.
    if (isCountHabit(row.habit) && (isMaxHabit(row.habit) || done)) continue;
    if (!done && !row.due_today) continue;
    const count = isCountHabit(row.habit) ? (row.days.find((d) => d.day === week.today)?.count ?? 0) : null;
    out.push({ id: row.habit.id, title: row.habit.title, icon: row.habit.icon, habit: row.habit, min, done, count });
  }
  return out.sort((a, b) => a.min - b.min);
}

/**
 * 축 오른쪽 가장자리의 작은 알약 — 칩 레인을 차지하지 않고(planTimedDay 의 레인 계산을 건드리지 않는다) 칩 위에 겹쳐 그린다.
 * 같은 시각대 마커끼리는 MARKER_H 씩 아래로 민다. 눌러 오늘 체크 토글(부모의 toggleHabit — 낙관적 갱신·롤백이 거기 있다).
 * 축 캔버스의 포인터 핸들러(빈 곳 끌어 새 일정 만들기)로 번지지 않게 pointerdown 을 막는다.
 */
export function HabitAxisMarkers({
  markers,
  pxPerMin,
  today,
  toggle,
  busy = [],
}: {
  markers: AxisHabitMarker[];
  /** 그 날 칩들의 시간 구간 — 마커 높이와 겹치는 마커는 좁은 점 모양으로 접혀 칩의 조작(이동·손잡이)을 덜 가린다(칩 우선). */
  busy?: ReadonlyArray<{ startMin: number; endMin: number }>;
  pxPerMin: number;
  today: string;
  toggle: (habitId: string, day: string, done: boolean, count?: number) => Promise<void>;
}) {
  let prevTop = -Infinity;
  return (
    <>
      {markers.map((m) => {
        const top = Math.max(m.min * pxPerMin, prevTop + MARKER_H);
        prevTop = top;
        // 마커가 차지하는 분 구간 [m.min, m.min + 높이/배율) 이 어떤 칩과 겹치면 compact(점) — 칩이 없는 시각에서만 제목이 펼쳐진다.
        const topMin = top / pxPerMin;
        const overChip = busy.some((c) => c.startMin < topMin + MARKER_H / pxPerMin && c.endMin > topMin);
        return (
          <button
            key={m.id}
            type="button"
            className={`brf-axis-habit${m.done ? " is-done" : ""}${overChip ? " is-compact" : ""}`}
            data-compact={overChip ? "1" : undefined}
            data-testid="brf-axis-habit"
            data-min={m.min}
            aria-pressed={m.done}
            aria-label={t("briefing.habit_check_today_aria", { title: m.title })}
            title={m.title}
            style={{ top, "--habit-color": habitColorCss(m.habit) } as CSSProperties}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => (m.count != null ? void toggle(m.id, today, countAchieved(m.habit, m.count + 1), m.count + 1) : void toggle(m.id, today, !m.done))}
          >
            {m.done ? <IconCheck size={11} strokeWidth={2} aria-hidden /> : m.icon ? <span aria-hidden>{m.icon}</span> : <span className="brf-axis-habit-dot" aria-hidden />}
            <span className="brf-axis-habit-title">{m.title}</span>
          </button>
        );
      })}
    </>
  );
}
