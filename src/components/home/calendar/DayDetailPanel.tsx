/**
 * 날짜 상세 — 달력 탭 오른쪽 패널(DayDetailPanel)과 사이드바 달력(CalendarExpanded 의 DayDetailBody)이 같이 쓴다.
 *
 * PLAN-2026-11-25 (E5~E9 — PLAN-2026-11-08 D9·D21 을 되돌림): 날짜를 고르면 **브리프와 같은 하루 타임라인**(DayTimeline)이다.
 *   위 = 날짜·날씨 칩 + 챗 아이콘 / 종일 가로 줄 / 시간축(남은 높이 전부, 자체 스크롤) / 아래 = 할 일 접힘.
 * 시각 있는 노트의 세로 목록은 없다(축이 대신한다). 폴더 필터·검색은 숨기지 않고 흐리게(MonthGrid 와 같은 규칙).
 * 월 모드(selectedDay === null)는 그릴 축이 없으니 그 달 노트의 세로 카드 목록이다.
 */
import type { CalendarItem } from "../../../lib/commands.gen";
import { t } from "../../../i18n/t";
import { useSettingsStore } from "../../../stores/settings";
import type { DailyForecast, LatLng } from "../../../lib/weather";
import { AddDayToChatButton } from "./AddDayToChatButton";
import { AllDayStrip } from "./AllDayStrip";
import { AxisConfirmDialog } from "./AxisConfirmDialog";
import { DayTimeline } from "./DayTimeline";
import { DayWeatherChip } from "./DayWeatherChip";
import { useAxisConfirmFlow } from "./useAxisConfirmFlow";

export type DayDetailBodyProps = {
  selectedDay: string | null;
  monthLabel?: string;
  /** 그 날의 공휴일 이름 — CalendarTab 이 이미 갖고 있는 useHolidayMap 에서 골라 내려준다. */
  holidayName?: string | null;
  /** 그 날의 기념일 이름표(빨간 날 아님) — useDayMarkMaps().labels 에서 골라 내려준다. */
  markLabel?: string | null;
  /** MonthGrid 가 쓰는 것과 **같은** 일별 예보와 그 위치 — 날짜 칩이 쓴다. */
  forecast?: DailyForecast | null;
  weatherLoc?: LatLng | null;
  /** 월 모드의 목록 — 날짜가 선택되면 쓰지 않는다(타임라인이 자기 조회를 갖는다). */
  monthNotes?: CalendarItem[];
  /** Double-click — opens the note tab. */
  onOpen: (noteId: string) => void;
  /** Single-click focus (map view pattern). 안 넘기면 타임라인이 자기 포커스를 갖는다. */
  onFocus?: (noteId: string) => void;
  focusedNoteId?: string | null;
  searchHits?: Set<string> | null;
  folderScope?: ReadonlySet<string> | null;
  /** 사이드바 "오늘 할 일" 변형 — 축 도구 줄의 "다음 HH:MM"과 아래 여백. */
  compact?: boolean;
};

/**
 * 껍데기 — 대시보드가 쓰던 `<aside data-testid="cal-detail">`(폭·왼쪽 선·왼쪽 여백)만 남기고 안은 전부
 * DayDetailBody 다. **훅 0** — 훅이 조기 반환 아래로 내려가 앱이 백지가 되는 이 파일의 고질적 함정은
 * 본체가 훅을 전부 갖고 껍데기가 하나도 안 가지면 구조적으로 안 생긴다. 축은 자기 안에서 구르고, 칸이 축의 바닥보다 낮을 때만 이 aside 가 구른다.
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

/** 본체. 자기 폭을 정하지 않는다(`width` 없음, `minWidth: 0`) — 대시보드는 위 aside 가, 사이드바는 자기 칼럼이 폭과 스크롤을 준다. */
export function DayDetailBody({
  selectedDay,
  monthLabel,
  holidayName = null,
  markLabel = null,
  forecast = null,
  weatherLoc = null,
  monthNotes = [],
  onOpen,
  onFocus,
  focusedNoteId,
  searchHits = null,
  folderScope = null,
  compact = false,
}: DayDetailBodyProps) {
  const uiLang = useSettingsStore((s) => s.uiLang);
  const monthConfirm = useAxisConfirmFlow({ selectedDay: null });

  if (selectedDay) {
    return (
      <div style={{ flex: "1 0 auto", minWidth: 0, display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
        <div className="day-head">
          <DayWeatherChip day={selectedDay} holidayName={holidayName} markLabel={markLabel} forecast={forecast} loc={weatherLoc} />
          <AddDayToChatButton day={selectedDay} />
        </div>
        <DayTimeline
          day={selectedDay}
          onOpen={onOpen}
          onFocus={onFocus}
          focusedNoteId={focusedNoteId}
          searchHits={searchHits}
          folderScope={folderScope}
          compact={compact}
          showTasks
        />
      </div>
    );
  }

  return (
    <div style={{ flex: 1, minHeight: 0, minWidth: 0, display: "flex", flexDirection: "column", gap: "var(--space-5)", overflowY: "auto" }}>
      {/* 월 모드 — 월 라벨 + 노트 수. */}
      <h3 style={{ margin: 0, fontSize: "var(--text-md)", fontWeight: 600, fontFamily: "var(--font-heading)", flex: "none" }}>
        {monthLabel ?? t("home.cal_pick_day")}
        <span style={{ color: "var(--faint)", fontWeight: 400, fontSize: "var(--text-xs)", marginLeft: "var(--space-3)" }}>
          {t("home.cal_day_notes", { count: monthNotes.length })}
        </span>
      </h3>
      {monthNotes.length === 0 ? (
        <div style={{ color: "var(--faint)", fontSize: "var(--text-sm)", flex: "none" }}>{t("home.cal_empty_month")}</div>
      ) : (
        <AllDayStrip
          items={monthNotes}
          hasAxis={false}
          selectedDay={null}
          focusedNoteId={focusedNoteId}
          onFocus={onFocus}
          onOpen={onOpen}
          uiLang={uiLang}
          searchHits={searchHits}
          folderScope={folderScope}
          onRequestConfirm={monthConfirm.setConfirm}
        />
      )}
      <AxisConfirmDialog
        confirm={monthConfirm.confirm}
        onResolveRepeatApply={monthConfirm.resolveRepeatApply}
        onResolveDeleteRepeat={monthConfirm.resolveDeleteRepeat}
        onResolveDeleteEvent={monthConfirm.resolveDeleteEvent}
        onCancel={monthConfirm.cancelConfirm}
      />
    </div>
  );
}
