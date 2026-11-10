/**
 * 알림·일정 한 카드(AgendaCard) — PLAN-2026-11-08-brief-tab D12, D20.
 *
 * 오른쪽 레일(제안 덱 위)에서 4개 구역을 한 카드로 모은다:
 *   1. 저녁 모드(?mode=recap): 오늘 정리 (오늘 일정 수 + 남은 습관 체크)
 *   2. 지난 알림 (OverdueCard 내용: 미완료 알림 목록 + dismiss)
 *   3. 다가오는 일정 (UpcomingCard 내용: 24시간 안 ≤5개)
 *   4. 수집 검토 (D20: "새로 수집 N건" 한 줄 + 최근 3건 행)
 *
 * 규칙:
 *   - 비어 있는 구역은 그리지 않는다. 모든 구역이 비어 있으면 카드 자체를 그리지 않는다.
 *   - 노트 열기는 requestOpenNoteInMain 을 직접 import 하지 않고, Brief 로부터 onOpenNote 콜백을 주입받아 호출한다(W1 오너 조건 1).
 *   - 낙관적 갱신(지난 알림 dismiss 등)은 실패 시 롤백이 짝이다(함정 9).
 */
import { t } from "../../i18n/t";
import { IconCheck } from "../../components/icons";
import type { HabitWeek } from "../../lib/commands.gen";
import {
  dayAfter,
  useDaySchedule,
  useNow,
  type RecentCollect,
  type LoadStatus,
} from "../hooks/useBriefingData";
import type { OverdueData } from "./OverdueCard";
import { NoteRow } from "./NoteRow";
import { CardShell } from "./CardShell";
import { RemainingHabits } from "./HabitsCard";
import { upcomingItems } from "./UpcomingCard";

const keyOf = (r: { note_id: string; related_date_id?: string | null }) =>
  `${r.note_id}:${r.related_date_id ?? "note"}`;

export interface AgendaCardProps {
  todayIso: string;
  mode: "morning" | "recap";
  week: HabitWeek | null;
  toggleHabit: (habitId: string, day: string, done: boolean, count?: number) => Promise<void>;
  overdue: OverdueData;
  collect: { status: LoadStatus; data: RecentCollect | null };
  showUpcoming: boolean;
  showCollectReview: boolean;
  onOpenNote: (noteId: string) => void;
}

export function AgendaCard({
  todayIso,
  mode,
  week,
  toggleHabit,
  overdue,
  collect,
  showUpcoming,
  showCollectReview,
  onOpenNote,
}: AgendaCardProps) {
  const now = useNow(60_000);

  // 1. 저녁 모드 구역 데이터
  const isRecap = mode === "recap";
  const todaySched = useDaySchedule(todayIso);
  const todayEventsCount =
    todaySched.status === "ready"
      ? todaySched.entries.filter((e) => e.kind === "event").length
      : 0;
  const remainingHabits =
    week?.rows.filter((r) => {
      const cell = r.days.find((d) => d.day === todayIso);
      return cell && cell.scheduled && !cell.done;
    }) ?? [];
  const hasRecapContent = isRecap && (todayEventsCount > 0 || remainingHabits.length > 0);

  // 2. 지난 알림 구역 데이터
  const hasOverdue = overdue.items.length > 0;
  const overdueN = overdue.items.filter((r) => r.kind === "overdue").length;

  // 3. 다가오는 일정 구역 데이터 (24시간 내 ≤5)
  const tomorrowSched = useDaySchedule(dayAfter(todayIso, 1));
  const skipNoteIds = new Set(overdue.items.map((r) => r.note_id));
  const upItems = showUpcoming
    ? upcomingItems(todaySched.entries, tomorrowSched.entries, now, skipNoteIds)
    : [];
  const hasUpcoming = showUpcoming && upItems.length > 0;

  // 4. 수집 검토 구역 데이터 (D20: 새로 수집 N건 + 최근 3건 행)
  const collectData = collect.data;
  const hasCollect =
    showCollectReview &&
    collect.status === "ready" &&
    Boolean(collectData && collectData.newCount > 0 && collectData.items.length > 0);

  return (
    <CardShell
      testId="brf-agenda"
      className="brf-card brf-agenda"
      title={t("briefing.agenda_title")}
      gear={{ target: "agenda", labelKey: "briefing.gear_agenda" }}
      scroll
    >
      {/* 1. 저녁 모드: 오늘 정리 구역 */}
      {hasRecapContent && (
        <section className="brf-agenda-section" data-testid="brf-recap">
          <div className="brf-agenda-sub">{t("briefing.recap_title")}</div>
          {todaySched.status === "ready" && (
            <div className="brf-recap-line">
              {t("briefing.recap_events", { n: todayEventsCount })}
            </div>
          )}
          {week && <RemainingHabits week={week} toggle={toggleHabit} />}
        </section>
      )}

      {/* 2. 지난 알림 구역 — 항상 보인다(고정 칸, 비면 한 줄 문구) */}
      {!hasOverdue && (
        <section className="brf-agenda-section" data-testid="brf-overdue-empty">
          <div className="brf-agenda-sub">{t("briefing.overdue_title")}</div>
          <div className="brf-state">
            {t("briefing.overdue_empty")}
          </div>
        </section>
      )}
      {hasOverdue && (
        <section className="brf-agenda-section" data-testid="brf-overdue">
          <div className="brf-agenda-sub">
            <span>{t("briefing.overdue_title")}</span>
            {overdueN > 0 && (
              <span className="brf-agenda-aside">
                {t("home.reminder_overdue_n", { n: overdueN })}
              </span>
            )}
          </div>
          <ul className="brf-overdue-list">
            {overdue.items.map((r) => (
              <NoteRow
                key={keyOf(r)}
                noteId={r.note_id}
                title={r.title}
                time={r.fire_at?.slice(11, 16) ?? ""}
                overdue={r.kind === "overdue"}
                testId="brf-overdue-row"
                onOpen={onOpenNote}
                trailing={(title) => (
                  <button
                    type="button"
                    className="icon-btn icon-btn--sm"
                    data-testid="brf-overdue-dismiss"
                    title={t("home.reminder_dismiss")}
                    aria-label={`${t("home.reminder_dismiss")} — ${title}`}
                    onClick={() => void overdue.dismiss(r)}
                  >
                    <IconCheck size={14} strokeWidth={2} />
                  </button>
                )}
              />
            ))}
          </ul>
        </section>
      )}

      {/* 3. 다가오는 일정 구역 */}
      {hasUpcoming && (
        <section className="brf-agenda-section" data-testid="brf-upcoming">
          <div className="brf-agenda-sub">{t("briefing.upcoming_title")}</div>
          <ul className="brf-overdue-list">
            {upItems.map((it) => (
              <NoteRow
                key={it.key}
                noteId={it.noteId}
                title={it.title}
                time={it.tomorrow ? t("briefing.upcoming_tomorrow_at", { time: it.time }) : it.time}
                at={it.atMs}
                testId="brf-upcoming-row"
                timeTestId="brf-upcoming-time"
                atTestId="brf-upcoming-rel"
                onOpen={onOpenNote}
              />
            ))}
          </ul>
        </section>
      )}

      {/* 4. 수집 검토 구역 (D20: 새로 수집 N건 한 줄 + 최근 3건 행) */}
      {hasCollect && collectData && (
        <section className="brf-agenda-section" data-testid="brf-collect-review">
          <div className="brf-agenda-sub">
            <span>{t("briefing.collect_review_title")}</span>
            <span className="brf-agenda-aside">
              {t("briefing.collect_review_n", { n: collectData.newCount })}
            </span>
          </div>
          <div className="brf-agenda-collect-lead">
            <button
              type="button"
              className="brf-link-btn"
              data-testid="brf-collect-line"
              onClick={() => onOpenNote(collectData.items[0].note_id)}
            >
              {t("briefing.collect_line", { n: collectData.newCount })}
            </button>
          </div>
          <ul className="brf-overdue-list">
            {collectData.items.slice(0, 3).map((n) => (
              <NoteRow key={n.note_id} noteId={n.note_id} title={n.title} sub={n.source_name} at={n.collected_at} testId="brf-collect-review-row" onOpen={onOpenNote} />
            ))}
          </ul>
        </section>
      )}
    </CardShell>
  );
}
