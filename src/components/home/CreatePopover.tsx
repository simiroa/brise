/**
 * Shared "confirm note create" popover — unifies the 3 near-identical inline implementations
 * that used to live in CalendarTab, TimelineTab and MapCreatePopover (title/subtitle/confirm/
 * cancel slots, position anchor via useMenuPos, Esc-to-cancel). Surface: `.overlay` (floating
 * content per the single-sheet contract — see tokens.css) instead of each caller hand-rolling
 * its own inline background.
 *
 * Portal/backdrop are NOT part of this component — only the map tab needs them (its own
 * click-through-to-canvas problem), so MapCreatePopover wraps this in a portal + backdrop
 * itself rather than pushing that concern onto Calendar/Timeline, which already guard
 * "click elsewhere while popover is open" in their own pointer handlers.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import { useMenuPos } from "../../lib/ui";

export type AnchorRect = { left: number; right: number; top: number; bottom: number };

/** 대상 사각형 옆(오른쪽 → 왼쪽 → 좁은 창에선 아래·위·화면 안 클램프)에 팝오버 좌표를 둔다. */
export function placeBesideRect(
  avoid: AnchorRect,
  pop: { width: number; height: number },
  viewport: { width: number; height: number },
  opts?: { gap?: number; margin?: number },
): { x: number; y: number } {
  const gap = opts?.gap ?? 8;
  const margin = opts?.margin ?? 8;
  const clampX = (x: number) => Math.max(margin, Math.min(x, viewport.width - pop.width - margin));
  const clampY = (y: number) => Math.max(margin, Math.min(y, viewport.height - pop.height - margin));
  if (avoid.right + gap + pop.width <= viewport.width - margin) {
    return { x: avoid.right + gap, y: clampY(avoid.top) };
  }
  if (avoid.left - gap - pop.width >= margin) {
    return { x: avoid.left - gap - pop.width, y: clampY(avoid.top) };
  }
  const x = clampX(avoid.left);
  if (avoid.bottom + gap + pop.height <= viewport.height - margin) {
    return { x, y: avoid.bottom + gap };
  }
  if (avoid.top - gap - pop.height >= margin) {
    return { x, y: avoid.top - gap - pop.height };
  }
  return { x, y: clampY(avoid.top) };
}

export interface CreatePopoverProps {
  testId: string;
  anchor: { x: number; y: number } | null;
  /** 주면 anchor 대신 이 사각형을 피해 오른쪽 → 왼쪽 → 아래/위 순으로 놓는다. */
  avoidRect?: AnchorRect | null;
  title: ReactNode;
  subtitle?: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  confirmTestId: string;
  cancelTestId: string;
  creating?: boolean;
  confirmDisabled?: boolean;
  extraAction?: ReactNode;
  width?: number | string;
  disableEscape?: boolean;
  panelRef?: RefObject<HTMLDivElement | null>;
  onConfirm: () => void;
  onCancel: () => void;
  /** Forwarded to the confirm <button> — lets a caller (e.g. Map) autofocus it. */
  confirmRef?: Ref<HTMLButtonElement>;
  ariaLabel?: string;
  /** Extra attributes spread on the outer container (e.g. Timeline's `data-tl-popover` marker
   *  its own canvas mousedown handler greps for via closest()). */
  containerProps?: Record<string, string>;
  /** Optional extra content between the title block and the confirm/cancel row (e.g. Timeline's
   *  auto-focused title input — Enter there should call onConfirm directly, this component only
   *  wires the global Escape-to-cancel). */
  children?: ReactNode;
}

export function CreatePopover({
  testId,
  anchor,
  avoidRect = null,
  title,
  subtitle,
  confirmLabel,
  cancelLabel,
  confirmTestId,
  cancelTestId,
  creating = false,
  confirmDisabled = false,
  extraAction,
  width,
  disableEscape = false,
  panelRef,
  onConfirm,
  onCancel,
  confirmRef,
  ariaLabel,
  containerProps,
  children,
}: CreatePopoverProps) {
  const { ref, x: menuX, y: menuY } = useMenuPos(avoidRect ? null : anchor);
  const localRef = useRef<HTMLDivElement | null>(null);
  const [besidePos, setBesidePos] = useState<{ x: number; y: number } | null>(null);

  const setRefs = useCallback(
    (el: HTMLDivElement | null) => {
      localRef.current = el;
      (ref as { current: HTMLDivElement | null }).current = el;
      if (panelRef) (panelRef as { current: HTMLDivElement | null }).current = el;
    },
    [ref, panelRef],
  );

  const aLeft = avoidRect?.left;
  const aRight = avoidRect?.right;
  const aTop = avoidRect?.top;
  const aBottom = avoidRect?.bottom;

  useLayoutEffect(() => {
    if (aLeft == null || aRight == null || aTop == null || aBottom == null) {
      setBesidePos(null);
      return;
    }
    const rect: AnchorRect = { left: aLeft, right: aRight, top: aTop, bottom: aBottom };
    const update = () => {
      const el = localRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      // overlayIn(scale:.96→1) 진행 중엔 getBoundingClientRect() 가 축소된 폭을 돌려줘 배치가 고스트와 겹친다 — offset 크기로 잰다.
      setBesidePos(
        placeBesideRect(
          rect,
          { width: el.offsetWidth || r.width || (typeof width === "number" ? width : 220), height: el.offsetHeight || r.height },
          { width: window.innerWidth, height: window.innerHeight },
        ),
      );
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [aLeft, aRight, aTop, aBottom, width]);

  useEffect(() => {
    if (disableEscape) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, disableEscape]);

  const x = avoidRect ? (besidePos?.x ?? avoidRect.right + 8) : menuX;
  const y = avoidRect ? (besidePos?.y ?? avoidRect.top) : menuY;

  return (
    <div
      {...containerProps}
      ref={setRefs}
      data-testid={testId}
      className="overlay"
      data-float-layer=""
      role="dialog"
      aria-label={ariaLabel}
      style={{
        position: "fixed",
        left: x,
        top: y,
        zIndex: "var(--z-modal)",
        ...(width !== undefined ? { width } : {}),
        minWidth: width ?? 220,
        maxWidth: "calc(100vw - 16px)",
        padding: "var(--space-5)",
        boxShadow: "var(--shadow-lg)",
        fontSize: "var(--text-sm)",
        color: "var(--text)",
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-4)",
      }}
    >
      <div>
        <div style={{ fontWeight: 600 }}>{title}</div>
        {subtitle != null && (
          <div style={{ marginTop: 4, color: "var(--faint)", fontSize: "var(--text-xs)" }}>
            {subtitle}
          </div>
        )}
      </div>
      {children}
      <div style={{ display: "flex", gap: "var(--space-3)", justifyContent: "flex-end", alignItems: "center" }}>
        {extraAction != null && <div style={{ marginRight: "auto" }}>{extraAction}</div>}
        <button
          type="button"
          data-testid={cancelTestId}
          onClick={onCancel}
          disabled={creating}
          className="btn"
        >
          {cancelLabel}
        </button>
        <button
          ref={confirmRef}
          type="button"
          data-testid={confirmTestId}
          onClick={onConfirm}
          disabled={creating || confirmDisabled}
          className="btn btn-primary"
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}
