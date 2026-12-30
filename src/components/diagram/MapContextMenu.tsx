// 관계도 우클릭 메뉴 — 공용 ContextMenuShell 위에 얹는다. 노드 메뉴(선택 묶음 대상)와 빈 곳 메뉴 둘.
import { t } from "../../i18n/t";
import { ContextMenuShell } from "../common/ContextMenuShell";
import { ToneDots } from "./ToneDots";
import { ShapeButtons } from "./ShapeButtons";
import { DIRS, type Dir, type EdgeStyle, type Shape, type Tone } from "./model";

export interface MapMenuState {
  x: number;
  y: number;
  /** 노드 위에서 열었으면 true — 선택 묶음에 대한 메뉴, 아니면 빈 곳 메뉴. */
  onNode: boolean;
  /** 교차 연결선 위에서 열었으면 그 id — 선 메뉴(스타일·라벨·삭제). */
  edgeId?: string;
}

export interface MapMenuActions {
  addChild: () => void;
  rename: () => void;
  /** 이 노드를 챗의 맥락으로 — 챗이 없는 창·폰이면 없다. */
  addToChat?: () => void;
  /** 이 노드에 북마크(노트 안 지점) — 없으면 항목 없음. */
  bookmark?: () => void;
  duplicate: () => void;
  remove: () => void;
  removeDeep: () => void;
  toggleFold: () => void;
  tone: (tone: Tone) => void;
  shape: (shape: Shape | undefined) => void;
  arrange: () => void;
  selectAll: () => void;
  newNode: () => void;
  fit: () => void;
  expandAll: () => void;
  collapseAll: () => void;
  setDir: (dir: Dir) => void;
  pasteHere: () => void;
  openText: () => void;
  edgeStyle: (k: keyof EdgeStyle) => void;
  edgeLabel: () => void;
  edgeRemove: () => void;
}

export function MapContextMenu({
  menu, count, tone, shape, edgeStyle, canArrange, readOnly, canPaste, hasText, dir, fold, actions, onClose,
}: {
  menu: MapMenuState | null;
  /** 선택된 노드 수. */
  count: number;
  /** 선택이 하나일 때만 현재 값 표시. */
  tone?: Tone;
  shape?: Shape | null;
  /** 선 메뉴일 때 그 선의 현재 스타일. */
  edgeStyle?: EdgeStyle;
  canArrange: boolean;
  /** 잠금(읽기 전용·유령 제안·폰) — 보기 그룹 중 문서를 바꾸지 않는 것만 남기고 편집 그룹은 숨긴다. */
  readOnly: boolean;
  canPaste: boolean;
  hasText: boolean;
  dir: Dir;
  /** 선택한 노드들 중 하위 있는 것의 접힘 상태(none 이면 항목 없음). 전부 접힘이면 "펴기", 아니면 "접기". */
  fold: "none" | "folded" | "open" | "mixed";
  actions: MapMenuActions;
  onClose: () => void;
}) {
  const row = (id: string, label: string, fn: () => void, disabled = false) => (
    <button
      type="button"
      role="menuitem"
      className="menu-row menu-item"
      data-testid={`map-menu-${id}`}
      disabled={disabled}
      onClick={() => {
        onClose();
        fn();
      }}
      style={{ color: "inherit" }}
    >
      <span>{label}</span>
    </button>
  );
  const pick = <A extends unknown[]>(fn: (...a: A) => void) => (...a: A) => {
    onClose();
    fn(...a);
  };
  return (
    <ContextMenuShell anchor={menu ? { x: menu.x, y: menu.y } : null} onClose={onClose} minWidth={200} testId="map-context-menu" ariaLabel={t("diagram.menu_label")}>
      {menu?.edgeId ? (
        <>
          {(["dash", "thick", "both"] as const).map((k) =>
            row(`edge-${k}`, `${edgeStyle?.[k] ? "✓ " : ""}${t(`diagram.edge_${k}`)}`, () => actions.edgeStyle(k)),
          )}
          {row("edge-label", t("diagram.edge_label"), actions.edgeLabel)}
          {row("edge-delete", t("editor.diagram_delete"), actions.edgeRemove)}
        </>
      ) : menu?.onNode ? (
        <>
          {count === 1 && row("add-child", t("diagram.add_child"), actions.addChild)}
          {count === 1 && row("rename", t("diagram.menu_rename"), actions.rename)}
          {count === 1 && actions.addToChat && row("add-chat", t("search.chat_add_to"), actions.addToChat)}
          {count === 1 && actions.bookmark && row("bookmark", t("points.add"), actions.bookmark)}
          {row("duplicate", t("diagram.menu_duplicate"), actions.duplicate)}
          {fold !== "none" && row("fold", fold === "folded" ? t("diagram.menu_unfold") : t("diagram.menu_fold"), actions.toggleFold)}
          <div className="map-menu-line">
            <ToneDots current={tone} onPick={pick(actions.tone)} />
          </div>
          <div className="map-menu-line">
            <ShapeButtons current={shape} onPick={pick(actions.shape)} />
          </div>
          {row("arrange", t("diagram.arrange"), actions.arrange, !canArrange)}
          {row("delete", count > 1 ? t("diagram.menu_delete_many", { n: count }) : t("editor.diagram_delete"), actions.remove)}
          {row("delete-deep", t("diagram.menu_delete_deep"), actions.removeDeep)}
        </>
      ) : (
        <>
          {row("fit", t("diagram.fit"), actions.fit)}
          {row("select-all", t("diagram.menu_select_all"), actions.selectAll)}
          {!readOnly && (
            <>
              {row("expand-all", t("diagram.menu_expand_all"), actions.expandAll)}
              {row("collapse-all", t("diagram.menu_collapse_all"), actions.collapseAll)}
              {row("arrange", t("diagram.arrange"), actions.arrange, !canArrange)}
              {DIRS.map((dr) => row(`dir-${dr}`, `${dr === dir ? "✓ " : ""}${t(`diagram.dir_${dr}`)}`, () => actions.setDir(dr)))}
              <div className="menu-sep" role="separator" />
              {row("new-node", t("diagram.menu_new_node"), actions.newNode)}
              {row("paste-here", t("diagram.menu_paste_here"), actions.pasteHere, !canPaste)}
              {hasText && row("open-text", t("diagram.text_toggle"), actions.openText)}
            </>
          )}
        </>
      )}
    </ContextMenuShell>
  );
}
