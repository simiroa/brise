import { Select } from "../Select";
import { TimeField } from "../TimeField";
import { IconBell } from "../icons";
import { OFFSET_PRESETS } from "../titlebar/scheduleRrule";
import { t } from "../../i18n/t";
import "./formControls.css";

/**
 * 알림은 이 한 줄 하나(DESIGN.md "폼 모달 — 선택 UI 규칙" ③ 의 예외): 왼쪽 종 버튼(켜면 채움) + 오른쪽 값 칸.
 * 일정(`kind="offset"`)의 값은 "몇 분 전"(OFFSET_PRESETS 의 key), 습관(`kind="time"`)의 값은 시각(공용 TimeField).
 * 꺼져 있으면 값 칸 자리에 흐린 "알림 없음" — **같은 자리, 같은 크기**라 켜고 끌 때 줄이 흔들리지 않는다.
 * 켜고 끄는 건 종 버튼 하나다(별도 토글·드롭다운 "없음" 항목 없음).
 */
type Common = {
  on: boolean;
  onToggle: (next: boolean) => void;
  disabled?: boolean;
  /** 종 버튼의 접근 가능한 이름(켜기/끄기 중 지금 누르면 일어날 일). */
  bellLabel: string;
  /** 값 칸의 접근 가능한 이름. */
  valueLabel: string;
  /** 종의 툴팁·aria-description 에 덧붙일 안내(예: 앱 알림이 꺼져 있음). */
  hint?: string;
  testIds?: { bell?: string; value?: string };
};
export type ReminderFieldProps =
  | (Common & { kind: "offset"; offsetKey: string; onOffsetChange: (key: string) => void })
  | (Common & { kind: "time"; time: string; onTimeChange: (hhmm: string) => void });

export function ReminderField(props: ReminderFieldProps) {
  const { on, onToggle, disabled, bellLabel, valueLabel, hint, testIds = {} } = props;
  return (
    <div className="fc-reminder" data-testid="fc-reminder">
      <button
        type="button"
        className="fc-reminder__bell"
        aria-pressed={on}
        aria-label={bellLabel}
        title={hint ? `${bellLabel} — ${hint}` : bellLabel}
        {...(hint ? { "aria-description": hint } : null)}
        data-testid={testIds.bell}
        disabled={disabled}
        onClick={() => onToggle(!on)}
      >
        <IconBell size={15} aria-hidden style={{ fill: on ? "currentColor" : "none" }} />
      </button>
      <div className="fc-reminder__value">
        {!on ? (
          <span className="fc-reminder__off" data-testid={testIds.value ? `${testIds.value}-off` : undefined}>
            {t("common.reminder_none")}
          </span>
        ) : props.kind === "offset" ? (
          <Select
            value={props.offsetKey}
            onChange={props.onOffsetChange}
            options={OFFSET_PRESETS.map((p) => ({ value: p.key, label: t(`editor.remind_offset_${p.key}`) }))}
            ariaLabel={valueLabel}
            testid={testIds.value}
            disabled={disabled}
            style={{ flex: 1, minWidth: 0 }}
          />
        ) : (
          <TimeField immediate value={props.time} onCommit={props.onTimeChange} ariaLabel={valueLabel} data-testid={testIds.value} disabled={disabled} style={{ flex: 1, minWidth: 0 }} />
        )}
      </div>
    </div>
  );
}
