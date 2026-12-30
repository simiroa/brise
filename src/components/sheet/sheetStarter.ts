import { emptySheet, serializeSheet } from "../../lib/sheet/types";
import { t } from "../../i18n/t";

/** "시트" 프리셋 / "+" 새 섹션 메뉴 — 아무것도 없는 격자. */
export function createEmptySheetJson(): string {
  return serializeSheet(emptySheet());
}

/** presets.json 의 `starter_*` 키 하나 = 한 줄(`|` 로 칸을 나눈다). 머리글·예시 문구가 UI 언어를 따른다. */
const cells = (...keys: string[]): Record<string, { raw: string }> => {
  const out: Record<string, { raw: string }> = {};
  keys.forEach((key, r) => {
    t(key).split("|").forEach((raw, c) => {
      out[`${String.fromCharCode(65 + c)}${r + 1}`] = { raw };
    });
  });
  return out;
};

/**
 * 가계부 템플릿:
 * 열: 날짜(date), 항목(text), 카테고리(text), 금액(currency), 메모(text)
 * 행: 예시 데이터 2행 + 합계 행
 */
export function createBudgetSheetJson(): string {
  const doc = emptySheet();
  doc.cols = [
    { w: 110, fmt: "date" },
    { w: 140, fmt: "text" },
    { w: 100, fmt: "text" },
    { w: 110, fmt: "currency", dp: 0 },
    { w: 160, fmt: "text" },
  ];
  doc.cells = {
    ...cells("presets.starter_budget_head", "presets.starter_budget_row1", "presets.starter_budget_row2"),
    C4: { raw: t("presets.starter_budget_total") },
    D4: { raw: "=SUM(D2:D3)" },
  };
  return serializeSheet(doc);
}

export function createScheduleSheetJson(): string {
  const doc = emptySheet();
  doc.cols = [
    { w: 90, fmt: "text" },
    { w: 120, fmt: "text" },
    { w: 120, fmt: "text" },
    { w: 120, fmt: "text" },
    { w: 120, fmt: "text" },
    { w: 120, fmt: "text" },
  ];
  doc.cells = cells("presets.starter_schedule_head", "presets.starter_schedule_row1", "presets.starter_schedule_row2");
  return serializeSheet(doc);
}

/** 브리프 문구 템플릿(PLAN-2026-11-27 B) — 머리글 "문구|출처" + 예시 2행. 이 노트를 설정 › 브리프 · 문구에서 소스로 고르면
 *  브리프 머리줄이 이 표에서 뽑는다(lib/phraseSources.ts 의 머리글 규칙과 같은 열 이름). */
export function createPhrasesSheetJson(): string {
  const doc = emptySheet();
  doc.cols = [{ w: 320, fmt: "text" }, { w: 140, fmt: "text" }];
  doc.cells = cells("presets.starter_phrases_head", "presets.starter_phrases_row1", "presets.starter_phrases_row2");
  return serializeSheet(doc);
}

export function createTrackerSheetJson(): string {
  const doc = emptySheet();
  doc.cols = [
    { w: 160, fmt: "text" },
    { w: 100, fmt: "text" },
    { w: 110, fmt: "date" },
    { w: 90, fmt: "text" },
    { w: 90, fmt: "text" },
  ];
  doc.cells = cells("presets.starter_tracker_head", "presets.starter_tracker_row1", "presets.starter_tracker_row2");
  return serializeSheet(doc);
}
