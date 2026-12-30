import type { KeyboardEvent } from "react";
import { t } from "../../i18n/t";
import { IconPin } from "../icons";
import type { PreviewItem } from "../../stores/ui";
import { AttachmentTile, TileLabel } from "./AttachmentTile";

interface PointsTileItemProps {
  /** Owned by AttachmentsTilesStrip — same object it uses for `active`/onKeyDown, so there's
   * one source of truth for what "this tile" means instead of the tile rebuilding it. */
  item: PreviewItem;
  pointCount: number;
  active: boolean;
  onSchedulePreview: (item: PreviewItem) => void;
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void;
}

/** 하단 첨부 바의 합성 "포인트" 타일 — 직접 찍은 것·형광펜·각주를 합친 개수. 클릭하면 PointPreview(item.kind 는 옛 이름 "footnotes"). */
export function PointsTileItem({
  item,
  pointCount,
  active,
  onSchedulePreview,
  onKeyDown,
}: PointsTileItemProps) {
  const display = `${t("attachments.preview_points")} ${pointCount}`;
  const full = `${t("attachments.preview_points")} · ${pointCount}`;

  return (
    <AttachmentTile
      role="button"
      tabIndex={0}
      onClick={() => onSchedulePreview(item)}
      onKeyDown={onKeyDown}
      active={active}
      ariaLabel={full}
      title={full}
      color="var(--accent)"
      content={<TileLabel icon={<IconPin size={16} strokeWidth={1.8} />} text={display} />}
      hoverContent={<TileLabel icon={<IconPin size={22} strokeWidth={1.6} />} text={full} hover />}
    />
  );
}
