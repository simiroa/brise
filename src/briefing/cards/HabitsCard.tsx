import {
  Fragment,
  Suspense,
  useCallback,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { t } from "../../i18n/t";
import { habitColorCss } from "../../lib/ui";
import { useSettingsStore } from "../../stores/settings";
import type { Habit, HabitHistoryDay, HabitWeek } from "../../lib/commands.gen";
import { useBriefReadOnly } from "../openNote";
import { beginLongPress, cancelLongPress, consumeLongPress } from "../../lib/longPress";
import { HabitForm } from "../../lazySurfaces";
import { preloadIntentProps } from "../../lib/lazyPreload";
import {
  dayAfter,
  daysUntil,
  ddayBadgeText,
  habitStripRange,
  owedToday,
  todayHabitStats,
  useHabitRange,
  type LoadStatus,
} from "../hooks/useBriefingData";
import { IconCaret, IconCheck, IconFlame, IconPlus } from "../../components/icons";
import { CardShell, CardStatus } from "./CardShell";
import { dayFormatter, ddayStripCells, goalStripCells, habitCellState, habitStartDay, periodMaxStripCells, type DayFmt, type HabitCellState } from "./habitCells";
import { HabitGlyph, HabitStripView } from "./HabitRowPreview";
import { countAchieved, countCellState, countGoalText, countProgressText, countTip, isCountHabit, isMaxHabit, isPeriodMax } from "./habitCount";

type Row = HabitWeek["rows"][number];
/** 체크형 = (습관, 날, 체크 여부). 횟수형 = 네 번째 count(그날 횟수 절대값)를 더 주고, done 은 그 횟수의 달성 여부(낙관적 갱신용 — 판정은 서버). */
export type HabitToggle = (habitId: string, day: string, done: boolean, count?: number) => Promise<void>;
/**
 * "+ 습관 추가" — 카드 안 인라인 입력은 폐지(F3). 설정 창으로 보내지 않고 브리핑 창 안에서 습관 폼(HabitForm, 지연 로드)을 모달로 연다
 * (아이콘·이름·목표를 한 번에). 목록 끝 줄과 빈 상태 문구가 같은 이 버튼을 쓴다.
 */
const habitFormIntent = preloadIntentProps(HabitForm);
function AddHabitButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className="brf-link-btn brf-habit-add-btn"
      data-testid="brf-habit-add"
      title={t("briefing.habit_add_placeholder")}
      onClick={onClick}
      {...habitFormIntent}
    >
      <IconPlus size={12} aria-hidden />
      {t("briefing.action_add_habit")}
    </button>
  );
}

/** 오늘 칸 체크(작은 네모) — 저녁 정리의 남은 습관 목록용. 오늘 해당 요일이 아니면 비활성. 낙관적 체크·롤백은 useHabitWeek 가 갖는다. */
function TodayCheck({ row, today, toggle }: { row: Row; today: string; toggle: HabitToggle }) {
  const d = row.days.find((x) => x.day === today);
  return (
    <button
      type="button"
      className={`brf-habit-box${d?.done ? " is-done" : ""}`}
      data-testid="brf-habit-today"
      aria-pressed={!!d?.done}
      aria-label={t("briefing.habit_check_today_aria", { title: row.habit.title })}
      disabled={!d || (!d.scheduled && !d.done)}
      onClick={() =>
        d && (isCountHabit(row.habit) ? void toggle(row.habit.id, d.day, countAchieved(row.habit, d.count + 1), d.count + 1) : void toggle(row.habit.id, d.day, !d.done))
      }
    >
      {d?.done && <IconCheck size={12} strokeWidth={2} aria-hidden />}
    </button>
  );
}

/** 주 N회·월 N회 목표 습관인가 — 서버 계약상 둘은 배타라 한쪽만 값이 있다. */
const goalOf = (r: Row): { n: number; unit: "week" | "month" } | null =>
  r.habit.target_per_week != null ? { n: r.habit.target_per_week, unit: "week" } : r.habit.target_per_month != null ? { n: r.habit.target_per_month, unit: "month" } : null;

/** 목표 습관이면 "오늘 갚아야 하는가"(due_today), 아니면 null — habitCellState 의 goalDue. */
const goalDueOf = (r: Row): boolean | null => (goalOf(r) ? r.due_today : null);

/** 오늘 칸의 상태 — 오른쪽 체크 버튼의 모양(완료/쉬는 날/열림)을 정한다. */
function todayStateOf(row: Row, today: string): HabitCellState {
  const d = row.days.find((x) => x.day === today);
  return d ? habitCellState(d.scheduled, d.done, d.day, today, goalDueOf(row)) : "off";
}

/** 오늘 기준 정렬 순위 — 0 할 것(열림·놓침) · 1 해도 되는 날(덤·여유·예정) · 2 쉬는 날 · 3 오늘 끝냄. */
const TODAY_RANK: Record<HabitCellState, number> = { open: 0, missed: 0, free: 1, spare: 1, upcoming: 1, off: 2, done: 3 };
function sortByToday(rows: Row[], today: string): Row[] {
  return rows
    .map((row, i) => ({ row, i, rank: TODAY_RANK[todayStateOf(row, today)] }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.row);
}

/** 카드 캡션(H4·F5) — 주/월 N회 목표 진행("이번 주 2/3"·"이번 달 1/2", 채우면 met)과 기한("D-12", 마지막 날 D-0). 둘 다 없으면 null. */
function habitCaption(row: Row, today: string): { goal: string | null; met: boolean; over?: boolean; deadline: string | null } | null {
  const left0 = row.habit.ends_on ? daysUntil(today, row.habit.ends_on) : null;
  if (isPeriodMax(row.habit)) {
    // 기간 상한형 — "이번 주 2/3 이하"(한도 안이면 met, 넘으면 over), 기한이 있으면 D-n 도.
    const n = row.habit.count_target ?? 0;
    const goal = t(row.habit.count_period === "month" ? "briefing.habit_goal_month_max" : "briefing.habit_goal_week_max", { done: row.goal_done, n });
    const deadline = left0 == null || left0 < 0 ? null : t(left0 === 0 ? "briefing.habit_deadline_today" : "briefing.habit_deadline", { n: left0 });
    return { goal, met: row.goal_done <= n, over: row.goal_done > n, deadline };
  }
  if (isCountHabit(row.habit)) {
    // 횟수형 — "하루 8잔 이상 · 오늘 5/8잔" (달성이면 met), 기한이 있으면 D-n 도.
    const d = row.days.find((x) => x.day === today);
    const goal = `${countGoalText(row.habit)} · ${t("briefing.habit_count_today", { progress: countProgressText(row.habit, d?.count ?? 0) })}`;
    const deadline = left0 == null || left0 < 0 ? null : t(left0 === 0 ? "briefing.habit_deadline_today" : "briefing.habit_deadline", { n: left0 });
    return { goal, met: !!d?.done, deadline };
  }
  const g = goalOf(row);
  const n = g?.n ?? null;
  const goal = g ? t(g.unit === "month" ? "briefing.habit_goal_month" : "briefing.habit_goal_week", { done: row.goal_done, n: g.n }) : null;
  const left = row.habit.ends_on ? daysUntil(today, row.habit.ends_on) : null;
  const deadline = left == null || left < 0 ? null : t(left === 0 ? "briefing.habit_deadline_today" : "briefing.habit_deadline", { n: left });
  return goal || deadline ? { goal, met: n != null && row.goal_done >= n, deadline } : null;
}
type Caption = NonNullable<ReturnType<typeof habitCaption>>;

/** 평생 달성률 — 해야 하는 날이 아직 없으면 null(— 로 그린다). 툴팁은 분자/분모. */
const ratePct = (r: Row) => (r.lifetime_rate == null ? "—" : `${Math.round(r.lifetime_rate * 100)}%`);
const rateTitle = (r: Row) =>
  r.lifetime_rate == null ? t("briefing.habit_rate_empty") : t("briefing.habit_rate_title", { done: r.lifetime_done, due: r.lifetime_due });

/** 번역된 D-day 문구("D-9" · "9d left" · "J-9")에서 숫자만 크게 — 앞뒤 글자는 작게. 숫자가 문구에 없으면 그대로. */
function DdayNumber({ text, n }: { text: string; n: number }) {
  const num = String(n);
  const at = text.indexOf(num);
  if (at < 0) return <>{text}</>;
  return (
    <>
      {at > 0 && <span className="brf-dday-pre">{text.slice(0, at)}</span>}
      <span className="brf-dday-num">{num}</span>
      {at + num.length < text.length && <span className="brf-dday-pre">{text.slice(at + num.length)}</span>}
    </>
  );
}

/**
 * 완료 버튼에 싣는 성과 한 마디(오너 2026-11-09) — 주·월 목표 습관은 목표 진행("이번 주 2/3"), 일간 습관은 2일 이상 연속이면 "3일 연속".
 * 없으면 null(버튼은 "완료"). 버튼에 실은 숫자는 제목 아래 줄에서 뺀다(같은 숫자를 두 번 보이지 않게 — statParts/HabitSub 의 omit).
 */
function doneLabelOf(row: Row, caption: Caption | null): { label: string; omit: "goal" | "streak" } | null {
  if (caption?.goal) return { label: caption.goal, omit: "goal" };
  if (!goalOf(row) && row.streak >= 2) return { label: t("briefing.habit_streak", { n: row.streak }), omit: "streak" };
  return null;
}

/** 🔥 연속 + 평생 달성률 — 목표 습관의 스트릭 단위는 일이 아니라 "목표를 채운 주/달". `omitStreak` = 완료 버튼이 연속을 이미 보여 줄 때. */
function statParts(row: Row, omitStreak = false): ReactNode[] {
  const unit = goalOf(row)?.unit ?? null;
  const out: ReactNode[] = [];
  if (!omitStreak && row.streak >= (unit ? 1 : 2)) {
    out.push(
      <span
        key="streak"
        className="brf-habit-streak"
        title={t(unit === "month" ? "briefing.habit_streak_months" : unit ? "briefing.habit_streak_weeks" : "briefing.habit_streak", { n: row.streak })}
        data-testid="brf-habit-streak"
      >
        <IconFlame size={11} aria-hidden />
        {unit ? t(unit === "month" ? "briefing.habit_streak_months_short" : "briefing.habit_streak_weeks_short", { n: row.streak }) : row.streak}
      </span>,
    );
  }
  out.push(
    <span key="rate" className="brf-habit-rate" title={rateTitle(row)} data-testid="brf-habit-rate">
      {ratePct(row)}
    </span>,
  );
  return out;
}

const joinDot = (parts: ReactNode[]) => parts.map((p, i) => <Fragment key={i}>{i > 0 && " · "}{p}</Fragment>);

/** 제목 아래 한 줄 — 목표 진행 · 기한 (+ extra: 연속·달성률). 보일 것이 없으면 아무것도 그리지 않는다. */
function HabitSub({ caption, extra = [], omitGoal = false }: { caption: Caption | null; extra?: ReactNode[]; omitGoal?: boolean }) {
  const parts: ReactNode[] = [];
  if (caption?.goal && !omitGoal)
    parts.push(
      <span className={caption.over ? "is-over" : caption.met ? "is-met" : undefined} data-met={caption.met ? "1" : undefined} data-over={caption.over ? "1" : undefined} data-testid="brf-habit-goal">
        {caption.goal}
      </span>,
    );
  if (caption?.deadline) parts.push(<span data-testid="brf-habit-deadline">{caption.deadline}</span>);
  parts.push(...extra);
  if (parts.length === 0) return null;
  return (
    <span className="brf-habit-sub" data-testid="brf-habit-sub">
      {joinDot(parts)}
    </span>
  );
}

/**
 * 오늘 체크 버튼 — 카드에서 오늘을 누르는 곳은 이것 하나. 완료 = 습관 색 채움 + ✓ "완료", 열림 = 습관 색 윤곽 "체크",
 * 오늘이 쉬는 요일이면 눌리지 않는다 "쉬는 날"(주 목표를 이미 채웠어도 체크할 수 있는 날(free)이면 덤 체크가 되니 그대로 둔다).
 */
function TodayButton({ row, today, toggle, doneLabel }: { row: Row; today: string; toggle: HabitToggle; doneLabel: string | null }) {
  const d = row.days.find((x) => x.day === today);
  const state = todayStateOf(row, today);
  const rest = state === "off";
  const done = state === "done";
  return (
    <button
      type="button"
      className={`brf-habit-check${done ? " is-done" : ""}`}
      data-testid="brf-habit-card-toggle"
      aria-pressed={done}
      aria-label={t(rest ? "briefing.habit_rest_aria" : "briefing.habit_check_today_aria", { title: row.habit.title })}
      disabled={rest}
      onClick={() => d && void toggle(row.habit.id, d.day, !d.done)}
    >
      <span className="brf-habit-check-mark" aria-hidden>{done && <IconCheck size={10} strokeWidth={2.6} />}</span>
      {rest ? t("briefing.habit_btn_rest") : done ? (doneLabel ?? t("briefing.habit_btn_done")) : t("briefing.habit_btn_check")}
    </button>
  );
}

/**
 * 횟수형 스테퍼 [−] 5/8잔 [+] — 체크 칩과 같은 자리. 오늘 해당 요일이 아니면 둘 다 막힌다. 이하 습관이 목표를 넘으면 위험색.
 * 같은 낙관적 길(toggleBoth)로 count 절대값을 보낸다. data-no-press: 이 영역에서 시작한 누름은 행 길게 누르기를 세지 않는다.
 */
function CountStepper({ row, today, toggle }: { row: Row; today: string; toggle: HabitToggle }) {
  const { habit } = row;
  const d = row.days.find((x) => x.day === today);
  const count = d?.count ?? 0;
  const rest = !d || (!d.scheduled && !d.done && count === 0);
  const periodMax = isPeriodMax(habit);
  // 기간 상한형은 값 자리에 이번 기간 합계/한도("2/3잔")를, 한도를 넘으면 경고색 — 하루 판정이 없다. 보통형은 그날 횟수 기준.
  const over = periodMax ? row.goal_done > (habit.count_target ?? 0) : isMaxHabit(habit) && count > (habit.count_target ?? 0);
  const valueText = periodMax ? countProgressText(habit, row.goal_done) : countProgressText(habit, count);
  const step = (next: number) => d && void toggle(habit.id, d.day, countAchieved(habit, next), next);
  return (
    <span className={`brf-habit-stepper${(periodMax ? !over : d?.done) ? " is-done" : ""}${over ? " is-over" : ""}${rest ? " is-rest" : ""}`} data-testid="brf-habit-stepper" data-no-press title={over ? t("briefing.habit_count_over") : undefined}>
      <button
        type="button"
        className="brf-habit-stepper-btn"
        data-testid="brf-count-dec"
        aria-label={t("briefing.habit_count_dec_aria", { title: habit.title })}
        disabled={rest || count <= 0}
        onClick={() => step(count - 1)}
      >
        −
      </button>
      <span className="brf-habit-stepper-value" data-testid="brf-count-value">
        {valueText}
      </span>
      <button
        type="button"
        className="brf-habit-stepper-btn"
        data-testid="brf-count-inc"
        aria-label={t("briefing.habit_count_inc_aria", { title: habit.title })}
        disabled={rest || count >= 999}
        onClick={() => step(count + 1)}
      >
        +
      </button>
    </span>
  );
}

/** 기록 한 날 → 칸 상태. 기록에 없는 날(생성 전 등)은 해당 없음(off), 오늘 뒤는 upcoming. */
const cellStateOf = (d: HabitHistoryDay | undefined, day: string, today: string, goalDue: boolean | null) =>
  habitCellState(!!d && d.scheduled > 0, !!d && d.done > 0, day, today, goalDue);

/**
 * 한 습관의 [from, to] 기록 + 체크 길. 칸/버튼 어느 쪽을 눌러도 기록을 낙관적으로 바꾸고 → 부모의 toggle(주간·합산 갱신, 실패 시 스스로 롤백)
 * → 끝나면 서버 값으로 다시 읽는다. toggle 은 실패를 던지지 않으므로 이 기록의 롤백도 "성공 여부와 무관한 재조회"가 한다.
 */
function useRangeToggle(habitId: string, from: string, to: string, today: string, toggle: HabitToggle, enabled = true) {
  const { status, history, reload, patchDay } = useHabitRange(habitId, from, to, today, enabled);
  const toggleBoth: HabitToggle = useCallback(
    async (id, day, done, count) => {
      patchDay(day, done, count);
      await (count === undefined ? toggle(id, day, done) : toggle(id, day, done, count));
      reload();
    },
    [patchDay, toggle, reload],
  );
  const byDay = useMemo(() => new Map((history?.days ?? []).map((d) => [d.day, d])), [history]);
  return { status, history, reload, toggleBoth, byDay };
}

/** 길게 누르기 시간 — 오너 결정 250ms(2026-11-05, 500→250). 움직임 허용은 6px(그 이상 움직이면 스크롤·드래그로 보고 취소). */
const LONG_PRESS_MS = 250;
const LONG_PRESS_SLOP_PX = 6;

/**
 * 행 제스처 한 벌(습관 줄·D-day 줄 공용) — 행 배경 길게 누르기(250ms)·우클릭·행에서 Enter = onEdit. 칩/배지(버튼)에서 시작한 누름은 세지 않는다.
 * 누르는 동안 data-pressing(진행감), 발동하면 data-fired(펄스, 200ms 뒤 내림) — 규칙은 habitRow.css. 타이머·발동 플래그는 lib/longPress.ts 한 벌.
 */
function useRowGesture(onEdit: () => void, title: string) {
  const readOnly = useBriefReadOnly(); // 폰(W8·W11): 편집 폼이 없으므로 제스처·힌트·포커스 표적도 없다
  const start = useRef<{ x: number; y: number } | null>(null);
  const [pressing, setPressing] = useState(false);
  const [fired, setFired] = useState(false);
  const release = () => {
    cancelLongPress();
    setPressing(false);
  };
  const hint = readOnly ? "" : t("briefing.habit_longpress_hint");
  const props = readOnly ? {} : {
    "data-pressing": pressing ? "1" : undefined,
    "data-fired": fired ? "1" : undefined,
    role: "group",
    tabIndex: 0,
    "aria-label": `${title} — ${hint}`,
    "aria-keyshortcuts": "Enter",
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0 || (e.target as Element).closest("button, [data-no-press]")) return;
      start.current = { x: e.clientX, y: e.clientY };
      setPressing(true);
      beginLongPress(
        () => {
          setPressing(false);
          setFired(true);
          window.setTimeout(() => setFired(false), 200); // 펄스(--dur-med 160ms)가 끝나면 내린다
          onEdit();
        },
        LONG_PRESS_MS,
        e,
      );
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const s0 = start.current;
      if (s0 && Math.hypot(e.clientX - s0.x, e.clientY - s0.y) > LONG_PRESS_SLOP_PX) release();
    },
    onPointerUp: release,
    onPointerCancel: release,
    onPointerLeave: release,
    onClickCapture: (e: ReactMouseEvent<HTMLElement>) => {
      if (consumeLongPress()) e.stopPropagation(); // 길게 눌러 모달이 떴으면 뒤따르는 click 은 삼킨다
    },
    onContextMenu: (e: ReactMouseEvent<HTMLElement>) => {
      e.preventDefault();
      onEdit();
    },
    onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
      if (e.key === "Enter" && e.target === e.currentTarget) {
        e.preventDefault();
        onEdit();
      }
    },
  };
  return { props, hint };
}

/**
 * D-day 줄 — 체크도 잔디도 없다: 표지 · 제목 · 목표일(M/D) | 오른쪽 배지(D-12 · 당일 D-day · 지난 뒤 7일까지 D+m · 그 뒤 흐린 "지남").
 * 길게 누르기 편집은 습관 줄과 같다.
 */
function DdayCard({ row, today, fmt, onEdit }: { row: Row; today: string; fmt: DayFmt; onEdit: () => void }) {
  const { habit } = row;
  const gesture = useRowGesture(onEdit, habit.title);
  const left = habit.ends_on ? daysUntil(today, habit.ends_on) : null;
  const past = left != null && left < -7;
  // 진행 띠 — 시작일(starts_on ?? 만든 날, 습관과 같은 규칙)부터 목표일까지. 기간이 하루도 안 되면 띠 없음(D7·D15).
  const cells = habit.ends_on ? ddayStripCells(habitStartDay(habit), today, habit.ends_on) : null;
  return (
    <li
      className="brf-habit-card is-dday"
      style={{ "--habit-color": habitColorCss(habit), "--press-ms": `${LONG_PRESS_MS}ms` } as CSSProperties}
      data-testid="brf-dday-card"
      {...gesture.props}
    >
      <div className="brf-habit-top">
        <div className="brf-habit-expand" title={gesture.hint}>
          <HabitGlyph icon={habit.icon} />
          <span className="brf-habit-info">
            <span className="brf-habit-card-title">{habit.title}</span>
            {habit.ends_on && (
              <span className="brf-habit-sub" data-testid="brf-habit-sub">
                {fmt(habit.ends_on).date}
              </span>
            )}
          </span>
        </div>
        {left != null && (
          <span
            className={`brf-habit-badge brf-dday${past ? " is-past" : ""}`}
            data-testid="brf-dday-badge"
            aria-label={ddayBadgeText(left)}
          >
            {left > 0 ? <DdayNumber text={ddayBadgeText(left)} n={left} /> : ddayBadgeText(left)}
          </span>
        )}
      </div>
      {cells && (
        <HabitStripView
          cells={cells.map((c) => ({ ...c, tip: t(c.state === "done" ? "briefing.dday_cell_elapsed" : "briefing.dday_cell_left") }))}
          today={today}
          fmt={fmt}
        />
      )}
    </li>
  );
}

/**
 * 습관 한 줄 카드 — [표지 · 제목 · 캡션(목표·기한·🔥·달성률) | 체크 칩] 아래 기간 잔디(보기 전용, 호버 팝·툴팁).
 * 오늘을 누르는 곳은 오른쪽 체크 칩뿐. 행 배경을 길게 누르면(250ms) 그 습관의 편집 모달이 열린다 — 키보드(Enter)·우클릭도 같은 길.
 * 칩(버튼)에서 시작한 누름은 세지 않는다. 잔디 칸 호버는 pointerdown 이 없어 영향받지 않는다.
 * 타이머·발동 플래그는 lib/longPress.ts 한 벌을 쓴다.
 */
function HabitCard({ row, today, toggle, fmt, onEdit }: { row: Row; today: string; toggle: HabitToggle; fmt: DayFmt; onEdit: () => void }) {
  const { habit } = row;
  const created = habitStartDay(habit) || null; // 유효 시작일(starts_on ?? 만든 날) — 이 날 이전 칸은 없다
  const { from, to } = useMemo(() => habitStripRange(today, habit.ends_on, created), [today, habit.ends_on, created]);
  const goalDue = goalDueOf(row);
  const state = todayStateOf(row, today);
  const counting = isCountHabit(habit);
  // 주/월 N회 목표 습관 = 롤링 30일이 아니라 그 기간(이번 주 7칸 · 이번 달 전체) — 캡션("이번 주 2/3")과 같은 기간. 기한이 더 짧으면 기존 규칙.
  const g = goalOf(row);
  const periodCells = useMemo(
    () => (!counting && g ? goalStripCells({ n: g.n, unit: g.unit, endsOn: habit.ends_on, days: row.goal_days, due: row.due_today }, today) : null),
    [counting, g?.n, g?.unit, habit.ends_on, row.goal_days, row.due_today, today],
  );
  const maxCells = useMemo(
    () => (isPeriodMax(habit) && row.goal_days.length > 0 ? periodMaxStripCells({ n: habit.count_target ?? 0, unit: habit.count_period === "month" ? "month" : "week", days: row.goal_days, countUnit: habit.count_unit ?? "" }, today) : null),
    [habit, row.goal_days, today],
  );
  const { toggleBoth, byDay } = useRangeToggle(habit.id, from, to, today, toggle, !periodCells && !maxCells);
  const rollingCells = useMemo(
    () =>
      Array.from({ length: daysUntil(from, to) + 1 }, (_, i) => dayAfter(from, i)).map((day) => {
        if (!counting) return { day, state: cellStateOf(byDay.get(day), day, today, goalDue) };
        const d = byDay.get(day);
        const c = countCellState(habit, d, day, today);
        return { day, state: c.state, fill: c.fill, tip: countTip(habit, d, c.state) ?? undefined };
      }),
    [from, to, byDay, today, goalDue, counting, habit],
  );
  const cells = maxCells ?? periodCells ?? rollingCells;
  const gesture = useRowGesture(onEdit, habit.title);
  const caption = habitCaption(row, today);
  // 완료 버튼의 성과 한 마디 — 체크형이고 오늘 완료일 때만(횟수형 스테퍼는 값 칸이 이미 숫자다).
  const showDone = !counting && state === "done" ? doneLabelOf(row, caption) : null;
  return (
    <li
      className={`brf-habit-card${state === "done" && !isPeriodMax(habit) ? " is-done" : ""}${state === "off" ? " is-rest" : ""}`}
      style={{ "--habit-color": habitColorCss(habit), "--press-ms": `${LONG_PRESS_MS}ms` } as CSSProperties}
      data-testid="brf-habit-card"
      {...gesture.props}
    >
      <div className="brf-habit-top">
        <div className="brf-habit-expand" title={gesture.hint}>
          <HabitGlyph icon={habit.icon} />
          <span className="brf-habit-info">
            <span className="brf-habit-card-title">{habit.title}</span>
            <HabitSub caption={caption} extra={statParts(row, showDone?.omit === "streak")} omitGoal={showDone?.omit === "goal"} />
          </span>
        </div>
        {counting ? <CountStepper row={row} today={today} toggle={toggleBoth} /> : <TodayButton row={row} today={today} toggle={toggleBoth} doneLabel={showDone?.label ?? null} />}
      </div>
      <HabitStripView cells={cells} today={today} fmt={fmt} />
    </li>
  );
}

/**
 * 습관 — 한 줄 카드 목록(GRILL-2026-11-03): 습관마다 가로 한 줄(표지·제목·캡션 | 오늘 체크 버튼 + 아래 기간 잔디), 끝에 "+ 습관 추가" 줄.
 * 행 배경을 길게 누르면(우클릭·Enter 도) 편집 모달 — 지난 날 기록 고치기는 그 모달의 달력에서 한다. `collapsible` = 좁은 창(§3.2) — 머리 한 줄(n/m)만 보이고 눌러 펼친다.
 */
export function HabitsCard({
  week,
  status,
  reload,
  toggle,
  collapsible = false,
  onHabitSaved,
}: {
  week: HabitWeek | null;
  status: LoadStatus;
  reload: () => void;
  toggle: HabitToggle;
  collapsible?: boolean;
  /** 폼에서 습관을 저장한 뒤 — 부모가 habit: 캐시를 비우고 주간·히스토리를 다시 읽는다. */
  onHabitSaved?: () => void | Promise<void>;
}) {
  const uiLang = useSettingsStore((s) => s.uiLang);
  const readOnly = useBriefReadOnly(); // 폰(W8): 체크·보기만 — 추가/수정 폼·설정 톱니 없음
  const fmt = useMemo(() => dayFormatter(uiLang), [uiLang]);
  const [open, setOpen] = useState(false);
  // 습관 폼(지연 로드 모달) — habit null = 추가, 값 = 그 습관 수정(행 길게 누르기·우클릭·Enter).
  const [formFor, setFormFor] = useState<{ habit: Habit | null } | null>(null);
  const expanded = !collapsible || open;
  const goalRows = week ? week.rows.filter((r) => r.habit.kind === "dday") : [];
  // 오늘 할 것이 위, 오늘 끝낸 것은 아래(오너 2026-11-09) — 같은 묶음 안에서는 원래 순서(position) 그대로(안정 정렬).
  const habitRows = week ? sortByToday(week.rows.filter((r) => r.habit.kind !== "dday"), week.today) : [];
  const stats = week ? todayHabitStats(week) : null;
  const summary = stats && stats.total > 0 ? t("briefing.habits_done", { done: stats.done, total: stats.total }) : undefined;
  const head = collapsible ? (
    <button
      type="button"
      className="brf-card-head brf-collapse-head"
      aria-expanded={open}
      data-testid="brf-habits-toggle"
      onClick={() => setOpen((v) => !v)}
    >
      <h2 className="brf-card-title">{t("briefing.habits_title")}</h2>
      <span className="brf-card-aside">
        {summary}
        <IconCaret dir={open ? "up" : "down"} size={14} />
      </span>
    </button>
  ) : undefined;
  return (
    <>
    <CardShell
      testId="brf-habits"
      className="brf-habits"
      scroll
      status={status}
      title={t("briefing.habits_title")}
      aside={summary}
      gear={readOnly ? undefined : { target: "habits_list", labelKey: "briefing.gear_habits" }}
      head={head}
    >
      {expanded &&
        (!week ? (
          <CardStatus status={status} onRetry={reload} />
        ) : week.rows.length === 0 ? (
          <div className="brf-state" data-testid="brf-habits-empty">
            <span>{t("briefing.habits_empty")}</span>
            {!readOnly && <AddHabitButton onClick={() => setFormFor({ habit: null })} />}
          </div>
        ) : (
          <>
            {/* 한 프레임 안에 두 구역(PLAN-2026-11-08-brief-tab D4·D8) — 목표(D-day)가 있으면 위에 "목표", 아래에 "습관". 같은 카드 양식. */}
            <div className="brf-habit-sections">
              {goalRows.length > 0 && (
                <section className="brf-habit-section" aria-label={t("briefing.goals_section")} data-testid="brf-goals-section">
                  <h3 className="brf-habit-section-title">{t("briefing.goals_section")}</h3>
                  <ul className="brf-habit-grid" data-testid="brf-goal-grid">
                    {goalRows.map((row) => (
                      <DdayCard key={row.habit.id} row={row} today={week.today} fmt={fmt} onEdit={() => !readOnly && setFormFor({ habit: row.habit })} />
                    ))}
                  </ul>
                </section>
              )}
              <section className="brf-habit-section" data-testid="brf-habits-section">
                {goalRows.length > 0 && <h3 className="brf-habit-section-title">{t("briefing.habits_section")}</h3>}
                <ul className="brf-habit-grid" data-testid="brf-habit-grid">
                  {habitRows.map((row) => (
                    <HabitCard key={row.habit.id} row={row} today={week.today} toggle={toggle} fmt={fmt} onEdit={() => !readOnly && setFormFor({ habit: row.habit })} />
                  ))}
                  {!readOnly && (
                    <li className="brf-habit-add-tile">
                      <AddHabitButton onClick={() => setFormFor({ habit: null })} />
                    </li>
                  )}
                </ul>
              </section>
            </div>
          </>
        ))}
    </CardShell>
    {formFor && (
      <Suspense fallback={null}>
        <HabitForm key={formFor.habit?.id ?? "new"} habit={formFor.habit} onClose={() => setFormFor(null)} onSaved={async () => void (await onHabitSaved?.())} />
      </Suspense>
    )}
    </>
  );
}

/** 저녁 "오늘 정리"의 남은 습관 — 오늘 갚아야 하는데 아직 안 한 것만, 그 자리에서 체크한다. */
export function RemainingHabits({ week, toggle }: { week: HabitWeek; toggle: HabitToggle }) {
  // 오늘 갚아야 하는 습관(owedToday — n/m 머리·넛지와 같은 판정) 중 아직 안 한 것
  const rows = owedToday(week).filter((o) => !o.done && !isMaxHabit(o.row.habit)).map((o) => o.row); // 이하 습관은 기본이 달성 — 저녁에 갚을 몫이 아니다
  if (rows.length === 0) return null; // 다 했으면 칸 없음 — 축하 문구는 두지 않는다(오너 2026-11-09)
  return (
    <ul className="brf-habit-list" data-testid="brf-recap-habits">
      {rows.map((row) => (
        <li key={row.habit.id} className="brf-habit-row">
          <TodayCheck row={row} today={week.today} toggle={toggle} />
          <span className="brf-habit-title">{row.habit.title}</span>
        </li>
      ))}
    </ul>
  );
}
