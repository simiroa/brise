// 선택 버블 — 선택한 노드(들)의 위·아래, 또는 선택한 선 중간점의 위·아래에 따로 뜨는 작은 플로팅 줄 둘.
// 위 줄 = 모양(노드) / 선 종류(선), 아래 줄 = 색(노드) / 화살표·이름·삭제(선). 노드를 사이에 둔다.
// 위치는 흐름 좌표를 xyflow 뷰포트(useViewport)로 화면에 옮겨 계산하므로 줌·패닝을 따라 붙고, 크기는 줌과 무관하다.
import { useViewport } from "@xyflow/react";
import type { ReactNode, RefObject } from "react";
import { useToolbarRovingFocus } from "../common/useToolbarRovingFocus";
import { ToolbarButton } from "../common/toolbar";
import { IconTrash } from "../icons";
import { t } from "../../i18n/t";
import { ToneDots } from "./ToneDots";
import { ShapeButtons } from "./ShapeButtons";
import type { EdgeStyle, Shape, Tone } from "./model";

/** 흐름 좌표의 기준 상자: 가운데 x, 위·아래 y. */
export interface BubbleAnchor {
  cx: number;
  top: number;
  bottom: number;
}

/** 줄 높이 어림(화면 px) — 화면 가장자리에서 안쪽으로 밀어 넣을 때만 쓴다. */
const BAR_H = 40;
const GAP = 8;

function Bar({
  side, left, y, hostRef, label, testId, children,
}: {
  side: "top" | "bottom";
  left: number;
  y: number;
  hostRef: RefObject<HTMLElement | null>;
  label: string;
  testId: string;
  children: ReactNode;
}) {
  const roving = useToolbarRovingFocus<HTMLDivElement>();
  return (
    <div
      className="map-bubble"
      data-side={side}
      data-testid={testId}
      role="toolbar"
      aria-label={label}
      ref={roving.ref}
      onKeyDown={(e) => {
        roving.onKeyDown(e);
        // Esc 는 버블을 닫는 게 아니라(선택 해제는 캔버스 몫) 키보드를 캔버스로 돌려준다.
        if (e.key === "Escape") {
          e.stopPropagation();
          hostRef.current?.focus({ preventScroll: true });
        }
      }}
      style={{ left, top: y }}
    >
      {children}
    </div>
  );
}

/**
 * 위·아래 두 줄. 화면 가장자리에서 잘리면 뒤집지 않고 뷰포트 안으로 밀어 넣되, 노드(선택 상자) 가운데를 넘지 않게
 * 해서 두 줄이 항상 노드 반대편에 남는다. `below` 가 없으면 위 줄만(예: 트리 연결선).
 */
export function MapBubble({
  anchor, hostRef, topLabel, bottomLabel, testId, top, bottom,
}: {
  anchor: BubbleAnchor;
  hostRef: RefObject<HTMLElement | null>;
  topLabel: string;
  bottomLabel: string;
  testId: string;
  top: ReactNode;
  bottom?: ReactNode;
}) {
  const { x, y, zoom } = useViewport();
  const host = hostRef.current;
  const W = host?.clientWidth ?? 0;
  const H = host?.clientHeight ?? 0;
  const nodeTop = anchor.top * zoom + y;
  const nodeBottom = anchor.bottom * zoom + y;
  const mid = (nodeTop + nodeBottom) / 2;
  const cx = anchor.cx * zoom + x;
  const left = W > 0 ? Math.min(Math.max(cx, 0), W) : cx;
  // 위 줄: 아래변 = 노드 위 − 간격. 화면 위로 잘리면 BAR_H 까지 내려오되 노드 가운데는 넘지 않는다.
  const topBottom = H > 0 ? Math.min(Math.max(nodeTop - GAP, BAR_H), mid) : nodeTop - GAP;
  // 아래 줄: 윗변 = 노드 아래 + 간격. 화면 아래로 잘리면 H−BAR_H 까지 올라오되 노드 가운데는 넘지 않는다.
  const bottomTop = H > 0 ? Math.max(Math.min(nodeBottom + GAP, H - BAR_H), mid) : nodeBottom + GAP;
  return (
    <>
      <Bar side="top" left={left} y={topBottom} hostRef={hostRef} label={topLabel} testId={`${testId}-top`}>
        {top}
      </Bar>
      {bottom && (
        <Bar side="bottom" left={left} y={bottomTop} hostRef={hostRef} label={bottomLabel} testId={testId}>
          {bottom}
        </Bar>
      )}
    </>
  );
}

/** 노드 위 줄 — 모양. */
export function NodeTopContent({ shape, onShape }: { shape?: Shape | null; onShape: (shape: Shape | undefined) => void }) {
  return <ShapeButtons current={shape ?? null} onPick={onShape} />;
}

/** 노드 아래 줄 — 색 · (홀로 선택일 때 `extras`: 링크 등) · 삭제. 다중 선택이면 개수도. */
export function NodeBottomContent({
  count, tone, extras, onTone, onRemove,
}: {
  count: number;
  tone?: Tone;
  extras?: ReactNode;
  onTone: (tone: Tone) => void;
  onRemove: () => void;
}) {
  return (
    <>
      {count > 1 && <span className="map-multi-count" data-testid="map-multi-count">{t("diagram.multi_count", { n: count })}</span>}
      <ToneDots current={tone} onPick={onTone} />
      {extras}
      <ToolbarButton testId="diagram-node-delete" title={count > 1 ? t("diagram.menu_delete_many", { n: count }) : t("editor.diagram_delete")} onClick={onRemove}>
        <IconTrash size={15} strokeWidth={2} />
      </ToolbarButton>
    </>
  );
}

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

type Patch = Partial<Record<"dash" | "thick" | "both", boolean>>;

/** 선 위 줄 — 라디오형 명시 버튼 실선/점선 · 보통/굵게(토글 아님). */
export function EdgeTopContent({ style, onStyle, onColor }: { style?: EdgeStyle; onStyle: (patch: Patch) => void; onColor: (tone: Tone) => void }) {
  const dash = !!style?.dash;
  const thick = !!style?.thick;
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
    </>
  );
}

/**
 * 선 아래 줄 — 교차 연결: 단방향/양방향 · 연결 이름 · 삭제(선만). 트리 연결선은 화살표·이름이 없고,
 * 삭제 = 자식을 부모에서 떼어 독립 노드로(`tree`). 삭제는 선 종류와 상관없이 항상 보인다.
 */
export function EdgeBottomContent({
  style, tree, onStyle, onLabel, onRemove,
}: {
  style?: EdgeStyle;
  tree: boolean;
  onStyle: (patch: Patch) => void;
  onLabel: () => void;
  onRemove: () => void;
}) {
  const both = !!style?.both;
  return (
    <>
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
