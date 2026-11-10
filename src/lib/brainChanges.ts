import { t } from "../i18n/t";
import type { NoteChange } from "./commands.gen";

/** 노트 한 줄 요약의 조각들 — "기록으로 이동 · 태그 +철수 +영희 · 날짜 2026-11-10". 아무 조각도 없으면 빈 배열. */
export function changeParts(c: NoteChange): string[] {
  const p: string[] = [];
  if (c.created) p.push(t("brain.change_created"));
  if (c.moved_to_folder_name) p.push(t("brain.change_moved", { folder: c.moved_to_folder_name }));
  if (c.tags_added.length > 0) p.push(t("brain.change_tags", { tags: c.tags_added.map((x) => `+${x}`).join(" ") }));
  if (c.date) p.push(t("brain.change_date", { date: c.date }));
  if (c.region) p.push(t("brain.change_region", { region: c.region }));
  if (c.status) p.push(t("brain.change_status", { status: c.status }));
  if (c.sections_written > 0) p.push(t("brain.change_sections", { n: c.sections_written }));
  if (c.links_added > 0) p.push(t("brain.change_links", { n: c.links_added }));
  if (c.trashed) p.push(t("brain.change_trashed"));
  return p;
}
