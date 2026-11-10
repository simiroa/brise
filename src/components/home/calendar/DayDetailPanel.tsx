/**
 * 날짜 상세 — 달력 탭 오른쪽 패널(DayDetailPanel)과 사이드바 달력(CalendarExpanded 의 DayDetailBody)이 같이 쓴다.
 *
 * PLAN-2026-11-08-brief-tab W7 (D9·D21): **시간축을 걷어냈다.** 24시간 축·종일 가로 스트립·드래그/리사이즈/확인 다이얼로그·
 * 새 일정 초안·배경 루틴·익일 구간은 전부 브리프 탭의 축(src/briefing/TodayAxisPane + calendar/DayAxis)에만 남는다 — 시각을 만지는 일은
 * 거기서 하고(‹ 날짜 › 로 아무 날이나 갈 수 있다), 여기는 "그날의 노트"를 읽고 여는 곳이다. 목록의 근거는 anchor_date 하나(D16).
 *
 * 남은 것: ① 그 날의 브리핑(DayBriefing — 사이드바는 한 줄 CompactDayHeader) ② 노트 목록(시각 있는 것 먼저 · 앞에 HH:MM,
 * 한 줄 카드 — 포커스하면 일정 행 편집·발췌가 펼쳐진다) ③ 인라인 할 일. 폴더 필터가 켜진 날 목록은 필터 밖 노트를 숨기고
 * "필터로 숨겨진 노트 N개 · 필터 지우기"를 낸다(W6 이월) — 검색 밖은 흐림 그대로.
 *
 * 역사: 시간축 시절의 W4~W17 결정(칩 3줄·그립·되돌리기·연동 이동·가장자리 자동 스크롤 …)은 docs/PLAN-2026-09-10 계열 문서와
 * DayAxis.tsx / useAxisConfirmFlow.ts / useBlockDraft.tsx 의 주석에 있다 — 그 코드는 브리프가 그대로 쓴다.
 */
import {
  useEffect,
  useMemo,
  useState,
} from "react";
import type {
  CalendarItem,
} from "../../../lib/commands.gen";
import { t } from "../../../i18n/t";
import { useUiStore } from "../../../stores/ui";
import { useSearchStore } from "../../../stores/search";
import { monthLongLabel } from "../dateFmt";
import {
  type DailyForecast,
  weatherCodeToVisual,
  weatherLabelKey,
  weatherTempColorVar,
} from "../../../lib/weather";
import { toneColor } from "../../../lib/calendarDay";
import { useSettingsStore } from "../../../stores/settings";
import { type InlineTaskItem } from "../../../lib/inlineSchedule";
import {
  planTimedDay,
  collapseOccurrencesForDay,
  itemKey,
  formatHhmm,
} from "../calendarLayout";
import { DayBriefing } from "./DayBriefing";
import {
  AllDayStrip,
  SectionLabel,
} from "./AllDayStrip";
import { useDayNoteBodies } from "./useDayDetailData";
import { readNowTick } from "./DayAxis";
import { OpenInBriefButton } from "./OpenInBriefButton";

export type DayDetailBodyProps = {
  selectedDay: string | null;
  monthLabel?: string;
  /** 그 날의 공휴일 이름 — CalendarTab 이 이미 갖고 있는 useHolidayMap 에서 골라 내려준다. */
  holidayName?: string | null;
  /** 그 날의 기념일 이름표(빨간 날 아님) — useDayMarkMaps().labels 에서 골라 내려준다. */
  markLabel?: string | null;
  /** MonthGrid 가 쓰는 것과 **같은** 일별 예보. null 이면 브리핑의 날씨 자리만 조용히 빈다. */
  forecast?: DailyForecast | null;
  detailNotes: CalendarItem[];
  /** Double-click — opens the note tab. */
  onOpen: (noteId: string) => void;
  /** Single-click focus (map view pattern) — optional so tests that only exercise open don't need
   *  to wire it up. */
  onFocus?: (noteId: string) => void;
  focusedNoteId?: string | null;
  searchHits?: Set<string> | null;
  folderScope?: ReadonlySet<string> | null;
  inlineTasks?: InlineTaskItem[];
  onToggleInlineTask?: (task: InlineTaskItem) => void;
  /** 사이드바 "오늘 할 일" 전용 압축 변형 — 큰 브리핑 블록 대신 날짜·날씨·현재 시각을 **한 줄**(CompactDayHeader)로. */
  compact?: boolean;
};

/**
 * 껍데기 — 대시보드가 쓰던 `<aside data-testid="cal-detail">`(폭·왼쪽 선·왼쪽 여백)만 남기고 안은 전부
 * DayDetailBody 다. **훅 0** — 훅이 조기 반환 아래로 내려가 앱이 백지가 되는 이 파일의 고질적 함정은
 * 본체가 훅을 전부 갖고 껍데기가 하나도 안 가지면 구조적으로 안 생긴다. 시간축이 없어졌으니(W7) 목록이
 * 길면 aside 가 구른다.
 */
export function DayDetailPanel(props: DayDetailBodyProps) {
  return (
    <aside
      data-testid="cal-detail"
      style={{
        // Shared with the graph/map right panels (src/styles/dashboardList.css
        // --dashboard-side-panel-w) so all three "selected note" side panels
        // occupy the same width.
        width: "var(--dashboard-side-panel-w)",
        flex: "none",
        borderLeft: "1px solid var(--line)",
        paddingLeft: "var(--space-7)",
        display: "flex",
        flexDirection: "column",
        overflowY: "auto",
        minHeight: 0,
      }}
    >
      <DayDetailBody {...props} />
    </aside>
  );
}

/**
 * 본체. 자기 폭을 정하지 않는다(`width` 없음, `minWidth: 0`) — 대시보드는 위 aside 가, 사이드바는 자기 칼럼이 폭을 준다.
 *
 * 구성(위 → 아래): 그 날의 브리핑(또는 compact 한 줄) → 노트 목록(시각 있는 것 먼저, 시각 순 · 앞에 HH:MM) → 인라인 할 일.
 * 날짜가 선택돼 있고 폴더 필터가 켜져 있으면 필터 밖 노트는 **숨기고** "필터로 숨겨진 노트 N개 · 필터 지우기"를 낸다(D3·W6 이월).
 * 검색 일치 밖은 예전처럼 흐리게만 한다. 월 모드(selectedDay === null)는 예전의 세로 카드 목록 그대로.
 */
export function DayDetailBody({
  selectedDay,
  monthLabel,
  holidayName = null,
  markLabel = null,
  forecast = null,
  detailNotes,
  onOpen,
  onFocus = () => {},
  focusedNoteId = null,
  searchHits = null,
  folderScope = null,
  inlineTasks: propInlineTasks,
  onToggleInlineTask,
  compact = false,
}: DayDetailBodyProps) {

  const uiLang = useSettingsStore((s) => s.uiLang);

  // ── 데이터 조회 계층은 useDayDetailData.ts 에 있다 — 그 날 노트들의 본문 한 번 읽기(발췌 · 인라인 할 일 + 토글의 낙관적 갱신/롤백).
  const collapsedDetailNotes = useMemo(
    () => (selectedDay ? collapseOccurrencesForDay(detailNotes, selectedDay) : detailNotes),
    [detailNotes, selectedDay],
  );

  const { excerpts, activeInlineTasks, handleToggleTask } = useDayNoteBodies({
    selectedDay,
    detailNotes: collapsedDetailNotes,
    propInlineTasks,
    onToggleInlineTask,
  });
  // Hooks before any early return — EditorPanel's blank-screen crash was exactly this (CLAUDE.md).
  // 시각 있는 항목과 나머지를 가르는 데만 쓴다(그리는 축은 없다) — 일정 수 요약과 목록 순서·시각 라벨의 근거.
  const plan = useMemo(
    () => (selectedDay ? planTimedDay(collapsedDetailNotes, selectedDay) : null),
    [collapsedDetailNotes, selectedDay],
  );
  const { ordered, timeLabels } = useMemo(() => {
    if (!plan) return { ordered: collapsedDetailNotes, timeLabels: undefined };
    return {
      ordered: [...plan.timed.map((e) => e.item), ...plan.allDay],
      timeLabels: new Map(plan.timed.map((e) => [itemKey(e.item), formatHhmm(e.startMin)] as const)),
    };
  }, [plan, collapsedDetailNotes]);

  // 폴더 필터 — 날짜 목록에서는 숨긴다(월 모드는 흐림 그대로).
  const hideByFilter = !!selectedDay && folderScope !== null;
  const listItems = useMemo(
    () => (hideByFilter ? ordered.filter((it) => folderScope!.has(it.folder_id)) : ordered),
    [hideByFilter, ordered, folderScope],
  );
  const hiddenCount = hideByFilter ? new Set(ordered.filter((it) => !folderScope!.has(it.folder_id)).map((it) => it.note_id)).size : 0;

  // ② 브리핑의 날짜 조각. CalendarTab 이 selectedDayLabel 을 조립하던 **같은 규칙**이다 —
  // `${iso}T00:00:00Z` + timeZone UTC. 로컬로 파싱하면 시간대에 따라 하루가 밀린다.
  // 일 숫자만은 Date 를 거칠 이유가 없어 ISO 문자열에서 그대로 잘라 쓴다(같은 값, 흔들림 0).
  const briefing = useMemo(() => {
    if (!selectedDay) return null;
    const [y, m, d] = selectedDay.split("-");
    return {
      month: monthLongLabel(uiLang, Number(y), Number(m) - 1),
      day: String(Number(d)),
      weekday: new Intl.DateTimeFormat(uiLang || "en", {
        weekday: "long",
        timeZone: "UTC",
      }).format(new Date(`${selectedDay}T00:00:00Z`)),
    };
  }, [selectedDay, uiLang]);

  // forecast.time 항목은 기기 로컬 벽시계 "YYYY-MM-DD" 문자열이다 — Date 로 다시 유도하지 말고
  // 문자열로 맞춘다(lib/weather.ts 의 타입 주석). MonthGrid 의 forecastByDay 와 같은 규칙.
  const dayWeather = useMemo(() => {
    if (!selectedDay || !forecast) return null;
    const i = forecast.time.indexOf(selectedDay);
    return i < 0
      ? null
      : { code: forecast.weatherCode[i], max: forecast.tempMaxC[i], min: forecast.tempMinC[i] };
  }, [forecast, selectedDay]);

  const hasNotes = collapsedDetailNotes.length > 0;
  const hasInlineTasks = activeInlineTasks.length > 0;
  const emptyText = selectedDay ? t("home.cal_empty_day") : t("home.cal_empty_month");
  const daySummary = `${t("home.cal_day_events", { count: plan?.timed.length ?? 0 })} · ${t("home.cal_day_notes", { count: collapsedDetailNotes.length })}`;

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        gap: compact ? "var(--space-3)" : "var(--space-5)",
        overflowY: "auto",
      }}
    >
      {compact && selectedDay ? (
        <CompactDayHeader
          selectedDay={selectedDay}
          uiLang={uiLang}
          holidayName={holidayName}
          markLabel={markLabel}
          weather={dayWeather}
          summary={daySummary}
        />
      ) : briefing ? (
        <DayBriefing
          parts={briefing}
          holidayName={holidayName}
          markLabel={markLabel}
          weather={dayWeather}
          summary={
            <>
              {/* 오너 결정 2026-09-10: 날짜가 선택되면 그날의 **일정 수**(시각 있는 항목)를 노트 수와 같이 적는다.
                  구분자는 문구에 박지 않는다 — 로케일마다 어순이 달라진다. */}
              {t("home.cal_day_events", { count: plan?.timed.length ?? 0 })}
              {" · "}
              {t("home.cal_day_notes", { count: collapsedDetailNotes.length })}
            </>
          }
        />
      ) : (
        // 월 모드 — 그릴 날이 없으니 브리핑도 없다. 월 라벨 + 노트 수의 기존 헤더 그대로.
        <h3
          style={{
            margin: 0,
            fontSize: "var(--text-md)",
            fontWeight: 600,
            fontFamily: "var(--font-heading)",
            flex: "none",
          }}
        >
          {monthLabel ?? t("home.cal_pick_day")}
          <span
            style={{
              color: "var(--faint)",
              fontWeight: 400,
              fontSize: "var(--text-xs)",
              marginLeft: "var(--space-3)",
            }}
          >
            {t("home.cal_day_notes", { count: collapsedDetailNotes.length })}
          </span>
        </h3>
      )}

      {/* 브리핑(오늘 요약)과 그 아래를 가르는 선 하나. 월 모드에는 요약이 없으니 선도 없다. DatesPanel 의 초안 정밀도 블록과 같은 토큰·형태(--divider 1px). */}
      {briefing && !compact && (
        <div
          aria-hidden
          data-testid="cal-briefing-divider"
          style={{ flex: "none", borderTop: "1px solid var(--divider)" }}
        />
      )}

      {!hasNotes && !hasInlineTasks && (
        <div style={{ color: "var(--faint)", fontSize: "var(--text-sm)", flex: "none" }}>
          {emptyText}
        </div>
      )}

      {selectedDay && <OpenInBriefButton day={selectedDay} />}

      {hiddenCount > 0 && (
        <div
          data-testid="cal-filter-hidden"
          style={{ flex: "none", display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap", color: "var(--faint)", fontSize: "var(--text-xs)" }}
        >
          <span>{t("home.cal_filter_hidden", { count: hiddenCount })}</span>
          <button
            type="button"
            className="btn btn--sm"
            data-testid="cal-filter-hidden-clear"
            onClick={() => useSearchStore.setState({ folderFilter: null } as never)}
          >
            {t("home.cal_filter_hidden_clear")}
          </button>
        </div>
      )}

      {listItems.length > 0 && (
        <AllDayStrip
          items={listItems}
          hasAxis={false}
          selectedDay={selectedDay}
          focusedNoteId={focusedNoteId}
          onFocus={onFocus}
          onOpen={onOpen}
          excerpts={excerpts}
          uiLang={uiLang}
          searchHits={searchHits}
          folderScope={hideByFilter ? null : folderScope}
          timeLabels={timeLabels}
        />
      )}

      {/* Inline Tasks (체크리스트 할 일) Section */}
      {hasInlineTasks && (
        <div
          data-testid="cal-inline-tasks"
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "var(--space-3)",
            flex: "none",
            marginTop: "var(--space-2)",
            paddingTop: "var(--space-4)",
            borderTop: "1px solid var(--line)",
          }}
        >
            <SectionLabel text={t("home.cal_inline_tasks")} />
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "var(--space-2)",
              }}
            >
              {activeInlineTasks.map((task) => (
                <div
                  key={task.id}
                  data-testid={`cal-inline-task-${task.id}`}
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: "var(--space-2)",
                    padding: "var(--space-2) var(--space-3)",
                    borderRadius: "var(--radius-sm)",
                    border: "1px solid var(--line)",
                    background: "transparent",
                  }}
                >
                  <input
                    type="checkbox"
                    data-testid={`cal-inline-task-checkbox-${task.id}`}
                    checked={task.completed}
                    onChange={() => handleToggleTask(task)}
                    style={{
                      marginTop: "var(--space-2xs)",
                      width: 14,
                      height: 14,
                      flex: "none",
                      accentColor: "var(--accent)",
                      cursor: "pointer",
                    }}
                  />
                  <div
                    style={{
                      flex: 1,
                      minWidth: 0,
                      display: "flex",
                      flexDirection: "column",
                      gap: "var(--space-2xs)",
                      cursor: "pointer",
                    }}
                    onClick={() => onFocus(task.noteId)}
                    onDoubleClick={() => onOpen(task.noteId)}
                  >
                    <span
                      style={{
                        fontSize: "var(--text-sm)",
                        color: task.completed ? "var(--faint)" : "var(--text)",
                        textDecoration: task.completed ? "line-through" : "none",
                        wordBreak: "break-word",
                        lineHeight: 1.4,
                      }}
                    >
                      {task.text}
                    </span>
                    <span
                      style={{
                        fontSize: "var(--text-2xs)",
                        color: "var(--faint)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                      title={task.noteTitle}
                    >
                      {task.noteTitle}
                    </span>
                  </div>
                </div>
              ))}
            </div>
        </div>
      )}
    </div>
  );
}

/**
 * PLAN-2026-10-10 W-E (D5) — 사이드바 "오늘 할 일"의 한 줄 헤더. 오너 요청: 큰 브리핑(연월 /
 * 큰 일·요일 / 날씨 / 요약 / 구분선)이 ≈400px 칼럼의 위쪽을 먹어 세로 시간축이 바닥에 눌려
 * 있었다. 한 줄 = [날짜] [날씨] [공휴일·기념일·요약 (말줄임)] ……… [현재 시각].
 *
 * · 날짜는 Intl 이 로케일 어순으로 만든다(formatToParts) — 문구 키를 새로 만들지 않고, 일 숫자
 *   조각만 `cal-briefing-day` 로 감싸 큰 브리핑과 같은 testid 를 지킨다. UTC 규칙은 브리핑과 같다.
 * · 날씨 라벨은 큰 브리핑·월 그리드처럼 title 툴팁(같은 값은 같은 대접).
 * · 현재 시각은 TimeAxis 의 현재 시각 눈금과 **같은 틱 방식**(readNowTick + 1분 setInterval)이다.
 *   둘은 같은 커밋에서 마운트되므로 함께 넘어간다 — 벽시계 정렬 훅(src/briefing/hooks/useNow)을
 *   여기만 쓰면 축 라벨과 최대 59초 엇갈린다. ponytail: 둘 다 정각 분보다 최대 59초 늦을 수 있다.
 *   고치려면 TimeAxis·여기를 함께 useNow(60_000) 로 옮기고, 그 모듈 스토어가 테스트 사이
 *   setSystemTime 으로 시간이 뒤로 갈 때 낡은 값을 쥐는 문제(resetNowStores)까지 같이 정리한다.
 * · 이 컴포넌트가 따로 있는 이유: 1분 틱의 재렌더를 이 한 줄에 가둔다(본체 전체가 매분 다시
 *   그려지지 않게), 그리고 훅이 조건부로 불리지 않게(compact 일 때만 **마운트**된다).
 */
export function CompactDayHeader({
  selectedDay,
  uiLang,
  holidayName,
  markLabel,
  weather,
  summary,
}: {
  selectedDay: string;
  uiLang: string;
  holidayName: string | null;
  markLabel: string | null;
  weather: { code: number; max: number; min: number } | null;
  summary: string;
}) {
  const [nowTick, setNowTick] = useState(readNowTick);
  useEffect(() => {
    const id = setInterval(() => {
      const tick = readNowTick();
      setNowTick(tick);
      // U-8: 대시보드(HomeTab 의 분 틱)가 안 떠 있으면 todayIso 를 갱신하는 곳이 없다 — 자정을 넘기면 여기서 올린다.
      if (useUiStore.getState().todayIso !== tick.todayIso) useUiStore.getState().setTodayIso(tick.todayIso);
    }, 60_000);
    return () => clearInterval(id);
  }, []);
  const dateParts = useMemo(
    () =>
      new Intl.DateTimeFormat(uiLang || "en", {
        month: "short",
        day: "numeric",
        weekday: "short",
        timeZone: "UTC",
      }).formatToParts(new Date(`${selectedDay}T00:00:00Z`)),
    [selectedDay, uiLang],
  );
  const visual = weather ? weatherCodeToVisual(weather.code, weather.max) : null;
  const nowText = formatHhmm(nowTick.minutes);
  const nowLabel = t("home.cal_now_time");
  return (
    <div
      data-testid="cal-day-briefing"
      data-variant="compact"
      style={{
        flex: "none",
        display: "flex",
        alignItems: "center",
        gap: "var(--space-3)",
        minWidth: 0,
        fontFamily: "var(--font-heading)",
        fontSize: "var(--text-sm)",
        lineHeight: "var(--lh-tight)",
        whiteSpace: "nowrap",
      }}
    >
      <span
        data-testid="cal-briefing-date"
        style={{ flex: "none", fontWeight: 600, fontVariantNumeric: "tabular-nums" }}
      >
        {dateParts.map((p, i) =>
          p.type === "day" ? (
            <span key={i} data-testid="cal-briefing-day">
              {p.value}
            </span>
          ) : (
            p.value
          ),
        )}
      </span>
      {visual && weather && (
        <span
          data-testid="cal-briefing-weather"
          title={`${t(weatherLabelKey(weather.code))} ${Math.round(weather.max)}°/${Math.round(weather.min)}°`}
          style={{
            flex: "none",
            display: "flex",
            alignItems: "center",
            gap: "var(--space-1)",
            fontSize: "var(--text-xs)",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          <visual.Icon size={14} strokeWidth={1.8} style={{ color: visual.colorVar, flex: "none" }} />
          <span style={{ color: weatherTempColorVar(weather.max, weather.min) }}>
            {Math.round(weather.max)}°
          </span>
          <span style={{ color: "var(--faint)" }}>{Math.round(weather.min)}°</span>
        </span>
      )}
      {/* 공휴일·기념일·요약 — 좁으면 이 조각만 말줄임으로 줄어든다(날짜·날씨·시각은 안 줄어든다). */}
      <span
        title={[holidayName, markLabel, summary].filter(Boolean).join(" · ")}
        style={{
          flex: 1,
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
          fontSize: "var(--text-xs)",
          color: "var(--faint)",
        }}
      >
        {holidayName && (
          <span data-testid="cal-briefing-holiday" style={{ color: toneColor("sun") }}>
            {holidayName}
            {" · "}
          </span>
        )}
        {markLabel && (
          <span data-testid="cal-briefing-mark" style={{ color: "var(--accent)" }}>
            {markLabel}
            {" · "}
          </span>
        )}
        {/* 요약("일정 N개 · 노트 N개")은 여기서 빠졌다 — 날짜·날씨·시각과 한 줄이라 "일정 1개 · 노…"
            로 잘렸다. 축 도구 줄(TimeAxis toolbarHint)이 전문을 말하고, 여기는 툴팁만 남긴다. */}
      </span>
      {selectedDay === nowTick.todayIso && (
      <span
        data-testid="cal-briefing-now"
        title={nowLabel}
        style={{
          flex: "none",
          fontWeight: 600,
          fontVariantNumeric: "tabular-nums",
          color: "var(--text)",
        }}
      >
        {nowText}
      </span>
      )}
    </div>
  );
}
