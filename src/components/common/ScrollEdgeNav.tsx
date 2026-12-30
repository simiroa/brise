import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { IconCaret } from "../icons";
import { t } from "../../i18n/t";
import { prefersReducedMotion } from "../../lib/ui";
import "./scrollEdgeNav.css";

const MASK_CLASSES = [
  "scroll-edge-mask--x-s",
  "scroll-edge-mask--x-e",
  "scroll-edge-mask--x-both",
  "scroll-edge-mask--y-s",
  "scroll-edge-mask--y-e",
  "scroll-edge-mask--y-both",
] as const;

export interface ScrollEdgeNavProps {
  axis: "x" | "y";
  scrollRef?: RefObject<HTMLElement | null>;
  getScrollEl?: () => HTMLElement | null;
  step?: number;
  topThreshold?: number;
  wheelHorizontal?: boolean;
  showEndButton?: boolean;
  startLabel?: string;
  endLabel?: string;
  onJumpStart?: () => void;
  onJumpEnd?: () => void;
  deps?: readonly unknown[];
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

function clearMask(el: HTMLElement | null) {
  if (!el) return;
  for (const cls of MASK_CLASSES) el.classList.remove(cls);
}

function applyMask(el: HTMLElement, axis: "x" | "y", fadeStart: boolean, fadeEnd: boolean) {
  clearMask(el);
  if (!fadeStart && !fadeEnd) return;
  const suffix = fadeStart && fadeEnd ? "both" : fadeStart ? "s" : "e";
  el.classList.add(`scroll-edge-mask--${axis}-${suffix}`);
}

export function ScrollEdgeNav({
  axis,
  scrollRef,
  getScrollEl,
  step = 220,
  topThreshold = 96,
  wheelHorizontal,
  showEndButton,
  startLabel,
  endLabel,
  onJumpStart,
  onJumpEnd,
  deps = [],
  className,
  style,
  children,
}: ScrollEdgeNavProps) {
  const [hasStart, setHasStart] = useState(false);
  const [hasEnd, setHasEnd] = useState(false);
  const getScrollElRef = useRef(getScrollEl);
  getScrollElRef.current = getScrollEl;

  const isHorizontal = axis === "x";
  const useWheelH = wheelHorizontal ?? isHorizontal;
  const renderEnd = showEndButton ?? isHorizontal;

  const resolveEl = useCallback((): HTMLElement | null => {
    return scrollRef?.current ?? getScrollElRef.current?.() ?? null;
  }, [scrollRef]);

  const measure = useCallback(() => {
    const el = resolveEl();
    if (!el) {
      setHasStart((c) => (c ? false : c));
      setHasEnd((c) => (c ? false : c));
      return;
    }
    if (isHorizontal) {
      const max = el.scrollWidth - el.clientWidth;
      const start = el.scrollLeft > 2;
      const end = max > 2 && el.scrollLeft < max - 2;
      applyMask(el, "x", start, end);
      setHasStart((c) => (c === start ? c : start));
      setHasEnd((c) => (c === end ? c : end));
    } else {
      const max = el.scrollHeight - el.clientHeight;
      const fadeStart = el.scrollTop > 4;
      const fadeEnd = max > 2 && el.scrollTop < max - 2;
      const btnStart = el.scrollTop > topThreshold;
      applyMask(el, "y", fadeStart, fadeEnd);
      setHasStart((c) => (c === btnStart ? c : btnStart));
      setHasEnd((c) => (c === fadeEnd ? c : fadeEnd));
    }
  }, [resolveEl, isHorizontal, topThreshold]);

  useEffect(() => {
    const el = resolveEl();
    measure();
    if (!el) return;

    const onScroll = () => measure();
    el.addEventListener("scroll", onScroll, { passive: true });

    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
        measure();
      }
    };
    if (isHorizontal && useWheelH) {
      el.addEventListener("wheel", onWheel, { passive: false });
    }

    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => measure());
      ro.observe(el);
      if (el.firstElementChild) ro.observe(el.firstElementChild);
    }
    let mo: MutationObserver | undefined;
    if (typeof MutationObserver !== "undefined") {
      mo = new MutationObserver(() => measure());
      mo.observe(el, { childList: true, subtree: true, characterData: true });
    }

    return () => {
      el.removeEventListener("scroll", onScroll);
      if (isHorizontal && useWheelH) {
        el.removeEventListener("wheel", onWheel);
      }
      ro?.disconnect();
      mo?.disconnect();
      clearMask(el);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolveEl, measure, isHorizontal, useWheelH, ...deps]);

  const handleStart = () => {
    const el = resolveEl();
    if (isHorizontal) {
      if (!el) return;
      const behavior = prefersReducedMotion() ? "auto" : "smooth";
      if (typeof el.scrollBy === "function") el.scrollBy({ left: -step, behavior });
      else el.scrollLeft -= step;
      measure();
      return;
    }
    if (onJumpStart) {
      onJumpStart();
      return;
    }
    if (!el) return;
    const behavior = prefersReducedMotion() ? "auto" : "smooth";
    if (typeof el.scrollTo === "function") el.scrollTo({ top: 0, behavior });
    else el.scrollTop = 0;
    measure();
  };

  const handleEnd = () => {
    const el = resolveEl();
    if (isHorizontal) {
      if (!el) return;
      const behavior = prefersReducedMotion() ? "auto" : "smooth";
      if (typeof el.scrollBy === "function") el.scrollBy({ left: step, behavior });
      else el.scrollLeft += step;
      measure();
      return;
    }
    if (onJumpEnd) {
      onJumpEnd();
      return;
    }
    if (!el) return;
    const behavior = prefersReducedMotion() ? "auto" : "smooth";
    if (typeof el.scrollTo === "function") el.scrollTo({ top: el.scrollHeight, behavior });
    else el.scrollTop = el.scrollHeight;
    measure();
  };

  const sLabel = startLabel ?? t(isHorizontal ? "common.scroll_left" : "common.scroll_top");
  const eLabel = endLabel ?? t(isHorizontal ? "common.scroll_right" : "common.scroll_bottom");

  const wrapCls = [
    "scroll-edge-nav",
    hasStart ? "scroll-edge-nav--s" : "",
    hasEnd ? "scroll-edge-nav--e" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={wrapCls} style={style}>
      {children}
      <button
        type="button"
        data-testid="scroll-edge-start"
        className={`scroll-edge-btn scroll-edge-btn--start ${isHorizontal ? "scroll-edge-btn--left" : "scroll-edge-btn--top"}`}
        aria-label={sLabel}
        title={sLabel}
        tabIndex={hasStart ? 0 : -1}
        onClick={handleStart}
      >
        <IconCaret dir={isHorizontal ? "left" : "up"} size={13} />
      </button>
      {renderEnd && (
        <button
          type="button"
          data-testid="scroll-edge-end"
          className={`scroll-edge-btn scroll-edge-btn--end ${isHorizontal ? "scroll-edge-btn--right" : "scroll-edge-btn--bottom"}`}
          aria-label={eLabel}
          title={eLabel}
          tabIndex={hasEnd ? 0 : -1}
          onClick={handleEnd}
        >
          <IconCaret dir={isHorizontal ? "right" : "down"} size={13} />
        </button>
      )}
    </div>
  );
}
