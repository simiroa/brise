import { useSearchStore } from "../../stores/search";
import { useTaxonomyStore } from "../../stores/taxonomy";
import { useUiStore } from "../../stores/ui";
import { useNotesStore } from "../../stores/notes";
import { RemovableChip } from "./yearfilter/shared";
import { buildActiveFilterChips } from "./buildActiveFilterChips";
import { t } from "../../i18n/t";
import { useStatusStyle } from "../../lib/status";
import { folderDisplayName } from "../../lib/folderScope";

/**
 * Sidebar summary of the active FilterModal state — status → tags → region → date range → year.
 * query is intentionally excluded (already visible in the search input). Renders nothing (0px)
 * with zero active axes. Clicking a chip's label (not its ×) reopens the modal for editing.
 * Chip list comes from buildActiveFilterChips (shared with the phone home).
 */
export function useActiveFilterChips() {
  const statusFilter = useSearchStore((s) => s.statusFilter);
  const toggleStatusFilter = useSearchStore((s) => s.toggleStatusFilter);
  const selectedTags = useSearchStore((s) => s.selectedTags);
  const selectTag = useSearchStore((s) => s.selectTag);
  const excludedTags = useSearchStore((s) => s.excludedTags);
  const toggleExcludedTag = useSearchStore((s) => s.toggleExcludedTag);
  const excludedStatuses = useSearchStore((s) => s.excludedStatuses);
  const toggleExcludedStatus = useSearchStore((s) => s.toggleExcludedStatus);
  const regionFilter = useSearchStore((s) => s.regionFilter);
  const setRegionFilter = useSearchStore((s) => s.setRegionFilter);
  const dateRange = useSearchStore((s) => s.dateRange);
  const setDateRangeFilter = useSearchStore((s) => s.setDateRangeFilter);
  const yearFrom = useSearchStore((s) => s.yearFrom);
  const yearTo = useSearchStore((s) => s.yearTo);
  const yearBounds = useSearchStore((s) => s.yearBounds);
  const setYearRange = useSearchStore((s) => s.setYearRange);
  const customStatuses = useTaxonomyStore((s) => s.statuses);
  useStatusStyle(); // 이름을 바꾸면 칩도 다시 그린다
  const folderFilter = useSearchStore((s) => s.folderFilter);
  const toggleFolderFilter = useSearchStore((s) => s.toggleFolderFilter);
  const folderExclude = useSearchStore((s) => s.folderFilterExclude);
  const folder = useNotesStore((s) => (folderFilter ? s.folders.find((f) => f.id === folderFilter) : undefined));
  const chips = buildActiveFilterChips({
    statusFilter, toggleStatusFilter, excludedStatuses, toggleExcludedStatus,
    selectedTags, selectTag, excludedTags, toggleExcludedTag, regionFilter, setRegionFilter,
    dateRange, setDateRangeFilter, yearFrom, yearTo, yearBounds, setYearRange, customStatuses,
  });
  // 폴더 필터 칩(W9) — 대시보드 탭들이 읽는 필터라 폰 칩 줄(buildActiveFilterChips 공유)에는 없고 데스크톱 훅에서만 앞에 붙는다.
  return folder
    ? [{ key: `folder:${folder.id}`, label: folderExclude ? t("search.filter_chip_excluded", { label: folderDisplayName(folder) }) : folderDisplayName(folder), onRemove: () => toggleFolderFilter(folder.id) }, ...chips]
    : chips;
}

export function ActiveFilterChips() {
  const filterMode = useSearchStore((s) => s.filterMode);
  const openFilters = useUiStore((s) => s.openFilters);
    const chips = useActiveFilterChips();

  if (filterMode === "chat") return null;

  if (chips.length === 0) return null;

  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: "var(--space-1)",
        marginBottom: "var(--space-2)",
      }}
    >
      {chips.map((c) => (
        <RemovableChip
          key={c.key}
          label={c.label}
          active
          onSelect={openFilters}
          onRemove={c.onRemove}
          removeLabel={t("search.era_remove_custom", { name: c.label })}
        />
      ))}
    </div>
  );
}
