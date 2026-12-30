/**
 * Home → Timeline tab (docs/DASHBOARD.md §3.4).
 *
 * Pure SVG/DOM — no D3/chart libs. Data: dashboard_timeline (W3).
 * - Static: points, bars, era bands, axis ticks (TimelineTimeRuler / ItemsLayer.tsx).
 *   Single canvas row; folders are distinguished by paint color (`folderColor`).
 * - Zoom/pan: header minimap brush (Brush.tsx) + right-drag 2D pan (h=view, v=scroll) +
 *   Alt/middle body pan + wheel zoom + scale presets in TimelineHeaderBar.
 * - Empty-area drag → gantt ghost → note_create (inbox); bar-edge drag → resize;
 *   item-body drag → move; right-click → move-to-folder menu (useTimelineDrag.ts).
 * - Item click: single-click focuses; double-click opens note tab.
 * - Virtualization: items outside the view year-window are not mounted.
 * - Capped mode: items empty + year_buckets density marks + banner.
 *
 * Decomposed into:
 * - TimelineHeaderBar.tsx (range control, scale presets, today jump, minimap brush, fit button, eras)
 * - TimelineTimeRuler.tsx (top timeline tick marks, date labels, hover guide)
 * - ItemsLayer.tsx (canvas items, gridlines, eras, histogram buckets, drag ghost)
 * - Brush.tsx (overview minimap track & brush window)
 * - useTimelineDrag.ts (gesture machine)
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { call } from "../../../lib/invoke";
import type { Folder, NoteDate, TimelineResult } from "../../../lib/commands.gen";
import { createNoteWithDates, planDateRemoval, replacePrimaryDate } from "../../../lib/primaryDate";
import { useNoteQueryVersion } from "../../../lib/noteQuery";
import { useSettingsStore } from "../../../stores/settings";
import { useSearchStore } from "../../../stores/search";
import { useUiStore } from "../../../stores/ui";
import { useNotesStore, displayTitle, folderColorOfHue } from "../../../stores/notes";
import { useFolderFilter } from "../../../lib/useFolderFilter";
import { folderDisplayName, folderFilterScope, pickableFolders } from "../../../lib/folderScope";
import { useElementSize } from "../../../lib/useElementSize";
import { clamp, popoverRoot, useDismiss } from "../../../lib/ui";
import { t } from "../../../i18n/t";
import { moveNote } from "../../../lib/noteActions";
import { PromptDialog } from "../../PromptDialog";
import { ContextMenuShell } from "../../common/ContextMenuShell";
import { formatEventDate } from "../../titlebar/eventDate";
import { CreatePopover, placeBesideRect, type AnchorRect } from "../CreatePopover";
import { confirmForDelete, type ConfirmState } from "../calendar/useAxisConfirmFlow";
import { removeDateRow } from "../calendar/dateWrite";
import {
  bucketSearchHitTicks,
  hitTickBucketYearRange,
  SEARCH_HIT_TICK_BUCKETS,
} from "../../leftpanel/expanded/timelineRows";
import { useDashboardSearchHits } from "../useDashboardSearchHits";
import { useDashboardReveal } from "../useDashboardReveal";
import type { BrushHitTick } from "./Brush";
import { TimelineTimeRuler, TodayLine, HoverGuide } from "./TimelineTimeRuler";
import { TimelineHeaderBar } from "./TimelineHeaderBar";
import { ItemsLayer, type YearBucket } from "./ItemsLayer";
import { useTimelineDrag } from "./useTimelineDrag";
import {
  assignItemLanes,
  bucketByStep,
  collapseCrowdedStacks,
  dateToFractionalYear,
  isTimelineDense,
  clampView,
  defaultTimelineView,
  deriveFullRange,
  endDateBeforeBoundary,
  fitViewToItems,
  fractionalYearToDate,
  isYearFilterNarrowed,
  itemIntersectsView,
  itemTimeRange,
  laneGeometry,
  maxVisibleSubLanes,
  minorTickStepForView,
  nearestTick,
  resolveTimelineView,
  timelinePresetView,
  shiftTriple,
  shouldShowLabels,
  startDateAtBoundary,
  tickStepForView,
  tripleToFraction,
  xToYear,
  yearTicks,
  yearToX,
  type DateTriple,
  type OverflowCluster,
  type PackedItem,
  type SnapUnit,
  type YearRange,
} from "./layout";
import { formatTimelineTick } from "../dateFmt";
import "./timeline.css";

const EMPTY_FALLBACK: YearRange = (() => {
  const y = new Date().getFullYear();
  return { from: y - 100, to: y };
})();

/** What "fit" frames: real item spans when uncapped, the year histogram when capped. */
function fitRanges(
  r: TimelineResult | null,
  folderScope: ReadonlySet<string> | null,
): { startYear: number; endYear: number }[] {
  if (!r) return [];
  if (r.capped) {
    return r.year_buckets
      .filter((b) => !folderScope || folderScope.has(b.folder_id))
      .map((b) => ({ startYear: b.year, endYear: b.year + 1 }));
  }
  return r.items
    .filter((it) => !folderScope || folderScope.has(it.folder_id))
    .map((it) => {
      const range = itemTimeRange(it);
      return { startYear: range.start, endYear: range.end };
    });
}

function fmtBoundary(frac: number, step: number, uiLang: string): string {
  return formatTimelineTick(frac, step, uiLang, fractionalYearToDate(frac));
}

const tripleFraction = tripleToFraction;

export function TimelineTab() {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const yearBounds = useSearchStore((s) => s.yearBounds);
  const yearFrom = useSearchStore((s) => s.yearFrom);
  const yearTo = useSearchStore((s) => s.yearTo);
  const setYearRange = useSearchStore((s) => s.setYearRange);
  const selectNote = useNotesStore((s) => s.selectNote);
  const loadTree = useNotesStore((s) => s.loadTree);
  const inboxId = useNotesStore((s) => s.inboxId);
  const folders = useNotesStore((s) => s.folders);
  const { scope: folderScope } = useFolderFilter();

  const [result, setResult] = useState<TimelineResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [fullRange, setFullRange] = useState<YearRange>(EMPTY_FALLBACK);
  const [view, setView] = useState<YearRange>(() => {
    const period = useSearchStore.getState();
    if (isYearFilterNarrowed(period.yearFrom, period.yearTo, period.yearBounds)) {
      return { from: period.yearFrom, to: period.yearTo };
    }
    return defaultTimelineView();
  });
  const viewRef = useRef(view);
  viewRef.current = view;
  const fullRef = useRef(fullRange);
  fullRef.current = fullRange;

  const canvasRef = useRef<HTMLDivElement>(null);
  const brushTrackRef = useRef<HTMLDivElement>(null);

  const { width: canvasW, height: canvasH } = useElementSize(canvasRef, {
    width: 800,
    height: 400,
  });
  const { width: brushW } = useElementSize(brushTrackRef, { width: 800, height: 36 });

  const [creating, setCreating] = useState(false);
  const [hoverTick, setHoverTick] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
  const queryVersion = useNoteQueryVersion();
  const todayFrac = useMemo(() => {
    const now = new Date();
    return dateToFractionalYear(now.getFullYear(), now.getMonth() + 1, now.getDate());
  }, []);

  const fetchFrom = yearBounds.min - 50;
  const fetchTo = yearBounds.max + 50;

  const openNote = useCallback(
    (noteId: string) => {
      void selectNote(noteId);
    },
    [selectNote],
  );

  const [focusedNoteId, setFocusedNoteId] = useState<string | null>(null);

  const applyView = useCallback((from: number, to: number) => {
    const next = clampView(from, to, fullRef.current.from, fullRef.current.to);
    setView(next);
  }, []);

  useDashboardReveal("timeline", (noteId: string) => {
    const summary = useNotesStore.getState().noteIndex.get(noteId);
    let startFraction: number | null = null;

    if (summary) {
      startFraction = tripleToFraction({
        year: summary.year,
        month: summary.month ?? null,
        day: summary.day ?? null,
      });
    } else {
      const it = result?.items.find((i) => i.note_id === noteId);
      if (it) {
        startFraction = tripleToFraction({
          year: it.year,
          month: it.month ?? null,
          day: it.day ?? null,
        });
      }
    }

    if (startFraction != null) {
      const span = Math.max(1, viewRef.current.to - viewRef.current.from);
      const half = span / 2;
      applyView(startFraction - half, startFraction + half);
    }
    setFocusedNoteId(noteId);
  });

  // Filtered raw items memoized so lane packing re-runs only when span/width/filter change
  const filteredItems = useMemo(() => {
    if (!result || result.capped) return [];
    if (!folderScope) return result.items;
    return result.items.filter((it) => folderScope.has(it.folder_id));
  }, [result, folderScope]);

  const viewSpan = view.to - view.from;
  const packed: PackedItem[] = useMemo(
    () =>
      result && !result.capped
        ? assignItemLanes(filteredItems, { from: 0, to: viewSpan }, canvasW)
        : [],
    [result, filteredItems, viewSpan, canvasW],
  );

  const folderColor = useCallback(
    (folderId: string): string => {
      const folder = folders.find((f) => f.id === folderId);
      return folderColorOfHue(folder?.color_hue);
    },
    [folders],
  );

  const stepRef = useRef(1);

  // PLAN-2026-09-08-dates-rebuild.md W4: note_update/note_set_event_precision/note_set_event_end
  // were the three commands timelineOps.ts::planTimelineDateOps sequenced carefully to avoid a
  // transient start>end validation failure (the backend checked each single-field write against
  // whatever was already stored). note_set_event_precision/note_set_event_end no longer exist,
  // and replacePrimaryDate (lib/primaryDate.ts) writes the whole row's final target values in one
  // shot — there's no intermediate state to order around any more, so the ordering module is gone
  // (deleted alongside its test, see report).
  const commitResize = useCallback(
    async (noteId: string, edge: "from" | "to", from: number, to: number) => {
      const it = result?.items.find((i) => i.note_id === noteId);
      if (!it) return;
      const step = stepRef.current;

      if (edge === "from") {
        const next = startDateAtBoundary(from, step);
        await replacePrimaryDate(noteId, { year: next.year, month: next.month, day: next.day });
      } else {
        const nextEnd = to > from ? endDateBeforeBoundary(to, step) : null;
        await replacePrimaryDate(noteId, {
          end_year: nextEnd?.year ?? null,
          end_month: nextEnd?.month ?? null,
          end_day: nextEnd?.day ?? null,
        });
      }
      await loadTree();
      reload();
    },
    [result, loadTree, reload],
  );

  const commitMove = useCallback(
    async (noteId: string, unit: SnapUnit, deltaUnits: number) => {
      const it = result?.items.find((i) => i.note_id === noteId);
      if (!it || deltaUnits === 0) return;
      const currentStart: DateTriple = { year: it.year, month: it.month, day: it.day };
      const currentEnd: DateTriple | null =
        it.end_year != null
          ? { year: it.end_year, month: it.end_month, day: it.end_day }
          : null;

      const nextStart = shiftTriple(currentStart, unit, deltaUnits);
      const nextEnd = currentEnd ? shiftTriple(currentEnd, unit, deltaUnits) : null;

      await replacePrimaryDate(noteId, {
        year: nextStart.year,
        month: nextStart.month,
        day: nextStart.day,
        ...(currentEnd
          ? { end_year: nextEnd!.year, end_month: nextEnd!.month, end_day: nextEnd!.day }
          : {}),
      });
      await loadTree();
      reload();
    },
    [result, loadTree, reload],
  );

  const [moveMenuNoteId, setMoveMenuNoteId] = useState<string | null>(null);
  const moveMenuCurrentFolderId = useMemo(
    () => result?.items.find((it) => it.note_id === moveMenuNoteId)?.folder_id ?? null,
    [result, moveMenuNoteId],
  );

  const moveMenuChoices = useMemo(
    () =>
      pickableFolders(folders, inboxId, moveMenuCurrentFolderId)
        .map((f: Folder) => ({
          value: f.id,
          label: folderDisplayName(f, inboxId),
          icon: (
            <span
              aria-hidden
              style={{
                width: 10,
                height: 10,
                borderRadius: "50%",
                background: folderColor(f.id),
                flex: "none",
              }}
            />
          ),
        })),
    [folders, inboxId, moveMenuCurrentFolderId, folderColor],
  );

  const runMoveToFolder = useCallback(
    (folderId: string) => {
      const noteId = moveMenuNoteId;
      setMoveMenuNoteId(null);
      if (!noteId) return;
      void (async () => {
        await moveNote(noteId, folderId);
        reload();
      })();
    },
    [moveMenuNoteId, reload],
  );

  // 빈 캔버스 우클릭 → "이 날짜에 새 노트" 메뉴(항목 우클릭의 폴더 이동 메뉴와 별개).
  const [dayMenu, setDayMenu] = useState<{
    x: number;
    y: number;
    day: { year: number; month: number; day: number };
  } | null>(null);

  // 몰린 날 "+N" 팝오버 (W8 Q12)
  const [overflowPop, setOverflowPop] = useState<{
    cluster: OverflowCluster;
    anchor: AnchorRect;
  } | null>(null);
  const overflowPopRef = useRef<HTMLDivElement>(null);
  const [overflowPos, setOverflowPos] = useState<{ x: number; y: number } | null>(null);
  useDismiss(!!overflowPop, [overflowPopRef], () => setOverflowPop(null));
  useEffect(() => {
    setOverflowPop(null);
  }, [view.from, view.to]);
  useLayoutEffect(() => {
    if (!overflowPop) {
      setOverflowPos(null);
      return;
    }
    const el = overflowPopRef.current;
    const popSize = {
      width: el?.offsetWidth || 248,
      height: el?.offsetHeight || 280,
    };
    const pos = placeBesideRect(overflowPop.anchor, popSize, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    setOverflowPos(pos);
  }, [overflowPop]);

  // Delete 확인 다이얼로그 (W8 Q12 — 달력 축과 같은 confirmForDelete / removeDateRow 길)
  const [deleteConfirm, setDeleteConfirm] = useState<{
    req: Extract<ConfirmState, { kind: "deleteEvent" | "deleteRepeat" }>;
    yearOnlyClear: number | null;
  } | null>(null);

  const requestDeleteNote = useCallback((noteId: string) => {
    void (async () => {
      try {
        const res = await call<{ dates: NoteDate[] }>("note_dates_list", { note_id: noteId });
        const rows = res?.dates ?? [];
        const primary = rows.find((d) => d.position === 0) ?? rows[0];
        if (!primary) return;
        const plan = planDateRemoval(primary, rows);
        const req = confirmForDelete({
          key: `${noteId}:${primary.id}`,
          item: { note_id: noteId, date_id: primary.id, rrule: primary.rrule ?? null },
        });
        setDeleteConfirm({
          req,
          yearOnlyClear: plan.kind === "clear" ? primary.year : null,
        });
      } catch {
        // silent-ok: 조회 실패는 call() 이 토스트한다.
      }
    })();
  }, []);

  const { ghost, setGhost, resize, move, createPop, setCreatePop } = useTimelineDrag({
    canvasRef,
    viewRef,
    fullRef,
    stepRef,
    capped: result?.capped,
    applyView,
    setView,
    onCommitResize: (noteId, edge, from, to) => void commitResize(noteId, edge, from, to),
    onCommitMove: (noteId, unit, deltaUnits) => void commitMove(noteId, unit, deltaUnits),
    onItemContextMenu: (noteId) => setMoveMenuNoteId(noteId),
    onCanvasContextMenu: (x, y, day) => setDayMenu({ x, y, day }),
  });

  const [createTitle, setCreateTitle] = useState("");
  const createTitleRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!createPop) return;
    setCreateTitle("");
    const id = requestAnimationFrame(() => createTitleRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [createPop]);

  const createPopFolderLabel = t("tree.inbox");

  // 우클릭 메뉴 경로: 그 하루짜리 점(기간 없음) 노트를 인박스에 만들고 바로 연다. 생성 순서(인박스 해석 →
  // note_create → loadTree → 열기)는 lib/primaryDate.createNoteWithDates 한 곳 — 드래그 생성도 같은 곳을 지난다.
  const createNoteOnDay = useCallback(
    async (day: DateTriple) => {
      await createNoteWithDates(day, null, { open: true });
      reload();
    },
    [reload],
  );

  const createNoteInRange = useCallback(
    async (from: number, to: number) => {
      setCreating(true);
      try {
        const step = stepRef.current;
        const start = startDateAtBoundary(from, step);
        const end = to > from ? endDateBeforeBoundary(to, step) : null;
        // null = 만들지 못함(토스트는 call() 이 띄웠다) — 팝오버를 그대로 둬서 다시 시도할 수 있게 한다.
        const id = await createNoteWithDates(start, end, { title: createTitle });
        if (!id) return;
        setCreatePop(null);
        setGhost(null);
        reload();
      } finally {
        setCreating(false);
      }
    },
    [createTitle, reload, setCreatePop, setGhost],
  );

  const seededForRef = useRef<string | null>(null);

  useEffect(() => {
    if (!workspaceId) {
      setResult(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const r = await call<TimelineResult>("dashboard_timeline", {
          workspace_id: workspaceId,
          from_year: fetchFrom,
          to_year: fetchTo,
        });
        if (cancelled) return;
        setResult(r);
        const full = deriveFullRange(
          r.items,
          r.year_buckets,
          r.eras,
          { from: yearBounds.min, to: yearBounds.max },
          r.from_year,
          r.to_year,
        );
        setFullRange(full);
        if (seededForRef.current !== workspaceId) {
          seededForRef.current = workspaceId;
          // 설정 › 대시보드 › 타임라인의 첫 화면 범위 — 'fit' 이 아니면 그 구간이 노트 맞춤보다 앞선다(사이드바 기간 필터는 그 위).
          const preset = timelinePresetView(useSettingsStore.getState().timelineDefaultRange);
          const fit = preset ?? fitViewToItems(fitRanges(r, folderFilterScope(useNotesStore.getState().folders, useSearchStore.getState().folderFilter, useSearchStore.getState().folderFilterExclude)), full);
          setView(resolveTimelineView(useSearchStore.getState(), full, undefined, fit));
        }
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
        setResult(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspaceId, fetchFrom, fetchTo, yearBounds.min, yearBounds.max, reloadKey, queryVersion]);

  const periodFrom = useSearchStore((s) => s.yearFrom);
  const periodTo = useSearchStore((s) => s.yearTo);
  const prevPeriodRef = useRef({ from: periodFrom, to: periodTo });
  useEffect(() => {
    const prev = prevPeriodRef.current;
    prevPeriodRef.current = { from: periodFrom, to: periodTo };
    if (prev.from === periodFrom && prev.to === periodTo) return;
    const bounds = useSearchStore.getState().yearBounds;
    if (!isYearFilterNarrowed(periodFrom, periodTo, bounds)) return;
    applyView(periodFrom, periodTo);
  }, [periodFrom, periodTo, applyView]);

  const showLabels = shouldShowLabels(view.from, view.to, canvasW);
  const isZoomed = view.from > fullRange.from || view.to < fullRange.to;

  const tickStep = useMemo(() => {
    const raw = tickStepForView(view.from, view.to, canvasW);
    return result?.capped ? Math.max(1, raw) : raw;
  }, [view.from, view.to, canvasW, result?.capped]);

  const minorStep = useMemo(() => {
    const m = minorTickStepForView(view.from, view.to, canvasW);
    return m == null || (result?.capped && m < 1) ? null : m;
  }, [view.from, view.to, canvasW, result?.capped]);

  const snapStep = minorStep ?? tickStep;
  stepRef.current = snapStep;

  const allVisibleItems = useMemo(() => {
    return packed.filter((it) =>
      itemIntersectsView(it.startYear, it.endYear, view.from, view.to),
    );
  }, [packed, view.from, view.to]);

  const isDense = useMemo(() => {
    if (result?.capped) return true;
    return isTimelineDense(allVisibleItems, canvasW);
  }, [result?.capped, allVisibleItems, canvasW]);

  const searchHits = useDashboardSearchHits();

  const pinnedIds = useMemo(() => {
    const s = new Set<string>();
    if (focusedNoteId) s.add(focusedNoteId);
    if (searchHits) {
      for (const id of searchHits) s.add(id);
    }
    return s;
  }, [focusedNoteId, searchHits]);

  const maxRows = useMemo(() => maxVisibleSubLanes(canvasH), [canvasH]);

  const collapsed = useMemo(() => {
    if (isDense || result?.capped) {
      return {
        shown: [] as PackedItem[],
        overflows: [] as OverflowCluster[],
        effectiveSubCount: 1,
      };
    }
    return collapseCrowdedStacks(allVisibleItems, view, canvasW, maxRows, pinnedIds);
  }, [isDense, result?.capped, allVisibleItems, view, canvasW, maxRows, pinnedIds]);

  const geo = useMemo(
    () => laneGeometry(packed, isDense || result?.capped ? 1 : collapsed.effectiveSubCount),
    [packed, isDense, result?.capped, collapsed.effectiveSubCount],
  );
  const minContentH = geo.totalHeight;

  const { visibleItems, denseBuckets } = useMemo(() => {
    if (!isDense || result?.capped) {
      return {
        visibleItems: result?.capped ? ([] as PackedItem[]) : collapsed.shown,
        denseBuckets: [] as YearBucket[],
      };
    }
    // 묶음 단위는 보이는 가장 잘게 그린 눈금(보조 눈금이 있으면 그것 — 3년 화면이면 월)을 따른다(Q12 '눈금 단위(월·주) 막대').
    // 주 눈금(연)으로 묶으면 2026 년 노트 50개가 막대 하나로 뭉쳐 정보가 없다(2026-10-19 보드 재촬영).
    const buckets = bucketByStep(
      allVisibleItems.map((it) => ({ startYear: it.startYear })),
      snapStep,
    );
    return {
      visibleItems: [] as PackedItem[],
      denseBuckets: buckets,
    };
  }, [isDense, result?.capped, allVisibleItems, collapsed.shown, snapStep]);

  const handleOpenOverflow = useCallback((cluster: OverflowCluster, anchor: AnchorRect) => {
    setOverflowPop({ cluster, anchor });
  }, []);

  const handleZoomBucket = useCallback(
    (from: number, to: number) => {
      applyView(from, to);
    },
    [applyView],
  );

  // 선택된 항목에서 Delete/Backspace → 확인 다이얼로그 (입력칸·모달 열림 중에는 무시).
  useEffect(() => {
    if (!focusedNoteId || createPop || moveMenuNoteId || dayMenu || overflowPop || deleteConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.key !== "Delete" && e.key !== "Backspace") || e.defaultPrevented) return;
      // 대시보드는 숨은 탭도 마운트해 둔다 — 다른 탭·사이드바·모달에서 누른 키가 여기 선택된 노트를 지우면 안 된다.
      if (useUiStore.getState().homeInnerTab !== "timeline" || document.querySelector('[role="dialog"]')) return;
      const target = e.target as HTMLElement | null;
      if (target instanceof Node && target !== document.body && !canvasRef.current?.contains(target)) return;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      requestDeleteNote(focusedNoteId);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focusedNoteId, createPop, moveMenuNoteId, dayMenu, overflowPop, deleteConfirm, requestDeleteNote]);

  const cappedYearBuckets = useMemo(() => {
    if (!result?.capped) return [] as YearBucket[];
    const merged = new Map<number, number>();
    for (const b of result.year_buckets) {
      if (folderScope && !folderScope.has(b.folder_id)) continue;
      merged.set(b.year, (merged.get(b.year) ?? 0) + b.count);
    }
    return [...merged.entries()].map(([year, count]) => ({
      year,
      endYear: year + 1,
      count,
    }));
  }, [result, folderScope]);

  const buckets = result?.capped ? cappedYearBuckets : denseBuckets;

  const visibleEras = useMemo(() => {
    const eras = result?.eras ?? [];
    return eras.filter((e) => e.to_year >= view.from && e.from_year <= view.to);
  }, [result?.eras, view.from, view.to]);

  const uiLang = useSettingsStore((s) => s.uiLang) || "en";

  const ticks = useMemo(
    () => yearTicks(view.from, view.to, tickStep),
    [view.from, view.to, tickStep],
  );

  const minorTicks = useMemo(() => {
    if (minorStep == null) return [] as number[];
    const labeled = new Set(ticks.map((t) => t.toFixed(9)));
    return yearTicks(view.from, view.to, minorStep).filter((t) => !labeled.has(t.toFixed(9)));
  }, [view.from, view.to, minorStep, ticks]);

  const allTicks = useMemo(
    () => (minorTicks.length ? [...ticks, ...minorTicks].sort((a, b) => a - b) : ticks),
    [ticks, minorTicks],
  );

  const onCanvasMouseMove = useCallback(
    (e: { clientX: number }) => {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect || !(canvasW > 0)) return;
      const year = xToYear(e.clientX - rect.left, view.from, view.to, canvasW);
      const target = nearestTick(allTicks, year);
      setHoverTick((prev) => (prev === target ? prev : target));
    },
    [view.from, view.to, canvasW, allTicks],
  );
  const onCanvasMouseLeave = useCallback(() => setHoverTick(null), []);

  const fitRange = useMemo(
    () => fitViewToItems(fitRanges(result, folderScope), fullRange),
    [result, fullRange, folderScope],
  );
  const fitView = useCallback(() => {
    if (fitRange) setView(fitRange);
  }, [fitRange]);

  const minimapMarks = useMemo(() => {
    if (!result) return [] as { left: number; width: number; key: string }[];
    const fullSpan = fullRange.to - fullRange.from;
    if (!(fullSpan > 0) || !(brushW > 0)) return [];
    if (result.capped) {
      const byYear = new Map<number, number>();
      for (const b of result.year_buckets) {
        if (folderScope && !folderScope.has(b.folder_id)) continue;
        byYear.set(b.year, (byYear.get(b.year) ?? 0) + b.count);
      }
      return [...byYear.keys()].map((year) => ({
        key: `b-${year}`,
        left: yearToX(year, fullRange.from, fullRange.to, brushW),
        width: 2,
      }));
    }
    return packed.map((it) => {
      const left = yearToX(it.startYear, fullRange.from, fullRange.to, brushW);
      const right =
        it.kind === "bar"
          ? yearToX(it.endYear, fullRange.from, fullRange.to, brushW)
          : left + 2;
      return {
        key: it.noteId,
        left,
        width: Math.max(2, right - left),
      };
    });
  }, [result, packed, fullRange, brushW, folderScope]);

  const searchResultsForTicks = useSearchStore((s) => s.searchResults);

  const searchTicks = useMemo(() => {
    if (!searchHits || searchResultsForTicks.length === 0) return [] as BrushHitTick[];
    const fullSpan = fullRange.to - fullRange.from;
    if (!(fullSpan > 0) || !(brushW > 0)) return [];
    const offsets = searchResultsForTicks.map((n) =>
      clamp(Math.round(n.year - fullRange.from), 0, fullSpan),
    );
    return bucketSearchHitTicks(offsets, fullSpan + 1, SEARCH_HIT_TICK_BUCKETS).map((tick) => {
      const range = hitTickBucketYearRange(
        tick.bucket,
        fullRange.from,
        fullRange.to,
        SEARCH_HIT_TICK_BUCKETS,
      );
      return {
        key: `hit-${tick.bucket}`,
        left: yearToX(fullRange.from + tick.rowIndex, fullRange.from, fullRange.to, brushW),
        from: range.from,
        to: range.to,
      };
    });
  }, [searchHits, searchResultsForTicks, fullRange, brushW]);

  const searchHitsCount = searchHits ? searchResultsForTicks.length : null;

  return (
    <div
      data-testid="timeline-tab"
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        padding: "0 var(--space-4) var(--space-4)",
      }}
    >
      <TimelineHeaderBar
        view={view}
        fullRange={fullRange}
        today={todayFrac}
        tickStep={tickStep}
        isZoomed={isZoomed}
        fitRange={fitRange}
        fitView={fitView}
        applyView={applyView}
        result={result}
        loading={loading}
        error={error}
        brushTrackRef={brushTrackRef}
        brushW={brushW}
        minimapMarks={minimapMarks}
        searchTicks={searchTicks}
        searchHitsCount={searchHitsCount}
        yearFrom={yearFrom}
        yearTo={yearTo}
        yearBounds={yearBounds}
        setYearRange={setYearRange}
      />

      {/* Canvas */}
      <div
        ref={canvasRef}
        data-testid="timeline-canvas"
        onMouseMove={onCanvasMouseMove}
        onMouseLeave={onCanvasMouseLeave}
        onClick={() => setFocusedNoteId(null)}
        style={{
          flex: 1,
          minHeight: 0,
          position: "relative",
          overflow: "auto",
          scrollbarGutter: "stable",
          borderTop: "1px solid var(--line)",
          cursor: "crosshair",
          userSelect: "none",
        }}
      >
        <div
          style={{
            position: "relative",
            width: "100%",
            height: "100%",
            minHeight: minContentH,
          }}
        >
          <ItemsLayer
            ticks={ticks}
            minorTicks={minorTicks}
            eras={visibleEras}
            geo={geo}
            folderColor={folderColor}
            buckets={buckets}
            items={visibleItems}
            overflows={collapsed.overflows}
            searchHits={searchHits}
            ghost={ghost}
            resize={resize}
            move={move}
            view={view}
            width={canvasW}
            step={tickStep}
            snapStep={snapStep}
            uiLang={uiLang}
            hoverTick={hoverTick}
            showLabels={showLabels}
            focusedNoteId={focusedNoteId}
            onFocusNote={setFocusedNoteId}
            onOpenNote={openNote}
            onOpenOverflow={handleOpenOverflow}
            onZoomBucket={handleZoomBucket}
            onRequestDelete={requestDeleteNote}
          />

          <TodayLine today={todayFrac} view={view} width={canvasW} />

          {hoverTick != null && !ghost && !resize && !move && (
            <HoverGuide
              tick={hoverTick}
              view={view}
              width={canvasW}
              step={snapStep}
              uiLang={uiLang}
            />
          )}

          <TimelineTimeRuler
            ticks={ticks}
            minorTicks={minorTicks}
            view={view}
            width={canvasW}
            step={tickStep}
            uiLang={uiLang}
            hoverTick={hoverTick}
          />

          {!loading && result && !result.capped && result.items.length === 0 && (
            <div
              data-testid="timeline-empty"
              style={{
                position: "absolute",
                inset: 0,
                display: "grid",
                placeItems: "center",
                color: "var(--faint)",
                fontSize: "var(--text-md)",
                pointerEvents: "none",
              }}
            >
              {t("home.timeline_empty")}
            </div>
          )}
        </div>
      </div>

      {/* Create popover */}
      {createPop && (
        <CreatePopover
          testId="timeline-create-pop"
          anchor={{ x: createPop.x, y: createPop.y }}
          containerProps={{ "data-tl-popover": "true" }}
          title={
            <>
              {createPop.to > createPop.from
                ? t("home.timeline_create_range", {
                    from: fmtBoundary(createPop.from, snapStep, uiLang),
                    to: fmtBoundary(
                      tripleFraction(endDateBeforeBoundary(createPop.to, snapStep)),
                      snapStep,
                      uiLang,
                    ),
                  })
                : t("home.timeline_create_year", {
                    year: fmtBoundary(createPop.from, snapStep, uiLang),
                  })}{" "}
              <span style={{ color: "var(--faint)", fontSize: "var(--text-xs)" }}>
                ({t("home.timeline_period_prefill")})
              </span>
            </>
          }
          subtitle={t("home.timeline_create_in_folder", { folder: createPopFolderLabel })}
          confirmLabel={t("home.timeline_create")}
          cancelLabel={t("home.timeline_cancel")}
          confirmTestId="timeline-create-confirm"
          cancelTestId="timeline-create-cancel"
          creating={creating}
          onConfirm={() => void createNoteInRange(createPop.from, createPop.to)}
          onCancel={() => setCreatePop(null)}
        >
          <input
            ref={createTitleRef}
            type="text"
            data-testid="timeline-create-title"
            value={createTitle}
            placeholder={t("note.untitled_note")}
            onChange={(e) => setCreateTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void createNoteInRange(createPop.from, createPop.to);
              }
            }}
            className="field"
            style={{
              height: 30,
              padding: "0 var(--space-3)",
              fontSize: "var(--text-sm)",
            }}
          />
        </CreatePopover>
      )}

      {/* New note on the right-clicked day */}
      <ContextMenuShell
        anchor={dayMenu}
        onClose={() => setDayMenu(null)}
        testId="timeline-day-menu"
        minWidth={180}
      >
        {dayMenu && (
          <button
            type="button"
            className="menu-row menu-item"
            data-testid="timeline-day-menu-new-note"
            onClick={() => {
              const day = dayMenu.day;
              setDayMenu(null);
              void createNoteOnDay(day);
            }}
          >
            {t("home.timeline_ctx_new_note_on_date", {
              date: formatEventDate(dayMenu.day.year, dayMenu.day.month ?? null, dayMenu.day.day ?? null),
            })}
          </button>
        )}
      </ContextMenuShell>

      {/* Move to folder */}
      {moveMenuNoteId && (
        <PromptDialog
          title={t("ctx.move_to_folder")}
          mode="choice"
          choices={moveMenuChoices}
          onCancel={() => setMoveMenuNoteId(null)}
          onSubmit={(value) => runMoveToFolder(value as string)}
        />
      )}

      {/* Overflow "+N" note list popover */}
      {overflowPop &&
        createPortal(
          <div
            ref={overflowPopRef}
            data-testid="timeline-overflow-pop"
            data-tl-popover="true"
            className="overlay tl-overflow-pop"
            style={{
              left: overflowPos?.x ?? overflowPop.anchor.left,
              top: overflowPos?.y ?? overflowPop.anchor.bottom,
              visibility: overflowPos ? "visible" : "hidden",
            }}
          >
            <div className="tl-overflow-head">
              {t("home.timeline_overflow_aria", { n: String(overflowPop.cluster.items.length) })}
            </div>
            <div className="tl-overflow-list">
              {overflowPop.cluster.items.map((it) => (
                <button
                  key={it.noteId}
                  type="button"
                  data-testid="timeline-overflow-row"
                  className="tl-overflow-row"
                  onClick={() => {
                    setOverflowPop(null);
                    openNote(it.noteId);
                  }}
                >
                  <span
                    aria-hidden
                    className="tl-overflow-dot"
                    style={{ background: folderColor(it.folderId) }}
                  />
                  <span className="tl-overflow-title">{displayTitle(it.title)}</span>
                </button>
              ))}
            </div>
          </div>,
          popoverRoot(null),
        )}

      {/* Delete confirmation (shares calendar removeDateRow path; warns when only year remains) */}
      {deleteConfirm && (
        <PromptDialog
          title={
            deleteConfirm.req.kind === "deleteRepeat"
              ? t("home.cal_repeat_delete_title")
              : t("home.cal_delete_title")
          }
          description={[
            deleteConfirm.req.kind === "deleteRepeat"
              ? t("home.cal_repeat_delete_confirm")
              : t("home.cal_delete_confirm"),
            deleteConfirm.yearOnlyClear != null
              ? t("home.timeline_delete_keep_year", { year: deleteConfirm.yearOnlyClear })
              : null,
          ]
            .filter(Boolean)
            .join(" ")}
          mode="confirm"
          danger
          confirmLabel={t("common.delete")}
          onCancel={() => setDeleteConfirm(null)}
          onSubmit={() => {
            const { req } = deleteConfirm;
            setDeleteConfirm(null);
            void (async () => {
              await removeDateRow(req.noteId, req.dateId);
              setFocusedNoteId(null);
              reload();
            })();
          }}
        />
      )}
    </div>
  );
}
