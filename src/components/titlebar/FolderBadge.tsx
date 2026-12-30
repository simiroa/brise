import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Folder } from "../../lib/commands.gen";
import { moveNote } from "../../lib/noteActions";
import { folderDisplayName, folderPathLabel, nestedFolderOrder } from "../../lib/folderScope";
import { t } from "../../i18n/t";
import { folderIconComp } from "../../lib/noteIcons";
import { folderColorOfHue } from "../../stores/notes";
import { useDismiss, useMenuPos, popoverRoot } from "../../lib/ui";
import { FluidHoverHighlight, useFluidHover } from "../common/FluidHover";

/**
 * Folder belonging badge for the TitleBar meta row.
 *
 * Width policy (see TitleBar meta-row constraint): hard max-width in *px*, not em/ch.
 * At --fs:1.35 text grows inside a fixed budget, so long names ellipsize harder rather than
 * stealing horizontal room from TagPanStrip. Tooltip always carries the full path.
 *
 * Nesting: one subfolder level (Folder.parent_id). The chip shows the leaf name; tooltip/aria carry
 * "parent / child" (folderPathLabel). The menu is position-then-name sorted, nested via
 * nestedFolderOrder, with a search box (a parent stays while a child matches and vice versa) and
 * ArrowUp/Down/Enter driven from the search input (aria-activedescendant).
 */
/** Fixed px budget — do not switch to em/ch (would scale with --fs and steal tag room). */
export const FOLDER_BADGE_MAX_PX = 88;

export function FolderBadge({
  noteId,
  folderId,
  folders,
}: {
  noteId: string;
  folderId: string;
  folders: Folder[];
}) {
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const listboxId = useId();
  const btnRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const { ref: listRef, x, y } = useMenuPos(anchor);
  const hover = useFluidHover(listRef, { axis: "y" });

  const folder = useMemo(
    () => folders.find((f) => f.id === folderId) ?? null,
    [folders, folderId],
  );
  const leafName = folder ? folderDisplayName(folder) : t("note.folder.unknown");
  const fullPath = folder ? folderPathLabel(folders, folder.id) : leafName;

  const rows = useMemo(() => {
    const sorted = [...folders].sort((a, b) => {
      if (a.position !== b.position) return a.position - b.position;
      return a.name.localeCompare(b.name);
    });
    const byId = new Map(sorted.map((f) => [f.id, f]));
    const q = query.trim().toLowerCase();
    const hit = (f: Folder) =>
      f.name.toLowerCase().includes(q) || folderDisplayName(f).toLowerCase().includes(q);
    const nested = nestedFolderOrder(sorted).map((f) => {
      const parent = f.parent_id ? (byId.get(f.parent_id) ?? null) : null;
      return { f, parent, depth: parent ? 1 : 0 };
    });
    if (!q) return nested;
    return nested.filter(
      ({ f, parent }) =>
        hit(f) || (parent ? hit(parent) : sorted.some((c) => c.parent_id === f.id && hit(c))),
    );
  }, [folders, query]);

  const open = !!anchor;
  useDismiss(open, [btnRef, listRef], () => setAnchor(null), {
    onEscape: () => {
      setAnchor(null);
      btnRef.current?.focus();
    },
  });

  // Opening resets the search, starts on the current folder, and focuses the search input.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveId(folderId);
    searchRef.current?.focus();
  }, [open, folderId]);

  // The active row must stay inside the filtered list.
  const activeRowId = rows.some((r) => r.f.id === activeId) ? activeId : (rows[0]?.f.id ?? null);
  useEffect(() => {
    if (!open || !activeRowId) return;
    document.getElementById(`${listboxId}-${activeRowId}`)?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeRowId, listboxId]);

  const tooltip = `${t("note.folder.label")}: ${fullPath}`;
  const choose = (nextId: string) => {
    setAnchor(null);
    btnRef.current?.focus();
    if (nextId === folderId) return;
    void moveNote(noteId, nextId);
  };

  const onSearchKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!rows.length) return;
      const i = rows.findIndex((r) => r.f.id === activeRowId);
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActiveId(rows[(i + step + rows.length) % rows.length].f.id);
    } else if (e.key === "Enter") {
      if (e.nativeEvent.isComposing) return; // Korean IME commit, not a pick
      e.preventDefault();
      if (activeRowId) choose(activeRowId);
    }
  };

  const BadgeGlyph = folderIconComp(folder);

  return (
    <div style={{ display: "flex", flex: "none", alignItems: "center" }} data-testid="folder-badge">
      <button
        type="button"
        ref={btnRef}
        className="tag-btn tb-quiet-chip"
        onClick={() => {
          if (anchor) {
            setAnchor(null);
          } else {
            const rect = btnRef.current?.getBoundingClientRect();
            if (rect) {
              setAnchor({ x: rect.left, y: rect.bottom + 4 });
            }
          }
        }}
        // 마우스 툴팁은 두지 않는다(오너 2026-11-26) — 전체 경로는 화면 낭독기용 이름에만.
        aria-label={tooltip}
        aria-haspopup="dialog"
        aria-controls={listboxId}
        aria-expanded={open}
        style={{
          flex: "none",
          maxWidth: FOLDER_BADGE_MAX_PX,
          boxSizing: "border-box",
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          padding: "var(--tb-chip-pt) var(--space-4) 0",
          borderRadius: "var(--radius-sm)",
          color: "var(--text)",
          fontFamily: "var(--font-body)",
          fontSize: "var(--text-xs)",
          fontWeight: 400,
          height: "var(--tb-chip-h)",
          cursor: "pointer",
          overflow: "hidden",
        }}
      >
        <BadgeGlyph
          size={12}
          strokeWidth={1.8}
          style={{
            flex: "none",
            color: folderColorOfHue(folder?.color_hue),
          }}
        />
        <span
          style={{
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {leafName}
        </span>
      </button>
      {anchor &&
        createPortal(
          <div
            ref={listRef}
            id={listboxId}
            className="overlay fh-host"
            role="dialog"
            aria-label={t("note.folder.move")}
            data-testid="folder-badge-menu"
            onMouseDown={(e) => e.stopPropagation()}
            {...hover.handlers}
            style={{
              position: "fixed",
              top: y,
              left: x,
              zIndex: "var(--z-dropdown)",
              display: "flex",
              flexDirection: "column",
              gap: 0,
              padding: "var(--space-1)",
              minWidth: 160,
              maxWidth: "min(280px, calc(100vw - 16px))",
              maxHeight: "min(320px, calc(100vh - 24px))",
              overflowY: "auto",
              boxShadow: "var(--shadow-lg)",
            }}
          >
            <input
              ref={searchRef}
              type="text"
              role="combobox"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onSearchKey}
              placeholder={t("note.folder.search_placeholder")}
              aria-label={t("note.folder.search_placeholder")}
              aria-expanded
              aria-controls={`${listboxId}-opts`}
              aria-activedescendant={activeRowId ? `${listboxId}-${activeRowId}` : undefined}
              data-testid="folder-badge-search"
              style={{
                flex: "none",
                boxSizing: "border-box",
                width: "100%",
                marginBottom: "var(--space-1)",
                padding: "var(--space-2) var(--space-3)",
                border: "1px solid var(--line)",
                borderRadius: "var(--radius-sm)",
                background: "transparent",
                color: "var(--text)",
                fontFamily: "var(--font-body)",
                fontSize: "var(--text-xs)",
              }}
            />
            <div
              id={`${listboxId}-opts`}
              role="listbox"
              aria-label={t("note.folder.move")}
              style={{ display: "flex", flexDirection: "column" }}
            >
              <FluidHoverHighlight hover={hover} />
              {rows.length === 0 && (
                <div
                  style={{
                    padding: "var(--space-3)",
                    color: "var(--muted)",
                    fontSize: "var(--text-xs)",
                  }}
                >
                  {t("note.folder.no_match")}
                </div>
              )}
              {rows.map(({ f, depth }) => {
                const RowGlyph = folderIconComp(f);
                return (
                  <button
                    key={f.id}
                    id={`${listboxId}-${f.id}`}
                    type="button"
                    tabIndex={-1}
                    className="menu-row menu-item"
                    role="option"
                    aria-selected={f.id === folderId}
                    data-selected={f.id === folderId}
                    data-active={f.id === activeRowId}
                    data-depth={depth}
                    onClick={() => choose(f.id)}
                    onMouseEnter={() => setActiveId(f.id)}
                    style={{
                      overflowWrap: "anywhere",
                      // 키보드로 고른 줄 — FluidHover 는 마우스만 따라가므로 화살표 이동이 보이게.
                      ...(f.id === activeRowId ? { background: "var(--sel)" } : null),
                      ...(depth ? { paddingLeft: "calc(var(--space-4) + var(--space-7))" } : null),
                    }}
                  >
                    <RowGlyph
                      size={15}
                      strokeWidth={1.8}
                      style={{
                        flex: "none",
                        color: folderColorOfHue(f.color_hue),
                      }}
                    />
                    {folderDisplayName(f)}
                  </button>
                );
              })}
            </div>
          </div>,
          popoverRoot(btnRef.current),
        )}
    </div>
  );
}
