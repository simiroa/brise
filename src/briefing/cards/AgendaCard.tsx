/**
 * 알림·일정 한 카드(AgendaCard) — PLAN-2026-11-08-brief-tab D12, D20.
 *
 * 오른쪽 레일(QA2 F2·F3)에서 5개 구역을 한 카드로 모은다:
 *   0. 확인할 것 (앱 알림 + 변경 검토 줄 — 벨과 같은 FrameNoticeRows)
 *   1. 저녁 모드(?mode=recap): 오늘 정리 (오늘 일정 수 + 남은 습관 체크)
 *   2. 지난 알림 (OverdueCard 내용: 미완료 알림 목록 + dismiss)
 *   3. 다가오는 일정 (설정 범위 24시간·3일·7일 안, 종일 포함)
 *   4. 수집 검토 (D20: "새로 수집 N건" 한 줄 + 최근 3건 행)
 *
 * 규칙:
 *   - 비어 있는 구역은 그리지 않는다(구역별 빈 문구 없음). 전부 비었을 때만 "확인할 것이 없어요" 한 줄.
 *   - 불러오기 실패는 숨기지 않고 해당 구역에 다시 시도 줄을 둔다.
 *   - 노트 열기는 requestOpenNoteInMain 을 직접 import 하지 않고, Brief 로부터 onOpenNote 콜백을 주입받아 호출한다(W1 오너 조건 1).
 *   - 낙관적 갱신(지난 알림 dismiss 등)은 실패 시 롤백이 짝이다(함정 9).
 */
import { t } from "../../i18n/t";
import { IconCheck } from "../../components/icons";
import type { HabitWeek } from "../../lib/commands.gen";
import { useSettingsStore } from "../../stores/settings";
import {
  useScheduleDays,
  useNow,
  type RecentCollect,
  type LoadStatus,
} from "../hooks/useBriefingData";
import type { OverdueData } from "./OverdueCard";
import { NoteRow } from "./NoteRow";
import { CardShell, CardStatus } from "./CardShell";
import { badgeLabel } from "../../lib/badgeLabel";
import { FrameNoticeRows } from "../../components/home/FrameNoticeRows";
import type { NoticeFeed } from "../../lib/frameNoticesBridge";
import type { ReviewFeed } from "../reviewFeed";
import { RemainingHabits } from "./HabitsCard";
import { upcomingItems, upcomingLabel } from "./UpcomingCard";

const noopKey = () => {};
const keyOf = (r: { note_id: string; related_date_id?: string | null }) =>
  `${r.note_id}:${r.related_date_id ?? "note"}`;

export interface AgendaCardProps {
  todayIso: string;
  mode: "morning" | "recap";
  week: HabitWeek | null;
  toggleHabit: (habitId: string, day: string, done: boolean, count?: number) => Promise<void>;
  overdue: OverdueData;
  collect: { status: LoadStatus; data: RecentCollect | null; reload?: () => void };
  showUpcoming: boolean;
  showCollectReview: boolean;
  /** 브리프 블록 표(PLAN-2026-11-27-brief-blocks-table) — 끄면 이 카드에서만 숨긴다(벨·OS 알림은 그대로, Q5). */
  showNotices?: boolean;
  showOverdue?: boolean;
  onOpenNote: (noteId: string) => void;
  /** 앱 알림 — 벨과 같은 목록·같은 행(FrameNoticeRows). 생략 = 없음. */
  notices?: NoticeFeed;
  /** 변경 검토(세컨드 브레인 제안) — 알림과 같은 "확인할 것" 목록의 줄이 된다(QA2 F2). 설정의 "변경 제안" 블록·브레인이 꺼지면 줄이 비어 온다. */
  review?: ReviewFeed;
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
  showNotices = true,
  showOverdue = true,
  onOpenNote,
  notices,
  review,
}: AgendaCardProps) {
  const now = useNow(60_000);

  // 1. 저녁 모드 구역 데이터
  const isRecap = mode === "recap";
  // 오늘~범위 끝 일정 한 번에(오늘 정리·다가오는 일정이 함께 쓴다). 24시간이면 오늘·내일, 3일이면 4일, 7일이면 8일.
  const upHours = useSettingsStore((s) => s.briefingUpcomingHours);
  const uiLang = useSettingsStore((s) => s.uiLang);
  const sched = useScheduleDays(todayIso, upHours / 24 + 1);
  const todayEventsCount = (sched.days[0] ?? []).filter((e) => e.kind === "event").length;
  const remainingHabits =
    week?.rows.filter((r) => {
      const cell = r.days.find((d) => d.day === todayIso);
      return cell && cell.scheduled && !cell.done;
    }) ?? [];
  const hasRecapContent = isRecap && (todayEventsCount > 0 || remainingHabits.length > 0);

  // 2. 지난 알림 구역 데이터
  const hasOverdue = overdue.items.length > 0;
  const overdueN = overdue.items.filter((r) => r.kind === "overdue").length;
  const reviewN = review?.items.length ?? 0;
  // 벨 배지와 같은 수 = 일정 알림(지난 것 + 오늘) + 앱 알림 + 검토할 것. 검토는 설정의 "변경 제안" 블록이 껐으면 review 가 비어 온다.
  const badgeN = (showOverdue ? overdue.items.length : 0) + (showNotices ? notices?.notices.length ?? 0 : 0) + reviewN;

  // 3. 다가오는 일정 구역 데이터
  const skipNoteIds = new Set(overdue.items.map((r) => r.note_id));
  const upItems = showUpcoming ? upcomingItems(sched.days, now, skipNoteIds, upHours) : [];

  // 4. 수집 검토 구역 데이터 (D20: 새로 수집 N건 + 최근 3건 행)
  const collectData = collect.data;
  const hasCollect =
    showCollectReview &&
    collect.status === "ready" &&
    Boolean(collectData && collectData.newCount > 0 && collectData.items.length > 0);

  const hasNoticesContent = (showNotices && (notices?.notices.length ?? 0) > 0) || reviewN > 0 || (review?.held ?? 0) > 0;
  const overdueError = showOverdue && !hasOverdue && overdue.status === "error";
  const showOverdueList = showOverdue && hasOverdue;
  const upcomingError = showUpcoming && sched.status === "error";
  const showUpcomingList = showUpcoming && sched.status !== "loading" && upItems.length > 0;
  const collectError = showCollectReview && collect.status === "error";
  const showCollectList = hasCollect && Boolean(collectData);
  const hasAnyContent =
    hasNoticesContent ||
    hasRecapContent ||
    overdueError ||
    showOverdueList ||
    upcomingError ||
    showUpcomingList ||
    collectError ||
    showCollectList;

  return (
    <CardShell
      testId="brf-agenda"
      className="brf-card brf-agenda"
      title={t("briefing.agenda_title")}
      gear={{ target: "agenda", labelKey: "briefing.gear_agenda" }}
      // 벨 배지와 같은 수 — 두 곳이 같은 기능임이 숫자로 맞는다.
      aside={
        badgeN > 0 ? (
          <span className="badge" data-testid="brf-agenda-count">
            {badgeLabel(badgeN)}
          </span>
        ) : undefined
      }
      scroll
    >
      {/* 0. 확인할 것 — 앱 알림 + 변경 검토 줄 (벨 팝오버와 같은 컴포넌트) */}
      {hasNoticesContent && (
        <section className="brf-agenda-section" data-testid="brf-notices">
          <FrameNoticeRows
            notices={showNotices ? (notices?.notices ?? []) : []}
            onAction={notices?.act ?? noopKey}
            onDismiss={notices?.dismiss ?? noopKey}
            onSnooze={notices?.snooze ?? noopKey}
            review={review}
            onOpenNote={onOpenNote}
          />
        </section>
      )}
      {/* 1. 저녁 모드: 오늘 정리 구역 */}
      {hasRecapContent && (
        <section className="brf-agenda-section" data-testid="brf-recap">
          <div className="brf-agenda-sub">{t("briefing.recap_title")}</div>
          {sched.status === "ready" && (
            <div className="brf-recap-line">
              {t("briefing.recap_events", { n: todayEventsCount })}
            </div>
          )}
          {week && <RemainingHabits week={week} toggle={toggleHabit} />}
        </section>
      )}

      {/* 2. 지난 알림 구역 — 오류 또는 항목이 있을 때만 */}
      {overdueError && (
        <section className="brf-agenda-section" data-testid="brf-overdue-error">
          <div className="brf-agenda-sub">{t("briefing.overdue_title")}</div>
          <CardStatus status="error" onRetry={overdue.reload} />
        </section>
      )}
      {showOverdueList && (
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

      {/* 3. 다가오는 일정 구역 — 오류 또는 항목이 있을 때만 */}
      {(upcomingError || showUpcomingList) && (
        <section className="brf-agenda-section" data-testid="brf-upcoming">
          <div className="brf-agenda-sub">{t("briefing.upcoming_title")}</div>
          {upcomingError ? (
            <CardStatus status="error" onRetry={sched.reload} />
          ) : (
            <ul className="brf-overdue-list">
              {upItems.map((it) => (
                <NoteRow
                  key={it.key}
                  noteId={it.noteId}
                  title={it.title}
                  time={upcomingLabel(it, todayIso, uiLang)}
                  at={it.atMs}
                  testId="brf-upcoming-row"
                  timeTestId="brf-upcoming-time"
                  atTestId="brf-upcoming-rel"
                  onOpen={onOpenNote}
                />
              ))}
            </ul>
          )}
        </section>
      )}

      {/* 4. 수집 검토 구역 (D20: 새로 수집 N건 한 줄 + 최근 3건 행) */}
      {collectError && (
        <section className="brf-agenda-section" data-testid="brf-collect-review-error">
          <div className="brf-agenda-sub">{t("briefing.collect_review_title")}</div>
          <CardStatus status="error" onRetry={collect.reload} />
        </section>
      )}
      {showCollectList && collectData && (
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
      {!hasAnyContent && (
        <div className="brf-state" data-testid="brf-agenda-empty">
          {t("briefing.agenda_empty")}
        </div>
      )}
    </CardShell>
  );
}
