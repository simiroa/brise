// 관계도 노드 — 라벨 상자 하나. 보기·색·편집 상태는 전부 data 로 받고, 동작은 MapCtx 로 올린다.
import { createContext, memo, useContext, useEffect, useRef, useState } from "react";
import { Handle, Position, useConnection, type Node, type NodeProps } from "@xyflow/react";
import type { NodeLink, Shape, Tone } from "./model";
import { IconLink } from "../icons";
import { t } from "../../i18n/t";

export interface MapNodeData extends Record<string, unknown> {
  label: string;
  width: number;
  tone?: Tone;
  /** 마인드맵 가지색 번호(0..), 루트는 -1. 수동 색이 있으면 쓰이지 않는다. */
  branch: number;
  link?: NodeLink;
  childCount: number;
  collapsed: boolean;
  editing: boolean;
  dropTarget: boolean;
  readOnly: boolean;
  /** AI 유령 제안에서의 처지 — 추가/변경/삭제 예정. */
  ghost?: "add" | "remove" | "change";
  shape?: Shape;
  /** 노드 높이 — 마름모·이미지처럼 기본(36)이 아닐 때만. */
  height?: number;
  dir: "right" | "down" | "both";
  /** both 배치에서 루트의 왼쪽에 놓인 노드 — 핸들이 반대편에 붙는다. */
  flip: boolean;
  /** 노드 검색 중 불일치 — 흐리게. */
  dim?: boolean;
  /** 이미지 노드의 원본 주소(첨부 경로 → asset URL). */
  imageSrc?: string;
}
export type MapFlowNode = Node<MapNodeData, "map">;

export interface MapCtxValue {
  commit: (label: string, then: "stay" | "child" | "sibling") => void;
  cancel: () => void;
  startEdit: (id: string) => void;
  addChild: (id: string) => void;
  toggle: (id: string) => void;
  openLink: (id: string) => void;
}
export const MapCtx = createContext<MapCtxValue | null>(null);

function LabelInput({ initial }: { initial: string }) {
  const ctx = useContext(MapCtx)!;
  const [value, setValue] = useState(initial);
  // 한 번 확정/취소하면 이어 오는 blur 가 다시 확정하지 않게 막는다(언마운트 중 blur 방어).
  const done = useRef(false);
  const ref = useRef<HTMLInputElement>(null);
  // 새로 만든 노드는 xyflow 가 크기를 재기 전까지 visibility:hidden 이라 autoFocus 가 먹지 않는다 — 보일 때까지 다시 시도.
  useEffect(() => {
    let tries = 0;
    let raf = 0;
    const tick = () => {
      const el = ref.current;
      if (!el) return;
      el.focus();
      if (document.activeElement === el) el.select();
      else if (tries++ < 30) raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, []);
  const finish = (fn: () => void) => {
    if (done.current) return;
    done.current = true;
    fn();
  };
  return (
    <input
      className="map-node__input nodrag nopan"
      data-testid="map-node-input"
      ref={ref}
      value={value}
      placeholder={t("diagram.node_placeholder")}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(() => ctx.commit(value, "stay"))}
      onKeyDown={(e) => {
        e.stopPropagation(); // 컨테이너의 노드 동사로 번지지 않게
        if (e.nativeEvent.isComposing) return; // 한글 조합 중 Enter/Tab 은 글자 확정이다
        if (e.key === "Enter") {
          e.preventDefault();
          finish(() => ctx.commit(value, e.shiftKey ? "stay" : "sibling"));
        } else if (e.key === "Tab") {
          e.preventDefault();
          finish(() => ctx.commit(value, "child"));
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(() => ctx.cancel());
        }
      }}
    />
  );
}

function MapNodeView({ id, data, selected }: NodeProps<MapFlowNode>) {
  const ctx = useContext(MapCtx)!;
  const [broken, setBroken] = useState(false);
  const down = data.dir === "down";
  const connecting = useConnection((c) => c.inProgress);
  const fill = connecting ? { inset: 0, width: "100%", height: "100%", transform: "none", opacity: 0 } : undefined;
  return (
    <div
      className="map-node"
      data-testid={`map-node-${id}`}
      data-selected={selected ? "true" : undefined}
      data-tone={data.tone}
      data-branch={data.tone || data.branch < 0 ? undefined : data.branch % 6}
      data-root={data.branch < 0 ? "true" : undefined}
      data-linked={data.link ? "true" : undefined}
      data-drop={data.dropTarget ? "true" : undefined}
      data-ghost={data.ghost}
      data-dim={data.dim ? "true" : undefined}
      data-shape={data.shape}
      data-dir={data.dir}
      data-flip={data.flip ? "true" : undefined}
      data-image={data.imageSrc ? "true" : undefined}
      style={{ width: data.width, height: data.height }}
      onDoubleClick={(e) => {
        if (data.readOnly) return;
        e.stopPropagation();
        ctx.startEdit(id);
      }}
    >
      {/* 연결 중에는 노드 전체가 놓을 자리가 된다 — 작은 점을 겨냥할 필요 없이 노드 위에 놓으면 연결. */}
      {/* 핸들 id: 들어오는 tl(왼)·tr(오른)·tt(위) / 나가는 sr·sl·sb. both 배치의 왼쪽 가지는 반대편 핸들로 이어진다. */}
      {down ? (
        <Handle id="tt" type="target" position={Position.Top} className="map-node__in" style={fill} isConnectableStart={false} />
      ) : (
        <>
          <Handle id="tl" type="target" position={Position.Left} className="map-node__in" style={fill} isConnectableStart={false} />
          <Handle id="tr" type="target" position={Position.Right} className="map-node__in" isConnectableStart={false} />
          <Handle id={data.flip ? "sr" : "sl"} type="source" position={data.flip ? Position.Right : Position.Left} className="map-node__in" isConnectableStart={false} />
        </>
      )}
      {data.imageSrc && (
        broken ? (
          <span className="map-node__missing" data-testid={`map-node-missing-${id}`}>{t("diagram.image_missing")}</span>
        ) : (
          <img className="map-node__img nodrag nopan" src={data.imageSrc} alt={data.label} draggable={false} onError={() => setBroken(true)} onClick={() => ctx.openLink(id)} />
        )
      )}
      {data.editing ? (
        <LabelInput initial={data.label} />
      ) : (
        <span className="map-node__label" title={data.label}>
          {data.link && (
            <button
              type="button"
              className="map-node__link nodrag nopan"
              title={t("diagram.open_note")}
              aria-label={t("diagram.open_note")}
              onClick={(e) => {
                e.stopPropagation();
                ctx.openLink(id);
              }}
            >
              <IconLink size={12} strokeWidth={2} />
            </button>
          )}
          {data.label || <span className="map-node__empty">{t("diagram.node_placeholder")}</span>}
        </span>
      )}
      {data.childCount > 0 && data.collapsed && (
        <button
          type="button"
          className="map-node__fold nodrag nopan"
          title={t("diagram.expand")}
          onClick={(e) => {
            e.stopPropagation();
            ctx.toggle(id);
          }}
        >
          {data.childCount}
        </button>
      )}
      {/* `+` 손잡이: 누르면 자식, 끌어 놓으면 연결된 새 노드(빈 곳)·교차 연결(다른 노드). */}
      {!data.readOnly && (
        <Handle
          id={down ? "sb" : data.flip ? "sl" : "sr"}
          type="source"
          position={down ? Position.Bottom : data.flip ? Position.Left : Position.Right}
          className="map-node__plus"
          data-testid={`map-node-plus-${id}`}
          aria-label={t("diagram.add_child")}
          title={t("diagram.add_child")}
        >
          <span className="map-node__plus-dot">+</span>
        </Handle>
      )}
    </div>
  );
}

export const mapNodeTypes = { map: memo(MapNodeView) };
