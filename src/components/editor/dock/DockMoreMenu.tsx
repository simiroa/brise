import { useCallback, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/core";
import { t } from "../../../i18n/t";
import { useFloatingPopover, popoverRoot } from "../../../lib/ui";
import { useSettingsStore } from "../../../stores/settings";
import { IconMoreHorizontal } from "../../icons";
import { ToolbarButton } from "../../common/toolbar";
import { clearFormatting, useAlignMenuItems, useBlockMenuItems, type MenuItem } from "../toolbar/FormatMenus";

function Rows({ items, close }: { items: MenuItem[]; close: () => void }) {
  return (
    <>
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          className="menu-row menu-item"
          role="menuitemcheckbox"
          aria-checked={item.active ?? false}
          data-selected={item.active || undefined}
          disabled={item.disabled}
          onClick={() => {
            item.run();
            close();
          }}
        >
          {item.label}
        </button>
      ))}
    </>
  );
}

function Title({ children }: { children: ReactNode }) {
  return <div className="editor-dock-more-title">{children}</div>;
}

/** 팝오버 안쪽 — 열려 있는 동안만 마운트된다(정렬·블록 항목의 에디터 구독도 그때만 돈다). */
function MoreBody({ editor, close }: { editor: Editor; close: () => void }) {
  const align = useAlignMenuItems(editor);
  const block = useBlockMenuItems(editor);
  const fullWidth = useSettingsStore((s) => s.editorFullWidth);
  const spellcheck = useSettingsStore((s) => s.spellcheckEnabled);
  const extra: MenuItem[] = [
    { key: "clear", label: t("editor.clear_formatting"), run: () => clearFormatting(editor) },
    {
      key: "wide",
      label: t("editor.full_width_toggle"),
      active: fullWidth,
      run: () => void useSettingsStore.getState().setEditorFullWidth(!fullWidth),
    },
    {
      key: "spell",
      label: t("editor.spellcheck_toggle"),
      active: spellcheck,
      run: () => void useSettingsStore.getState().setSpellcheckEnabled(!spellcheck),
    },
  ];
  return (
    <>
      <Title>{t("editor.align_menu")}</Title>
      <Rows items={align} close={close} />
      <Title>{t("editor.block_menu")}</Title>
      <Rows items={block} close={close} />
      <Title>{t("dock.more")}</Title>
      <Rows items={extra} close={close} />
    </>
  );
}

/**
 * 도크 ⋯ — 정렬 · 블록 · 서식 지우기 · 전체 너비 · 맞춤법(예전 FixedToolbar 의 오른쪽 묶음과 가운데 메뉴들).
 * 중첩 팝오버를 피하려고 하위 메뉴를 열지 않고 항목을 한 팝오버에 펼친다(항목 목록은 정렬·블록 메뉴와 같은 훅이다).
 * 위치는 기존 useFloatingPopover — 도크가 화면 아래라 아래로 못 열면 트리거 위로 뒤집힌다.
 */
export function DockMoreMenu({ editor }: { editor: Editor }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { anchorRef, popRef, x, y } = useFloatingPopover(open, close);
  return (
    <div ref={anchorRef} style={{ display: "inline-flex" }}>
      <ToolbarButton
        testid="editor-dock-more"
        title={t("dock.more")}
        active={open ? true : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <IconMoreHorizontal size={15} strokeWidth={2} />
      </ToolbarButton>
      {open &&
        createPortal(
          <div
            ref={popRef}
            className="overlay editor-dock-more-pop"
            role="menu"
            data-editor-pop=""
            data-testid="editor-dock-more-menu"
            style={{ position: "fixed", left: x, top: y, zIndex: "var(--z-dropdown)" }}
          >
            <MoreBody editor={editor} close={close} />
          </div>,
          popoverRoot(anchorRef.current),
        )}
    </div>
  );
}
