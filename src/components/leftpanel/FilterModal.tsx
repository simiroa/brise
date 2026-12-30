import { useUiStore } from "../../stores/ui";
import { useNotesStore } from "../../stores/notes";
import { useSearchStore } from "../../stores/search";
import { useTaxonomyStore } from "../../stores/taxonomy";
import { ModalShell } from "../ModalShell";
import { DateRangeFilter } from "./yearfilter/DateRangeFilter";
import { FolderSection, FilterPresetSection, FilterSectionHead, StatusTagSections, filterSectionStyle as sectionStyle, filterSectionTitleStyle as sectionTitleStyle } from "./FilterSections";
import { IncludeExcludeToggle, useRegionPick } from "./FilterModeToggles";
import { t } from "../../i18n/t";

/**
 * Advanced-filter editor — replaces the old FilterStrip (which crammed Status/Tags/Date into a
 * narrow sidebar strip). Edits useSearchStore directly, no draft/apply: closing the modal IS
 * committing. ActiveFilterChips (sidebar, below SearchBox) shows the resulting state.
 */
export function FilterModal() {
  const open = useUiStore((s) => s.filtersOpen);
  const close = useUiStore((s) => s.closeFilters);
  const regionFilter = useSearchStore((s) => s.regionFilter);
  const setRegionFilter = useSearchStore((s) => s.setRegionFilter);
  const regions = useTaxonomyStore((s) => s.regions);
  const resetAllFilters = useSearchStore((s) => s.resetAllFilters);
  const hasFolderSection = useNotesStore((s) => s.folders.length > 1);
  const region = useRegionPick(regionFilter, setRegionFilter);

  if (!open) return null;

  return (
    <ModalShell
      title={t("search.filter_toggle")}
      onClose={close}
      width={520}
      footer={
        // 필터는 즉시 적용이라 "닫기"가 기본 행동이다. 초기화는 왼쪽으로 떼어 같은 무게로 붙어 있지 않게.
        <div style={{ display: "flex", justifyContent: "space-between", gap: "var(--space-2)" }}>
          <button type="button" className="btn" onClick={resetAllFilters}>
            {t("search.filter_reset")}
          </button>
          <button type="button" className="btn btn-primary" onClick={close}>
            {t("common.close")}
          </button>
        </div>
      }
    >
      {/* 폴더 필터는 대시보드 탭들이 읽는다(W9) — 폴더가 하나뿐이면 구역이 없다 */}
      <FolderSection />
      <StatusTagSections first={!hasFolderSection} />

      <div style={sectionStyle}>
        <FilterSectionHead title={t("search.mode_region")}>
          <IncludeExcludeToggle
            value={region.mode}
            onChange={region.setMode}
            includedCount={regionFilter && !regionFilter.exclude ? 1 : 0}
            excludedCount={regionFilter?.exclude ? 1 : 0}
            testId="filter-region-mode"
          />
        </FilterSectionHead>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-1)" }}>
          <button
            type="button"
            className="chip-btn chip-btn--filter" data-active={regionFilter === null}
            onClick={() => setRegionFilter(null)}
          >
            {t("search.gallery_kind_all")}
          </button>
          <button
            type="button"
            className="chip-btn chip-btn--filter" data-active={region.isOn({ kind: "none" })}
            onClick={() => region.pick({ kind: "none" })}
          >
            {t("search.region_no_region")}
          </button>
          {regions.map((r) => {
            return (
              <button
                type="button"
                key={r.id}
                className="chip-btn chip-btn--filter" data-active={region.isOn({ kind: "region", name: r.name })}
                onClick={() => region.pick({ kind: "region", name: r.name })}
              >
                {r.name}
              </button>
            );
          })}
        </div>
      </div>

      <div style={{ ...sectionStyle, borderBottom: "none", paddingBottom: 0 }}>
        <div style={sectionTitleStyle}>{t("search.filter_section_date")}</div>
        <DateRangeFilter />
      </div>

      <FilterPresetSection />
    </ModalShell>
  );
}
