import type { ReactNode } from "react";
import "./choiceCards.css";

export interface ChoiceCardOption<V extends string> {
  value: V;
  label: string;
  description?: string;
  icon?: ReactNode;
}

/**
 * 라디오 카드 목록 — 가져오기 방법처럼 "하나를 고르는" 선택지. 항목은 제목 + 한 줄 설명이고, 고른 카드는 강조색 테두리·틴트.
 * 키보드: 카드는 role=radio 버튼이라 Tab 으로 들어가 방향키로 옮기고 Space/Enter 로 고른다(로빙 tabindex).
 */
export function ChoiceCards<V extends string>({
  value,
  onChange,
  options,
  ariaLabel,
  testId,
}: {
  value: V;
  onChange: (v: V) => void;
  options: readonly ChoiceCardOption<V>[];
  ariaLabel: string;
  testId?: string;
}) {
  const idx = options.findIndex((o) => o.value === value);
  const move = (d: number) => onChange(options[(Math.max(0, idx) + d + options.length) % options.length].value);
  return (
    <div className="choice-cards" role="radiogroup" aria-label={ariaLabel} data-testid={testId}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on || (idx < 0 && o === options[0]) ? 0 : -1}
            className="choice-card"
            data-testid={testId ? `${testId}-${o.value}` : undefined}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowRight") {
                e.preventDefault();
                move(1);
              } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
                e.preventDefault();
                move(-1);
              }
            }}
          >
            <span className="choice-card__dot" aria-hidden />
            {o.icon && <span className="choice-card__icon">{o.icon}</span>}
            <span className="choice-card__text">
              <span className="choice-card__label">{o.label}</span>
              {o.description && <span className="choice-card__desc">{o.description}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}
