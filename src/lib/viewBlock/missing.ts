import { t } from "../../i18n/t";

/** 못 찾은 것 한 줄 — 카드(LiveViewCard)와 데이터 블록 자리표시(build.tsx)가 같은 문구를 쓴다. 키는 리터럴(동적 키 금지). */
export function missingText(kind: string, name: string): string {
  switch (kind) {
    case "folder":
      return t("liveView.missing_folder", { name });
    case "tag":
      return t("liveView.missing_tag", { name });
    case "sheet":
      return t("liveView.missing_sheet", { name });
    case "chart":
      return t("liveView.missing_chart", { name });
    case "section":
      return t("liveView.missing_section", { name });
    case "point":
      return t("liveView.missing_point", { name });
    case "attachment":
      return t("liveView.missing_attachment", { name });
    default:
      return t("liveView.missing_status", { name });
  }
}
