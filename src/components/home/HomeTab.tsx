/**
 * Fixed home/dashboard surface — all dashboard waves (tabs + header).
 *
 * Layout reference only: docs/mockups/dashboard-home-tab.html.
 * Tokens only — no mockup CSS copy-paste.
 *
 * Font-role rule for src/components/home/** (dashboard QA cleanup — apply consistently, don't
 * reintroduce the CalendarTab/TimelineTab mix this fixed):
 *   - Tab labels, column titles, calendar month title → var(--font-heading).
 *   - Note-content-ish text (calendar day-detail excerpt, filmstrip subtitle, etc.) →
 *     var(--font-editor). The calendar excerpts (AllDayStrip `cal-detail-excerpt-*`, TimeChip
 *     `cal-chip-excerpt-*`) are the canonical examples — keep them serif. (The old header quote,
 *     PhraseRow, moved to the briefing window on 2026-10-19 — GRILL-2026-10-19 R4.)
 *   - Everything else (badges, buttons, labels, numeric readouts) → inherit (--font-body),
 *     i.e. no explicit fontFamily. The calendar day-detail *heading* (h3, e.g. "July 15,
 *     Wednesday") stays heading-font like a section title even though it's not literally a
 *     tab/column/month label — it plays the same role. The meta line under it (due date /
 *     event-range text) is NOT content, so it inherits body rather than editor.
 *
 * Inner-tabs row: 탭 줄 하나뿐이다(PLAN-2026-11-08-brief-tab W9, D3). 대시보드에는 검색창·필터 버튼·필터 칩 줄이 없다 — 검색·필터는 사이드바 하나
 * (`useSearchStore`, 폴더 필터 포함)이고, 각 탭은 그 상태를 읽어 흐리게/거른다. 가운데 검색 칸을 대칭으로 맞추던 3열 grid 가 탭 줄을 잘랐다.
 * Horizontal inset matches HomeHeader (--content-inset, W24) so left edges align.
 */
import { Suspense, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
// 대시보드 공용 스타일(graph/map/calendar 우측 패널 등). 예전에는 HomeMapPane 이 혼자 import 했는데 그 페인이
// 지연 로드로 바뀌면서, 지도 탭을 한 번도 안 열면 항상 보이는 nav 의 .folder-dot 이
// 브라우저 기본 버튼 스타일(회색 배경 + 흰 테두리)로 남는 사고가 났다. 대시보드 셸이
// 소유해야 지연 로드 순서와 무관하게 항상 적용된다.
import "../../styles/dashboardList.css";
import { useUiStore, type HomeInnerTab } from "../../stores/ui";
import { useSettingsStore } from "../../stores/settings";
import { orderedVisibleTabs, resolveStartTab } from "../../lib/dashboardTabs";
import { reportFallback } from "../../lib/diag";
import { DashboardTabStrip } from "./DashboardTabStrip";
import { useSearchCursorReveal } from "./useSearchCursorReveal";
import { BoardPane } from "./BoardPane";
import { ErrorBoundary } from "../common/ErrorBoundary";
import { BriefTab, CalendarTab, TimelineTab, HomeMapPane, GraphTab, WorldMapGL } from "../../lazySurfaces";
import { isoLocal } from "../../lib/dateUtils";






// 날짜 분 틱 — 예전엔 HomeHeader 가 갖고 있던 타이머다(대시보드의 유일한 날짜 타이머: CalendarTab 은 이 틱이 올리는
// uiStore.todayIso 에 얹힌다). 헤더를 걷으면서(PLAN-2026-11-08-brief-tab D14) 이 타이머는 HomeTab 으로 이사했다.
const TODAY_TICK_MS = 60_000;
// 설정(마지막에 본 탭·시작 규칙)이 이만큼 안 와도 시작 탭을 정한다 — 영원히 빈 대시보드를 두지 않는다.
const START_TAB_WAIT_MS = 1500;

// 탭 버튼에 마우스를 올리면 그 탭의 지연 화면을 미리 받는다 — 첫 클릭의 대기 화면(React 19 300ms)을 피한다.
// 지도 탭은 페인과 그 안의 지도 엔진(WorldMapGL)을 함께 받는다. 칸반은 지연 화면이 아니다.
const TAB_SURFACES: Partial<Record<HomeInnerTab, Array<{ preload: () => Promise<void> }>>> = {
  brief: [BriefTab],
  calendar: [CalendarTab],
  timeline: [TimelineTab],
  map: [HomeMapPane, WorldMapGL],
  graph: [GraphTab],
};
const preloadHomeTab = (id: HomeInnerTab) => {
  for (const c of TAB_SURFACES[id] ?? []) void c.preload();
};

function paneLayer(active: boolean, scroll: boolean): CSSProperties {
  return {
    position: "absolute",
    inset: 0,
    display: active ? "flex" : "none",
    flexDirection: "column",
    overflow: scroll ? "auto" : "hidden",
    pointerEvents: active ? "auto" : "none",
    zIndex: active ? 1 : 0,
  };
}

export function HomeTab() {
  const homeInnerTab = useUiStore((s) => s.homeInnerTab);
  const setHomeInnerTab = useUiStore((s) => s.setHomeInnerTab);
  const dashboardTabs = useSettingsStore((s) => s.dashboardTabs);
  const settingsLoaded = useSettingsStore((s) => s.loaded);
  const startMode = useSettingsStore((s) => s.dashboardStartMode);
  const lastTab = useSettingsStore((s) => s.dashboardLastTab);
  const setDashboardLastTab = useSettingsStore((s) => s.setDashboardLastTab);
  const startResolved = useUiStore((s) => s.homeStartResolved);
  // 시작 탭으로 정해진 탭 · 사용자가 거기서 한 번이라도 옮겼나 · 마지막으로 저장을 시도한 값 — "마지막에 본 탭" 저장 규칙(아래 효과)이 쓴다.
  const startTabRef = useRef<HomeInnerTab | null>(null);
  const navigatedRef = useRef(false);
  const lastAttemptRef = useRef<HomeInnerTab | null>(null);
  const markHomeStartResolved = useUiStore((s) => s.markHomeStartResolved);

  useSearchCursorReveal(); // 사이드바 검색 커서 → 대시보드 패널 따라가기(W12 D2)

  // 순서·활성 규칙은 설정 미리보기와 같은 한 곳(lib/dashboardTabs.orderedVisibleTabs).
  const orderedTabs = useMemo(() => orderedVisibleTabs(dashboardTabs), [dashboardTabs]);

  // 날짜 분 틱(HomeHeader 에서 이사 — 위 TODAY_TICK_MS 주석).
  useEffect(() => {
    const id = setInterval(() => useUiStore.getState().setTodayIso(isoLocal(new Date())), TODAY_TICK_MS);
    return () => clearInterval(id);
  }, []);

  // 시작 탭 — 앱 실행당 한 번, 설정이 로드된 뒤(D2: 마지막에 본 탭 우선, 설정으로 "첫 번째 탭" 고정). 그 전에는 어떤 페인도 마운트하지
  // 않아 잘못된 탭이 한 번 떴다 사라지는(그 탭의 IPC 가 헛도는) 일이 없다. 설정이 오지 않으면 대기 시간 뒤 기본 탭으로 간다.
  useEffect(() => {
    if (startResolved) return;
    const resolve = () => {
      const id = resolveStartTab(startMode, lastTab, orderedTabs);
      if (id) setHomeInnerTab(id);
      startTabRef.current = id ?? useUiStore.getState().homeInnerTab;
      markHomeStartResolved();
    };
    if (settingsLoaded) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      reportFallback("home", "start_tab_settings_slow", "settings not loaded in time; opened the default tab");
      resolve();
    }, START_TAB_WAIT_MS);
    return () => clearTimeout(timer);
  }, [startResolved, settingsLoaded, startMode, lastTab, orderedTabs, setHomeInnerTab, markHomeStartResolved]);

  // 마지막에 본 탭 기억 — **사용자가** 시작 탭에서 옮긴 뒤의 이동만 저장한다. 설정이 늦어 기본 탭으로 시작했을 때(위 대기 시간 폴백) 그 기본값이
  // 저장돼 있던 마지막 탭을 덮지 않게 하고(W11), 같은 값은 한 번만 시도한다 — 저장이 실패하면 setSimplePref 가 lastTab 을 되돌려 이 효과가
  // 다시 돌았고, 그러면 실패가 무한 재시도가 됐다.
  useEffect(() => {
    if (!startResolved) return;
    if (!navigatedRef.current) {
      if (homeInnerTab === startTabRef.current) return;
      navigatedRef.current = true;
    }
    if (!settingsLoaded || homeInnerTab === lastTab || lastAttemptRef.current === homeInnerTab) return;
    lastAttemptRef.current = homeInnerTab;
    void setDashboardLastTab(homeInnerTab).catch(() => {
      // silent-ok: 마지막 탭 기억은 곁다리 — 저장이 실패해도(setSimplePref 가 화면을 되돌린다) 대시보드 사용에는 영향이 없다.
    });
  }, [startResolved, settingsLoaded, homeInnerTab, lastTab, setDashboardLastTab]);

  // W23-a: 활성 탭이 꺼지면 탭 스트립 한 곳에서 첫 활성 탭으로 폴백 (W7 §7.3 이 미룬 처리).
  useEffect(() => {
    if (orderedTabs.length === 0) return;
    if (!orderedTabs.some((tab) => tab.id === homeInnerTab)) {
      setHomeInnerTab(orderedTabs[0].id);
    }
  }, [orderedTabs, homeInnerTab, setHomeInnerTab]);

  const [visited, setVisited] = useState<ReadonlySet<HomeInnerTab>>(() => new Set<HomeInnerTab>());
  // 시작 탭이 정해지기 전에는 어떤 페인도 "방문"으로 치지 않는다(위 시작 탭 효과).
  const mounted = (id: HomeInnerTab) => startResolved && (visited.has(id) || id === homeInnerTab);
  useEffect(() => {
    if (!startResolved) return;
    setVisited((prev) => {
      if (prev.has(homeInnerTab)) return prev;
      const next = new Set(prev);
      next.add(homeInnerTab);
      return next;
    });
  }, [startResolved, homeInnerTab]);
  return (
    <div
      data-testid="home-tab"
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      <div className="home-nav-wrap">
        <nav
          data-testid="home-inner-tabs"
          style={{
            flex: "none",
            display: "flex",
            alignItems: "center",
            minWidth: 0,
            // W24: 좌우 → --content-inset — HomeHeader와 함께 노트 TitleBar 인셋(14px)으로 통일(홈↔노트 좌측 정렬).
            padding: "var(--space-5) var(--content-inset) var(--space-4)",
          }}
        >
          {/* 탭 줄은 줄바꿈하지 않는다 — 좁은 창에서는 DashboardTabStrip 이 가로로 팬(스크롤바 숨김)해 이 줄의 높이가 폭과 무관하게 일정하다. */}
          <DashboardTabStrip
            activeId={homeInnerTab}
            onSelect={setHomeInnerTab}
            onTabIntent={preloadHomeTab}
            orderedTabs={orderedTabs}
          />
        </nav>
      </div>

      <div
        data-testid="home-pane"
        data-pane={homeInnerTab}
        style={{
          flex: 1,
          minHeight: 0,
          position: "relative",
          overflow: "hidden",
        }}
      >
        {mounted("brief") && (
          <div data-testid="home-pane-brief" style={paneLayer(homeInnerTab === "brief", false)}>
            <ErrorBoundary><Suspense fallback={null}><BriefTab active={homeInnerTab === "brief"} /></Suspense></ErrorBoundary>
          </div>
        )}
        {mounted("board") && (
          <div data-testid="home-pane-board" style={paneLayer(homeInnerTab === "board", true)}>
            <ErrorBoundary><BoardPane active={homeInnerTab === "board"} /></ErrorBoundary>
          </div>
        )}
        {mounted("calendar") && (
          <div data-testid="home-pane-calendar" style={paneLayer(homeInnerTab === "calendar", true)}>
            <ErrorBoundary><Suspense fallback={null}><CalendarTab active={homeInnerTab === "calendar"} /></Suspense></ErrorBoundary>
          </div>
        )}
        {mounted("timeline") && (
          <div data-testid="home-pane-timeline" style={paneLayer(homeInnerTab === "timeline", true)}>
            <ErrorBoundary><Suspense fallback={null}><TimelineTab /></Suspense></ErrorBoundary>
          </div>
        )}
        {mounted("map") && (
          <div data-testid="home-pane-map" style={paneLayer(homeInnerTab === "map", false)}>
            <ErrorBoundary><Suspense fallback={null}><HomeMapPane active={homeInnerTab === "map"} /></Suspense></ErrorBoundary>
          </div>
        )}
        {mounted("graph") && (
          <div data-testid="home-pane-graph" style={paneLayer(homeInnerTab === "graph", false)}>
            <ErrorBoundary><Suspense fallback={null}><GraphTab active={homeInnerTab === "graph"} /></Suspense></ErrorBoundary>
          </div>
        )}
      </div>
    </div>
  );
}
