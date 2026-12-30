import { t } from "../i18n/t";
import type { NoteDetail } from "../lib/commands.gen";
import { stripHtmlForDisplay } from "./mobileEditorSupport";
import { MobileModal } from "./MobileModal";

/** 노트의 글 섹션 글자 수(공백 포함) — 관계도·시트는 세지 않는다. 열려 있는 노트 자체의 값이라 어디서 열든 같은 숫자(§49). */
export function countNoteChars(sections: NoteDetail["sections"]): number {
  return sections.filter((s) => s.kind === "text").reduce((n, s) => n + stripHtmlForDisplay(s.body_md).replace(/\s+/g, " ").trim().length, 0);
}

function editedDay(iso: string | undefined): string {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? `${d.getMonth() + 1}/${d.getDate()}` : "—";
}

/**
 * 노트 ⋯ 시트(W5b, 목업 §22·§49의 정보 줄) — 숫자 타일 셋: 고친 날 · 섹션 n개 · 글자 n자. 바꾸는 동작(폴더 이동·상태·태그·휴지통)은
 * 이 시트의 일이 아니다 — 배지 줄(날짜·상태·지역)이 이미 있고, 나머지는 PC 에서 한다(안내 한 줄).
 */
export function MobileNoteInfoSheet({ detail, onClose }: { detail: NoteDetail; onClose: () => void }) {
  return (
    <MobileModal title={t("mobile.note_info_title")} placement="bottom" onClose={onClose}>
      <div className="mobile-info-tiles">
        <div className="mobile-info-tile"><small>{t("mobile.note_info_edited")}</small><b>{editedDay(detail.note.updated_at)}</b></div>
        <div className="mobile-info-tile"><small>{t("mobile.note_info_sections")}</small><b>{t("mobile.note_info_count_n", { n: detail.sections.length })}</b></div>
        <div className="mobile-info-tile"><small>{t("mobile.note_info_chars")}</small><b>{t("mobile.note_info_chars_n", { n: countNoteChars(detail.sections).toLocaleString() })}</b></div>
      </div>
      <p className="mobile-hint">{t("mobile.note_info_more")}</p>
    </MobileModal>
  );
}
