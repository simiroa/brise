import { createElement, type ComponentType, type ReactNode } from "react";
import type { DashboardTabEntry, DashboardTabId } from "../stores/settings";
import type { DashboardStartMode } from "../stores/prefs";
import type { IconProps } from "../components/icons";
import {
  IconNewspaper,
  IconKanban,
  IconCalendar,
  IconTimeline,
  IconMap,
  IconGraph,
} from "../components/icons";

export interface DashboardTabDef {
  id: DashboardTabId;
  labelKey: string;
}

// 대시보드 탭(대시보드 내부 뷰 전환 5종 — 최상단 노트 탭(TabBar)과는 다른 개념, docs/GLOSSARY.md
// 참고) 아이콘/라벨의 단일 소스. 예전엔 HomeTab.tsx(실 탭바) · DashboardTabsSection.tsx(설정) ·
// DashboardMiniPreview.tsx(설정 미리보기) 3곳이 각자 아이콘 맵을 하드코딩해 갈라졌었다 — 같은
// layout-grid 글리프가 실 화면에선 "공간", 설정에선 "칸반(구 상태)"을 가리켜 사용자가 아이콘으로
// 기능을 식별할 수 없었다. 정답은 실 탭바(HomeTab.tsx) 기준.
// (공간 탭은 2026-08-27 플러그인 창으로 분리돼 여기서 빠졌다 — PLAN-2026-08-27-space-plugin-rebuild)
const ICON: Record<DashboardTabId, ComponentType<IconProps>> = {
  brief: IconNewspaper, // 브리프 탭 — 브리핑 버튼(BriefingButton)과 같은 글리프
  board: IconKanban, // = 칸반 (내부 식별자는 마이그레이션 호환성 때문에 board 유지, docs/GLOSSARY.md)
  calendar: IconCalendar,
  timeline: IconTimeline,
  map: IconMap,
  graph: IconGraph,
};

// 기본 순서: 브리프 → 달력 → 타임라인 → 지도 → 칸반 → 관계. (PLAN-2026-11-08-brief-window-design-feedback.md §8.2)
export const DASHBOARD_TABS: DashboardTabDef[] = [
  { id: "brief", labelKey: "home.tab_brief" },
  { id: "calendar", labelKey: "home.tab_calendar" },
  { id: "timeline", labelKey: "home.tab_timeline" },
  { id: "map", labelKey: "home.tab_map" },
  { id: "board", labelKey: "home.tab_board" },
  { id: "graph", labelKey: "home.tab_graph" },
];

// 실 탭바(HomeTab.tsx :300) 기준 굵기 — 호출처가 size 를 다르게 넘겨도(설정 15/미리보기 13)
// 굵기는 항상 이 값으로 고정해 3곳의 아이콘이 같은 그림으로 보이게 한다.
const STROKE_WIDTH = 2;

/** 대시보드 탭 아이콘 렌더. size 만 호출처가 고르고 굵기는 이 모듈이 정한다. */
export function renderDashboardTabIcon(id: DashboardTabId, size: number): ReactNode {
  return createElement(ICON[id], { size, strokeWidth: STROKE_WIDTH, "aria-hidden": true });
}

const LABEL_KEY = new Map(DASHBOARD_TABS.map((tab) => [tab.id, tab.labelKey]));

/** id → i18n 라벨 키. 알 수 없는 id면 id 문자열 자체로 폴백(안전한 폴백). */
export function dashboardTabLabelKey(id: DashboardTabId): string {
  return LABEL_KEY.get(id) ?? id;
}

/**
 * 저장된 탭 순서·활성(`dashboard_tabs`) → 탭 스트립에 실제로 그릴 탭 목록.
 * W4: 탭 순서는 DASHBOARD_TABS 로 고정되며, 사용자가 저장한 순서는 무시하고 켜진(enabled !== false) 탭만 필터링한다.
 */
export function orderedVisibleTabs(entries: readonly DashboardTabEntry[] | null | undefined): DashboardTabDef[] {
  const disabledIds = new Set<string>();
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      if (entry && entry.enabled === false) {
        disabledIds.add(entry.id);
      }
    }
  }
  return DASHBOARD_TABS.filter((tab) => !disabledIds.has(tab.id));
}

/**
 * 앱을 열 때 처음 보일 탭(D2). "first" = 보이는 탭의 첫째, "last" = 마지막에 본 탭(켜져 있고 보이는 탭일 때만), 아니면 첫째.
 * 보이는 탭이 하나도 없으면 null(호출자가 아무것도 하지 않는다).
 */
export function resolveStartTab(
  mode: DashboardStartMode,
  lastTab: string,
  visible: readonly DashboardTabDef[],
): DashboardTabId | null {
  if (visible.length === 0) return null;
  if (mode === "last") {
    const hit = visible.find((tab) => tab.id === lastTab);
    if (hit) return hit.id;
  }
  return visible[0].id;
}
