import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconCalendar } from "../icons";
import { MonthCalendar } from "../calendar/MonthCalendar";
import { parseDay } from "../../lib/dateUtils";
import { shiftMonth } from "../leftpanel/expanded/calendarGrid";
import { popoverRoot, useDismiss, useMenuPos } from "../../lib/ui";
import { toIsoDateLocal } from "../home/dateFmt";
import { t } from "../../i18n/t";
import "./formControls.css";

/** "YYYY-MM-DD" → 화면 글자 "YYYY.MM.DD". */
const dotted = (iso: string) => iso.replace(/-/g, ".");

/**
 * 달력 버튼 — 공용 MonthCalendar(single 모드) 팝오버. `data-float-layer` 층 안에 그리므로(popoverRoot) 모달 위에서도 가려지지 않는다.
 * 텍스트 칸을 따로 갖는 호출처(습관 기간처럼 자기 파서·오류 상태가 있는 곳)는 이것만 쓴다. `value` 는 ISO 또는 "".
 */
export function DateCalendarButton({ value, onPick, disabled, testId, label }: { value: string; onPick: (iso: string) => void; disabled?: boolean; testId?: string; label?: string }) {
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const { ref: popRef, x, y } = useMenuPos(anchor);
  const btnRef = useRef<HTMLButtonElement>(null);
  const open = anchor !== null;
  useDismiss(open, [popRef, btnRef], () => setAnchor(null));
  const base = parseDay(value) ?? toIsoDateLocal(new Date());
  const [view, setView] = useState({ year: Number(base.slice(0, 4)), month: Number(base.slice(5, 7)) - 1 });
  // 열 때마다 값이 있는 달로 — 값이 밖에서 바뀌었어도 따라간다.
  useEffect(() => {
    if (open) setView({ year: Number(base.slice(0, 4)), month: Number(base.slice(5, 7)) - 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const name = label ?? t("common.pick_date");
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="fc-date__btn"
        data-testid={testId}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={name}
        title={name}
        disabled={disabled}
        onClick={() => {
          const r = btnRef.current?.getBoundingClientRect();
          setAnchor((prev) => (prev ? null : { x: r?.left ?? 0, y: r?.bottom ?? 0 }));
        }}
      >
        <IconCalendar size={15} aria-hidden />
      </button>
      {open &&
        createPortal(
          <div ref={popRef} className="overlay fc-date__pop" data-float-layer="" role="dialog" aria-label={name} style={{ position: "fixed", left: x, top: y, zIndex: "var(--z-dropdown)" }}>
            <MonthCalendar
              year={view.year}
              month={view.month + 1}
              onNavMonth={(d) => setView((v) => shiftMonth(v.year, v.month, d))}
              selection={{ mode: "single", selected: parseDay(value), onPick: (iso) => { onPick(iso); setAnchor(null); } }}
            />
          </div>,
          popoverRoot(btnRef.current),
        )}
    </>
  );
}

/**
 * 날짜는 이 DateField 하나(DESIGN.md "폼 모달 — 선택 UI 규칙" ⑤) — 텍스트("2026.11.09") + 달력 버튼. OS `type=date` 는 쓰지 않는다
 * (로케일 표기·OS 달력이 앱 달력과 갈린다 — eventDate.ts 의 사유). 글자는 Enter·포커스 이탈에서 `parseDay`(구분자 `-` `.` `/`·YYYYMMDD)로
 * 확정하고, 해석하지 못하면 원래 값으로 되돌린다. `allowEmpty` 면 비움("")도 값이다. `value`/`onChange` 는 ISO "YYYY-MM-DD" 또는 "".
 */
export function DateField({
  value,
  onChange,
  allowEmpty = false,
  disabled,
  ariaLabel,
  testId,
  onKeyDown,
}: {
  value: string;
  onChange: (iso: string) => void;
  allowEmpty?: boolean;
  disabled?: boolean;
  ariaLabel: string;
  testId?: string;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}) {
  const [draft, setDraft] = useState(dotted(value));
  useEffect(() => setDraft((d: string) => (parseDay(d) === value ? d : dotted(value))), [value]);
  const commit = () => {
    const text = draft.trim();
    if (text === "") {
      if (allowEmpty && value !== "") onChange("");
      else setDraft(dotted(value));
      return;
    }
    const iso = parseDay(text);
    if (iso === null) return setDraft(dotted(value));
    setDraft(dotted(iso));
    if (iso !== value) onChange(iso);
  };
  return (
    <div className="fc-date">
      <input
        className="field fc-date__input"
        inputMode="numeric"
        autoComplete="off"
        placeholder="YYYY.MM.DD"
        aria-label={ariaLabel}
        data-testid={testId}
        disabled={disabled}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          onKeyDown?.(e);
        }}
      />
      <DateCalendarButton value={value} onPick={onChange} disabled={disabled} testId={testId ? `${testId}-cal` : undefined} />
    </div>
  );
}
