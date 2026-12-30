import { useMemo, useState, type CSSProperties } from "react";
import { useNotesStore, folderColorOfHue } from "../../stores/notes";
import { useSearchStore, FILTER_PRESET_NAME_MAX } from "../../stores/search";
import { folderIconComp } from "../../lib/noteIcons";
import { folderDisplayName } from "../../lib/folderScope";
import { IconCheck, IconPlus } from "../icons";
import { folderTreeRows } from "./folderTreeRows";
import { resolveAllTags, resolveTagCounts } from "../../lib/tagCounts";
import { StatusFilter } from "./yearfilter/StatusFilter";
import { TagsExpandedCloud } from "./expanded/TagsExpandedCloud";
import { RemovableChip, draftInputStyle } from "./yearfilter/shared";
import { t } from "../../i18n/t";
import { IncludeExcludeToggle, TagMatchToggle, useAxisMode } from "./FilterModeToggles";
import { useFilterPresets } from "./useFilterPresets";

export const filterSectionStyle: CSSProperties = {
  padding: "var(--space-4) 0",
  borderBottom: "1px solid var(--line)",
};

export const filterSectionTitleStyle: CSSProperties = {
  fontSize: "var(--text-label)",
  fontWeight: 600,
  color: "var(--muted)",
  marginBottom: "var(--space-2)",
};

/** 구역 제목 + 오른쪽 토글 줄(filter-axes W3) — 제목 아래 여백은 줄이 가진다. */
export function FilterSectionHead({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-2)", flexWrap: "wrap", marginBottom: "var(--space-2)" }}>
      <div style={{ ...filterSectionTitleStyle, marginBottom: 0 }}>{title}</div>
      <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}>{children}</div>
    </div>
  );
}

/**
 * 폴더 필터 구역(PLAN-2026-11-08-brief-tab W9) — 대시보드 상단 필터 버튼이 사라지면서 사이드바 고급 필터 모달로 옮겨 왔다.
 * 달력·타임라인·지역·관계·칸반이 `useSearchStore.folderFilter` 를 읽는다. 한 폴더만 고른다(다시 누르면 해제).
 */
export function FolderSection() {
  const folders = useNotesStore((s) => s.folders);
  const selected = useSearchStore((s) => s.folderFilter);
  const toggle = useSearchStore((s) => s.toggleFolderFilter);
  // 제외(filter-axes W6) — 한 폴더만 고르므로 스토어 플래그가 곧 모드다. 걸린 폴더가 있으면 바로 뒤집힌다.
  const exclude = useSearchStore((s) => s.folderFilterExclude);
  const setExclude = useSearchStore((s) => s.setFolderFilterExclude);
  const rows = useMemo(() => folderTreeRows(folders), [folders]);
  if (rows.length <= 1) return null; // 폴더가 하나뿐이면 거를 것이 없다
  return (
    <div style={{ ...filterSectionStyle, paddingTop: 0 }} data-testid="filter-folders">
      <FilterSectionHead title={t("home.filter_folder_section")}>
        <IncludeExcludeToggle
          value={exclude ? "exclude" : "include"}
          onChange={(m) => setExclude(m === "exclude")}
          includedCount={selected && !exclude ? 1 : 0}
          excludedCount={selected && exclude ? 1 : 0}
          testId="filter-folder-mode"
        />
      </FilterSectionHead>
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2xs)", maxHeight: 180, overflowY: "auto" }}>
        {rows.map(({ folder, depth }) => {
          const on = selected === folder.id;
          const Glyph = folderIconComp(folder);
          const color = folderColorOfHue(folder.color_hue);
          return (
            <button
              key={folder.id}
              type="button"
              className="filter-folder"
              data-testid="filter-folder"
              data-folder-id={folder.id}
              aria-pressed={on}
              style={{ paddingLeft: `calc(var(--space-2) + ${depth} * var(--space-4))` }}
              onClick={() => toggle(folder.id)}
            >
              <Glyph size={14} strokeWidth={1.8} style={{ color, flex: "none" }} />
              <span className="filter-folder-name">{folderDisplayName(folder)}</span>
              {on && <IconCheck size={13} strokeWidth={2.2} aria-hidden />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 상태 · 태그 필터 편집 구역 — 사이드바 고급 필터 모달(`FilterModal`)이 쓴다. `useSearchStore` 를 바로 고치고 초안·적용 단계가 없다.
 * 첫 구역은 위 여백·구분선이 없게(`first`), 마지막 구역에 구분선이 남지 않게(`last`) 호출자가 고른다.
 */
export function StatusTagSections({ first = false, last = false }: { first?: boolean; last?: boolean }) {
  const notesByFolder = useNotesStore((s) => s.notesByFolder);
  const serverTagCounts = useNotesStore((s) => s.tagCounts);
  const [tagSearch, setTagSearch] = useState("");
  const statusIn = useSearchStore((s) => s.statusFilter.length);
  const statusOut = useSearchStore((s) => s.excludedStatuses.length);
  const tagIn = useSearchStore((s) => s.selectedTags.length);
  const tagOut = useSearchStore((s) => s.excludedTags.length);
  const tagMode = useSearchStore((s) => s.tagMode);
  const setTagMode = useSearchStore((s) => s.setTagMode);
  const [statusMode, setStatusMode] = useAxisMode(statusIn, statusOut);
  const [tagAxisMode, setTagAxisMode] = useAxisMode(tagIn, tagOut);

  const tagCounts = useMemo(() => resolveTagCounts(serverTagCounts, notesByFolder), [serverTagCounts, notesByFolder]);
  const allTags = useMemo(() => resolveAllTags(serverTagCounts, notesByFolder), [serverTagCounts, notesByFolder]);
  const filteredTags = useMemo(() => {
    const q = tagSearch.trim().toLowerCase();
    if (!q) return allTags;
    return allTags.filter((tag) => tag.toLowerCase().includes(q));
  }, [allTags, tagSearch]);

  return (
    <>
      <div style={{ ...filterSectionStyle, ...(first ? { paddingTop: 0 } : null) }}>
        <FilterSectionHead title={t("search.filter_section_status")}>
          <IncludeExcludeToggle value={statusMode} onChange={setStatusMode} includedCount={statusIn} excludedCount={statusOut} testId="filter-status-mode" />
        </FilterSectionHead>
        <StatusFilter exclude={statusMode === "exclude"} />
      </div>
      <div style={{ ...filterSectionStyle, ...(last ? { borderBottom: "none", paddingBottom: 0 } : null) }}>
        <FilterSectionHead title={t("search.mode_tags")}>
          {tagAxisMode === "include" && tagIn > 1 && <TagMatchToggle value={tagMode} onChange={setTagMode} />}
          <IncludeExcludeToggle value={tagAxisMode} onChange={setTagAxisMode} includedCount={tagIn} excludedCount={tagOut} testId="filter-tag-axis-mode" />
        </FilterSectionHead>
        <input
          value={tagSearch}
          onChange={(e) => setTagSearch(e.target.value)}
          placeholder={t("search.filter_tag_search")}
          style={{ ...draftInputStyle, width: "100%", marginBottom: "var(--space-2)" }}
        />
        <TagsExpandedCloud tags={filteredTags} tagCounts={tagCounts} maxRows={4} exclude={tagAxisMode === "exclude"} />
      </div>
    </>
  );
}

/**
 * 저장된 필터 구역(filter-axes W5) — 모달 맨 아래. 칩을 누르면 그 조건을 통째로 적용하고(다시 누르면 해제),
 * "+" 는 지금 조건을 이름 붙여 저장한다(같은 이름이면 덮어쓴다). 위 구역들의 아래 구분선 규칙과 겹치지 않게 위쪽 선을 스스로 긋는다.
 * 저장할 조건도 저장된 것도 없으면 구역이 없다.
 */
export function FilterPresetSection() {
  const { presets, isActive, apply, remove, save, canSave } = useFilterPresets();
  const [naming, setNaming] = useState(false);
  const [draft, setDraft] = useState("");
  if (presets.length === 0 && !canSave) return null;
  const commit = () => {
    save(draft);
    setNaming(false);
    setDraft("");
  };
  return (
    <div style={{ ...filterSectionStyle, borderTop: "1px solid var(--line)", borderBottom: "none", paddingBottom: 0, marginTop: "var(--space-4)" }} data-testid="filter-presets">
      <div style={filterSectionTitleStyle}>{t("search.filter_section_presets")}</div>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-1)" }}>
        {presets.map((p) => (
          <RemovableChip
            key={p.id}
            label={p.name}
            active={isActive(p)}
            onSelect={() => apply(p)}
            onRemove={() => remove(p)}
            removeLabel={t("search.preset_remove", { name: p.name })}
          />
        ))}
        {naming ? (
          <input
            autoFocus
            data-testid="filter-preset-name"
            value={draft}
            maxLength={FILTER_PRESET_NAME_MAX}
            placeholder={t("search.preset_name_placeholder")}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commit();
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setNaming(false);
                setDraft("");
              }
            }}
            style={{ ...draftInputStyle, width: 160 }}
          />
        ) : (
          canSave && (
            <button
              type="button"
              data-testid="filter-preset-save"
              onClick={() => setNaming(true)}
              title={t("search.preset_save")}
              className="chip-btn chip-btn--add"
            >
              <IconPlus size={11} strokeWidth={2.2} />
              {t("search.preset_save")}
            </button>
          )
        )}
      </div>
    </div>
  );
}
