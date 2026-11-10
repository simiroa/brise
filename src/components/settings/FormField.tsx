import type { CSSProperties, ReactNode } from "react";
import { Toggle } from "./Toggle";
import "./formModal.css";
import { SegmentedControl } from "../common/SegmentedControl";

/**
 * 설정 모달 폼의 칸 한 벌 — 내 기념일·불러오기·반복 일정·습관 네 폼이 같은 라벨/간격/오류 문법을 쓴다.
 * 예전엔 폼마다 `field`/`labelText` 스타일과 px 리터럴(4·6·14)을 따로 들고 있어 간격이 조금씩 어긋났다.
 *
 * - `FormStack` — 폼 본문 세로 묶음(칸 사이 `--space-6`).
 * - `FormField` — 라벨 + 컨트롤. **네이티브 입력만 `<label>` 로 감싼다**(`as="label"`, 기본). 버튼으로 된
 *   `Select`·`SegGroup` 은 `as="div"` — `<label>` 안의 첫 버튼은 라벨 글자 클릭을 받아 드롭다운이 열리거나
 *   세그먼트가 바뀐다.
 * - `FormToggleRow` — 이름 + 한 줄 설명 + 우측 Toggle.
 * - `WeekdayMaskField` — 비트0=월..비트6=일 요일 토글 줄(반복 일정·습관 공용).
 * - `FormError` — 폼 아래 오류 한 줄. **클라이언트 검증 문구만** 넣는다 — `call()` 실패는 이미 토스트가
 *   떴으므로 여기 다시 쓰지 않는다(같은 오류가 두 번 보이던 것을 고쳤다).
 */

export function FormStack({ children }: { children: ReactNode }) {
  return <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-6)" }}>{children}</div>;
}

export function FormField({
  label,
  children,
  as = "label",
  style,
}: {
  label: ReactNode;
  children: ReactNode;
  as?: "label" | "div";
  style?: CSSProperties;
}) {
  const Tag = as;
  return (
    <Tag style={{ ...fieldStyle, ...style }}>
      <span style={labelStyle}>{label}</span>
      {children}
    </Tag>
  );
}

export function FormToggleRow({
  label,
  hint,
  checked,
  onChange,
  "data-testid": testId,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  "data-testid"?: string;
}) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-5)" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2xs)", minWidth: 0 }}>
        <span style={{ fontSize: "var(--text-sm)" }}>{label}</span>
        {hint && <span style={{ fontSize: "var(--text-xs)", color: "var(--muted)" }}>{hint}</span>}
      </div>
      <Toggle checked={checked} onChange={onChange} aria-label={label} data-testid={testId} />
    </div>
  );
}

export function WeekdayMaskField({
  label,
  labels,
  mask,
  onToggle,
  testIdPrefix,
}: {
  label: string;
  /** 월요일부터 7개(저장 비트 순서와 같다 — 사용자의 주 시작일과 무관). */
  labels: string[];
  mask: number;
  onToggle: (bit: number) => void;
  testIdPrefix: string;
}) {
  return (
    <FormRow label={label}>
      <SegmentedControl
        compact
        fill
        value=""
        ariaLabel={label}
        multiple={{ isOn: (v) => (mask & (1 << Number(v))) !== 0 }}
        onChange={(v) => onToggle(1 << Number(v))}
        options={labels.map((l, i) => ({ value: String(i), label: l, testId: `${testIdPrefix}${i}` }))}
      />
    </FormRow>
  );
}

export { FormError } from "../common/FormError";

const fieldStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: "var(--space-1)" };
const labelStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--muted)", fontWeight: 600 };

/**
 * 폼 모달 계약(PLAN-2026-11-09 S4, docs/DESIGN.md "폼 모달") — 라벨 왼쪽 고정 열 + 컨트롤 열 2열 grid.
 * 폭은 `FORM_MODAL_WIDTH` 한 값, 컨트롤 높이 32px 한 값, 푸터는 ModalShell `footer` 에 `FormFooter` 한 벌.
 * 위의 세로 쌓기(`FormStack`/`FormField`)는 설정 카드 안의 짧은 폼용으로 남는다.
 */
export const FORM_MODAL_WIDTH = "min(440px, calc(100vw - 32px))";

export function FormGrid({ children, className, "data-testid": testId }: { children: ReactNode; className?: string; "data-testid"?: string }) {
  return (
    <div className={className ? `form-grid ${className}` : "form-grid"} data-testid={testId}>
      {children}
    </div>
  );
}

/** 한 행 = 라벨 칸 + 컨트롤 칸. 네이티브 입력 하나면 `as="label"`, 버튼류 컨트롤이면 `as="div"`(기본)(FormField 와 같은 이유). */
export function FormRow({
  label,
  children,
  as = "div",
  "data-testid": testId,
}: {
  label: ReactNode;
  children: ReactNode;
  as?: "label" | "div";
  "data-testid"?: string;
}) {
  const Tag = as;
  return (
    <Tag className="form-row" data-testid={testId}>
      <span className="form-row__label">{label}</span>
      <div className="form-row__ctl">{children}</div>
    </Tag>
  );
}

/** 두 열을 가로지르는 줄 — 미리보기·힌트·오류·표처럼 라벨이 없는 것. */
export function FormSpan({ children, "data-testid": testId }: { children: ReactNode; "data-testid"?: string }) {
  return (
    <div className="form-span" data-testid={testId}>
      {children}
    </div>
  );
}

/** ModalShell `footer` 한 벌 — 왼쪽 = 파괴·되돌림(삭제·초기화), 오른쪽 = [취소][저장]. 칸 이름이 곧 자리라 폼마다 달라지지 않는다. */
export function FormFooter({ start, end, "data-testid": testId }: { start?: ReactNode; end: ReactNode; "data-testid"?: string }) {
  return (
    <div className="form-foot" data-testid={testId}>
      <div className="form-foot__start">{start}</div>
      <div className="form-foot__end">{end}</div>
    </div>
  );
}
