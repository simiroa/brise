import "../styles/mobileBrief.css";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { upcomingItems, upcomingLabel } from "../briefing/cards/UpcomingCard";
import {
  dayAfter,
  resolveBriefingLocation,
  useBrainProposals,
  useBriefingWeather,
  useNow,
  useScheduleDays,
} from "../briefing/hooks/useBriefingData";
import { useMonthCalendar } from "../briefing/hooks/useMonthCalendar";
import { useOverdue } from "../briefing/hooks/useOverdue";
import { useRegionReady } from "../briefing/hooks/useRegionReady";
import { isNightAt, weatherVisual } from "../briefing/weatherIcons";
import { isWetCode } from "../briefing/weatherScene";
import { dayLabel, weekdayShortLabels } from "../components/home/dateFmt";
import { usePlaceName } from "../components/home/usePlaceName";
import { buildMonthCells, shiftMonth } from "../components/leftpanel/expanded/calendarGrid";
import { t } from "../i18n/t";
import { dayTone, headerTone, useHolidayMap } from "../lib/calendarDay";
import { isoLocal } from "../lib/dateUtils";
import { useBrainSummary } from "../lib/useBrainSummary";
import { weatherTempColorVar } from "../lib/weather";
import { useSettingsStore } from "../stores/settings";
import { MobileDaySheet } from "./lazyTabSheets";
import { MobileBriefHabits } from "./MobileBriefHabits";
import { MobileBriefReview } from "./MobileBriefReview";
import type { QueueStatus } from "./syncQueue";
import { useHorizontalSwipe } from "./useHorizontalSwipe";

type BriefSeg = "plan" | "review";

/**
 * 브리프 탭(W6, 목업 §30·§35·§36·§45·§46·§49).
 * - 날씨 경량 v2 바(`weather_forecast`, 위치 미설정이면 조용히 숨김)
 * - [일정 n | 검토 n] 전환
 *   - 일정: 월 달력(공휴일/일 붉음 · 토 푸름 · 좌우 스와이프 · 오늘 버튼) → 고른 날 일정 줄 + [타임라인][＋] → 하루 시트, 아래 지난 알림·다가오는 일정(고른 날 중복 제외)
 *   - 검토: 상단 통계 타일 둘([어젯밤 정돈] · [남은 검토]) + 검토 덱 + 보류 항목 재검토
 * - 오프라인: 빈 화면 대신 이유 안내 문구 표시.
 */
export function MobileBriefTab({
  status,
  syncRev = 0,
  onOpenNote,
}: {
  status: QueueStatus | null;
  syncRev?: number;
  onOpenNote: (noteId: string) => void;
}) {
  const uiLang = useSettingsStore((s) => s.uiLang) || "ko";
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const weekStart = useSettingsStore((s) => s.weekStart) === "monday" ? "monday" : "sunday";
  const now = useNow(60_000);
  const todayIso = isoLocal(now);
  const offline = status?.reachable === false;

  const [seg, setSeg] = useState<BriefSeg>("plan");
  const [selectedDay, setSelectedDay] = useState(todayIso);
  const [view, setView] = useState(() => ({
    year: Number(todayIso.slice(0, 4)),
    month: Number(todayIso.slice(5, 7)) - 1,
  }));
  const [daySheet, setDaySheet] = useState<{ day: string; autoDraft: boolean } | null>(null);
  const prevTodayRef = useRef(todayIso);
  const selectedDayRef = useRef(selectedDay);
  selectedDayRef.current = selectedDay;

  // 자정 경계 — 직전 "오늘"을 보고 있었을 때만 새 오늘(및 월)을 따라가고, 사용자가 고른 다른 날은 유지한다.
  useEffect(() => {
    const prevToday = prevTodayRef.current;
    if (prevToday === todayIso) return;
    prevTodayRef.current = todayIso;
    if (selectedDayRef.current === prevToday) {
      setSelectedDay(todayIso);
      setView({
        year: Number(todayIso.slice(0, 4)),
        month: Number(todayIso.slice(5, 7)) - 1,
      });
    }
  }, [todayIso]);

  // 날씨 — 본체 BriefHero 의 WebGL 하늘 셰이더 없이 같은 데이터 훅으로 경량 v2 카드만 그린다.
  const mapLocLat = useSettingsStore((s) => s.defaultMapLocation?.lat);
  const mapLocLng = useSettingsStore((s) => s.defaultMapLocation?.lng);
  const mapLocCustomized = useSettingsStore((s) => s.defaultMapLocationCustomized);
  const regionReady = useRegionReady();
  const weather = useBriefingWeather(regionReady && !offline);
  const weatherLoc = useMemo(
    () => (regionReady ? resolveBriefingLocation() : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- location settings or regionReady changed
    [regionReady, mapLocLat, mapLocLng, mapLocCustomized],
  );
  const placeName = usePlaceName(weatherLoc);

  // 달력 데이터 — 오프라인이면 원격 조회를 끄고 거짓 빈 상태 대신 offline_brief_hint 를 띄운다.
  const cells = useMemo(() => buildMonthCells(view.year, view.month + 1, weekStart), [view.year, view.month, weekStart]);
  const monthDays = useMemo(() => cells.flatMap((c) => (c?.iso ? [c.iso] : [])), [cells]);
  const monthCal = useMonthCalendar(monthDays, !offline);
  const holidays = useHolidayMap([view.year]);
  const eventDays = useMemo(
    () => (offline ? new Set<string>() : new Set(monthDays.filter((d) => (monthCal.byDay[d] ?? []).some((e) => e.kind === "event")))),
    [offline, monthDays, monthCal.byDay],
  );

  // 지난 알림 + 다가오는 일정(7일)
  const overdue = useOverdue(!offline);
  const schedule7 = useScheduleDays(todayIso, 7, !offline);
  const overdueNoteIds = useMemo(() => new Set(overdue.items.map((r) => r.note_id)), [overdue.items]);
  const upcoming = useMemo(
    () =>
      offline
        ? []
        : upcomingItems(schedule7.days, now, overdueNoteIds, 168).filter(
            (it) => dayAfter(todayIso, it.dayOffset) !== selectedDay,
          ),
    [offline, schedule7.days, now, overdueNoteIds, todayIso, selectedDay],
  );

  // 세컨드 브레인 검토 + 어젯밤 요약
  const proposalsRes = useBrainProposals(!offline);
  const proposals = offline ? [] : (proposalsRes.data?.items ?? []);
  const brainEnabled = !offline && proposalsRes.data?.enabled === true;
  const brainSummary = useBrainSummary(workspaceId, brainEnabled && seg === "review" && !offline);

  const briefSyncRef = useRef(syncRev);
  const briefReloadRef = useRef<() => void>(() => {});
  briefReloadRef.current = () => {
    monthCal.reload();
    overdue.reload();
    schedule7.reload();
    proposalsRes.reload();
  };
  useEffect(() => {
    if (syncRev === briefSyncRef.current) return;
    briefSyncRef.current = syncRev;
    if (!offline) briefReloadRef.current();
  }, [syncRev, offline]);

  const selectedEntries = offline ? [] : (monthCal.byDay[selectedDay] ?? []);
  const todayEntries = offline ? [] : (monthCal.byDay[todayIso] ?? schedule7.days[0] ?? []);
  const todayEventsCount = todayEntries.filter((e) => e.kind === "event").length;
  const planCount = offline ? 0 : overdue.items.length + todayEventsCount;
  const reviewCount = brainEnabled ? proposals.length : 0;

  const isTodayView =
    view.year === Number(todayIso.slice(0, 4)) &&
    view.month === Number(todayIso.slice(5, 7)) - 1 &&
    selectedDay === todayIso;

  const jumpToday = () => {
    setView({ year: Number(todayIso.slice(0, 4)), month: Number(todayIso.slice(5, 7)) - 1 });
    setSelectedDay(todayIso);
  };

  const moveMonth = (delta: number) => {
    setView((v) => shiftMonth(v.year, v.month, delta));
  };
  const calSwipe = useHorizontalSwipe((step) => moveMonth(step));

  // 날씨 표시값
  const wxNow = weather.data?.now ?? null;
  const wxTodayIdx = weather.data?.daily?.time.indexOf(todayIso) ?? -1;
  const wxMax = wxTodayIdx >= 0 ? weather.data?.daily?.tempMaxC[wxTodayIdx] : undefined;
  const wxMin = wxTodayIdx >= 0 ? weather.data?.daily?.tempMinC[wxTodayIdx] : undefined;
  const wxNight = isNightAt(now.getHours() * 60 + now.getMinutes());
  const wxVisual = wxNow ? weatherVisual(wxNow.weatherCode, wxNight, wxMax) : null;
  const wxWet = wxNow ? isWetCode(wxNow.weatherCode) : false;

  const weekdays = weekdayShortLabels(uiLang, weekStart);
  const monthTitle = dayLabel(`${view.year}-${String(view.month + 1).padStart(2, "0")}-01`, uiLang, {
    year: "numeric",
    month: "long",
  });
  const selectedDayTitle = dayLabel(selectedDay, uiLang, { month: "long", day: "numeric", weekday: "short" });

  return (
    <div className="mobile-brief-tab" data-testid="mobile-brief-tab">
      {regionReady && wxNow && wxVisual && (
        <section className="mobile-wx-bar" aria-label={t("mobile.brief_weather_aria")} data-testid="brief-weather">
          <wxVisual.Icon size={20} strokeWidth={1.8} style={{ color: wxVisual.colorVar }} aria-hidden="true" />
          <b className="mobile-wx-temp">{Math.round(wxNow.tempC)}°</b>
          <span className="mobile-wx-cond">{t(wxVisual.labelKey)}</span>
          {wxMax !== undefined && wxMin !== undefined && (
            <span className="mobile-wx-range" aria-label={t("briefing.weather_range_aria", { max: Math.round(wxMax), min: Math.round(wxMin) })}>
              <span style={{ color: weatherTempColorVar(wxMax, wxMin) }}>{Math.round(wxMax)}°</span>
              <span>/{Math.round(wxMin)}°</span>
            </span>
          )}
          {placeName && <span className="mobile-wx-place">{placeName}</span>}
          {wxWet && <span className="mobile-wx-wet">{t("mobile.brief_weather_wet")}</span>}
        </section>
      )}

      <div className="mobile-seg2" role="tablist" aria-label={t("mobile.brief_tab")}>
        <button
          type="button"
          role="tab"
          aria-selected={seg === "plan"}
          data-testid="brief-seg-plan"
          onClick={() => setSeg("plan")}
        >
          {t("mobile.brief_seg_plan")}
          {planCount > 0 && <b> {planCount}</b>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={seg === "review"}
          data-testid="brief-seg-review"
          onClick={() => setSeg("review")}
        >
          {t("mobile.brief_seg_review")}
          {reviewCount > 0 && <b> {reviewCount}</b>}
        </button>
      </div>

      {seg === "plan" ? (
        <div className="mobile-scroll" data-testid="brief-plan-pane">
          <MobileBriefHabits today={todayIso} weekStart={weekStart} offline={offline} />
          <section className="mobile-card" aria-label={t("briefing.calendar_title")}>
            <header className="mobile-cal-head">
              <div className="mobile-cal-nav">
                <button
                  type="button"
                  className="mobile-iconbtn"
                  aria-label={t("mobile.brief_cal_prev")}
                  onClick={() => moveMonth(-1)}
                >
                  <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M15 6l-6 6 6 6" />
                  </svg>
                </button>
                <b data-testid="brief-cal-title">{monthTitle}</b>
                <button
                  type="button"
                  className="mobile-iconbtn"
                  aria-label={t("mobile.brief_cal_next")}
                  onClick={() => moveMonth(1)}
                >
                  <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M9 6l6 6-6 6" />
                  </svg>
                </button>
              </div>
              <button
                type="button"
                className="mobile-cal-today"
                data-testid="brief-cal-today"
                disabled={isTodayView}
                onClick={jumpToday}
              >
                {t("briefing.day_today")}
              </button>
            </header>

            <div className="mobile-cal-dow" aria-hidden="true">
              {weekdays.map((wd, i) => {
                const tone = headerTone(i, weekStart);
                return (
                  <span key={`${wd}-${i}`} className={tone === "sun" ? "is-off" : tone === "sat" ? "is-sat" : undefined}>
                    {wd}
                  </span>
                );
              })}
            </div>

            <div
              className="mobile-month"
              role="group"
              aria-label={monthTitle}
              {...calSwipe}
            >
              {cells.map((cell, idx) => {
                if (!cell || !cell.iso) {
                  return <span key={`b-${idx}`} className="mobile-day is-blank" aria-hidden="true" />;
                }
                const iso = cell.iso;
                const tone = dayTone(iso, holidays);
                const hasEvent = eventDays.has(iso);
                const holName = holidays.get(iso);
                const cls = [
                  "mobile-day",
                  iso === todayIso && "is-today",
                  tone === "sun" && "is-off",
                  tone === "sat" && "is-sat",
                ]
                  .filter(Boolean)
                  .join(" ");
                return (
                  <button
                    key={iso}
                    type="button"
                    className={cls}
                    data-testid={`brief-cal-day-${iso}`}
                    aria-pressed={selectedDay === iso}
                    aria-label={`${dayLabel(iso, uiLang, { month: "long", day: "numeric" })}${holName ? ` ${holName}` : ""}${hasEvent ? ` · ${t("briefing.cal_has_events")}` : ""}`}
                    onClick={() => setSelectedDay(iso)}
                  >
                    <b>{cell.day}</b>
                    <i className={hasEvent ? "on" : undefined} />
                  </button>
                );
              })}
            </div>

            <div className="mobile-day-head" data-testid="brief-day-head">
              <span className="mobile-day-label">
                <span>
                  {selectedDayTitle}
                  {selectedDay === todayIso ? ` · ${t("briefing.day_today")}` : ""}
                </span>
                {selectedEntries.length > 0 && <b className="mobile-count">{selectedEntries.length}</b>}
              </span>
              <button
                type="button"
                className="mobile-iconbtn"
                data-testid="brief-open-timeline"
                aria-label={t("briefing.axis_title")}
                disabled={offline}
                onClick={() => setDaySheet({ day: selectedDay, autoDraft: false })}
              >
                <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M4 6h16M4 12h10M4 18h14" />
                </svg>
              </button>
              <button
                type="button"
                className="mobile-iconbtn"
                data-testid="brief-add-event"
                aria-label={t("briefing.add")}
                disabled={offline}
                onClick={() => setDaySheet({ day: selectedDay, autoDraft: true })}
              >
                <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>
            </div>

            {offline ? (
              <p className="mobile-day-empty" role="status" data-testid="brief-offline">
                {t("mobile.offline_brief_hint")}
              </p>
            ) : selectedEntries.length === 0 ? (
              <p className="mobile-day-empty" data-testid="brief-day-empty">
                {t("mobile.brief_day_empty")}
              </p>
            ) : (
              <div className="mobile-day-list" data-testid="brief-day-list">
                {selectedEntries.map((entry) => (
                  <button
                    key={entry.key}
                    type="button"
                    className="mobile-row mobile-row--card"
                    onClick={() => {
                      if (entry.noteId) onOpenNote(entry.noteId);
                      else setDaySheet({ day: selectedDay, autoDraft: false });
                    }}
                  >
                    <span className="mobile-row-title">
                      <span>{entry.title}</span>
                      <small>
                        {entry.start
                          ? entry.end
                            ? `${entry.start}–${entry.end}`
                            : entry.start
                          : t("briefing.upcoming_all_day")}
                      </small>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          {!offline && (overdue.items.length > 0 || upcoming.length > 0) && (
            <section className="mobile-card" aria-label={t("briefing.agenda_title")} data-testid="brief-agenda-card">
              {overdue.items.length > 0 && (
                <>
                  <h2 className="mobile-card-sub">{t("briefing.overdue_title")}</h2>
                  {overdue.items.map((item) => (
                    <div key={`${item.note_id}:${item.related_date_id ?? item.kind}`} className="mobile-line">
                      <button
                        type="button"
                        className="mobile-row mobile-row--card"
                        onClick={() => onOpenNote(item.note_id)}
                      >
                        <span className="mobile-row-title">
                          <span>{item.title}</span>
                          {item.fire_at && (
                            <small className={item.kind === "overdue" ? "is-warn" : undefined}>
                              {item.fire_at.slice(0, 16).replace("T", " ")}
                            </small>
                          )}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="mobile-iconbtn"
                        disabled={offline}
                        aria-label={t("mobile.brief_dismiss_reminder", { title: item.title })}
                        onClick={() => void overdue.dismiss(item)}
                      >
                        <svg className="mobile-icon mobile-icon--small" viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M5 12.5l4.2 4.2L19 7" />
                        </svg>
                      </button>
                    </div>
                  ))}
                </>
              )}

              {upcoming.length > 0 && (
                <>
                  <h2 className="mobile-card-sub">{t("briefing.upcoming_title")}</h2>
                  {upcoming.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      className="mobile-row mobile-row--card"
                      onClick={() => {
                        if (item.noteId) onOpenNote(item.noteId);
                      }}
                    >
                      <span className="mobile-row-title">
                        <span>{item.title}</span>
                        <small>{upcomingLabel(item, todayIso, uiLang)}</small>
                      </span>
                    </button>
                  ))}
                </>
              )}
            </section>
          )}
        </div>
      ) : (
        <MobileBriefReview
          workspaceId={workspaceId}
          offline={offline}
          proposals={proposals}
          enabled={brainEnabled}
          loading={proposalsRes.status === "loading"}
          error={proposalsRes.status === "error"}
          summary={brainSummary}
          onReload={proposalsRes.reload}
          onOpenNote={onOpenNote}
        />
      )}

      {daySheet && (
        <Suspense fallback={null}>
          <MobileDaySheet
            day={daySheet.day}
            autoDraft={daySheet.autoDraft}
            onChangeDay={(next) => {
              setDaySheet((prev) => (prev ? { ...prev, day: next, autoDraft: false } : null));
              setSelectedDay(next);
              const ny = Number(next.slice(0, 4));
              const nm = Number(next.slice(5, 7)) - 1;
              if (!Number.isNaN(ny) && !Number.isNaN(nm)) {
                setView((v) => (v.year === ny && v.month === nm ? v : { year: ny, month: nm }));
              }
            }}
            onOpenNote={onOpenNote}
            onClose={() => setDaySheet(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
