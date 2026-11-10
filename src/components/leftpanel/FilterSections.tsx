import { useMemo, useState, type CSSProperties } from "react";
import { useNotesStore, folderColorOfHue } from "../../stores/notes";
import { useSearchStore } from "../../stores/search";
import { folderIconComp } from "../../lib/noteIcons";
import { IconCheck } from "../icons";
import { folderTreeRows } from "./folderTreeRows";
import { resolveAllTags, resolveTagCounts } from "../../lib/tagCounts";
import { StatusFilter } from "./yearfilter/StatusFilter";
import { TagsExpandedCloud } from "./expanded/TagsExpandedCloud";
import { draftInputStyle } from "./yearfilter/shared";
import { t } from "../../i18n/t";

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

/**
 * 폴더 필터 구역(PLAN-2026-11-08-brief-tab W9) — 대시보드 상단 필터 버튼이 사라지면서 사이드바 고급 필터 모달로 옮겨 왔다.
 * 달력·타임라인·지역·관계·칸반이 `useSearchStore.folderFilter` 를 읽는다. 한 폴더만 고른다(다시 누르면 해제).
 */
export function FolderSection() {
  const folders = useNotesStore((s) => s.folders);
  const selected = useSearchStore((s) => s.folderFilter);
  const toggle = useSearchStore((s) => s.toggleFolderFilter);
  const rows = useMemo(() => folderTreeRows(folders), [folders]);
  if (rows.length <= 1) return null; // 폴더가 하나뿐이면 거를 것이 없다
  return (
    <div style={{ ...filterSectionStyle, paddingTop: 0 }} data-testid="filter-folders">
      <div style={filterSectionTitleStyle}>{t("home.filter_folder_section")}</div>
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
              <span className="filter-folder-name">{folder.name}</span>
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
        <div style={filterSectionTitleStyle}>{t("search.filter_section_status")}</div>
        <StatusFilter />
      </div>
      <div style={{ ...filterSectionStyle, ...(last ? { borderBottom: "none", paddingBottom: 0 } : null) }}>
        <div style={filterSectionTitleStyle}>{t("search.mode_tags")}</div>
        <input
          value={tagSearch}
          onChange={(e) => setTagSearch(e.target.value)}
          placeholder={t("search.filter_tag_search")}
          style={{ ...draftInputStyle, width: "100%", marginBottom: "var(--space-2)" }}
        />
        <TagsExpandedCloud tags={filteredTags} tagCounts={tagCounts} maxRows={4} />
      </div>
    </>
  );
}
