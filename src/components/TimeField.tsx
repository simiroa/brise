import { useEffect, useState, type CSSProperties, type KeyboardEvent } from "react";
import { guardTimeTyping, parseTimeInput } from "./titlebar/eventDate";

/**
 * 앱의 **유일한 시각 입력** — 텍스트 24시간 "HH:MM"(오너 2026-11-09, docs/AUDIT-2026-11-09-duplication.md D4).
 * 네이티브 `<input type="time">` 은 로케일 표기(ko: "오전 12:03")와 OS 시계 팝업이 뜨고 칩·달력은 24시제라 같은 값이 두 모양으로
 * 보였다(eventDate.ts 의 사유 주석). 입력 중 글자 가드는 `guardTimeTyping`, 해석은 `parseTimeInput`(오전/오후·전각·"1430" 도 받는다) —
 * 파서가 둘이 되지 않게 이 컴포넌트가 둘을 한 번에 쓴다. 값은 늘 정규화된 "HH:MM"(또는 allowEmpty 일 때 "")으로만 나간다.
 *
 * 기본(설정 행): 입력 중엔 초안만 바꾸고 **Enter·포커스 이탈에서 한 번** 커밋한다 — 키마다 저장하면 고치는 도중의 값이 저장 검증에 걸려
 * 토스트가 뜬다. 빈 값·해석 못 하는 값·같은 값은 보내지 않고 원래 값으로 되돌린다. Escape 는 초안을 버린다(바꾼 게 있을 때만 이벤트를
 * 삼켜 설정 창이 함께 닫히지 않게 한다).
 * `immediate`(폼·모달): 두 자리:두 자리가 완성되는 순간 바로 커밋한다 — 폼 상태가 즉시 따라와야 하는 곳(새 일정·습관·루틴·모바일 시트).
 *
 * `value` 가 밖에서 바뀌면(저장 실패 롤백·다른 창) 초안을 따라 맞춘다. SettingsRow 의 라벨은 `<label>` 이 아니므로 `ariaLabel` 을 꼭 넘긴다.
 */
export function TimeField({
  value,
  onCommit,
  ariaLabel,
  disabled,
  immediate = false,
  allowEmpty = false,
  className,
  style,
  onKeyDown,
  "data-testid": testId,
}: {
  value: string;
  onCommit: (v: string) => void;
  ariaLabel: string;
  disabled?: boolean;
  immediate?: boolean;
  /** 비운 값("")도 커밋한다(없을 수 있는 시각). 기본은 빈 값 = 원래 값으로 복귀. */
  allowEmpty?: boolean;
  /** 기본 "field"(+폭 120). 주면 그 클래스가 모양·폭을 맡는다. */
  className?: string;
  style?: CSSProperties;
  /** 이 칸의 Enter 등을 부모가 이어 받는다(새 일정 모달의 Enter = 만들기). 우리 처리(커밋)가 먼저다. */
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  "data-testid"?: string;
}) {
  const [draft, setDraft] = useState(value);
  // 밖의 값이 바뀌었는데 초안이 이미 그 값이면(방금 우리가 커밋한 것) 입력 중인 글자를 건드리지 않는다.
  useEffect(() => setDraft((d) => (parseTimeInput(d) === value ? d : value)), [value]);

  const commit = () => {
    const text = draft.trim();
    if (text === "") {
      if (allowEmpty && value !== "") onCommit("");
      else setDraft(value);
      return;
    }
    const next = parseTimeInput(text);
    if (next === null) return setDraft(value);
    setDraft(next);
    if (next !== value) onCommit(next);
  };

  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      className={className ?? "field"}
      aria-label={ariaLabel}
      data-testid={testId}
      disabled={disabled}
      placeholder="HH:MM"
      value={draft}
      onChange={(e) => {
        const next = guardTimeTyping(draft, e.target.value);
        setDraft(next);
        if (!immediate) return;
        if (/^\d{2}:\d{2}$/.test(next)) {
          const p = parseTimeInput(next);
          if (p !== null && p !== value) onCommit(p);
        } else if (allowEmpty && next === "" && value !== "") onCommit("");
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          if (!immediate) e.preventDefault();
          commit();
        } else if (e.key === "Escape" && draft !== value) {
          e.preventDefault();
          e.stopPropagation();
          setDraft(value);
        }
        onKeyDown?.(e);
      }}
      style={className === undefined ? { width: 120, ...style } : style}
    />
  );
}
