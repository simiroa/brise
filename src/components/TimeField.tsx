import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { guardTimeTyping, parseTimeInput } from "./titlebar/eventDate";
import { popoverRoot, useFloatingPopover } from "../lib/ui";
import "./timeField.css";
import { parseHhmm, pad2 } from "../lib/dateUtils";

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const MINUTES = Array.from({ length: 12 }, (_, i) => i * 5);

/** 휠·화살표 한 칸 = 5분. 격자에 안 맞는 값(08:07)은 먼저 그 방향의 격자로 맞춘다. 자정을 넘으면 돈다. */
export function stepTime(hhmm: string, dir: 1 | -1): string {
  const total = parseHhmm(hhmm) ?? 9 * 60; // 호출자는 늘 정규화된 값을 준다
  const snapped = total % 5 === 0 ? total + dir * 5 : dir > 0 ? Math.ceil(total / 5) * 5 : Math.floor(total / 5) * 5;
  const wrapped = (snapped + 1440) % 1440;
  return `${pad2(Math.floor(wrapped / 60))}:${pad2(wrapped % 60)}`;
}

/**
 * 앱의 **유일한 시각 입력** — 24시간 "HH:MM"(오너 2026-11-09, docs/AUDIT-2026-11-09-duplication.md D4). 값은 늘 정규화된 "HH:MM"(또는
 * allowEmpty 일 때 "")으로만 나간다.
 *
 * 고르는 길 셋(PLAN-2026-11-27 A1 — 텍스트만으로는 불편했다):
 *  ① 칸을 누르면 **시·분 휠 팝오버** — 두 열(시 00–23, 분 5분 단위)을 휠로 굴려 눌러 고른다. 연 순간 지금 값이 가운데 온다.
 *  ② 칸에 포커스가 있을 때 **휠·↑↓** = 5분씩(포커스가 없으면 페이지 스크롤을 빼앗지 않는다).
 *  ③ 숫자 타이핑 — 글자 가드 `guardTimeTyping`, 해석 `parseTimeInput`(오전/오후·전각·"1430" 도 받는다). 파서는 하나다.
 * 네이티브 `<input type="time">` 은 쓰지 않는다 — 로케일 표기(ko: "오전 12:03")·OS 시계 팝업이 칩·달력의 24시제와 어긋났다.
 *
 * 커밋: 기본(설정 행)은 타이핑 초안을 **Enter·포커스 이탈에서 한 번**(키마다 저장하면 고치는 도중의 값이 검증에 걸려 토스트), 팝오버
 * 클릭은 바로, 휠은 멈춘 뒤 한 번(굴리는 칸마다 저장하지 않게). `immediate`(폼·모달)는 전부 바로. Escape 는 팝오버를 닫거나 초안을 버린다
 * (삼켜서 설정 창·모달이 함께 닫히지 않게). `value` 가 밖에서 바뀌면 초안을 따라 맞춘다. SettingsRow 라벨은 `<label>` 이 아니라 `ariaLabel` 필수.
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
  const [open, setOpen] = useState(false);
  const { anchorRef, popRef, x, y } = useFloatingPopover<HTMLInputElement>(open, () => setOpen(false));
  const wheelTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(wheelTimer.current), []);

  const commit = () => {
    window.clearTimeout(wheelTimer.current);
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
  /** 팝오버 클릭 — 바로 커밋한다(고르는 중인 값이 아니라 고른 값이다). */
  const pick = (next: string) => {
    window.clearTimeout(wheelTimer.current);
    setDraft(next);
    if (next !== value) onCommit(next);
  };
  // 느슨한 해석("9"·"오후 3:30"·"1430")은 parseTimeInput 한 곳, 정규화된 뒤의 읽기는 parseHhmm.
  const current = parseTimeInput(draft) ?? parseTimeInput(value);
  const curMin = parseHhmm(current);
  const curH = curMin === null ? null : Math.floor(curMin / 60);
  const curM = curMin === null ? null : curMin % 60;

  // ② 휠·↑↓ — 휠은 네이티브 리스너(React 합성 onWheel 은 passive 라 preventDefault 가 안 먹는다).
  const stepRef = useRef<(dir: 1 | -1) => void>(() => {});
  stepRef.current = (dir) => {
    const next = stepTime(current ?? "09:00", dir);
    setDraft(next);
    window.clearTimeout(wheelTimer.current);
    if (immediate) {
      if (next !== value) onCommit(next);
      return;
    }
    wheelTimer.current = window.setTimeout(() => {
      if (next !== value) onCommit(next);
    }, 400);
  };
  useEffect(() => {
    const el = anchorRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (el.disabled || document.activeElement !== el || e.deltaY === 0) return;
      e.preventDefault();
      stepRef.current(e.deltaY < 0 ? 1 : -1);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [anchorRef]);

  // 연 순간 지금 값을 각 열 가운데로.
  useLayoutEffect(() => {
    if (!open || !popRef.current) return;
    popRef.current.querySelectorAll<HTMLElement>(".tf-col").forEach((col) => {
      const sel = col.querySelector<HTMLElement>("[data-selected]");
      if (sel) col.scrollTop = sel.offsetTop - col.clientHeight / 2 + sel.offsetHeight / 2;
    });
  }, [open, popRef, x]);

  const cell = (label: string, selected: boolean, onPick: () => void, id: string) => (
    <button
      key={id}
      type="button"
      tabIndex={-1}
      className="tf-cell"
      data-selected={selected || undefined}
      data-testid={testId ? `${testId}-${id}` : undefined}
      // 포커스를 칸에 남긴다 — 버튼으로 옮겨 가면 칸의 blur 커밋이 먼저 돌고 팝오버가 닫힌다.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPick}
    >
      {label}
    </button>
  );

  return (
    <>
      <input
        ref={anchorRef}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        className={className ?? "field"}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid={testId}
        disabled={disabled}
        placeholder="HH:MM"
        value={draft}
        onMouseDown={() => {
          if (!disabled) setOpen(true);
        }}
        onChange={(e) => {
          const next = guardTimeTyping(draft, e.target.value);
          setDraft(next);
          if (!immediate) return;
          if (/^\d{2}:\d{2}$/.test(next)) {
            const p = parseTimeInput(next);
            if (p !== null && p !== value) onCommit(p);
          } else if (allowEmpty && next === "" && value !== "") onCommit("");
        }}
        onBlur={() => {
          setOpen(false);
          commit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            if (!immediate) e.preventDefault();
            setOpen(false);
            commit();
          } else if (e.key === "Escape" && (open || draft !== value)) {
            e.preventDefault();
            e.stopPropagation();
            if (open) setOpen(false);
            else setDraft(value);
          } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            stepRef.current(e.key === "ArrowUp" ? 1 : -1);
          }
          onKeyDown?.(e);
        }}
        style={className === undefined ? { width: 120, ...style } : style}
      />
      {open &&
        createPortal(
          <div
            ref={popRef}
            className="overlay tf-pop"
            role="dialog"
            aria-label={ariaLabel}
            data-testid={testId ? `${testId}-pop` : undefined}
            style={{ position: "fixed", left: x, top: y, zIndex: "var(--z-dropdown)" }}
          >
            <div className="tf-col">
              {HOURS.map((h) => cell(pad2(h), h === curH, () => pick(`${pad2(h)}:${pad2(curM ?? 0)}`), `h${pad2(h)}`))}
            </div>
            <div className="tf-col">
              {MINUTES.map((m) => cell(pad2(m), m === curM, () => pick(`${pad2(curH ?? 9)}:${pad2(m)}`), `m${pad2(m)}`))}
            </div>
          </div>,
          popoverRoot(anchorRef.current),
        )}
    </>
  );
}
