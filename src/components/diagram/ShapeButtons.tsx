// 노드 모양 고르기 — 도구줄과 우클릭 메뉴가 같은 줄을 쓴다(similar-features-same-path).
import { t } from "../../i18n/t";
import { SHAPES, type Shape } from "./model";

const SHAPE_GLYPH: Record<Shape | "box", string> = { box: "▭", round: "⬭", store: "≡", external: "▣", decision: "◇" };

/** `current`: 단일 선택이면 그 모양, 모양이 섞인 다중 선택이면 표시할 게 없다(null). */
export function ShapeButtons({ current, onPick }: { current: Shape | undefined | null; onPick: (shape: Shape | undefined) => void }) {
  return (
    <span className="map-shape-btns" role="group" aria-label={t("diagram.shape_label")} data-testid="map-shape-btns">
      {([undefined, ...SHAPES] as (Shape | undefined)[]).map((sh) => (
        <button
          key={sh ?? "box"}
          type="button"
          className="map-shape-btn"
          data-shape={sh ?? "box"}
          data-selected={current !== null && (current ?? undefined) === sh ? "true" : undefined}
          title={t(`diagram.shape_${sh ?? "box"}`)}
          aria-label={t(`diagram.shape_${sh ?? "box"}`)}
          aria-pressed={current !== null && (current ?? undefined) === sh}
          onClick={() => onPick(sh)}
        >
          {SHAPE_GLYPH[sh ?? "box"]}
        </button>
      ))}
    </span>
  );
}
