import { t } from "../../i18n/t";
import { madePointsOf } from "../../lib/notePoints";
import { useNoteSections } from "../../lib/noteDbSections";
import { useNotesStore } from "../../stores/notes";
import { PointList as Rows } from "../points/PointList";
import { MutedFormatHeader } from "./AssistPanel";
import "./htmlAssist.css";

/** 이 노트의 포인트 — 섹션을 가리지 않고 한 목록(줄은 첨부 바 미리보기와 같은 PointRow). 없으면 아무것도 안 그린다. */
export function PointList() {
  const note = useNotesStore((s) => s.activeNote);
  const attachments = note?.attachments;
  const sections = useNoteSections(note); // DB 본문 — 스토어 사본은 낡는다(함정 4). 첨부 바 미리보기와 같은 길.
  const items = madePointsOf(attachments);
  if (!items.length) return null;
  return (
    <>
      <hr className="assist-divider" />
      <MutedFormatHeader label={t("points.title")} />
      <Rows items={items} sections={sections} testId="html-assist-points" />
    </>
  );
}
