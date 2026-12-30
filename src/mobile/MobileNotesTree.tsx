import { useCallback, useEffect, useMemo, useRef } from "react";
import { useNotesStore } from "../stores/notes";
import { useSearchStore, isSearchModeActive, filterAxesActive, useFilterAxes } from "../stores/search";
import { useWorkspacesStore } from "../stores/workspaces";
import { call, callSilent } from "../lib/invoke";
import type { Folder, NoteSummary } from "../lib/commands.gen";
import { flattenRows, type TreeRow } from "../components/leftpanel/notetree/rows";
import { createMatchesTagRegion } from "../components/leftpanel/notetree/filtering";
import { useFavoritesWindow } from "../components/leftpanel/notetree/useFavoritesWindow";
import { useFolderWindows } from "../components/leftpanel/notetree/useFolderWindows";
import { useTreeLoadMore } from "../components/leftpanel/notetree/useTreeLoadMore";
import { useNoteQueryVersion } from "../lib/noteQuery";
import { reportFallback } from "../lib/diag";
import { folderDisplayName, pickableFolders } from "../lib/folderScope";
import { MobileTreeRow } from "./MobileTreeRow";
import { useState } from "react";

/**
 * 노트 탭의 폴더 트리(W5a) — 옛 MobileNoteTree 의 **읽기 전용** 뼈대다. 데이터는 데스크톱 트리의 헤드리스 훅을 그대로 쓴다
 * (useFavoritesWindow·useFolderWindows·useTreeLoadMore, flattenRows) — 창 크기(TREE_NOTE_WINDOW=80)·페이지 미리보기가 데스크톱과 같다.
 * 새 조회를 만들지 않았다: 폴더는 `folder_list_meta`(폴더+개수만, folder_list·loadTree 금지 — F-MO02 모바일 성능 계약),
 * 노트는 폴더별 창(`note_query`). 수천 개여도 열린 폴더의 창만 쥔다.
 * 빠진 것(옛 화면에 있던 변경 동작): 길게 눌러 동작 시트·다중 선택·폴더 만들기/이름 바꾸기·휴지통/보관함 오버레이 — 노트 목록은 읽고 여는 자리다.
 * ponytail: 가상화 없음 — 열린 폴더 창 80행 ≈ 4200px. 창이 여러 개 동시에 꽉 차면 react-window(이미 의존성)로 바꾼다.
 */
export function MobileNotesTree({ onOpenNote, onLoadFailed, syncRev = 0 }: { onOpenNote: (id: string) => void; onLoadFailed?: () => void; syncRev?: number }) {
  const workspaceId = useWorkspacesStore((s) => s.activeId);
  const folders = useNotesStore((s) => s.folders);
  const inboxId = useNotesStore((s) => s.inboxId);
  const notesByFolder = useNotesStore((s) => s.notesByFolder);

  const onLoadFailedRef = useRef(onLoadFailed);
  onLoadFailedRef.current = onLoadFailed;

  const loadFolders = useCallback(async () => {
    try {
      const [meta, settingsRes] = await Promise.all([
        callSilent<{ folders: Folder[] }>("folder_list_meta"),
        workspaceId ? callSilent<{ settings: Record<string, unknown> }>("settings_get_all").catch((e) => { reportFallback("mobile-notes", "settings_failed", String(e).slice(0, 40)); return null; }) : Promise.resolve(null),
      ]);
      const metaFolders = meta.folders ?? [];
      let nextInboxId: string | null = null;
      const persisted = workspaceId && settingsRes ? (settingsRes.settings[`inbox_${workspaceId}`] as string | undefined) : undefined;
      if (persisted && metaFolders.some((f) => f.id === persisted)) nextInboxId = persisted;
      useNotesStore.setState({ folders: metaFolders, inboxId: nextInboxId, isBooting: false });
    } catch (e) {
      useNotesStore.setState({ isBooting: false });
      reportFallback("mobile-notes", "folders_failed", e instanceof Error ? e.message.slice(0, 40) : "error");
      onLoadFailedRef.current?.(); // 연결이 안 되면 부모가 읽기용 사본 목록으로 바꾼다
    }
  }, [workspaceId]);
  useEffect(() => { void loadFolders(); }, [loadFolders, syncRev]);

  const query = useSearchStore((s) => s.query);
  const searching = useSearchStore((s) => s.searching);
  const yearFrom = useSearchStore((s) => s.yearFrom);
  const yearTo = useSearchStore((s) => s.yearTo);
  const yearBounds = useSearchStore((s) => s.yearBounds);
  const searchResults = useSearchStore((s) => s.searchResults);
  const searchActive = isSearchModeActive({ query, yearFrom, yearTo, yearBounds });
  const axes = useFilterAxes();
  const matchesTagRegion = useMemo(() => createMatchesTagRegion(axes), [axes]);
  const filteredSearchResults = useMemo(() => searchResults.filter(matchesTagRegion), [searchResults, matchesTagRegion]);
  const tagRegionFilterActive = filterAxesActive(axes);

  const queryVersion = useNoteQueryVersion();
  const filterAxesKey = useMemo(() => JSON.stringify({ ...axes, v: queryVersion }), [axes, queryVersion]);
  useFolderWindows({
    searchActive,
    openFolderKey: useMemo(() => folders.filter((f) => f.is_open || f.id === inboxId).map((f) => f.id).sort().join(","), [folders, inboxId]),
    filterAxesKey,
    axes,
  });
  const { favoriteNotes, favoritesTotal, favoritesOpen, setFavoriteNotes, setFavoritesTotal, toggleFavorites, favoritesOffsets } = useFavoritesWindow({ searchActive, filterAxesKey, axes });
  const { createOnRowsRendered } = useTreeLoadMore({ searchActive, axes, favoritesOpen, favoriteNotes, favoritesTotal, setFavoriteNotes, setFavoritesTotal, favoritesOffsets, inboxId });

  const filteredByFolder = useMemo(() => {
    const m: Record<string, NoteSummary[]> = {};
    for (const f of folders) m[f.id] = notesByFolder[f.id] ?? [];
    return m;
  }, [folders, notesByFolder]);
  const treeFolders = useMemo(() => pickableFolders(folders, inboxId), [folders, inboxId]);
  const inboxNotes = useMemo(() => (inboxId ? (filteredByFolder[inboxId] ?? []) : []), [inboxId, filteredByFolder]);
  const visibleTreeCount = useMemo(() => treeFolders.reduce((a, f) => a + (filteredByFolder[f.id]?.length ?? 0), 0) + favoriteNotes.length + inboxNotes.length, [treeFolders, filteredByFolder, favoriteNotes, inboxNotes]);
  const [inboxOpen, setInboxOpen] = useState(true);
  const isBooting = useNotesStore((s) => s.isBooting);

  const rows: TreeRow[] = useMemo(
    () =>
      flattenRows({
        searchActive, filteredSearchResults, favoritesOpen, favoriteNotes, trashCount: 0,
        sectionTrashCount: 0, // 휴지통·보관함은 이 목록의 일이 아니다(행을 띄우면 눌렀을 때 빈 화면이라 거짓말이 된다)
        archiveCount: 0, folders: treeFolders, filteredByFolder, tagRegionFilterActive, visibleTreeCount, inboxId, inboxOpen, inboxNotes,
        draftFolderId: null, isBooting, searching, keywordActive: query.trim() !== "",
      }),
    [searchActive, filteredSearchResults, favoritesOpen, favoriteNotes, treeFolders, filteredByFolder, tagRegionFilterActive, visibleTreeCount, inboxId, inboxOpen, inboxNotes, isBooting, searching, query],
  );
  const folderNameById = useMemo(() => new Map(folders.map((f) => [f.id, folderDisplayName(f, inboxId)] as const)), [folders, inboxId]);

  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const onRowsRendered = useMemo(() => createOnRowsRendered(rowsRef), [createOnRowsRendered]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (el && el.scrollTop + el.clientHeight >= el.scrollHeight - 200) onRowsRendered({ startIndex: 0, stopIndex: rowsRef.current.length - 1 });
  }, [onRowsRendered]);

  const onToggleFolder = useCallback(async (f: Folder) => {
    const next = !f.is_open;
    await call("folder_set_open", { id: f.id, is_open: next });
    useNotesStore.getState().patchFolder(f.id, { is_open: next });
  }, []);

  const noop = useCallback(() => {}, []);
  const rowKey = (row: TreeRow, i: number) => (row.kind === "note" ? `n:${row.note.id}:${i}` : row.kind === "folder" ? `f:${row.folder.id}` : `${row.kind}:${i}`);

  return (
    <div className="mobile-list mobile-tree scroll" ref={scrollRef} onScroll={onScroll} data-testid="notes-tree">
      {rows.map((row, i) => (
        <MobileTreeRow
          key={rowKey(row, i)}
          row={row}
          searchQuery={query}
          favoriteCount={favoriteNotes.length}
          favoritesOpen={favoritesOpen}
          inboxCount={inboxNotes.length}
          inboxOpen={inboxOpen}
          selectionActive={false}
          selected={false}
          folderNameById={folderNameById}
          onToggleFavorites={toggleFavorites}
          onToggleInbox={() => setInboxOpen((v) => !v)}
          onToggleFolder={(f) => void onToggleFolder(f)}
          onOpenTrash={noop}
          onOpenArchive={noop}
          onOpenNote={onOpenNote}
          onToggleSelect={noop}
          onLongPressNote={noop}
          onLongPressFolder={noop}
          onAddFolder={noop}
        />
      ))}
    </div>
  );
}
