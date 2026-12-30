import { BUILT_IN_STATUSES, builtInStatusLabel, customStatusName } from "../../lib/status";
import { dateRangeLabel } from "./yearfilter/DateRangeFilter";
import { t } from "../../i18n/t";
import type { useSearchStore } from "../../stores/search";
import type { useTaxonomyStore } from "../../stores/taxonomy";

export interface ActiveFilterChip {
  key: string;
  label: string;
  onRemove: () => void;
}

type SearchState = ReturnType<typeof useSearchStore.getState>;

/** The slice of the search store the chip list reads (state + the per-axis clear actions). */
export type ActiveFilterChipInput = Pick<
  SearchState,
  | "statusFilter"
  | "toggleStatusFilter"
  | "excludedStatuses"
  | "toggleExcludedStatus"
  | "selectedTags"
  | "selectTag"
  | "excludedTags"
  | "toggleExcludedTag"
  | "regionFilter"
  | "setRegionFilter"
  | "dateRange"
  | "setDateRangeFilter"
  | "yearFrom"
  | "yearTo"
  | "yearBounds"
  | "setYearRange"
> & {
  customStatuses: ReturnType<typeof useTaxonomyStore.getState>["statuses"];
  /** Only read with `includeQuery`. */
  query?: string;
  setQuery?: (q: string) => void;
};

/**
 * 제외 값은 같은 칩에 "제외" 꼬리표(filter_chip_excluded) — 포함 칩 바로 뒤, 같은 축 자리에 선다.
 * One chip per active filter axis — status → tags → region → date range → year (desktop order).
 * Single source of truth for axis labels and clear actions, shared by the desktop sidebar
 * (ActiveFilterChips) and the phone home (MobileActiveFilterChips).
 * `includeQuery` prepends a query chip: desktop omits it (the search input already shows it), the
 * phone home has no search input and its list IS narrowed by the query.
 */
export function buildActiveFilterChips(s: ActiveFilterChipInput, opts: { includeQuery?: boolean } = {}): ActiveFilterChip[] {
  const chips: ActiveFilterChip[] = [];

  const q = (s.query ?? "").trim();
  if (opts.includeQuery && q !== "") {
    chips.push({ key: "query", label: `“${q}”`, onRemove: () => s.setQuery?.("") });
  }
  const statusLabel = (key: string) => {
    const builtIn = BUILT_IN_STATUSES.find((d) => d.key === key);
    return builtIn ? builtInStatusLabel(builtIn.key) : customStatusName(key, s.customStatuses) ?? key;
  };
  const excluded = (label: string) => t("search.filter_chip_excluded", { label });
  for (const key of s.statusFilter) {
    chips.push({ key: `status:${key}`, label: statusLabel(key), onRemove: () => s.toggleStatusFilter(key) });
  }
  for (const key of s.excludedStatuses) {
    chips.push({ key: `status-x:${key}`, label: excluded(statusLabel(key)), onRemove: () => s.toggleExcludedStatus(key) });
  }
  for (const tag of s.selectedTags) {
    chips.push({ key: `tag:${tag}`, label: `#${tag}`, onRemove: () => s.selectTag(tag, true) });
  }
  for (const tag of s.excludedTags) {
    chips.push({ key: `tag-x:${tag}`, label: excluded(`#${tag}`), onRemove: () => s.toggleExcludedTag(tag) });
  }
  if (s.regionFilter) {
    const base =
      s.regionFilter.kind === "none"
        ? t("search.region_no_region")
        : t("search.filter_chip_region", { name: s.regionFilter.name });
    const label = s.regionFilter.exclude ? excluded(base) : base;
    chips.push({ key: "region", label, onRemove: () => s.setRegionFilter(null) });
  }
  if (s.dateRange) {
    chips.push({ key: "date", label: dateRangeLabel(s.dateRange), onRemove: () => s.setDateRangeFilter(null) });
  }
  if (s.yearFrom > s.yearBounds.min || s.yearTo < s.yearBounds.max) {
    chips.push({
      key: "year",
      label: `${s.yearFrom}–${s.yearTo}`,
      onRemove: () => s.setYearRange(s.yearBounds.min, s.yearBounds.max),
    });
  }
  return chips;
}
