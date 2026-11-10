import { WEEKDAY_CODES, type RepeatDraft } from "./scheduleRrule";
import { weekdayShortLabels } from "../home/dateFmt";
import { SegmentedControl } from "../common/SegmentedControl";
import { t } from "../../i18n/t";

/**
 * 반복 규칙의 요일 토글 일곱 칸(SU..SA) — 일정 수정 모달(`ChipEventModal`)과 카드의 날짜 행(`NoteDatesList`)이 같이 쓴다.
 * 공용 `SegmentedControl` 의 다중 토글(`multiple`) — 요일 토글 UI 는 앱에 이 한 모양뿐이다(DESIGN.md "선택 UI 규칙" ①).
 * `data-testid` 접두(`cal-event-byday` / `reminder-byday`)는 호출부가 정한다 — 토글한 새 `byday` 만 `onChange` 로 올린다.
 */
export function ByDayButtons({
  byday,
  onChange,
  uiLang,
  testIdPrefix,
}: {
  byday: RepeatDraft["byday"];
  onChange: (next: RepeatDraft["byday"]) => void;
  uiLang: string;
  testIdPrefix: string;
}) {
  const weekdayLabels = weekdayShortLabels(uiLang);
  return (
    <SegmentedControl
      compact
      value=""
      ariaLabel={t("editor.repeat")}
      multiple={{ isOn: (code) => byday.includes(code as RepeatDraft["byday"][number]) }}
      onChange={(code) => onChange(byday.includes(code as RepeatDraft["byday"][number]) ? byday.filter((d) => d !== code) : [...byday, code as RepeatDraft["byday"][number]])}
      options={WEEKDAY_CODES.map((code, i) => ({ value: code as string, label: weekdayLabels[i], testId: `${testIdPrefix}-${code}` }))}
    />
  );
}
