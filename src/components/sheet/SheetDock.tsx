import { type ComponentType, type FC, type ReactNode, useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../../i18n/t";
import { ToolbarButton, ToolbarDivider } from "../common/toolbar";
import { EditorDock } from "../editor/dock/EditorDock";
import { ChartEditor } from "../../lazySurfaces";
import { preloadIntentProps } from "../../lib/lazyPreload";
import { useDismiss, useFloatingPopover, useMenuPos, popoverRoot } from "../../lib/ui";
import { colToLetters, refKey } from "../../lib/sheet/a1";
import type { CellFmt } from "../../lib/sheet/types";
import type { RangeStats } from "../../lib/sheet/rangeStats";
import {
  IconCalendar, IconCheck, IconChart, IconColumnDelete, IconColumnInsert, IconDecimalLess, IconDecimalMore,
  IconEraser, IconFmtCurrency, IconFmtNumber, IconFmtPercent, IconFmtText, IconImageExport, IconMoreHorizontal,
  IconPlus, IconRedo, IconRowDelete, IconRowInsert, IconSortAsc, IconSortDesc, IconUndo,
} from "../icons";

/** 소수 자릿수 상한 — Intl 이 21까지 받지만 시트에서 의미 있는 범위는 여기까지. */
const DP_MAX = 6;

/** 소수 자릿수가 의미 있는 서식. 나머지에서는 ± 버튼이 (숨김이 아니라) 비활성이다. */
const NUMERIC_FMTS: ReadonlySet<CellFmt> = new Set<CellFmt>(["number", "currency", "percent"]);

const FORMATS: ReadonlyArray<{ fmt: CellFmt; Icon: ComponentType<{ size?: number }>; key: string }> = [
  { fmt: "text", Icon: IconFmtText, key: "editor.sheet_fmt_text" },
  { fmt: "number", Icon: IconFmtNumber, key: "editor.sheet_fmt_number" },
  { fmt: "currency", Icon: IconFmtCurrency, key: "editor.sheet_fmt_currency" },
  { fmt: "percent", Icon: IconFmtPercent, key: "editor.sheet_fmt_percent" },
  { fmt: "date", Icon: IconCalendar, key: "editor.sheet_fmt_date" },
  { fmt: "checkbox", Icon: IconCheck, key: "editor.sheet_fmt_checkbox" },
];

export type SheetDockKind = "cell" | "range" | "row" | "col";
export interface SheetDockCtx {
  kind: SheetDockKind;
  /** 경로 이름표 — `C3` · `C3:D6` · `3행` · `C열`. */
  label: string;
}

/**
 * 시트 선택 → 도크 맥락(순수). 그리드는 행·열 머리글 클릭을 "전 열/전 행에 걸친 범위"로만 기록한다(SheetGrid.handleRowHeaderMouseDown
 * 등 — 별도 머리글 선택 상태는 없다). 그래서 한 행 전체(c1=0..끝, 열이 2개 이상) = 행, 한 열 전체(r1=0..끝, 행이 2개 이상) = 열로 읽는다.
 * 여러 행/열 머리글을 함께 고른 건 범위다 — 도구가 활성 행/열 하나에만 듣기 때문에 "N행"이라 부르면 거짓이 된다.
 */
export function resolveSheetDockCtx(
  sel: { range: { r1: number; c1: number; r2: number; c2: number } | null },
  active: { row: number; col: number },
  size: { rows: number; cols: number },
): SheetDockCtx {
  const r = sel.range ?? { r1: active.row, c1: active.col, r2: active.row, c2: active.col };
  if (r.r1 === r.r2 && r.c1 === r.c2) return { kind: "cell", label: refKey(r.c1, r.r1) };
  if (r.r1 === r.r2 && r.c1 === 0 && r.c2 === size.cols - 1) return { kind: "row", label: t("dock.seg_row", { n: r.r1 + 1 }) };
  if (r.c1 === r.c2 && r.r1 === 0 && r.r2 === size.rows - 1) return { kind: "col", label: t("dock.seg_col", { col: colToLetters(r.c1) }) };
  return { kind: "range", label: `${refKey(r.c1, r.r1)}:${refKey(r.c2, r.r2)}` };
}

/**
 * 서식 6종을 **현재 서식 아이콘 하나 + 팝오버**로 접었다(라벨 없는 아이콘 6개로는 `%`·`#` 구분이 서지 않는다).
 * 떠 있는 표면은 저장소 공통 패턴(`.overlay` + `useMenuPos` + `useDismiss`). 도크가 화면 아래라 아래로 못 열면 트리거 위로 뒤집힌다.
 */
const FormatPicker: FC<{ value: CellFmt; onPick: (fmt: CellFmt) => void }> = ({ value, onPick }) => {
  const [anchor, setAnchor] = useState<{ x: number; y: number; altY: number } | null>(null);
  const { ref: listRef, x, y } = useMenuPos(anchor);
  const btnRef = useRef<HTMLButtonElement>(null);
  const open = anchor !== null;

  useDismiss(open, [listRef, btnRef], () => setAnchor(null));

  const current = FORMATS.find((f) => f.fmt === value) ?? FORMATS[0];
  const label = `${t("editor.sheet_format")}: ${t(current.key)}`;

  return (
    <>
      <ToolbarButton
        ref={btnRef}
        testid="sheet-format-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        active={open}
        title={label}
        onClick={() => {
          if (open) return setAnchor(null);
          const r = btnRef.current?.getBoundingClientRect();
          setAnchor({ x: r?.left ?? 0, y: (r?.bottom ?? 0) + 6, altY: (r?.top ?? 0) - 6 });
        }}
      >
        <current.Icon size={15} />
      </ToolbarButton>
      {open &&
        createPortal(
          <div
            ref={listRef}
            className="overlay"
            role="listbox"
            aria-label={t("editor.sheet_format")}
            data-testid="sheet-format-list"
            style={{ position: "fixed", left: x, top: y, zIndex: "var(--z-dropdown)", minWidth: 150, padding: "var(--space-1)", boxShadow: "var(--shadow-lg)" }}
          >
            {FORMATS.map(({ fmt, Icon, key }) => (
              <button
                key={fmt}
                type="button"
                className="menu-row menu-item"
                role="option"
                aria-selected={fmt === value}
                data-selected={fmt === value}
                onClick={() => {
                  onPick(fmt);
                  setAnchor(null);
                }}
                style={{ display: "flex", alignItems: "center", whiteSpace: "nowrap", cursor: "pointer", color: fmt === value ? "var(--accent)" : "var(--text)" }}
              >
                <Icon size={14} />
                {t(key)}
              </button>
            ))}
          </div>,
          popoverRoot(btnRef.current),
        )}
    </>
  );
};

/** ⋯ — 맥락과 무관한 것(CSV 내보내기). */
const SheetMore: FC<{ onExportCsv: () => void }> = ({ onExportCsv }) => {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { anchorRef, popRef, x, y } = useFloatingPopover(open, close);
  return (
    <div ref={anchorRef} style={{ display: "inline-flex" }}>
      <ToolbarButton
        testid="sheet-dock-more"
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
            data-testid="sheet-dock-more-menu"
            style={{ position: "fixed", left: x, top: y, zIndex: "var(--z-dropdown)" }}
          >
            <button
              type="button"
              className="menu-row menu-item"
              role="menuitem"
              data-testid="sheet-export-csv"
              onClick={() => {
                onExportCsv();
                close();
              }}
            >
              <IconImageExport size={14} />
              {t("editor.sheet_export_csv")}
            </button>
          </div>,
          popoverRoot(anchorRef.current),
        )}
    </div>
  );
};

const fmtNum = (n: number) => String(Math.round(n * 100) / 100);

export interface SheetDockProps {
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  activeFormat?: CellFmt;
  /** 활성 열의 소수 자릿수. 미지정 = 0 취급(± 의 기준점). */
  activeDp?: number;
  onSetFormat: (fmt: CellFmt, dp?: number, cur?: string) => void;
  onSetDecimals: (dp: number) => void;
  /** 활성 칸 기준 구조 편집(행·열 머리글을 고르면 활성 칸이 그 행/열의 첫 칸이다). */
  onInsertRow: () => void;
  onDeleteRow: () => void;
  onInsertCol: () => void;
  onDeleteCol: () => void;
  /** 맨 끝에 덧붙이기 (삽입과 달리 선택 위치와 무관). */
  onAddRow: () => void;
  onAddCol: () => void;
  onSortAsc: () => void;
  onSortDesc: () => void;
  onClear: () => void;
  canClear: boolean;
  onOpenChart?: () => void;
  onExportCsv: () => void;
  /** 맥락 칸 끝에 붙는 도구(북마크). */
  extra?: ReactNode;
  ctx: SheetDockCtx;
  /** 범위 맥락에서만 쓰인다. */
  stats?: RangeStats;
}

/**
 * 시트 섹션의 도크(PLAN-2026-11-26-editor-dock W3) — 예전 SheetToolbar 의 버튼·핸들러를 그대로 두고 배치만 맥락별로 나눴다.
 * 고정 = 되돌리기·다시 실행 | 표시 형식 · 소수점. 맥락 = 셀(지우기) / 범위(통계 · 지우기 · 차트) / 행 / 열. ⋯ = CSV.
 * 글과 달리 스크롤로 숨지 않는다(dockRef 를 안 넘긴다). 그리드가 방향키를 쓰지만 도크의 로빙 포커스는 도크 DOM 안의 키만 받는다.
 */
export const SheetDock: FC<SheetDockProps> = (p) => {
  const { activeFormat = "text", activeDp = 0, ctx, stats } = p;
  const dpEditable = NUMERIC_FMTS.has(activeFormat);

  let tools: ReactNode;
  if (ctx.kind === "row") {
    tools = (
      <>
        <ToolbarButton title={t("editor.sheet_insert_row_above")} onClick={p.onInsertRow}><IconRowInsert size={15} /></ToolbarButton>
        <ToolbarButton title={t("editor.sheet_add_row")} onClick={p.onAddRow}><IconPlus size={15} /></ToolbarButton>
        <ToolbarButton title={t("editor.sheet_delete_row")} className="editor-dock-danger" onClick={p.onDeleteRow}><IconRowDelete size={15} /></ToolbarButton>
      </>
    );
  } else if (ctx.kind === "col") {
    tools = (
      <>
        <ToolbarButton title={t("editor.sheet_insert_col_left")} onClick={p.onInsertCol}><IconColumnInsert size={15} /></ToolbarButton>
        <ToolbarButton title={t("editor.sheet_add_col")} onClick={p.onAddCol}><IconPlus size={15} /></ToolbarButton>
        <ToolbarButton title={t("editor.sheet_delete_col")} className="editor-dock-danger" onClick={p.onDeleteCol}><IconColumnDelete size={15} /></ToolbarButton>
        <ToolbarDivider />
        <ToolbarButton title={t("editor.sheet_sort_asc")} onClick={p.onSortAsc}><IconSortAsc size={15} /></ToolbarButton>
        <ToolbarButton title={t("editor.sheet_sort_desc")} onClick={p.onSortDesc}><IconSortDesc size={15} /></ToolbarButton>
      </>
    );
  } else {
    tools = (
      <>
        {ctx.kind === "range" && stats && (
          <span className="editor-dock-stat" data-testid="sheet-dock-stat">
            {stats.count > 0
              ? t("dock.stat_numbers", { sum: fmtNum(stats.sum), avg: fmtNum(stats.sum / stats.count), count: stats.count })
              : t("dock.stat_cells", { n: stats.cells })}
          </span>
        )}
        <ToolbarButton title={t("editor.sheet_clear_contents")} testid="sheet-clear" onClick={p.onClear} disabled={!p.canClear}>
          <IconEraser size={15} />
        </ToolbarButton>
        {ctx.kind === "cell" && p.extra}
        {ctx.kind === "range" && p.onOpenChart && (
          <ToolbarButton title={t("editor.sheet_chart")} onClick={p.onOpenChart} {...preloadIntentProps(ChartEditor)}>
            <IconChart size={15} />
          </ToolbarButton>
        )}
      </>
    );
  }

  return (
    <EditorDock
      ariaLabel={t("editor.sheet_name")}
      pathLabel={t("dock.path")}
      testId="sheet-dock"
      undoRedo={
        <>
          <ToolbarButton title={t("editor.diagram_undo")} onClick={p.onUndo} disabled={!p.canUndo}><IconUndo size={15} /></ToolbarButton>
          <ToolbarButton title={t("editor.diagram_redo")} onClick={p.onRedo} disabled={!p.canRedo}><IconRedo size={15} /></ToolbarButton>
        </>
      }
      fixed={
        <>
          <FormatPicker value={activeFormat} onPick={(fmt) => p.onSetFormat(fmt)} />
          <ToolbarButton title={t("editor.sheet_dp_less")} testid="sheet-dp-less" onClick={() => p.onSetDecimals(Math.max(0, activeDp - 1))} disabled={!dpEditable || activeDp <= 0}>
            <IconDecimalLess size={15} />
          </ToolbarButton>
          <ToolbarButton title={t("editor.sheet_dp_more")} testid="sheet-dp-more" onClick={() => p.onSetDecimals(Math.min(DP_MAX, activeDp + 1))} disabled={!dpEditable || activeDp >= DP_MAX}>
            <IconDecimalMore size={15} />
          </ToolbarButton>
        </>
      }
      path={[{ key: ctx.kind, label: ctx.label }]}
      // 시트의 맥락은 선택이 정한다 — 이름표를 눌러 바꿀 바깥 맥락이 없다.
      onSelectSeg={() => {}}
      ctx={tools}
      more={<SheetMore onExportCsv={p.onExportCsv} />}
    />
  );
};
