import { useCallback, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "../../i18n/t";
import { ToolbarButton } from "../common/toolbar";
import { EditorDock } from "../editor/dock/EditorDock";
import { fetchNoteSummary } from "../../lib/noteSummaries";
import { useFloatingPopover, popoverRoot } from "../../lib/ui";
import { IconCopy, IconExternalLink, IconImageExport, IconLink, IconMoreHorizontal, IconNote, IconPaperclip, IconPlus, IconRedo, IconTrash, IconUndo } from "../icons";
import type { EdgeStyle, MapNode, Shape, Tone } from "./model";
import { ShapeButtons } from "./ShapeButtons";
import { ToneDots } from "./ToneDots";

/**
 * 관계도 도크(PLAN-2026-11-26-editor-dock W4) — 예전 상단 도구줄(diagram-view-tools)과 떠 있던 선택 버블(MapBubble)을 한 곳으로 모은 것.
 * 맥락은 캔버스의 선택이 정한다: 전체(아무것도 안 고름) / 노드 / 노드 N개 / 연결. 버튼 testid 는 예전 그대로다.
 * 선택에 작용하는 버튼은 mousedown 의 기본 동작을 막아 캔버스·노드 입력의 포커스를 뺏지 않는다(keepFocus).
 */
export type DiagramDockKind = "all" | "node" | "nodes" | "edge";

/** 입력칸(검색)은 포커스를 받아야 한다 — 그 밖의 누름만 포커스 이동을 막는다. */
const keepFocus = (e: React.MouseEvent) => {
  if (!(e.target as HTMLElement).closest("input, textarea")) e.preventDefault();
};
const Keep = ({ children }: { children: ReactNode }) => (
  <span style={{ display: "contents" }} onMouseDown={keepFocus}>
    {children}
  </span>
);

type Opt = { key: string; on: boolean; glyph: string; title: string; pick: () => void };

function Radios({ label, opts }: { label: string; opts: Opt[] }) {
  return (
    <span className="map-bubble__group" role="radiogroup" aria-label={label}>
      {opts.map((o) => (
        <button
          key={o.key}
          type="button"
          role="radio"
          aria-checked={o.on}
          className="toolbar-btn"
          data-active={String(o.on)}
          data-testid={`diagram-edge-${o.key}`}
          title={o.title}
          aria-label={o.title}
          onClick={o.pick}
        >
          <span aria-hidden>{o.glyph}</span>
        </button>
      ))}
    </span>
  );
}

type EdgePatch = Partial<Record<"dash" | "thick" | "both", boolean>>;

/** 연결 맥락 — 선 종류·굵기·색 | 화살표 방향·이름 | 삭제(트리 연결선이면 부모에서 떼기). */
export function EdgeDockTools({
  style, tree, onStyle, onColor, onLabel, onRemove,
}: {
  style?: EdgeStyle;
  tree: boolean;
  onStyle: (patch: EdgePatch) => void;
  onColor: (tone: Tone) => void;
  onLabel: () => void;
  onRemove: () => void;
}) {
  const dash = !!style?.dash;
  const thick = !!style?.thick;
  const both = !!style?.both;
  return (
    <>
      <Radios
        label={t("diagram.edge_line_label")}
        opts={[
          { key: "solid", on: !dash, glyph: "──", title: t("diagram.edge_solid"), pick: () => onStyle({ dash: false }) },
          { key: "dash", on: dash, glyph: "┄┄", title: t("diagram.edge_dash"), pick: () => onStyle({ dash: true }) },
        ]}
      />
      <Radios
        label={t("diagram.edge_weight_label")}
        opts={[
          { key: "normal", on: !thick, glyph: "─", title: t("diagram.edge_normal"), pick: () => onStyle({ thick: false }) },
          { key: "thick", on: thick, glyph: "━", title: t("diagram.edge_thick"), pick: () => onStyle({ thick: true }) },
        ]}
      />
      <ToneDots current={style?.color} onPick={onColor} />
      {!tree && (
        <>
          <Radios
            label={t("diagram.edge_dir_label")}
            opts={[
              { key: "single", on: !both, glyph: "→", title: t("diagram.edge_single"), pick: () => onStyle({ both: false }) },
              { key: "both", on: both, glyph: "↔", title: t("diagram.edge_both"), pick: () => onStyle({ both: true }) },
            ]}
          />
          <ToolbarButton testId="diagram-edge-label" title={t("diagram.edge_label")} onClick={onLabel}>
            <span aria-hidden>Aa</span>
          </ToolbarButton>
        </>
      )}
      <ToolbarButton testId="diagram-edge-delete" title={tree ? t("diagram.edge_detach") : t("editor.diagram_delete")} onClick={onRemove}>
        <IconTrash size={15} strokeWidth={2} />
      </ToolbarButton>
    </>
  );
}

/** 연결된 노트의 제목 — 비동기 조회(노트가 사라졌으면 빈 값). */
function useLinkedTitle(noteId: string | undefined): string {
  const [title, setTitle] = useState("");
  useEffect(() => {
    setTitle("");
    if (!noteId) return;
    let alive = true;
    void fetchNoteSummary(noteId).then((s) => {
      if (alive && s) setTitle(s.title);
    });
    return () => {
      alive = false;
    };
  }, [noteId]);
  return title;
}

/** 노드 맥락 — 모양 · 색 | 노트 연결(제목 칩·열기·해제 / 연결·새 노트로) | 삭제. 다중이면 개수 · 모양 · 색 · 삭제 N. */
export function NodeDockTools({
  count, node, onShape, onTone, onRemove, onOpenLink, onUnlink, onPickLink, onPromote, extra,
}: {
  count: number;
  /** 홀로 선택일 때만 — 모양·색 표시와 링크 동사의 대상. */
  node?: MapNode;
  onShape: (shape: Shape | undefined) => void;
  onTone: (tone: Tone) => void;
  onRemove: () => void;
  onOpenLink: (noteId: string) => void;
  onUnlink: () => void;
  onPickLink: () => void;
  onPromote: () => void;
  /** 노드 하나일 때 끝에 붙는 도구(북마크). */
  extra?: ReactNode;
}) {
  const link = node?.link;
  const title = useLinkedTitle(link?.noteId);
  return (
    <>
      {count > 1 && (
        <span className="map-multi-count" data-testid="map-multi-count">
          {t("diagram.multi_count", { n: count })}
        </span>
      )}
      <ShapeButtons current={count === 1 ? (node?.shape ?? undefined) : null} onPick={onShape} />
      <ToneDots current={count === 1 ? node?.color : undefined} onPick={onTone} />
      {count === 1 && node && (
        <>
          {link ? (
            <>
              <span className="editor-dock-chip" data-testid="diagram-node-link-chip" title={title}>
                <IconLink size={13} strokeWidth={2} aria-hidden />
                <span>{title || t("editor.diagram_link_note")}</span>
              </span>
              <ToolbarButton testId="diagram-node-open" title={t("diagram.open_note")} onClick={() => onOpenLink(link.noteId)}>
                <IconExternalLink size={15} strokeWidth={2} />
              </ToolbarButton>
              <ToolbarButton testId="diagram-node-link" title={t("editor.diagram_unlink_note")} active onClick={onUnlink}>
                <IconLink size={15} strokeWidth={2} />
              </ToolbarButton>
            </>
          ) : (
            <>
              <ToolbarButton testId="diagram-node-link" title={t("editor.diagram_link_note")} onClick={onPickLink}>
                <IconLink size={15} strokeWidth={2} />
              </ToolbarButton>
              <ToolbarButton testId="diagram-node-promote" title={t("diagram.promote_note")} onClick={onPromote}>
                <IconNote size={15} strokeWidth={2} />
              </ToolbarButton>
            </>
          )}
        </>
      )}
      {count === 1 && extra}
      <ToolbarButton testId="diagram-node-delete" title={count > 1 ? t("diagram.menu_delete_many", { n: count }) : t("editor.diagram_delete")} onClick={onRemove}>
        <IconTrash size={15} strokeWidth={2} />
      </ToolbarButton>
    </>
  );
}

/** ⋯ — PNG 저장 · PNG 첨부 · Mermaid 복사(터치에서는 없다). */
function DiagramMore({ onPng, onCopyMermaid }: { onPng: (to: "file" | "attach") => void; onCopyMermaid: () => void }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { anchorRef, popRef, x, y } = useFloatingPopover(open, close);
  const row = (testid: string, label: string, icon: ReactNode, run: () => void) => (
    <button
      type="button"
      className="menu-row menu-item"
      role="menuitem"
      data-testid={testid}
      onClick={() => {
        run();
        close();
      }}
    >
      {icon}
      {label}
    </button>
  );
  return (
    <div ref={anchorRef} style={{ display: "inline-flex" }}>
      <ToolbarButton testid="diagram-dock-more" title={t("dock.more")} active={open ? true : undefined} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <IconMoreHorizontal size={15} strokeWidth={2} />
      </ToolbarButton>
      {open &&
        createPortal(
          <div
            ref={popRef}
            className="overlay editor-dock-more-pop"
            role="menu"
            data-testid="diagram-dock-more-menu"
            style={{ position: "fixed", left: x, top: y, zIndex: "var(--z-dropdown)" }}
          >
            {row("diagram-export-png", t("editor.diagram_export_png"), <IconImageExport size={14} strokeWidth={2} />, () => onPng("file"))}
            {row("diagram-export-png-attach", t("editor.diagram_export_png_attach"), <IconPaperclip size={14} strokeWidth={2} />, () => onPng("attach"))}
            {row("diagram-copy-mermaid", t("diagram.copy_mermaid"), <IconCopy size={14} strokeWidth={2} />, onCopyMermaid)}
          </div>,
          popoverRoot(anchorRef.current),
        )}
    </div>
  );
}

export interface DiagramDockProps {
  kind: DiagramDockKind;
  /** 노드 N개 맥락의 개수(이름표). */
  count: number;
  /** 터치(폰) — 되돌리기·내보내기·노드 추가 없음. */
  touch: boolean;
  /** 맥락 칸의 도구(맥락별로 DiagramSection 이 조립). */
  tools: ReactNode;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** 노드 추가 — 잠금·읽기 전용이면 비활성. */
  onAddNode: () => void;
  addDisabled: boolean;
  /** 현재 이름표를 누르면 선택 해제. */
  onClearSelection: () => void;
  onPng: (to: "file" | "attach") => void;
  onCopyMermaid: () => void;
  /** 스케치 시험판 — 없으면 단추도 없다. */
  sketch?: { on: boolean; toggle: () => void };
}

const SEG_KEY: Record<Exclude<DiagramDockKind, "nodes">, string> = { all: "dock.seg_all", node: "dock.seg_node", edge: "dock.seg_edge" };

/** DiagramSection 이 쓰는 도크 껍데기 — EditorDock 에 관계도의 칸을 끼운다. 스크롤·이동으로는 숨지 않는다(dockRef 안 넘김). */
export function DiagramDock(p: DiagramDockProps) {
  const label = p.kind === "nodes" ? t("diagram.multi_count", { n: p.count }) : t(SEG_KEY[p.kind]);
  return (
    <EditorDock
      ariaLabel={t("diagram.tools")}
      pathLabel={t("dock.path")}
      testId="diagram-view-tools"
      undoRedo={
        p.touch ? undefined : (
          <Keep>
            <ToolbarButton testId="diagram-undo" disabled={!p.canUndo} title={t("diagram.undo")} onClick={p.onUndo}>
              <IconUndo size={15} strokeWidth={2} />
            </ToolbarButton>
            <ToolbarButton testId="diagram-redo" disabled={!p.canRedo} title={t("diagram.redo")} onClick={p.onRedo}>
              <IconRedo size={15} strokeWidth={2} />
            </ToolbarButton>
          </Keep>
        )
      }
      fixed={
        p.touch ? (
          null
        ) : (
          <Keep>
            <ToolbarButton testId="diagram-add-node" className="toolbar-btn--text" title={t("dock.add_node")} disabled={p.addDisabled} onClick={p.onAddNode}>
              <IconPlus size={15} strokeWidth={2} />
              <span>{t("dock.node")}</span>
            </ToolbarButton>
            {p.sketch && (
              <ToolbarButton testId="diagram-sketch" className="toolbar-btn--text" title={t("diagram.sketch_title")} active={p.sketch.on} disabled={p.addDisabled} onClick={p.sketch.toggle}>
                <span>{t("diagram.sketch")}</span>
              </ToolbarButton>
            )}
          </Keep>
        )
      }
      path={[{ key: p.kind, label }]}
      onSelectSeg={() => {
        if (p.kind !== "all") p.onClearSelection();
      }}
      ctx={<Keep>{p.tools}</Keep>}
      more={p.touch ? undefined : <DiagramMore onPng={p.onPng} onCopyMermaid={p.onCopyMermaid} />}
    />
  );
}
