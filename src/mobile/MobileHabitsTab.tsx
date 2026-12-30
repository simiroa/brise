import "../styles/mobileHabits.css";
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  ddayStripCells,
  goalStripCells,
  habitCellState,
  habitStartDay,
  periodMaxStripCells,
} from "../briefing/cards/habitCells";
import { countAchieved, countProgressText, isCountHabit, isMaxHabit, isPeriodMax } from "../briefing/cards/habitCount";
import { setHabitSkip } from "../briefing/habitActions";
import {
  dayAfter,
  daysUntil,
  ddayBadgeText,
  habitStripRange,
  notifyHabitsChanged,
  todayHabitStats,
  useHabitWeek,
  useNow,
} from "../briefing/hooks/useBriefingData";
import "../i18n/lazyHabit";
import { t } from "../i18n/t";
import type { Habit, HabitWeekRow } from "../lib/commands.gen";
import { isoLocal } from "../lib/dateUtils";
import { consumeLongPress } from "../lib/longPress";
import { IconCheck, IconEdit, IconMinus, IconMoon, IconPlus, IconSkipForward } from "../components/icons";
import { dayLabel } from "../components/home/dateFmt";
import { habitColorCss } from "../lib/ui";
import { useSettingsStore } from "../stores/settings";
import { goalOf } from "../briefing/cards/habitModel";
import { gridPageDays, HabitMonthGrid } from "./HabitMonthGrid";
import { HabitStatChips } from "./HabitStatChips";
import { MobileHabitValueModal } from "./MobileHabitValueModal";
import { MobileHabitArchive } from "./MobileHabitArchive";
import { MobileHabitSheet } from "./MobileHabitSheet";
import type { QueueStatus } from "./syncQueue";
import { usePressHold } from "./usePressHold";

const EDIT_HINT_KEY = "brise_mobile_habit_edit_hint_seen";
function hintSeen(): boolean {
  try { return localStorage.getItem(EDIT_HINT_KEY) === "1"; } catch { return false; } // silent-ok: 저장소 없으면 힌트가 계속 보일 뿐
}

/** 길게 누르기 한 벌 — 버튼이 없으므로 화면 읽기·키보드 사용자용 경로(포커스 + Enter, 이름에 힌트)를 같은 자리에 둔다(데스크톱 HabitsCard::useRowGesture 와 같은 규칙). */
function useEditGesture(onEdit: () => void, title: string, enabled: boolean) {
  const press = usePressHold(onEdit, enabled);
  if (!enabled) return press;
  return {
    ...press,
    role: "group" as const,
    tabIndex: 0,
    "aria-label": `${title} — ${t("briefing.habit_longpress_hint")}`,
    "aria-keyshortcuts": "Enter",
    onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
      if (e.key === "Enter" && e.target === e.currentTarget) {
        e.preventDefault();
        onEdit();
      }
    },
  };
}

const HabitRow = memo(function HabitRow({
  row,
  today,
  offline,
  expanded,
  onToggleExpand,
  onToggleCheck,
  onUnskip,
  onSkipToday,
  onEdit,
  onEditValue,
}: {
  row: HabitWeekRow;
  today: string;
  offline: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onToggleCheck: (habitId: string, day: string, done: boolean, count?: number) => Promise<void>;
  onUnskip: (habitId: string) => Promise<void>;
  onSkipToday: (habitId: string) => Promise<void>;
  onEdit: () => void;
  onEditValue: () => void;
}) {
  const h = row.habit;
  const color = habitColorCss(h);
  const todayCell = row.days.find((d) => d.day === today);
  const todayDone = todayCell?.done === true;
  const todayCount = todayCell?.count ?? 0;
  const counted = isCountHabit(h);
  const periodMax = isPeriodMax(h);
  const isRest = !todayCell?.scheduled && !todayDone;
  const pressHold = usePressHold(onEditValue, !offline);
  const weekStart = useSettingsStore((s) => s.weekStart) === "monday" ? "monday" : "sunday";
  const uiLang = useSettingsStore((s) => s.uiLang) || "ko";
  const [page, setPage] = useState(0);
  const headRef = useRef<HTMLDivElement>(null);
  const stripRects = useRef<Map<string, DOMRect> | null>(null);
  const stepInFlightRef = useRef(false);
  const stepPendingRef = useRef<number | null>(null);
  const gridDays = useMemo(() => (expanded ? gridPageDays(today, weekStart, page) : null), [expanded, today, weekStart, page]);
  const startDay = habitStartDay(h);
  // 펼치기 직전에 줄 칸들의 위치를 잰다 — 큰 격자의 칸들이 거기서 커지며 나온다(HabitMonthGrid FLIP).
  const toggle = () => {
    if (consumeLongPress()) return; // 롱프레스(값 고치기) 뒤에 따라오는 click 은 펼침이 아니다
    if (!expanded) {
      const m = new Map<string, DOMRect>();
      headRef.current?.querySelectorAll<HTMLElement>("[data-day]").forEach((el) => m.set(el.dataset.day!, el.getBoundingClientRect()));
      stripRects.current = m;
      setPage(0);
    }
    onToggleExpand();
  };
  // 펼침 본문은 처음 펼칠 때 만들고 접어도 둔다(닫힘 애니메이션이 끝까지 보이고, 이력 조회는 습관당 한 번).
  const [everOpened, setEverOpened] = useState(false);
  useEffect(() => { if (expanded) setEverOpened(true); }, [expanded]);


  // 잔디 스트립 셀 계산
  const stripCells = useMemo(() => {
    if (periodMax && row.goal_days.length > 0) {
      return periodMaxStripCells(
        {
          n: h.count_target ?? 1,
          unit: h.count_period === "month" ? "month" : "week",
          days: row.goal_days,
          countUnit: h.count_unit ?? "",
        },
        today,
      );
    }
    const goal = goalOf(row);
    if (goal && row.goal_days.length > 0) {
      const cells = goalStripCells(
        {
          n: goal.n,
          unit: goal.unit,
          endsOn: h.ends_on,
          days: row.goal_days,
          due: row.due_today,
        },
        today,
      );
      if (cells) return cells;
    }
    const range = habitStripRange(today, h.ends_on, habitStartDay(h) || null);
    const byDay = new Map(row.days.map((d) => [d.day, d]));
    const len = Math.max(1, daysUntil(range.from, range.to) + 1);
    return Array.from({ length: len }, (_, i) => {
      const day = dayAfter(range.from, i);
      const cell = byDay.get(day);
      const state = habitCellState(cell?.scheduled ?? false, cell?.done ?? false, day, today, null);
      return { day, state };
    });
  }, [h, row.days, row.goal_days, row.due_today, periodMax, today]);

  const overMax = isMaxHabit(h) && !periodMax && todayCount > (h.count_target ?? 0);

  const queueStep = (next: number) => {
    const run = (val: number) => {
      stepInFlightRef.current = true;
      void onToggleCheck(h.id, today, countAchieved(h, val), val).finally(() => {
        stepInFlightRef.current = false;
        const queued = stepPendingRef.current;
        stepPendingRef.current = null;
        if (queued !== null) run(queued);
      });
    };
    if (stepInFlightRef.current) stepPendingRef.current = next;
    else run(next);
  };

  return (
    <div
      className={`mobile-habit${todayDone ? " is-done" : ""}${expanded ? " is-open" : ""}`}
      style={{ "--habit-color": color } as CSSProperties}
      data-testid={`mobile-habit-${h.id}`}
    >
      {/* 머리 영역(이름·잔디·여백 전체)이 하나의 펼침 버튼이다 — 눌림 영역을 겹쳐 깔고(.mobile-habit-hit), 완료·± 는 그 위의 별개 버튼이라 중첩 인터랙티브가 아니다. */}
      <div className="mobile-habit-head" ref={headRef}>
      <button
        type="button"
        className="mobile-habit-hit"
        data-testid={`habit-strip-${h.id}`}
        aria-expanded={expanded}
        aria-label={`${t("mobile.habit_12w_toggle", { title: h.title })}${offline ? "" : ` · ${t("mobileHabit.longpress_hint")}`}`}
        onClick={toggle}
        {...pressHold}
      />
      <div className="mobile-habit-top">
        <div className="mobile-habit-main">
          <span className="mobile-habit-glyph" aria-hidden="true">
            {h.icon || "✅"}
          </span>
          <span className="mobile-row-title">
            <span>{h.title}</span>
          </span>
        </div>


        {row.skipped_today ? (
          <button
            type="button"
            className="mobile-habit-check is-skipped"
            data-testid={`habit-unskip-${h.id}`}
            disabled={offline}
            aria-label={t("briefing.habit_skipped_aria", { title: h.title })}
            onClick={() => void onUnskip(h.id)}
          >
            <IconSkipForward size={20} aria-hidden="true" />
          </button>
        ) : counted ? (
          <div
            className={`mobile-habit-stepper${todayDone ? " is-done" : ""}${overMax ? " is-over" : ""}${isRest ? " is-rest" : ""}`}
            data-testid={`habit-stepper-${h.id}`}
          >
            <button
              type="button"
              aria-label={t("briefing.habit_count_dec_aria", { title: h.title })}
              disabled={offline || isRest || todayCount <= 0}
              onClick={() => queueStep(Math.max(0, todayCount - 1))}
            >
              <IconMinus size={20} aria-hidden="true" />
            </button>
            <b>{countProgressText(h, todayCount)}</b>
            <button
              type="button"
              aria-label={t("briefing.habit_count_inc_aria", { title: h.title })}
              disabled={offline || isRest || todayCount >= 99}
              onClick={() => queueStep(Math.min(99, todayCount + 1))}
            >
              <IconPlus size={20} aria-hidden="true" />
            </button>
          </div>
        ) : isRest ? (
          <button
            type="button"
            className="mobile-habit-check"
            disabled
            aria-label={t("briefing.habit_rest_aria", { title: h.title })}
          >
            <IconMoon size={20} aria-hidden="true" />
          </button>
        ) : (
          <button
            type="button"
            className={`mobile-habit-check${todayDone ? " is-done" : ""}`}
            data-testid={`habit-check-${h.id}`}
            disabled={offline}
            aria-pressed={todayDone}
            aria-label={t("briefing.habit_check_today_aria", { title: h.title })}
            onClick={() => void onToggleCheck(h.id, today, !todayDone)}
          >
            {todayDone ? <IconCheck size={22} aria-hidden="true" /> : <i aria-hidden="true" />}
          </button>
        )}
      </div>

      <div className="mobile-habit-strip" aria-hidden={expanded ? undefined : "true"}>
        <span className="mobile-habit-bars" aria-hidden="true">
          {stripCells.map((c) => (
            <i key={c.day} data-day={c.day} className={`is-${c.state}${c.day === today ? " is-today" : ""}`} />
          ))}
        </span>
        <span className="mobile-habit-pager">
          <button type="button" data-testid={`habit-prev-${h.id}`} aria-label={t("mobileHabit.grid_prev")} disabled={!expanded || (Boolean(startDay) && !!gridDays && gridDays[0] <= startDay)} onClick={() => setPage((p) => p + 1)}>‹</button>
          <b>{gridDays ? dayLabel(gridDays[gridDays.length - 1], uiLang, { year: "numeric", month: "long" }) : ""}</b>
          <button type="button" data-testid={`habit-next-${h.id}`} aria-label={t("mobileHabit.grid_next")} disabled={!expanded || page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>›</button>
        </span>
        {everOpened && (
          <div className="mobile-habit-acts">
            <button type="button" className="is-icon" data-testid={`habit-edit-${h.id}`} aria-label={t("mobileHabit.edit_btn")} title={t("mobileHabit.edit_btn")} disabled={!expanded || offline} onClick={onEdit}>
              <IconEdit size={20} aria-hidden="true" />
            </button>
            {!row.skipped_today && (
              <button type="button" className="is-icon is-sub" data-testid={`habit-skip-${h.id}`} aria-label={t("mobileHabit.skip_today")} title={t("mobileHabit.skip_today")} disabled={!expanded || offline || isRest || todayDone || todayCount > 0} onClick={() => void onSkipToday(h.id)}>
                <IconSkipForward size={20} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
        <svg className="mobile-icon mobile-icon--small mobile-habit-chev" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </div>
      </div>

      <div className="mobile-habit-exp" data-open={expanded} data-testid={`habit-exp-${h.id}`}>
        <div className="mobile-habit-exp-in" inert={!expanded}>
          {everOpened && (
            <div className="mobile-habit-exp-body">
              <HabitMonthGrid row={row} today={today} offline={offline} open={expanded} page={page} stripRects={stripRects} />
              <HabitStatChips row={row} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
});

function GoalRow({
  row,
  today,
  offline,
  onEdit,
}: {
  row: HabitWeekRow;
  today: string;
  offline: boolean;
  onEdit: () => void;
}) {
  const h = row.habit;
  const color = habitColorCss(h);
  const left = h.ends_on ? daysUntil(today, h.ends_on) : 0;
  const cells = h.ends_on ? ddayStripCells(habitStartDay(h) || today, today, h.ends_on) : null;
  const pressHold = useEditGesture(onEdit, h.title, !offline);

  return (
    <div
      className="mobile-habit"
      style={{ "--habit-color": color } as CSSProperties}
      data-testid={`mobile-goal-${h.id}`}
    >
      <div className="mobile-habit-top">
        <div className="mobile-habit-main" {...pressHold}>
          <span className="mobile-habit-glyph" aria-hidden="true">
            {h.icon || "📅"}
          </span>
          <span className="mobile-row-title">
            <span>{h.title}</span>
            {h.ends_on && <small>{h.ends_on}</small>}
          </span>
        </div>


        <span className={`mobile-dday${left < 0 ? " is-past" : ""}`}>{ddayBadgeText(left)}</span>
      </div>

      {cells && (
        <div className="mobile-habit-strip is-static" aria-hidden="true">
          {cells.map((c) => (
            <i key={c.day} className={`is-${c.state}`} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 습관 탭(W6, 목업 §31·§32·§43·§44·§49).
 * - 머리 줄: `오늘 n/m` (완료 수 강조, 쉬는 날·건너뛴 습관 제외) + 오른쪽 [보관함] · [＋]
 * - 오늘 습관 목록: 접힘 = 이름·잔디 한 줄·완료(수치형은 ±)만. 잔디 줄을 누르면 펼침(통계 칩·12×7 격자·[수정]·[오늘 건너뛰기]·[기록 고치기]),
 *   길게 누르기 = 값 고치기 모달(최근 7일·횟수 직접 입력), 정의 수정은 펼침 안 [수정](확정 후보 목업 2026-12-04)
 * - 목표(D-day) 카드(카드 제목은 틀 밖 §44)
 * - 보관함 하위 화면(`MobileHabitArchive`) · 추가/편집 시트(`MobileHabitSheet`)
 * - 오프라인: 빈 화면 대신 이유 안내 문구.
 */
export function MobileHabitsTab({ status }: { status: QueueStatus | null }) {
  const weekStart = useSettingsStore((s) => s.weekStart) === "monday" ? "monday" : "sunday";
  const now = useNow(60_000);
  const today = isoLocal(now);
  const offline = status?.reachable === false;

  const { status: loadStatus, week, reload, toggle } = useHabitWeek(today, weekStart, !offline);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [sheet, setSheet] = useState<{ habit: Habit | null; skippedToday?: boolean; isRestToday?: boolean } | null>(null);
  /** 값 고치기 모달 대상 — 롱프레스. 습관 id 만 들고 있어 목록이 다시 읽히면 최신 행을 쓴다. */
  const [valueId, setValueId] = useState<string | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [hintGone, setHintGone] = useState(hintSeen);
  const skipBusyRef = useRef<Set<string>>(new Set());
  const openValue = (id: string) => {
    // 길게 눌러 값 고치기를 한 번 겪으면 힌트는 접는다(기기별 — 설정 키 없이 localStorage).
    try { localStorage.setItem(EDIT_HINT_KEY, "1"); } catch { /* silent-ok: 힌트가 계속 보일 뿐 */ }
    setHintGone(true);
    setValueId(id);
  };
  const openSheet = (s: NonNullable<typeof sheet>) => setSheet(s);

  if (archiveOpen) {
    return (
      <MobileHabitArchive
        offline={offline}
        onBack={() => setArchiveOpen(false)}
      />
    );
  }

  const stats = week ? todayHabitStats(week) : { done: 0, total: 0 };
  const rows = week?.rows ?? [];
  const habits = rows.filter((r) => r.habit.kind !== "dday");
  const goals = rows.filter((r) => r.habit.kind === "dday");
  const valueRow = valueId ? habits.find((r) => r.habit.id === valueId) : undefined;

  const skipToday = async (habitId: string) => {
    if (skipBusyRef.current.has(habitId)) return;
    skipBusyRef.current.add(habitId);
    try {
      await setHabitSkip(habitId, today, true);
      notifyHabitsChanged();
    } catch {
      // silent-ok: call() 이 토스트를 띄웠다
    } finally {
      skipBusyRef.current.delete(habitId);
    }
  };

  const unskip = async (habitId: string) => {
    if (skipBusyRef.current.has(habitId)) return;
    skipBusyRef.current.add(habitId);
    try {
      await setHabitSkip(habitId, today, false);
      // useHabitWeek 가 habitListeners 를 구독하므로 notifyHabitsChanged 한 길로 캐시 무효화·재조회를 통일한다.
      notifyHabitsChanged();
    } catch {
      // silent-ok: call() 이 토스트를 띄웠다
    } finally {
      skipBusyRef.current.delete(habitId);
    }
  };

  return (
    <div className="mobile-habits-tab" data-testid="mobile-habits-tab">
      <header className="mobile-head">
        <h1 data-testid="habits-head-stats">
          {t("briefing.day_today")}{" "}
          <b className="mobile-head-n">{stats.done}</b>
          <span className="mobile-head-of">/{stats.total}</span>
        </h1>
        <button
          type="button"
          className="mobile-iconbtn"
          data-testid="habits-open-archive"
          aria-label={t("mobile.habit_archive_title")}
          onClick={() => setArchiveOpen(true)}
        >
          <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="4" width="18" height="4" rx="1" />
            <path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8" />
            <path d="M10 12h4" />
          </svg>
        </button>
        <button
          type="button"
          className="mobile-iconbtn"
          data-testid="habits-open-add"
          aria-label={t("settings.briefing_habit_add")}
          disabled={offline}
          onClick={() => setSheet({ habit: null })}
        >
          <svg className="mobile-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </header>

      <div className="mobile-scroll">
        {offline ? (
          <p className="mobile-hint" role="status" data-testid="habits-offline">
            {t("mobile.offline_habits_hint")}
          </p>
        ) : loadStatus === "error" && !week ? (
          <div className="mobile-void">
            <p>{t("briefing.load_failed")}</p>
            <button type="button" className="mobile-btn" onClick={reload}>
              {t("briefing.retry")}
            </button>
          </div>
        ) : loadStatus === "loading" && !week ? (
          <p className="mobile-hint">{t("briefing.loading")}</p>
        ) : habits.length === 0 && goals.length === 0 ? (
          <div className="mobile-void" data-testid="habits-empty">
            <p>{t("briefing.habits_empty")}</p>
            <button
              type="button"
              className="mobile-btn"
              data-primary=""
              onClick={() => setSheet({ habit: null })}
            >
              {t("settings.briefing_habit_add")}
            </button>
          </div>
        ) : (
          <>
            {habits.length > 0 && (
              <div className="mobile-box" data-testid="habits-list">
                {habits.map((row) => {
                  const todayCell = row.days.find((d) => d.day === today);
                  const isRestToday = !todayCell?.scheduled && !todayCell?.done;
                  return (
                    <HabitRow
                      key={row.habit.id}
                      row={row}
                      today={today}
                      offline={offline}
                      expanded={expandedId === row.habit.id}
                      onToggleExpand={() =>
                        setExpandedId((prev) => (prev === row.habit.id ? null : row.habit.id))
                      }
                      onToggleCheck={toggle}
                      onUnskip={unskip}
                      onSkipToday={skipToday}
                      onEditValue={() => openValue(row.habit.id)}
                      onEdit={() =>
                        openSheet({
                          habit: row.habit,
                          skippedToday: row.skipped_today,
                          isRestToday,
                        })
                      }
                    />
                  );
                })}
              </div>
            )}
            {!hintGone && !offline && (
              <p className="mobile-hint" data-testid="habits-edit-hint">
                {t("mobileHabit.longpress_hint")}
              </p>
            )}

            {goals.length > 0 && (
              <>
                <h2 className="mobile-box-title" data-testid="goals-section-title">
                  {t("briefing.goals_section")}
                </h2>
                <div className="mobile-box" data-testid="goals-list">
                  {goals.map((row) => (
                    <GoalRow
                      key={row.habit.id}
                      row={row}
                      today={today}
                      offline={offline}
                      onEdit={() => openSheet({ habit: row.habit })}
                    />
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>

      {valueRow && (
        <MobileHabitValueModal row={valueRow} today={today} onClose={() => setValueId(null)} />
      )}

      {sheet && (
        <MobileHabitSheet
          habit={sheet.habit}
          skippedToday={sheet.skippedToday}
          isRestToday={sheet.isRestToday}
          today={today}
          onClose={() => setSheet(null)}
        />
      )}
    </div>
  );
}
