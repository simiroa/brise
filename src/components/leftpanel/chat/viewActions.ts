import type { Folder, NoteSummary, PetChatView } from "../../../lib/commands.gen";
import type { HomeInnerTab } from "../../../stores/ui";
import { useUiStore } from "../../../stores/ui";
import { HOME_TAB_ID, useTabsStore } from "../../../stores/tabs";
import { useNotesStore } from "../../../stores/notes";
import { canonicalPresetAxes, useSearchStore, type PresetAxes } from "../../../stores/search";
import { isBuiltInStatus, statusLabel } from "../../../lib/status";
import { folderDisplayName } from "../../../lib/folderScope";

/**
 * 보기 카드의 바닥 동작(chat-answer-ui W7) — [대시보드에서 보기]·[필터로 열기]의 판정과 실행. 화면 이동·필터 변경은 사용자가 누를 때만.
 */

type Row = { note_id?: unknown; rrule?: unknown };
const list = (x: unknown): Row[] => (Array.isArray(x) ? (x as Row[]) : []);

/** 짚을 노트 — 첫 줄. 반복 일정은 뺀다: 달력의 짚기는 노트의 시작 날로 가서 카드에 보인 회차가 아닌 달이 열린다. */
function firstNote(rows: Row[]): string | null {
  const pick = rows.find((r) => r.note_id && !r.rrule);
  return typeof pick?.note_id === "string" ? pick.note_id : null;
}

/** 이 보기에 맞는 대시보드 탭과 짚을 노트. 켜져 있는 탭이 없거나 짚을 노트가 없으면 null(버튼을 내지 않는다). */
export function dashboardTargetOf(
  view: PetChatView,
  visible: readonly string[],
  located: (noteId: string) => boolean,
): { tab: HomeInnerTab; noteId: string } | null {
  const d = (view.data ?? {}) as Record<string, unknown>;
  const at = (rows: Row[], ...tabs: (HomeInnerTab | false)[]) => {
    const noteId = firstNote(rows);
    const tab = tabs.find((t): t is HomeInnerTab => !!t && visible.includes(t));
    return noteId && tab ? { tab, noteId } : null;
  };
  switch (view.tool) {
    // routine_today 는 없다 — 전부 반복 노트라 달력이 시작 날로 간다(위 firstNote).
    case "dashboard_calendar":
      return at(list(d.items), "calendar");
    case "dashboard_board":
      return at(list(d.columns).flatMap((c) => list((c as { notes?: unknown }).notes)), "board");
    case "note_query":
    case "note_related": {
      const rows = list(d.notes);
      const id = firstNote(rows);
      return at(rows, !!id && located(id) && "map", "timeline");
    }
    default:
      return null;
  }
}

/** 대시보드의 그 탭으로 가서 노트를 짚는다. 아직 열린 적 없는 탭도 — 신호에 `tab` 을 실어 그 탭이 떠서 한 번 받는다(useDashboardReveal). */
export async function openOnDashboard(tab: HomeInnerTab, noteId: string): Promise<void> {
  await useNotesStore.getState().ensureNoteSummaries([noteId]); // 달력·타임라인·지도는 요약에서 날짜·좌표를 읽는다(실패해도 던지지 않는다).
  const ui = useUiStore.getState();
  ui.setHomeInnerTab(tab);
  void useTabsStore.getState().setActiveTab(HOME_TAB_ID);
  ui.triggerDashboardReveal(noteId, undefined, tab);
}

export interface FilterTarget {
  axes: PresetAxes;
  /** 저장할 때의 이름 — 조건을 이어 붙인 글("완료 · #여행"). */
  name: string;
}

/**
 * note_query 가 **실제로 쓴** 조건(data.query, Rust query_echo)을 필터 축으로. 못 옮기는 조건이 하나라도 있으면 null — 결과가 달라지는 필터를 열지 않는다:
 * 즐겨찾기(축 없음) · 연도(사건 축은 묶음 밖이고 한 해짜리 범위를 못 잡는다) · 폴더 여럿/하위 폴더가 있는 폴더(도구는 그 폴더만, 필터는 하위까지)
 * · 폴더 + 태그/상태(폴더는 대시보드만, 태그·상태는 노트 목록만 좁힌다 — 둘 다 걸리는 화면이 없다) · 모르는 상태·폴더 · 사용자가 정한 개수에서 잘린 결과.
 */
export function filterTargetOf(
  view: PetChatView,
  folders: readonly Pick<Folder, "id" | "name" | "parent_id">[],
  statuses: Parameters<typeof statusLabel>[1],
): FilterTarget | null {
  if (view.tool !== "note_query") return null;
  const d = (view.data ?? {}) as Record<string, unknown>;
  const q = d.query as Record<string, unknown> | undefined;
  if (!q || typeof q !== "object") return null;
  if (q.favorite || q.year_from != null || q.year_to != null) return null;
  if (typeof q.limit === "number" && list(d.notes).length >= q.limit) return null;
  const strings = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string") : []);
  const tags = strings(q.tags);
  const folderIds = strings(q.folder_ids);
  if (folderIds.length > 1) return null;
  const folder = folderIds[0] ? folders.find((f) => f.id === folderIds[0]) : null;
  if (folderIds[0] && (!folder || folders.some((f) => f.parent_id === folder.id))) return null;
  const status = typeof q.status === "string" ? q.status : null;
  if (status && !isBuiltInStatus(status) && !statuses.some((s) => s.id === status)) return null;
  if (folder ? tags.length || status : !tags.length && !status) return null;
  return {
    axes: canonicalPresetAxes({
      selectedTags: tags,
      tagMode: "or", // 도구의 태그는 하나라도 맞으면(TagMode 기본 Or)
      statusFilter: status ? [status] : [],
      folderFilter: folder?.id ?? null,
    }),
    name: [folderDisplayName(folder), status && statusLabel(status, statuses), ...tags.map((x) => `#${x}`)].filter(Boolean).join(" · "),
  };
}

/**
 * 필터를 건다 — 검색어·연도까지 비운 뒤 그 조건만(남은 조건이 결과를 바꾸지 않게). 폴더 조건은 대시보드만 읽으므로 칸반으로,
 * 아니면 사이드바 노트 목록으로 간다.
 */
export function openAsFilter({ axes }: FilterTarget): void {
  const s = useSearchStore.getState();
  s.resetAllFilters();
  s.applyFilterAxes(axes);
  if (axes.folderFilter) {
    useUiStore.getState().setHomeInnerTab("board");
    void useTabsStore.getState().setActiveTab(HOME_TAB_ID);
  } else s.setFilterMode("tree");
}

export const isLocated = (n: Pick<NoteSummary, "lat" | "lng"> | undefined) => n?.lat != null && n?.lng != null;
