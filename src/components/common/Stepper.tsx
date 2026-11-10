import "./formControls.css";

/**
 * 숫자 입력은 이 [− n +] 스테퍼 하나(DESIGN.md "폼 모달 — 선택 UI 규칙" ④). 습관 완료 조건의 스테퍼를 올린 것 —
 * 반복 간격·횟수 같은 작은 정수가 쓴다. `value` 가 NaN 이면 입력이 비어 있는 중(지우고 다시 치는 도중)이다.
 * `onChange` 는 한계를 **자르지 않고** 받은 숫자를 그대로 준다(NaN 포함) — 한계를 어떻게 다룰지는 쓰는 쪽 규칙(습관은 clampN)이다.
 * − 는 min 이하, + 는 max 이상이면 꺼진다.
 */
export function Stepper({
  value,
  onChange,
  min = 1,
  max = 999,
  ariaLabel,
  decLabel,
  incLabel,
  testIds = {},
  disabled,
  wide,
}: {
  value: number;
  onChange: (n: number) => void;
  min?: number;
  max?: number;
  ariaLabel: string;
  decLabel: string;
  incLabel: string;
  testIds?: { input?: string; dec?: string; inc?: string };
  disabled?: boolean;
  /** 네 자리 숫자(연도)용으로 입력칸을 넓힌다. */
  wide?: boolean;
}) {
  const finite = Number.isFinite(value);
  return (
    <span className="fc-step" role="group" aria-label={ariaLabel}>
      <button type="button" className="fc-step__btn" data-testid={testIds.dec} aria-label={decLabel} disabled={disabled || !(value > min)} onClick={() => onChange(Math.max(min, (finite ? value : min) - 1))}>
        −
      </button>
      <input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        className={`fc-step__input${wide ? " fc-step__input--wide" : ""}`}
        value={finite ? value : ""}
        aria-label={ariaLabel}
        data-testid={testIds.input}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value === "" ? NaN : Number(e.target.value))}
      />
      <button type="button" className="fc-step__btn" data-testid={testIds.inc} aria-label={incLabel} disabled={disabled || (finite && value >= max)} onClick={() => onChange(Math.min(max, (finite ? value : min - 1) + 1))}>
        +
      </button>
    </span>
  );
}
