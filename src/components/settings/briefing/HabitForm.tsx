import { Suspense, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { call, emitNotice } from "../../../lib/invoke";
import { invalidate } from "../../../briefing/requestCache";
import { t } from "../../../i18n/t";
import { FORM_MODAL_WIDTH, FormError, FormFooter, FormGrid, FormRow, FormSpan } from "../FormField";
import { SegmentedControl } from "../../common/SegmentedControl";
import "./habitForm.css";
import { ModalShell } from "../../ModalShell";
import { DateCalendarButton } from "../../common/DateField";
import { Stepper } from "../../common/Stepper";
import { ReminderField } from "../../common/ReminderField";
import { FolderColorPresets } from "../../leftpanel/FolderColorPresets";
import { PromptDialog } from "../../PromptDialog";
import { addDaysIso, toIsoDateLocal, weekdayShortLabels } from "../../home/dateFmt";
import { useSettingsStore } from "../../../stores/settings";
import "../../../styles/emoji.css";
import { EmojiGrid } from "../../../lazySurfaces";
import { preloadIntentProps } from "../../../lib/lazyPreload";
import { HabitHistoryCalendar } from "./HabitHistoryCalendar";
import { HabitRowPreview } from "../../../briefing/cards/HabitRowPreview";
import { dayFormatter, habitStartDay } from "../../../briefing/cards/habitCells";
import { countGoalText } from "../../../briefing/cards/habitCount";
import { dayAfter, daysUntil, ddayBadgeText, monthBounds, weekBounds } from "../../../briefing/hooks/useBriefingData";
import { habitColorCss, habitHue, popoverRoot, useDismiss, useMenuPos } from "../../../lib/ui";
import type { Habit } from "../../../lib/commands.gen";

/**
 * 습관 추가·수정 폼(3줄, GRILL-2026-11-03 F3·Pass 4) — HabitsEditor 의 목록·순서·삭제와 책임을 갈랐다: 여기는 폼 상태·검증·저장만 갖는다.
 * 아이콘 팝오버(이모지 + 색 견본) · 제목 · 🔔 알림 / 목표 한 문장 + 요일 칩 / 기한 칩 · 저장. 만들 때는 맨 위에 카드 한 줄 미리보기, 수정할 때는 아래에 기록 달력.
 * 저장이 끝나면 부모의 onSaved(목록 다시 읽기) 후 닫는다.
 */

/** weekday_mask: 비트0=월..비트6=일 고정(사용자 weekStart 와 무관). 기본 = 매일. */
export const ALL_DAYS = 0b1111111;

/** 체크 주기 — daily 일간 · week 주간 · month 월간. */
type Cycle = "daily" | "week" | "month";
/** 완료 조건 방향 — min 이상 · max 이하(상한). */
type Dir = "min" | "max";
/** 목표 유형 — 체크 | D-day 두 개뿐. */
type KindSel = "check" | "dday";
type PeriodSel = "none" | "set";

interface FormState {
  id?: string;
  title: string;
  /** 요일 반복 마스크 — 일반 일간 체크만 편집한다(그 밖은 저장된 값을 그대로 지니거나 전체). */
  weekdayMask: number;
  icon: string | null;
  hue: number | null;
  timeOfDay: TimeOfDay;
  kind: KindSel;
  /** 체크의 주기·방향·N·단위 — 저장 모델로의 대응은 toPayload(아래) 한 곳. */
  cycle: Cycle;
  dir: Dir;
  n: number;
  unit: string;
  /** 저장된 습관이 횟수형(count_target)이었나 — 일간·이상·N=1 이어도 횟수형이면 체크 칩으로 바꾸지 않는다(기존 값 그대로 열리고 저장된다). */
  wasCount: boolean;
  /** 기한 "YYYY-MM-DD"(그날 포함) — "" = 없음. D-day 에서는 목표일. */
  endsOn: string;
  /** "기간 설정"을 골라 시작·종료 입력이 펼쳐졌나. */
  endsOpen: boolean;
  /** 시작일 "YYYY-MM-DD" 확정값(""=기본: 새 습관은 오늘, 기존 습관은 지금의 시작=만든 날) · 입력 중 글자 · 확정 실패 이유. */
  startsOn: string;
  startsDraft: string;
  startsError: "invalid" | "range" | null;
  /** 기한 입력 칸의 글자(확정 전) — 블러/Enter 에서 endsOn 으로 확정한다. */
  endsDraft: string;
  /** 확정 실패 이유 — 날짜가 아님 / 오늘보다 앞. 입력은 그대로 두고 고치게 한다. */
  endsError: "invalid" | "past" | null;
  /** 알림 시각 로컬 "HH:MM" — "" = 알림 없음. */
  remindAt: string;
  /** D-day 알림을 목표일 며칠 전에 보낼지(0 = 당일, 1 = 전날, 2 = 2일 전) — 복수 선택. */
  remindDays: number[];
}

const DEFAULT_REMIND = "21:00";

// 폼 상태에서 갈라지는 다섯 모양 — 저장 모델과의 대응(toPayload)·미리보기·컨트롤 노출이 모두 이 판정 하나를 쓴다.
const isDday = (f: FormState) => f.kind === "dday";
/** 일반 일간 체크 = 매일(또는 요일 반복) 체크 칩 — N=1 이상. */
const isPlain = (f: FormState) => f.kind === "check" && f.cycle === "daily" && f.dir === "min" && f.n === 1 && !f.wasCount;
/** 일간 횟수형(하루 N회 이상/이하). */
const isDailyCount = (f: FormState) => f.kind === "check" && f.cycle === "daily" && !isPlain(f);
/** 주/월 N회 이상 — 기존 target_per_week/month(체크한 날 수). */
const isPeriodMin = (f: FormState) => f.kind === "check" && f.cycle !== "daily" && f.dir === "min";
/** 주/월 N회 이하(상한) — count_target + count_period(발생마다 기록, 기간 합계 <= N 이면 지킴). */
const isPeriodMaxF = (f: FormState) => f.kind === "check" && f.cycle !== "daily" && f.dir === "max";
const isCounted = (f: FormState) => isDailyCount(f) || isPeriodMaxF(f);
/** 단위 입력 — N>1 인 횟수성(일간, 주/월 이하)에서만. */
const showUnit = (f: FormState) => isCounted(f) && f.n > 1;
/** 아이콘을 고르지 않았을 때 쓰는 종류별 기본 글리프 — 버튼에 보이고, 저장하면 그대로 보낸다(새 항목이 아이콘 없이 저장되지 않게). */
const DEFAULT_ICON = { check: "✅", count: "🔢", dday: "📅" } as const;
const iconKind = (f: FormState): keyof typeof DEFAULT_ICON => (isDday(f) ? "dday" : isCounted(f) ? "count" : "check");

const TIMES_OF_DAY = ["any", "morning", "evening"] as const;
export type TimeOfDay = (typeof TIMES_OF_DAY)[number];
export const asTimeOfDay = (v: string): TimeOfDay => (TIMES_OF_DAY as readonly string[]).includes(v) ? (v as TimeOfDay) : "any";

const NEW_FORM: FormState = { title: "", weekdayMask: ALL_DAYS, icon: null, hue: null, timeOfDay: "any", kind: "check", cycle: "daily", dir: "min", n: 1, unit: "", wasCount: false, endsOn: "", endsOpen: false, startsOn: "", startsDraft: "", startsError: null, endsDraft: "", endsError: null, remindAt: "", remindDays: [0] };

/**
 * 기한 글자 → "YYYY-MM-DD". 네이티브 date 입력은 OS 달력을 따로 띄워서 금지(오너 2026-09-07/08, NoteDatesList·DateBadge 주석) —
 * 글자로 받고 YYYY-MM-DD · YYYY.MM.DD · YYYYMMDD 를 다 받는다. 실제 달력에 있는 날인지(2월 30일 등 거부)와 오늘 이후인지를 본다.
 * `keep` = 이미 저장된 기한과 같은 값이면 과거여도 통과(종료된 습관을 안 건드리고 저장할 수 있게).
 */
export function parseDeadline(text: string, todayIso: string, keep: string): { iso: string } | { error: "invalid" | "past" } {
  const m = text.trim().match(/^(\d{4})[-.](\d{1,2})[-.](\d{1,2})$/) ?? text.trim().match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return { error: "invalid" };
  const iso = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  if (addDaysIso(iso, 0) !== iso) return { error: "invalid" }; // Date.UTC 가 넘치는 날(2월 30일)은 되돌아오지 않는다
  if (iso < todayIso && iso !== keep) return { error: "past" };
  return { iso };
}

/** 시작일 글자 → "YYYY-MM-DD"(과거도 허용 — 지난 날부터 시작해 기록을 채울 수 있다). 같은 글자 형식(YYYY-MM-DD · YYYY.MM.DD · YYYYMMDD). */
export function parseStartDay(text: string): { iso: string } | { error: "invalid" } {
  const m = text.trim().match(/^(\d{4})[-.](\d{1,2})[-.](\d{1,2})$/) ?? text.trim().match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return { error: "invalid" };
  const iso = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  return addDaysIso(iso, 0) === iso ? { iso } : { error: "invalid" };
}

/** n 개월 뒤(말일로 자른다 — 1월 31일 + 1개월 = 2월 말일). */
function addMonthsIso(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

const popcount = (mask: number) => [0, 1, 2, 3, 4, 5, 6].filter((b) => (mask & (1 << b)) !== 0).length;
/** N 의 상한 — 주 N회 이상은 고른 요일 수, 월 N회 이상은 min(31, 요일 수 × 4)(한 달엔 각 요일이 최소 4번 있다. 서버도 같은 규칙으로 거부한다). 횟수성(일간·이하)은 99. */
const maxN = (f: FormState): number => (isPeriodMin(f) ? (f.cycle === "week" ? popcount(f.weekdayMask) : Math.min(31, popcount(f.weekdayMask) * 4)) : 99);
/** 주기·방향이 바뀌어 N 이 상한을 넘으면 낮춘다. */
const clampN = (f: FormState): number => (Number.isFinite(f.n) ? Math.max(1, Math.min(f.n, maxN(f))) : f.n);

/** 폼 → 저장 모델 한 곳 — 일간 N=1 이상 = 체크 칩, 일간 N>1(또는 이하) = 횟수형, 주간/월간 이상 = target_per_week/month, 주간/월간 이하 = count_target + count_period. */
export function toPayload(f: FormState): {
  weekday_mask: number;
  target_per_week?: number;
  target_per_month?: number;
  count_target?: number;
  count_dir?: string;
  count_unit?: string;
  count_period?: string;
  remind_days_before?: string;
} {
  if (isDday(f)) {
    const days = [...new Set(f.remindDays.length ? f.remindDays : [0])].sort((a, b) => b - a);
    return { weekday_mask: ALL_DAYS, remind_days_before: f.remindAt ? days.join(",") : undefined };
  }
  const counted = isCounted(f);
  return {
    // 횟수형·주기 상한형은 요일 마스크가 전체(서버 규약), 일반 일간·주/월 이상은 고른(또는 저장돼 있던) 요일.
    weekday_mask: counted ? ALL_DAYS : f.weekdayMask,
    target_per_week: isPeriodMin(f) && f.cycle === "week" ? f.n : undefined,
    target_per_month: isPeriodMin(f) && f.cycle === "month" ? f.n : undefined,
    count_target: counted ? f.n : undefined,
    count_dir: counted ? f.dir : undefined,
    count_unit: counted ? f.unit.trim() || undefined : undefined,
    count_period: isPeriodMaxF(f) ? f.cycle : undefined,
  };
}

/**
 * 1줄의 아이콘 버튼 + 팝오버 — 버튼은 이모지(없으면 웃는 얼굴 자리표시)를 습관 색 테두리로 보여 주고, 누르면 이모지 입력 + 색 견본 9개(자동 + 8)가 뜬다.
 * 아이콘은 필수(F1)라 비어 있으면 눈에 띄는 자리표시다. 팝오버는 모달 안(popoverRoot)에 포털로 올려 포커스 가둠을 깨지 않는다.
 */
function HabitIdentity({ form, fallbackIcon, onChange }: { form: FormState; fallbackIcon: string; onChange: (patch: Partial<FormState>) => void }) {
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const { ref: popRef, x, y } = useMenuPos(anchor);
  const btnRef = useRef<HTMLButtonElement>(null);
  const open = anchor !== null;
  useDismiss(open, [popRef, btnRef], () => setAnchor(null));
  const ring = form.id || form.hue != null ? habitColorCss({ id: form.id ?? "", hue: form.hue }) : "var(--divider)";
  const picked = form.icon?.trim();
  const icon = picked || fallbackIcon;
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        data-testid="habit-icon-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t("settings.briefing_habit_icon_label")}
        title={t("settings.briefing_habit_icon_label")}
        {...preloadIntentProps(EmojiGrid)}
        onClick={() => {
          const r = btnRef.current?.getBoundingClientRect();
          setAnchor((prev) => (prev ? null : { x: r?.left ?? 0, y: r?.bottom ?? 0 }));
        }}
        style={{
          flex: "none",
          width: 40,
          height: 40,
          display: "grid",
          placeItems: "center",
          padding: 0,
          borderRadius: "var(--radius-md)",
          border: `2px solid ${ring}`,
          background: "transparent",
          color: "var(--faint)",
          fontSize: "var(--text-xl)",
          cursor: "pointer",
        }}
      >
        <span aria-hidden style={{ opacity: picked ? 1 : 0.55 }} data-testid="habit-icon-glyph">
          {icon}
        </span>
      </button>
      {open &&
        createPortal(
          <div
            ref={popRef}
            className="overlay"
            role="dialog"
            aria-label={t("settings.briefing_habit_icon_label")}
            style={{
              position: "fixed",
              left: x,
              top: y,
              zIndex: "var(--z-dropdown)",
              display: "flex",
              flexDirection: "column",
              gap: "var(--space-4)",
              padding: "var(--space-4)",
              borderRadius: "var(--radius-md)",
              boxShadow: "var(--shadow-lg)",
              border: "1px solid var(--divider)",
              width: 340,
            }}
          >
            <input
              type="text"
              className="field"
              style={{ textAlign: "center", fontSize: "var(--text-xl)" }}
              value={form.icon ?? ""}
              // ZWJ 이모지는 UTF-16 여러 칸이라 한 글자라도 길이가 넉넉해야 한다.
              maxLength={8}
              autoFocus
              aria-label={t("settings.briefing_habit_icon_label")}
              placeholder={t("settings.briefing_habit_icon_placeholder")}
              onChange={(e) => onChange({ icon: e.target.value })}
              data-testid="habit-icon-input"
            />
            {/* 노트·에디터와 같은 전체 이모지 격자(검색·그룹·즐겨찾기·최근) — 습관만 따로 만든 30개 목록은 폐기(유사 기능은 같은 관문). */}
            <div data-testid="habit-emoji-grid" style={{ height: 240, display: "flex", flexDirection: "column", overflow: "hidden" }}>
              <Suspense fallback={<div className="emoji-grid-root" style={{ minHeight: 180 }} />}>
                <EmojiGrid onPick={(glyph) => onChange({ icon: glyph })} />
              </Suspense>
            </div>
            <FolderColorPresets
              value={form.hue}
              ariaLabel={t("settings.briefing_habit_color_label")}
              resetLabel={t("settings.briefing_habit_color_auto")}
              testIdPrefix="habit-color"
              // 자동 칸의 점 = 저장했다면 이 습관이 받을 색(이미 id 가 있을 때만) — 새 습관은 아직 id 가 없어 빈 고리.
              autoHue={form.id ? habitHue({ id: form.id, hue: null }) : null}
              onPick={(hue) => onChange({ hue })}
            />
          </div>,
          popoverRoot(btnRef.current),
        )}
    </>
  );
}

/** 저장된 습관 → 폼 값 — toPayload 의 거울(왕복해도 같은 값으로 열린다). */
export function formFromHabit(h: Habit): FormState {
  const counted = h.count_target != null;
  const cycle: Cycle = h.count_period === "week" || h.count_period === "month" ? h.count_period : counted ? "daily" : h.target_per_week != null ? "week" : h.target_per_month != null ? "month" : "daily";
  const remindDays = (h.remind_days_before ?? "")
    .split(",")
    .map((v) => Number(v.trim()))
    .filter((v) => Number.isInteger(v) && v >= 0 && v <= 30);
  return {
    id: h.id,
    title: h.title,
    weekdayMask: h.weekday_mask,
    icon: h.icon,
    hue: h.hue,
    timeOfDay: asTimeOfDay(h.time_of_day),
    kind: h.kind === "dday" ? "dday" : "check",
    cycle,
    dir: counted ? (h.count_dir === "max" ? "max" : "min") : "min",
    n: h.count_target ?? h.target_per_week ?? h.target_per_month ?? 1,
    unit: h.count_unit ?? "",
    wasCount: counted && h.count_period == null,
    endsOn: h.ends_on ?? "",
    endsOpen: !!h.ends_on || !!h.starts_on,
    startsOn: h.starts_on ?? "",
    startsDraft: h.starts_on ?? "",
    startsError: null,
    endsDraft: h.ends_on ?? "",
    endsError: null,
    remindAt: h.remind_at ?? "",
    remindDays: remindDays.length ? remindDays : [0],
  };
}

/** 미리보기 캡션 — 목표(일간 횟수 · 주/월 N회 이상/이하, 없으면 매일/요일들) + 기한(~M/D · D-n). */
function previewCaption(form: FormState, endsIso: string, today: string, fmt: ReturnType<typeof dayFormatter>, weekdayLabels: string[]): string {
  if (isDday(form)) {
    const n = endsIso ? daysUntil(today, endsIso) : null;
    return endsIso ? [`${fmt(endsIso).date}`, n != null ? ddayBadgeText(n) : ""].filter(Boolean).join(" · ") : "";
  }
  const left = endsIso ? daysUntil(today, endsIso) : null;
  if (isCounted(form)) {
    const goalText = countGoalText({ count_target: form.n, count_dir: form.dir, count_unit: form.unit.trim(), count_period: isPeriodMaxF(form) ? form.cycle : null });
    return [goalText, left != null && left >= 0 ? `~${fmt(endsIso).date}` : ""].filter(Boolean).join(" · ");
  }
  const goal =
    form.cycle === "week"
      ? t("settings.briefing_habit_goal_n", { n: form.n })
      : form.cycle === "month"
        ? t("settings.briefing_habit_goal_month_n", { n: form.n })
        : form.weekdayMask === ALL_DAYS
          ? t("settings.briefing_habit_every_day")
          : weekdayLabels.filter((_, i) => (form.weekdayMask & (1 << i)) !== 0).join(" ");
  const deadline = left == null || left < 0 ? null : `~${fmt(endsIso).date} · ${t(left === 0 ? "briefing.habit_deadline_today" : "briefing.habit_deadline", { n: left })}`;
  return [goal, deadline].filter(Boolean).join(" · ");
}

/**
 * 미리보기 잔디 — 카드와 같은 규칙: 주간 = 이번 주 7칸(weekStart), 월간 = 이번 달 전체, 기한이 그 기간의 끝보다 이르면 기한 규칙.
 * 그 밖(일간)에는 기한이 있으면 오늘부터 기한까지(최대 31칸), 없으면 이번 달. 데이터가 없으니 오늘은 열림, 이후는 남은 날, 지난 날은 해당 없음.
 */
function previewCells(today: string, endsIso: string, cycle: Cycle, weekStart: "monday" | "sunday"): { day: string; state: "open" | "upcoming" | "off" }[] {
  const { first, last } = cycle === "week" ? weekBounds(today, weekStart) : monthBounds(today);
  const period = cycle !== "daily" && !(endsIso && endsIso >= today && endsIso < last);
  const from = !period && endsIso && endsIso >= today ? today : first;
  const to = !period && endsIso && endsIso >= today ? (daysUntil(today, endsIso) > 30 ? dayAfter(today, 30) : endsIso) : last;
  return Array.from({ length: daysUntil(from, to) + 1 }, (_, i) => {
    const day = dayAfter(from, i);
    return { day, state: day === today ? "open" : day > today ? "upcoming" : "off" };
  });
}

/** 폼 안의 작은 팝오버(모달 안 포털 — 포커스 가둠을 깨지 않는다) — 요일·빠른 기간 둘이 같이 쓴다. */
function FormPopover({ trigger, children, label, testid, active }: { trigger: React.ReactNode; children: (close: () => void) => React.ReactNode; label: string; testid: string; active?: boolean }) {
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const { ref: popRef, x, y } = useMenuPos(anchor);
  const btnRef = useRef<HTMLButtonElement>(null);
  const open = anchor !== null;
  useDismiss(open, [popRef, btnRef], () => setAnchor(null));
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="hf-iconbtn"
        data-testid={testid}
        data-active={active ? "1" : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => {
          const r = btnRef.current?.getBoundingClientRect();
          setAnchor((prev) => (prev ? null : { x: r?.left ?? 0, y: r?.bottom ?? 0 }));
        }}
      >
        {trigger}
      </button>
      {open &&
        createPortal(
          <div ref={popRef} className="overlay hf-pop" data-float-layer="" role="dialog" aria-label={label} style={{ position: "fixed", left: x, top: y, zIndex: "var(--z-dropdown)" }}>
            {children(() => setAnchor(null))}
          </div>,
          popoverRoot(btnRef.current),
        )}
    </>
  );
}

/** 일반 일간 체크의 요일 반복 — 줄을 늘리지 않으려 주기 옆 32px 버튼(눌러 7칸 팝오버). 전체 요일이면 꺼진 모양, 일부면 점등 + 요약이 툴팁. */
function WeekdayMenu({ mask, labels, onToggle }: { mask: number; labels: string[]; onToggle: (bit: number) => void }) {
  const summary = mask === ALL_DAYS ? t("settings.briefing_habit_every_day") : labels.filter((_, i) => (mask & (1 << i)) !== 0).join(" ");
  return (
    <FormPopover testid="habit-weekdays-btn" label={`${t("settings.timeline_routine_weekday_label")} — ${summary}`} active={mask !== ALL_DAYS} trigger={<span aria-hidden>{mask === ALL_DAYS ? "7" : popcount(mask)}</span>}>
      {() => (
        <SegmentedControl
          compact
          ariaLabel={t("settings.timeline_routine_weekday_label")}
          options={labels.map((l, i) => ({ value: String(i), label: l, testId: `habit-weekday-${i}` }))}
          value=""
          multiple={{ isOn: (v) => (mask & (1 << Number(v))) !== 0 }}
          onChange={(v) => onToggle(Number(v))}
        />
      )}
    </FormPopover>
  );
}

/** 기간 설정의 빠른 선택 — 오늘 기준 1주/1개월/3개월 뒤를 날짜 칸에 채운다(팝오버). */
function QuickEndsMenu({ onPick }: { onPick: (n: "week" | number) => void }) {
  return (
    <FormPopover testid="habit-ends-quick" label={t("settings.briefing_habit_period_quick")} trigger={<span aria-hidden>▾</span>}>
      {(close) => (
        <div className="hf-quick">
          {(
            [
              ["1w", "week", "settings.briefing_habit_period_1w"],
              ["1m", 1, "settings.briefing_habit_period_1m"],
              ["3m", 3, "settings.briefing_habit_period_3m"],
            ] as const
          ).map(([id, v, key]) => (
            <button key={id} type="button" className="menu-item" data-testid={`habit-ends-quick-${id}`} onClick={() => { onPick(v); close(); }}>
              {t(key)}
            </button>
          ))}
        </div>
      )}
    </FormPopover>
  );
}

export function HabitForm({ habit, onClose, onSaved }: { habit: Habit | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const uiLang = useSettingsStore((s) => s.uiLang) || "en";
  const notificationsEnabled = useSettingsStore((s) => s.notificationsEnabled);
  const weekStart = useSettingsStore((s) => s.weekStart);
  const weekdayLabels = weekdayShortLabels(uiLang, "monday");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [initial] = useState<FormState>(() => (habit ? formFromHabit(habit) : NEW_FORM));
  const [form, setForm] = useState<FormState>(initial);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // 저장된 습관의 방식·N·요일을 바꾸면 지난 달성률도 새 기준으로 다시 계산된다 — 한 줄로 미리 알린다.
  const today = toIsoDateLocal(new Date());
  const fmt = useMemo(() => dayFormatter(uiLang), [uiLang]);
  // 미리보기의 기한 — 입력 중인 글자가 올바른 날이면 그것(확정 전에도 따라간다), 아니면 확정된 값.
  const parsedEnds = form.endsDraft.trim() === "" ? null : parseDeadline(form.endsDraft, today, initial.endsOn);
  const previewEnds = form.endsDraft.trim() === "" ? "" : parsedEnds && "iso" in parsedEnds ? parsedEnds.iso : form.endsOn;
  const dday = isDday(form);
  const retro = !!form.id && !isDday(initial) && !dday && (form.cycle !== initial.cycle || form.dir !== initial.dir || (form.cycle !== "daily" && form.n !== initial.n) || form.weekdayMask !== initial.weekdayMask);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetTick, setResetTick] = useState(0);

  const titleRef = useRef<HTMLInputElement>(null);
  // ModalShell 이 열릴 때 카드로 포커스를 옮긴다(자식의 autoFocus 보다 늦다) — 그 뒤에 제목 칸으로 다시 가져온다(부모 효과가 나중에 돈다).
  useEffect(() => {
    titleRef.current?.focus();
  }, []);
  /** 시작일 기본값 — 새 습관 = 오늘, 기존 습관 = 지금의 시작(starts_on 또는 만든 날). */
  const defaultStart = habit ? habitStartDay(habit) || today : today;
  const periodSel: PeriodSel = !form.endsOn && !form.endsOpen && !form.endsDraft.trim() && !form.startsOn ? "none" : "set";
  const save = async () => {
    const title = form.title.trim();
    if (!title) return setFormError(t("settings.timeline_routine_title_required"));
    const payload = toPayload(form);
    if (isCounted(form) && !(Number.isInteger(form.n) && form.n >= 1 && form.n <= 99)) return setFormError(t("settings.briefing_habit_count_invalid"));
    if (!Number.isInteger(form.n) || form.n < 1) return setFormError(t("settings.briefing_habit_count_invalid"));
    if (payload.weekday_mask === 0) return setFormError(t("settings.timeline_routine_weekday_required"));
    // 입력 중인 기한은 저장 직전에 한 번 더 확정한다(블러 없이 바로 저장 버튼/Enter 를 누른 경우). 잘못됐으면 막고 칸에 이유를 띄운다.
    let endsOn = form.endsOn;
    if (form.endsDraft.trim() !== form.endsOn) {
      if (form.endsDraft.trim() === "") endsOn = "";
      else {
        const r = parseDeadline(form.endsDraft, toIsoDateLocal(new Date()), initial.endsOn);
        if ("error" in r) return setForm({ ...form, endsOpen: true, endsError: r.error });
        endsOn = r.iso;
      }
    } else if (form.endsError) return;
    // 시작일 — "기간 설정"일 때만. 기본값(새 습관 = 오늘, 기존 = 지금의 시작)과 같으면 보내지 않는다(서버 NULL = 만든 날). 시작 > 종료는 막는다.
    let starts_on: string | undefined;
    if (!dday && periodSel === "set") {
      const text = form.startsDraft.trim();
      if (text !== "") {
        const r = parseStartDay(text);
        if ("error" in r) return setForm({ ...form, endsOpen: true, startsError: "invalid" });
        if (endsOn && r.iso > endsOn) return setForm({ ...form, endsOpen: true, startsError: "range" });
        if (r.iso !== defaultStart) starts_on = r.iso;
      }
    }
    // D-day 의 시작일(선택, PLAN-2026-11-08-brief-tab D7) — 진행 띠 기준일. 비우면 보내지 않는다(서버 NULL = 만든 날). 과거도 허용(소급), 목표일보다 늦으면 막는다.
    if (dday) {
      const text = form.startsDraft.trim();
      if (text !== "") {
        const r = parseStartDay(text);
        if ("error" in r) return setForm({ ...form, startsError: "invalid" });
        if (endsOn && r.iso > endsOn) return setForm({ ...form, startsError: "range" });
        starts_on = r.iso;
      }
    }
    // D-day 는 목표일이 곧 기한 — 없으면 저장하지 않는다.
    if (dday && !endsOn) return setForm({ ...form, endsOpen: true, endsError: "invalid" });
    setSaving(true);
    setFormError(null);
    // 고르지 않았으면 종류별 기본 글리프를 보낸다 — 새 항목은 늘 아이콘이 있다(옛 null 항목은 카드가 색 점으로 그린다).
    const icon = form.icon?.trim() || DEFAULT_ICON[iconKind(form)];
    const hue = form.hue ?? undefined;
    const ends_on = endsOn || undefined;
    const remind_at = form.remindAt || undefined;
    // 종류는 D-day 일 때, 또는 D-day 였던 항목을 체크로 바꿀 때만 보낸다(습관 호출은 옛 모양 그대로). 목표·횟수 필드는 통째 교체라 해당 없으면 안 보낸다(서버가 비운다).
    const kind = dday ? "dday" : isDday(initial) ? "habit" : undefined;
    const { weekday_mask, target_per_week, target_per_month, count_target, count_dir, count_unit, count_period, remind_days_before } = payload;
    try {
      if (form.id) {
        await call("habit_update", { id: form.id, title, weekday_mask, icon, hue, time_of_day: form.timeOfDay, target_per_week, target_per_month, ends_on, remind_at, kind, count_target, count_dir, count_unit, count_period, remind_days_before, starts_on });
      } else {
        await call("habit_create", { title, weekday_mask, icon, hue, time_of_day: form.timeOfDay, target_per_week, target_per_month, ends_on, remind_at, kind, count_target, count_dir, count_unit, count_period, remind_days_before, starts_on });
      }
      if (!alive.current) return;
      onClose();
      await onSaved();
    } catch {
      /* call() 이 토스트를 띄웠다 — 폼은 열어 둔 채 입력을 지킨다 */
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  /** 수정 폼의 삭제 — 확인(PromptDialog) 뒤 habit_delete. 목록·카드가 onSaved 로 같이 갱신된다. */
  const remove = async () => {
    if (!form.id) return;
    setConfirmDelete(false);
    setSaving(true);
    try {
      await call("habit_delete", { id: form.id });
      if (!alive.current) return;
      onClose();
      await onSaved();
    } catch {
      /* call() 이 토스트를 띄웠다 — 폼은 그대로 */
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  /** 전체 리셋 — 확인 뒤 habit_checks_clear(그 습관의 체크 전부, 습관은 유지). 달력은 resetTick 으로 다시 읽는다. */
  const resetAll = async () => {
    if (!form.id) return;
    setConfirmReset(false);
    setSaving(true);
    try {
      const r = await call<{ cleared: number }>("habit_checks_clear", { habit_id: form.id });
      emitNotice(t("settings.briefing_habit_reset_done", { n: r.cleared }));
      invalidate("habit:");
      setResetTick((n) => n + 1);
      await onSaved();
    } catch {
      // silent-ok: call() 이 토스트를 띄웠다
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  /** 블러/Enter — 입력 중이던 기한 글자를 확정한다(타이핑 중에는 검사하지 않는다). 비면 기한 없음, 잘못이면 aria-invalid + 이유, 입력은 그대로. */
  const commitEnds = () => {
    const text = form.endsDraft.trim();
    if (text === "") return setForm((f) => ({ ...f, endsOn: "", endsError: null }));
    const r = parseDeadline(text, toIsoDateLocal(new Date()), initial.endsOn);
    setForm((f) => ("error" in r ? { ...f, endsError: r.error } : { ...f, endsOn: r.iso, endsDraft: r.iso, endsError: null }));
  };
  /** 시작일 입력 확정(블러/Enter) — 비면 기본값, 형식 오류·종료보다 늦으면 이유를 띄우고 입력은 그대로 둔다. */
  const commitStarts = () => {
    const text = form.startsDraft.trim();
    // D-day 의 시작일은 선택 — 비우면 "없음"(진행 띠는 만든 날부터). 습관은 비우면 기본 시작으로 되돌린다.
    if (text === "") return setForm((f) => (dday ? { ...f, startsOn: "", startsDraft: "", startsError: null } : { ...f, startsOn: defaultStart, startsDraft: defaultStart, startsError: null }));
    const r = parseStartDay(text);
    setForm((f) => ("error" in r ? { ...f, startsError: r.error } : f.endsOn && r.iso > f.endsOn ? { ...f, startsError: "range" } : { ...f, startsOn: r.iso, startsDraft: r.iso, startsError: null }));
  };
  /** 빠른 선택 — 시작일 기준 1주/1개월/3개월 뒤를 종료일에 채운다(시작이 비었거나 잘못이면 기본 시작). */
  const quickEnds = (n: "week" | number) => {
    const base = parseStartDay(form.startsDraft || defaultStart);
    const start = "iso" in base ? base.iso : defaultStart;
    const iso = n === "week" ? (addDaysIso(start, 7) ?? start) : addMonthsIso(start, n);
    setForm((f) => ({ ...f, endsOn: iso, endsDraft: iso, endsError: null, endsOpen: true }));
  };

  /** 달력에서 고른 날 — 글자 확정과 같은 규칙(시작이 종료보다 늦으면 range 오류). */
  const pickEnds = (iso: string) => setForm((f) => ({ ...f, endsOn: iso, endsDraft: iso, endsError: null, endsOpen: true }));
  const pickStarts = (iso: string) => setForm((f) => (f.endsOn && iso > f.endsOn ? { ...f, startsError: "range" } : { ...f, startsOn: iso, startsDraft: iso, startsError: null }));

  // Enter = 저장(옛 인라인 추가와 같다) — IME 조합 중 Enter 는 글자 확정이라 무시, 저장 중에도 무시.
  const onTitleKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      e.preventDefault();
      if (!saving) void save();
    }
  };

  const periodLabel = t("settings.briefing_habit_period_label");
  /** ① 유형(체크 | D-day)을 바꾸면 종속 컨트롤을 기본값으로 — 체크 = 일간·이상·1, D-day = 목표일 입력을 연다. 제목·아이콘·색은 그대로. */
  const setKind = (k: KindSel) => {
    if (k === form.kind) return;
    setForm((f) => ({
      ...f,
      kind: k,
      cycle: "daily",
      dir: "min",
      n: 1,
      unit: "",
      wasCount: false,
      weekdayMask: ALL_DAYS,
      startsOn: "", // 종류가 바뀌면 시작일 입력은 비운다 — 습관의 기본 시작이 D-day 의 "선택 시작일"로 새지 않게(반대도 같다)
      startsDraft: "",
      startsError: null,
      endsOpen: k === "dday" ? true : f.kind === "dday" && !f.endsOn ? false : f.endsOpen, // D-day 를 떠날 때 날짜가 비어 있으면 기간 칸도 접는다
    }));
  };
  /** 주기를 바꾸면 N 이 상한을 넘지 않게 낮춘다(주 N회 이상은 요일 수 이하). */
  const setCycle = (cycle: Cycle) => setForm((f) => ({ ...f, cycle, n: clampN({ ...f, cycle }) }));
  const setDir = (dir: Dir) => setForm((f) => ({ ...f, dir, n: clampN({ ...f, dir }) }));
  /** ② 기간 — 무기한 | 기간 설정(시작 ~ 종료 입력 + 빠른 선택 팝오버). 설정을 고르면 시작은 기본값(오늘/지금의 시작)으로 채운다. */
  const pickPeriod = (v: PeriodSel) => {
    if (v === "none") return setForm({ ...form, endsOn: "", endsDraft: "", endsError: null, endsOpen: false, startsOn: "", startsDraft: "", startsError: null });
    setForm({ ...form, endsOpen: true, startsOn: form.startsOn || defaultStart, startsDraft: form.startsDraft || defaultStart });
  };
  // 🔔 + 시각 — 기간 줄의 오른쪽 끝. 시각 칸은 꺼져 있어도 폭을 차지한다(visibility:hidden) — 켜고 끌 때 줄이 움직이거나 넘치지 않게.
  // 앱 알림이 꺼져 있는데 알림을 켜면 안내는 줄이 아니라 벨의 툴팁(title + aria-description)이다.
  const remindLabel = t(form.remindAt ? "settings.briefing_habit_remind_remove" : "settings.briefing_habit_remind_add");
  const remindHint = form.remindAt && !notificationsEnabled ? t("settings.briefing_habit_remind_off_hint") : undefined;
  // 알림 = 공용 ReminderField(종 + 시각) — 켜면 기본 21:00, 끄면 "알림 없음". 앱 알림이 꺼져 있으면 안내는 종의 툴팁이다.
  const remindField = (
    <ReminderField
      kind="time"
      on={!!form.remindAt}
      onToggle={(on) => setForm({ ...form, remindAt: on ? DEFAULT_REMIND : "" })}
      time={form.remindAt}
      onTimeChange={(v) => setForm((f) => ({ ...f, remindAt: v }))}
      bellLabel={remindLabel}
      hint={remindHint}
      valueLabel={t("settings.briefing_habit_remind_time")}
      testIds={{ bell: "habit-remind-btn", value: "habit-remind-input" }}
    />
  );
  const endsInput = (
    <>
    <input
      type="text"
      inputMode="numeric"
      className="field hf-grow hf-date"
      value={form.endsDraft}
      placeholder="YYYY-MM-DD"
      aria-label={periodLabel}
      aria-invalid={form.endsError ? true : undefined}
      onChange={(e) => setForm({ ...form, endsDraft: e.target.value, endsError: null })}
      onBlur={commitEnds}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          commitEnds();
        }
      }}
      data-testid="habit-ends-input"
    />
    <DateCalendarButton value={form.endsOn || form.endsDraft} onPick={pickEnds} testId="habit-ends-cal" />
    </>
  );
  const startsInput = (
    <>
    <input
      type="text"
      inputMode="numeric"
      className="field hf-grow hf-date"
      value={form.startsDraft || defaultStart}
      placeholder="YYYY-MM-DD"
      aria-label={t("settings.briefing_habit_start_label")}
      aria-invalid={form.startsError ? true : undefined}
      onChange={(e) => setForm({ ...form, startsDraft: e.target.value, startsError: null })}
      onBlur={commitStarts}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          commitStarts();
        }
      }}
      data-testid="habit-starts-input"
    />
    <DateCalendarButton value={form.startsOn || form.startsDraft || defaultStart} onPick={pickStarts} testId="habit-starts-cal" />
    </>
  );
  const ddayStartsInput = (
    <>
    <input
      type="text"
      inputMode="numeric"
      className="field hf-grow hf-date"
      value={form.startsDraft}
      placeholder={t("settings.briefing_dday_start_placeholder")}
      aria-label={t("settings.briefing_dday_start_label")}
      aria-invalid={form.startsError ? true : undefined}
      onChange={(e) => setForm({ ...form, startsDraft: e.target.value, startsError: null })}
      onBlur={commitStarts}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          commitStarts();
        }
      }}
      data-testid="habit-dday-starts-input"
    />
    <DateCalendarButton value={form.startsOn || form.startsDraft} onPick={pickStarts} testId="habit-dday-starts-cal" />
    </>
  );
  const startsErrorEl = (
    <div role="alert" data-testid="habit-starts-error" style={{ fontSize: "var(--text-xs)", color: "var(--danger)" }}>
      {t(form.startsError === "range" ? "settings.briefing_habit_range_invalid" : "settings.briefing_habit_ends_invalid")}
    </div>
  );
  const endsErrorEl = (
    <div role="alert" data-testid="habit-ends-error" style={{ fontSize: "var(--text-xs)", color: "var(--danger)" }}>
      {t(form.endsError === "past" ? "settings.briefing_habit_ends_past" : "settings.briefing_habit_ends_invalid")}
    </div>
  );

  return (
    <>
    <ModalShell
          title={form.id ? t("settings.briefing_habit_edit_title") : t("settings.briefing_habit_add_title")}
          onClose={onClose}
          // 저장 중엔 Escape·바깥 클릭으로 닫히지 않는다. 취소 = 모달 ✕ / Esc (푸터 버튼 줄은 없다 — 3줄 폼).
          busy={saving}
          width={FORM_MODAL_WIDTH}
          footer={
            // 푸터 계약(PLAN-2026-11-09 S4): 왼쪽 = 삭제·초기화(늘 같은 자리), 오른쪽 = [취소][저장].
            <FormFooter
              data-testid="habit-row-actions"
              start={
                <>
                  {form.id && (
                    <button type="button" className="brf-ghost-danger" data-testid="habit-form-delete-btn" disabled={saving} onClick={() => setConfirmDelete(true)}>
                      {t("common.delete")}
                    </button>
                  )}
                  {habit && habit.kind !== "dday" && (
                    <button type="button" className="brf-ghost-danger" data-testid="habit-reset-btn" disabled={saving} onClick={() => setConfirmReset(true)}>
                      {t("settings.briefing_habit_reset")}
                    </button>
                  )}
                </>
              }
              end={
                <>
                  <button type="button" className="btn" data-testid="habit-form-cancel-btn" disabled={saving} onClick={onClose}>
                    {t("common.cancel")}
                  </button>
                  <button type="button" className="btn btn-primary" data-testid="habit-form-save-btn" onClick={() => void save()} disabled={saving}>
                    {saving ? t("note.saving") : t("common.save")}
                  </button>
                </>
              }
            />
          }
        >
          <FormGrid>
            {/* 미리보기는 만들 때만 — 수정 모드는 아래 아이콘·제목·목표가 곧 그 모습이라 같은 정보를 두 번 보이지 않는다 */}
            {!habit && (
              <FormSpan>
              <HabitRowPreview
                title={form.title.trim()}
                icon={form.icon?.trim() || DEFAULT_ICON[iconKind(form)]}
                color={habitColorCss({ id: form.id ?? "", hue: form.hue })}
                caption={previewCaption(form, previewEnds, today, fmt, weekdayLabels)}
                cells={dday ? [] : previewCells(today, previewEnds, form.cycle, weekStart)}
                badge={dday && previewEnds ? ddayBadgeText(daysUntil(today, previewEnds)) : undefined}
                stepper={isCounted(form) ? `0/${Number.isFinite(form.n) ? form.n : 0}${form.unit.trim()}` : undefined}
                today={today}
                fmt={fmt}
              />
              </FormSpan>
            )}
            {/* 1줄: 아이콘 · 제목(남는 폭) — 알림은 기간 줄 오른쪽 끝 */}
            <FormRow label={t("settings.timeline_routine_title_label")} data-testid="habit-row-identity">
              <HabitIdentity form={form} fallbackIcon={DEFAULT_ICON[iconKind(form)]} onChange={(patch) => setForm({ ...form, ...patch })} />
              <input
                ref={titleRef}
                type="text"
                className="field hf-grow"
                value={form.title}
                aria-label={t("settings.timeline_routine_title_label")}
                placeholder={t("settings.timeline_routine_title_label")}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                onKeyDown={onTitleKeyDown}
                data-testid="habit-title-input"
                autoFocus
              />
            </FormRow>
            {formError && (
              <FormSpan>
                <FormError data-testid="habit-form-error">{formError}</FormError>
              </FormSpan>
            )}

            {/* 시각적 그룹 — [유형][주기] / [완료 조건] / [기간][알림] (+ 기간 설정이면 [시작 ~ 종료 ▾]). 모두 한 줄(nowrap), 드롭다운은 요일·빠른 기간 팝오버뿐. */}
            <FormRow label={t("settings.briefing_habit_type_label")} data-testid="habit-row-type">
              <SegmentedControl<KindSel>
                compact
                ariaLabel={t("settings.briefing_habit_type_label")}
                options={[
                  { value: "check", label: t("settings.briefing_habit_kind_check"), testId: "habit-kind-check" },
                  { value: "dday", label: t("settings.briefing_habit_type_dday"), testId: "habit-kind-dday" },
                ]}
                value={form.kind}
                onChange={setKind}
              />
              {dday ? (
                endsInput
              ) : (
                <>
                  <SegmentedControl<Cycle>
                    compact
                    ariaLabel={t("settings.briefing_habit_cycle_label")}
                    options={[
                      { value: "daily", label: t("settings.briefing_habit_cycle_daily"), testId: "habit-cycle-daily" },
                      { value: "week", label: t("settings.briefing_habit_cycle_week"), testId: "habit-cycle-week" },
                      { value: "month", label: t("settings.briefing_habit_cycle_month"), testId: "habit-cycle-month" },
                    ]}
                    value={form.cycle}
                    onChange={setCycle}
                  />
                  {isPlain(form) && (
                    <WeekdayMenu mask={form.weekdayMask} labels={weekdayLabels} onToggle={(bit) => setForm({ ...form, weekdayMask: form.weekdayMask ^ (1 << bit) })} />
                  )}
                </>
              )}
            </FormRow>
            {!dday && (
              <FormRow label={t("settings.briefing_habit_dir_label")} data-testid="habit-row-goal">
                {/* 완료 조건 — [− N +] 회 + 작은 토글 칩(이상 = 기본, 눌러 이하). 이상/이하를 "골라야 하는" 느낌을 없앤다. */}
                <Stepper
                  value={form.n}
                  min={1}
                  max={maxN(form)}
                  ariaLabel={t("settings.briefing_habit_count_n")}
                  decLabel={t("settings.briefing_habit_n_dec")}
                  incLabel={t("settings.briefing_habit_n_inc")}
                  testIds={{ dec: "habit-n-dec", inc: "habit-n-inc", input: "habit-count-n" }}
                  onChange={(n) => setForm({ ...form, n: isPeriodMin(form) && Number.isFinite(n) ? clampN({ ...form, n }) : n })}
                />
                <span className="hf-times">{t("settings.briefing_habit_times_suffix")}</span>
                <button
                  type="button"
                  className={`hf-dirchip${form.dir === "max" ? " is-max" : ""}`}
                  data-testid="habit-dir"
                  aria-pressed={form.dir === "max"}
                  aria-label={t("settings.briefing_habit_dir_label")}
                  title={t("settings.briefing_habit_dir_hint")}
                  onClick={() => setDir(form.dir === "max" ? "min" : "max")}
                >
                  {t(form.dir === "max" ? "settings.briefing_habit_count_dir_max" : "settings.briefing_habit_count_dir_min")}
                </button>
                {showUnit(form) && (
                  <input
                    type="text"
                    className="field hf-num hf-num--grow"
                    maxLength={8}
                    value={form.unit}
                    placeholder={t("settings.briefing_habit_count_unit")}
                    aria-label={t("settings.briefing_habit_count_unit")}
                    title={t("settings.briefing_habit_count_unit")}
                    data-testid="habit-count-unit"
                    onChange={(e) => setForm({ ...form, unit: e.target.value.slice(0, 8) })}
                  />
                )}
              </FormRow>
            )}
            {/* 목표를 바꾼 기존 항목에서만 보이는 한 줄(평소엔 주기 세그먼트의 툴팁) */}
            {retro && (
              <FormSpan>
                <div className="hf-note" data-testid="habit-retro-note">
                  {t("settings.briefing_habit_retro_note")}
                </div>
              </FormSpan>
            )}
            <FormRow label={t("briefing.draft_remind")} data-testid="habit-row-remind">
              {remindField}
            </FormRow>
            <FormRow label={dday ? t("settings.briefing_habit_remind_days_label") : periodLabel} data-testid={dday ? "habit-row-period" : "habit-row-ends"}>
              {dday ? (
                <SegmentedControl<string>
                  compact
                  ariaLabel={t("settings.briefing_habit_remind_days_label")}
                  options={[
                    { value: "2", label: t("settings.briefing_habit_remind_before_2"), testId: "habit-remind-day-2" },
                    { value: "1", label: t("settings.briefing_habit_remind_before_1"), testId: "habit-remind-day-1" },
                    { value: "0", label: t("settings.briefing_habit_remind_before_0"), testId: "habit-remind-day-0" },
                  ]}
                  value=""
                  multiple={{ isOn: (v) => !!form.remindAt && form.remindDays.includes(Number(v)) }}
                  onChange={(v) => {
                    if (!form.remindAt) return;
                    const d = Number(v);
                    const next = form.remindDays.includes(d) ? form.remindDays.filter((x) => x !== d) : [...form.remindDays, d];
                    if (next.length > 0) setForm({ ...form, remindDays: next }); // 하나는 남긴다
                  }}
                />
              ) : (
                <SegmentedControl<PeriodSel>
                  compact
                  ariaLabel={periodLabel}
                  options={[
                    { value: "none", label: t("settings.briefing_habit_period_unlimited"), testId: "habit-period-none" },
                    { value: "set", label: t("settings.briefing_habit_period_set"), testId: "habit-period-set" },
                  ]}
                  value={periodSel}
                  onChange={pickPeriod}
                />
              )}
            </FormRow>
            {dday && (
              <>
                <FormRow label={t("settings.briefing_habit_start_label")} data-testid="habit-row-dday-start">
                  {ddayStartsInput}
                </FormRow>
                <FormSpan>
                  <div className="hf-note" data-testid="habit-dday-start-hint">
                    {t("settings.briefing_dday_start_hint")}
                  </div>
                </FormSpan>
              </>
            )}
            {!dday && periodSel === "set" && (
              <FormRow label={null} data-testid="habit-row-range">
                {startsInput}
                <span className="hf-tilde" aria-hidden>
                  ~
                </span>
                {endsInput}
                <QuickEndsMenu onPick={quickEnds} />
              </FormRow>
            )}
            {form.startsError && <FormSpan>{startsErrorEl}</FormSpan>}
            {form.endsError && <FormSpan>{endsErrorEl}</FormSpan>}

            {/* 기록: 저장된 습관만(D-day 는 체크가 없다) — 모달 내용 폭을 가장자리까지 쓴다 */}
            {habit && habit.kind !== "dday" && (
              <FormSpan>
                <HabitHistoryCalendar habit={habit} refreshKey={resetTick} onChanged={onSaved} />
              </FormSpan>
            )}
          </FormGrid>
    </ModalShell>
    {confirmReset && (
      <PromptDialog
        title={t("settings.briefing_habit_reset_title", { name: form.title })}
        description={t("settings.briefing_habit_reset_confirm")}
        mode="confirm"
        danger
        confirmLabel={t("settings.briefing_habit_reset")}
        onCancel={() => setConfirmReset(false)}
        onSubmit={() => void resetAll()}
      />
    )}
    {confirmDelete && (
      <PromptDialog
        title={t("settings.briefing_habit_delete_title", { name: form.title })}
        description={t("settings.briefing_habit_delete_confirm")}
        mode="confirm"
        danger
        confirmLabel={t("common.delete")}
        onCancel={() => setConfirmDelete(false)}
        onSubmit={() => void remove()}
      />
    )}
    </>
  );
}
