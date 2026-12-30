import type { Folder, NoteSummary } from "../../../lib/commands.gen";
import { acceptsBundleSubfolders, folderNoteCountWithChildren } from "../../../lib/folderScope";

/** Visible tree/search rows flattened for react-window (docs/SCALABILITY.md Phase 1 B5). */
/**
 * 가지 선 정보(B2). `depth` 는 트리 안 단수(1 = 폴더 바로 아래, 2·3 = 한 단씩 더), `last` 는 같은 부모의 형제 중 마지막인지,
 * `up` 는 위 단의 선이 이 줄을 지나 계속되는지(비트 k = k단의 선) — 가상 목록이라 부모 하나가 길게 그릴 수 없어 행마다 스스로 그린다.
 * flattenRows 의 마지막 단계(`applyGuides`)가 `last`·`up` 을 채운다.
 */
export type TreeGuide = { depth: number; last: boolean; up: number };

export type TreeRow =
  | { kind: "inbox_hdr" }                                // Wave 2: "미분류" pinned header (B3: 비어 있어도 고정)
  | { kind: "favorites_hdr" }
  | { kind: "recent_hdr" }                               // B3: 빠른 보기 "최근" (최근 수정 10개)
  | { kind: "wiki_hdr"; folder: Folder }                 // B3: 빠른 보기 "위키" (브레인 켜짐일 때만, 폴더와 is_open 공유)
  // deep = 하위 폴더 안의 노트(1단 더 들여쓴다)
  // deeper = 묶음 안 깊이 2 폴더의 노트(한 단 더, PLAN-2026-11-18-brain-methods M2)
  | { kind: "note"; note: NoteSummary; indented: boolean; folderLabel?: string; deep?: boolean; deeper?: true; guide?: TreeGuide }
  // 아직 note_create 전인 드래프트("+"를 눌러 연 새 노트) 자리표시 행. 실제 노트가 아니므로
  // 제목을 구독하지 않는다 — 타이핑마다 트리 전체를 다시 평탄화하지 않기 위함.
  | { kind: "draft"; guide?: TreeGuide }
  | { kind: "trash" }
  | { kind: "archive" }                                  // W7-f: same pattern as "trash"
  | { kind: "divider" }
  | { kind: "section_hdr" }                              // 빠른 보기와 폴더 사이의 작은 구역 이름("폴더", B2)
  // sub = 하위 폴더 행(들여쓴다) · count = 접힌 부모가 보여 줄 노트 수(자기 + 하위 폴더, 접히지 않았거나 하위 폴더가 없으면 생략 — Folder.note_count 를 쓴다)
  // kids = 하위 폴더가 있는 최상위 폴더(끌기: 남의 안으로 못 간다 — 1단 중첩). 있을 때만 싣는다.
  // level2 = 묶음 안 작업·자료 폴더의 하위 폴더(한 단 더 들여쓴다)
  | { kind: "folder"; folder: Folder; sub?: boolean; count?: number; kids?: true; inBundle?: true; level2?: true; guide?: TreeGuide }
  | { kind: "empty_filter" }
  | { kind: "empty_workspace" }
  | { kind: "search_empty"; keyword: boolean }
  | { kind: "search_pending" }
  | { kind: "skeleton"; index: number };

// Tree chrome rows (~menu-item density). Search result rows are taller (title + folder·year [+ snippet]).
const ROW_TREE = 34;
const ROW_SEARCH = 48;
const ROW_SEARCH_SNIPPET = 66;
const ROW_EMPTY = 72;
const ROW_DIVIDER = 12;
const ROW_SECTION = 26;
/**
 * 정렬 기준 한 벌 중 TS 쪽 값 — `treeRow.css` 의 `--tr-icon` 과 같아야 한다(rows.geometry.test.ts 가 둘을 맞춰 본다).
 * 행 높이는 위 ROW_TREE 가 유일한 원천이다. 들여쓰기는 CSS 가 단수(`data-depth`)에서 계산한다.
 */
export const TREE_ICON_PX = 16;

export function rowHeightOf(row: TreeRow, searchMode: boolean): number {
  switch (row.kind) {
    case "note":
      if (searchMode && !row.indented) {
        return row.note.snippet ? ROW_SEARCH_SNIPPET : ROW_SEARCH;
      }
      return ROW_TREE;
    case "empty_filter":
    case "empty_workspace":
    case "search_empty":
    case "search_pending":
      return ROW_EMPTY;
    case "divider":
      return ROW_DIVIDER;
    case "section_hdr":
      return ROW_SECTION;
    default:
      return ROW_TREE;
  }
}

/**
 * W7-g: 평탄화된 행 배열과 **인덱스가 그대로 대응하는** 노트 id 배열. 노트가 아닌 행(폴더 헤더·
 * 미분류 헤더·휴지통·아카이브·divider·드래프트·스켈레톤…)의 자리는 `null` 로 채운다 — 건너뛰지
 * 않는다. `rows[i]` 와 `rowNoteIds(rows)[i]` 가 항상 같은 행을 가리키므로, 이 배열의 인덱스는
 * react-window 가 TreeListRow 에 내려주는 `index` prop과 그대로 같은 좌표계다.
 *
 * 버그 픽스(재설계): 즐겨찾기 노트는 flattenRows 가 즐겨찾기 섹션과 소속 폴더 두 곳에 동시에
 * 그린다(favoriteNotes 와 filteredByFolder 가 서로를 배제하지 않음) — 화면에 실제로 서로 다른
 * 두 행이 존재한다. 처음엔 이 배열에서 중복 id 를 압축해 하나만 남기려 했지만, 그러면 "즐겨찾기
 * 섹션에서 클릭했는지 폴더 안에서 클릭했는지"를 구분할 방법이 사라진다 — id 하나만으로는 어느
 * 쪽 행이 클릭됐는지 원천적으로 알 수 없다(첫 등장을 남기면 폴더 쪽 클릭이, 마지막 등장을
 * 남기면 즐겨찾기 쪽 클릭이 깨진다. 실제로 마지막-등장 버전을 시도했다가 후자로 회귀만 옮겨
 * 재현했다). 그래서 이 함수는 **압축하지 않는다** — 중복도 그대로 두고 대신 인덱스를 보존해,
 * 클릭이 일어난 실제 행 위치(TreeListRow 의 `index`)를 stores/selection.ts 의 rangeSelection 에
 * 같이 실어보낸다. `id` 가 아니라 "그 클릭이 일어난 자리"가 anchor/target 좌표가 되므로 두 자리
 * 모두 자기 문맥에서 올바르게 동작한다(anchorIndex 설계 참고).
 */
export function rowNoteIds(rows: readonly TreeRow[]): (string | null)[] {
  return rows.map((r) => (r.kind === "note" ? r.note.id : null));
}

export type FlattenRowsInput = {
  searchActive: boolean;
  filteredSearchResults: NoteSummary[];
  favoritesOpen: boolean;
  favoriteNotes: NoteSummary[];
  trashCount: number;
  /** 휴지통에 든 **섹션** 수. 배지 숫자에는 합치지 않지만(PLAN-2026-09-10 §6) 행 노출에는
   *  세어야 한다 — 섹션만 있고 노트가 0이면 행이 안 떠서 모달로 갈 길이 사라진다.
   *  "배지에 안 합친다"와 "행이 안 보인다"는 다른 얘기다. */
  sectionTrashCount: number;
  // W7-f: 아카이브 행 노출 여부(0이면 렌더 안 함) — trashCount와 동일 패턴.
  archiveCount: number;
  folders: Folder[];
  filteredByFolder: Record<string, NoteSummary[]>;
  tagRegionFilterActive: boolean;
  visibleTreeCount: number;
  // Wave 2: inbox(미분류) 섹션. inboxId 가 null 이거나 비어 있으면 빈 섹션조차 그리지 않는다
  // — 사용자 spec("Empty inbox: render nothing"). inboxOpen 은 favorites 와 같은 패턴.
  inboxId: string | null;
  inboxOpen: boolean;
  inboxNotes: NoteSummary[];
  /** B3: 빠른 보기 "최근" (열림 여부 · 최대 10개). */
  recentOpen?: boolean;
  recentNotes?: NoteSummary[];
  /** B3: 빠른 보기 "위키" (브레인이 켜진 노트북의 위키 폴더 · 그 노트). 없으면 줄을 그리지 않는다. */
  wikiFolder?: Folder | null;
  wikiNotes?: NoteSummary[];
  // 드래프트가 향하는 폴더 id (없으면 null). 그 폴더 안에 자리표시 행 하나를 끼워 "+"를
  // 누른 즉시 노트가 생긴 것처럼 보이게 한다 — 실제 note_create 는 첫 타이핑 때.
  draftFolderId: string | null;
  isBooting?: boolean;
  /** search_notes 응답 대기 중(L-4). 빈 결과를 "0건" 대신 "검색 중" 으로 그린다. */
  searching?: boolean;
  /** 키워드가 있는가 — 0건 문구를 키워드/연도범위로 가른다. */
  keywordActive?: boolean;
};

// Flatten visible rows once — List only mounts the viewport slice (Phase 1 B5).
/** 트리에 그리는 폴더 구조 — 최상위(묶음 폴더 하나만 맨 아래로) + 부모별 하위 폴더(목록 순서). flattenRows 와 folderMovePlan 이 같은 것을 본다. */
function folderTree(folders: Folder[]): { top: Folder[]; childrenOf: Map<string, Folder[]> } {
  const ids = new Set(folders.map((f) => f.id));
  const childrenOf = new Map<string, Folder[]>();
  const top: Folder[] = [];
  for (const f of folders) {
    if (f.parent_id && ids.has(f.parent_id)) childrenOf.set(f.parent_id, [...(childrenOf.get(f.parent_id) ?? []), f]);
    else top.push(f);
  }
  return { top: [...top.filter((f) => !f.brain_bundle), ...top.filter((f) => f.brain_bundle)], childrenOf };
}

/**
 * 폴더 행 위에 폴더를 놓았을 때의 folder_move 인자. 앞/뒤 = 그 행의 형제가 된다(하위 폴더 행이면 그 부모 아래, 최상위 행이면 최상위).
 * "뒤" = 표시 순서상 다음 형제 앞(끄는 폴더 자신은 빼고 센다). 묶음 폴더는 표시만 맨 아래고 DB 위치는 아무 데나일 수 있어 before_id 로 보내지
 * 않는다 — 그 자리는 null(맨 뒤)이고, 묶음이 늘 맨 아래로 그려지니 화면에서는 묶음 바로 위가 된다. 제자리·불가능한 놓기는 null.
 */
export function folderMovePlan(
  folders: Folder[],
  draggedId: string,
  targetId: string,
  zone: "before" | "after" | "inside",
): { parent_id: string | null; before_id: string | null } | null {
  const { top, childrenOf } = folderTree(folders);
  const target = folders.find((f) => f.id === targetId);
  if (!target || draggedId === targetId || !folders.some((f) => f.id === draggedId)) return null;
  const hasKids = childrenOf.has(draggedId);
  const targetIsSub = !top.some((f) => f.id === targetId);
  if (zone === "inside") {
    // 묶음 안 작업·자료 폴더는 역할 없는 폴더를 하위 폴더로 받는다(깊이 2, M2). 그 밖의 하위 폴더 행은 받지 않는다.
    const dragged = folders.find((f) => f.id === draggedId);
    const ok = !hasKids && (!targetIsSub || (acceptsBundleSubfolders(folders, target) && !dragged?.auto_role));
    return ok ? { parent_id: targetId, before_id: null } : null;
  }
  if (targetIsSub && hasKids) return null;
  const parentId = targetIsSub ? (target.parent_id ?? null) : null;
  const siblings = parentId ? (childrenOf.get(parentId) ?? []) : top;
  const without = siblings.filter((f) => f.id !== draggedId);
  const at = without.findIndex((f) => f.id === targetId) + (zone === "after" ? 1 : 0);
  // 같은 형제 목록 안에서 지금 자리 그대로면 할 일이 없다.
  if (siblings.findIndex((f) => f.id === draggedId) === at) return null;
  const next = without[at];
  return { parent_id: parentId, before_id: next && !next.brain_bundle ? next.id : null };
}

const guideAt = (depth: number): TreeGuide => ({ depth, last: false, up: 0 });

const guideOf = (r: TreeRow): TreeGuide | undefined => (r.kind === "note" || r.kind === "draft" || r.kind === "folder" ? r.guide : undefined);

/**
 * 가지 선 채우기(B2) — 행마다 단수(`depth`)만 달려 있는 것을 보고 `last`(같은 부모의 마지막 자식인가)와 `up`(위 단의 선이 이 줄을 지나 계속되는가)을 채운다.
 * 단수 없는 행(헤더·구분선·휴지통 …)은 선을 끊는다. 마지막 판정은 "아래에 같은 단 형제가 있는가"뿐이라, 하위 폴더가 먼저 오고 부모의 노트가 뒤따르는
 * flattenRows 의 순서와 드래프트 행(형제로 센다)·즐겨찾기 중복 노트(행마다 자기 자리로 센다)가 모두 같은 규칙으로 풀린다.
 */
export function applyGuides(rows: TreeRow[]): TreeRow[] {
  const isLast: boolean[] = new Array(rows.length).fill(false);
  const later: boolean[] = []; // later[d] = 아래쪽에 같은 단(d) 형제가 남았는가 — 더 얕은 행을 만나면 끊긴다
  for (let i = rows.length - 1; i >= 0; i--) {
    const g = guideOf(rows[i]!);
    if (!g) {
      later.length = 0;
      continue;
    }
    isLast[i] = !later[g.depth];
    later.length = g.depth + 1; // 이 행의 하위(더 깊은 단)는 여기서 끝난다
    later[g.depth] = true;
  }
  const lastAt: boolean[] = [];
  return rows.map((r, i) => {
    const g = guideOf(r);
    if (!g) {
      lastAt.length = 0;
      return r;
    }
    let up = 0;
    for (let k = 1; k < g.depth; k++) if (!lastAt[k]) up |= 1 << k;
    lastAt[g.depth] = isLast[i]!;
    return { ...r, guide: { depth: g.depth, last: isLast[i]!, up } } as TreeRow;
  });
}

export function flattenRows(input: FlattenRowsInput): TreeRow[] {
  const {
    searchActive,
    filteredSearchResults,
    favoritesOpen,
    favoriteNotes,
    trashCount,
    sectionTrashCount,
    archiveCount,
    folders,
    filteredByFolder,
    tagRegionFilterActive,
    visibleTreeCount,
    inboxId,
    inboxOpen,
    inboxNotes,
    recentOpen = false,
    recentNotes = [],
    wikiFolder = null,
    wikiNotes = [],
    draftFolderId,
    isBooting,
    searching,
    keywordActive,
  } = input;

  if (isBooting && folders.length === 0) {
    return Array.from({ length: 7 }, (_, i) => ({ kind: "skeleton", index: i }));
  }

  if (searchActive) {
    const out: TreeRow[] = [];
    if (filteredSearchResults.length === 0) {
      out.push(searching ? { kind: "search_pending" } : { kind: "search_empty", keyword: keywordActive ?? false });
    } else {
      for (const n of filteredSearchResults) {
        out.push({ kind: "note", note: n, indented: false });
      }
    }
    return out;
  }

  // 빠른 보기 4줄(B3): 미분류(정리 전, 비어 있어도 고정) · 즐겨찾기 · 최근(최대 10개) · 위키(브레인 켜짐일 때만).
  // 미분류·위키 폴더는 일반 폴더 리스트(아래 divider 이후)에서 겹칠 수 있지만 위키 행은 폴더와 is_open 을 공유한다.
  const out: TreeRow[] = [];
  if (inboxId) {
    out.push({ kind: "inbox_hdr" });
    if (inboxOpen) {
      for (const n of inboxNotes) {
        out.push({ kind: "note", note: n, indented: true, guide: guideAt(1) });
      }
      if (draftFolderId === inboxId) out.push({ kind: "draft", guide: guideAt(1) });
    }
  }
  out.push({ kind: "favorites_hdr" });
  if (favoritesOpen) {
    for (const n of favoriteNotes) {
      out.push({ kind: "note", note: n, indented: true, guide: guideAt(1) });
    }
  }
  out.push({ kind: "recent_hdr" });
  if (recentOpen) {
    for (const n of recentNotes.slice(0, 10)) {
      out.push({ kind: "note", note: n, indented: true, guide: guideAt(1) });
    }
  }
  if (wikiFolder) {
    out.push({ kind: "wiki_hdr", folder: wikiFolder });
    if (wikiFolder.is_open) {
      for (const n of wikiNotes) {
        out.push({ kind: "note", note: n, indented: true, guide: guideAt(1) });
      }
      if (draftFolderId === wikiFolder.id) out.push({ kind: "draft", guide: guideAt(1) });
    }
  }
  if (folders.length > 0) out.push({ kind: "divider" }, { kind: "section_hdr" });
  // 하위 폴더(1단, PLAN-2026-10-29-subfolders): 최상위 폴더 아래에 한 단 들여써 그린다. 부모를 목록에서 못 찾는 하위 폴더(부모가 미분류라 빠짐 등)는 최상위로 본다.
  // 부모가 접히면 하위 폴더와 그 노트가 함께 숨는다. 하위 폴더가 먼저, 부모 자신의 노트가 그 뒤다.
  // 세컨드 브레인 묶음 폴더("세컨드 브레인", brain_bundle) **하나만** 사용자 폴더 뒤로 가라앉힌다 — 안정 분할이라 각 묶음 안의 순서는 그대로다.
  // 자료·기록·위키는 그 안의 하위 폴더라 함께 내려간다. 묶음 밖의 역할 폴더(원천·수집 폴더 등)는 사용자가 둔 자리에서 일반 정렬 + 역할 배지다.
  // 포인터가 끊겨 묶음 폴더가 없으면 가라앉힐 것이 없다(PLAN-2026-10-29-subfolders 0-3·함정 7).
  // 폴더 끌어 옮기기(folderMovePlan)는 이 표시 순서를 기준으로 before_id 를 고르고, 묶음 폴더는 before_id 로 보내지 않는다(DB 위치가 표시와 다르다).
  const { top: ordered, childrenOf } = folderTree(folders);
  const pushNotes = (f: Folder, deep: boolean, deeper = false) => {
    const guide = guideAt(deeper ? 3 : deep ? 2 : 1);
    for (const n of filteredByFolder[f.id] ?? []) {
      out.push({ kind: "note", note: n, indented: true, ...(deep ? { deep: true } : {}), ...(deeper ? { deeper: true as const } : {}), guide: { ...guide } });
    }
    if (draftFolderId === f.id) out.push({ kind: "draft", guide: { ...guide } });
  };
  for (const f of ordered) {
    const kids = childrenOf.get(f.id) ?? [];
    out.push({
      kind: "folder",
      folder: f,
      ...(kids.length > 0 ? { kids: true as const } : {}),
      ...(kids.length > 0 && !f.is_open ? { count: folderNoteCountWithChildren(folders, f.id) } : {}),
    });
    if (f.is_open) {
      for (const c of kids) {
        const grand = childrenOf.get(c.id) ?? [];
        out.push({
          kind: "folder",
          folder: c,
          sub: true,
          guide: guideAt(1),
          ...(f.brain_bundle ? { inBundle: true as const } : {}),
          ...(grand.length > 0 ? { kids: true as const } : {}),
          ...(grand.length > 0 && !c.is_open ? { count: folderNoteCountWithChildren(folders, c.id) } : {}),
        });
        if (c.is_open) {
          for (const g of grand) {
            out.push({ kind: "folder", folder: g, sub: true, level2: true, guide: guideAt(2) });
            if (g.is_open) pushNotes(g, true, true);
          }
          pushNotes(c, true);
        }
      }
      pushNotes(f, false);
    }
  }
  if (tagRegionFilterActive && visibleTreeCount === 0) {
    out.push({ kind: "empty_filter" });
  } else if (!tagRegionFilterActive && folders.length === 0) {
    out.push({ kind: "empty_workspace" });
  }
  // 보관함·휴지통은 맨 아래(B3).
  if (archiveCount > 0 || trashCount > 0 || sectionTrashCount > 0) {
    if (out.length > 0) out.push({ kind: "divider" });
    if (archiveCount > 0) out.push({ kind: "archive" });
    if (trashCount > 0 || sectionTrashCount > 0) out.push({ kind: "trash" });
  }
  return applyGuides(out);
}
