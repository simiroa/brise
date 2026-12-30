import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { popoverRoot } from "../../lib/ui";
import { IconHelp, type IconProps } from "../icons";

/**
 * A rule is either the legacy literal string (rendered as a monospace `<code>` chip — EditorPanel's
 * markdown cheatsheet still uses this, it has no gestures/keys to distinguish) or a token list that
 * renders as a mix of the three vocabularies this popover speaks:
 *   - gesture chip: icon + short label (mouse/drag actions — icon alone is too ambiguous, so the
 *     label stays)
 *   - key cap: a `<kbd>`-styled box for a literal keyboard key (Shift, Ctrl, Delete, F2, ...)
 *   - sep: a plain connector glyph ("+" combines a chord, "·"/"/" lists alternatives)
 * Build a token list with the Gesture/Key/Sep helpers below.
 */
export type RuleToken =
  | { kind: "gesture"; icon: ComponentType<IconProps>; label: string }
  | { kind: "key"; label: string }
  | { kind: "sep"; ch: string };

export function Gesture(icon: ComponentType<IconProps>, label: string): RuleToken {
  return { kind: "gesture", icon, label };
}
export function Key(label: string): RuleToken {
  return { kind: "key", label };
}
export function Sep(ch: string): RuleToken {
  return { kind: "sep", ch };
}

/** 한 행: 왼쪽 설명, 오른쪽 키/제스처 칩. */
export interface CheatsheetRow {
  rule: string | RuleToken[];
  desc: string;
}

/** 구획 제목 한 줄. 아래 행들을 묶는다. */
export interface CheatsheetHeading {
  heading: string;
}

export type CheatsheetItem = CheatsheetRow | CheatsheetHeading;

const HOVER_CLOSE_MS = 140;

/** Exported so hand-built status bars (SheetSection's footer hint) can render the same three-token
 *  vocabulary without going through the popover shell. */
export function RuleCell({ rule }: { rule: CheatsheetRow["rule"] }) {
  if (typeof rule === "string") {
    return (
      <code style={{ fontFamily: "monospace", color: "var(--accent)", background: "var(--hover)", padding: "1px 4px", borderRadius: 3, flexShrink: 0 }}>
        {rule}
      </code>
    );
  }
  return (
    <span style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end", gap: 3, flexShrink: 0 }}>
      {rule.map((token, i) => {
        if (token.kind === "sep") {
          return <span key={i} style={{ color: "var(--muted)" }}>{token.ch}</span>;
        }
        if (token.kind === "key") {
          return (
            <kbd
              key={i}
              style={{
                fontFamily: "monospace",
                fontSize: "var(--text-2xs)",
                color: "var(--text)",
                background: "var(--hover)",
                border: "1px solid var(--divider)",
                borderRadius: 3,
                padding: "1px 4px",
                lineHeight: 1.4,
              }}
            >
              {token.label}
            </kbd>
          );
        }
        const Icon = token.icon;
        return (
          <span key={i} style={{ display: "inline-flex", alignItems: "center", gap: "var(--space-2xs)" }}>
            <Icon size={11} strokeWidth={2} style={{ color: "var(--accent)" }} />
            <span style={{ color: "var(--text)" }}>{token.label}</span>
          </span>
        );
      })}
    </span>
  );
}

/**
 * The '?' popover that floats at the bottom-right of a canvas (본문 우하단 EditorCornerTools · 대시보드 관계 탭).
 *
 * Extracted from EditorPanel (2026-08-12) when the 관계도 hint bar became the second caller. Both
 * surfaces carry the SAME contract the markdown cheatsheet was written under: only rules/gestures
 * that are proven to work go in the list — EditorPanel's come from inputRules.test.ts, the
 * diagram's from a line-by-line read of FlowCanvas's own handlers. A cheatsheet that documents a
 * gesture the code doesn't have is worse than no cheatsheet.
 *
 * hover 로 열리고 click 으로 고정된다(owner). 포털(popoverRoot)로 띄워 `.editor-corner` 의
 * 지역 쌓임 맥락을 벗어나므로, 버튼과 패널 사이의 8px 틈을 건너는 동안 닫히지 않도록 짧은 hover-intent 지연을 둔다.
 */
export function CheatsheetPopover({
  title,
  items,
  info,
}: {
  title: string;
  items: CheatsheetItem[];
  /** 제목 아래 한 줄 — 글자 수 같은 참고 정보. 열린 동안만 마운트된다. */
  info?: ReactNode;
}) {
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [pos, setPos] = useState<{ bottom: number; right: number; maxHeight?: number }>({ bottom: 8, right: 8 });
  const hostRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);

  const isOpen = pinned || hovered;

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const openHover = useCallback(() => {
    clearCloseTimer();
    setHovered(true);
  }, [clearCloseTimer]);

  const scheduleCloseHover = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setHovered(false);
    }, HOVER_CLOSE_MS);
  }, [clearCloseTimer]);

  useEffect(() => clearCloseTimer, [clearCloseTimer]);

  const measure = useCallback(() => {
    const host = hostRef.current;
    if (!host) return;
    const anchor = (host.closest(".editor-corner") as HTMLElement | null) ?? host;
    const ar = anchor.getBoundingClientRect();
    let topEdge = ar.top;
    const dockHost = anchor.closest(".editor-dock-host") ?? anchor.closest(".map-section");
    const dock = dockHost?.querySelector<HTMLElement>(".editor-dock");
    if (dock && !dock.classList.contains("is-hidden")) {
      const dr = dock.getBoundingClientRect();
      if (dr.height > 0 && dr.top > 0) {
        topEdge = Math.min(topEdge, dr.top);
      }
    }
    const bottom = ar.top > 0 ? Math.max(8, Math.round(window.innerHeight - topEdge + 8)) : 8;
    const maxHeight = ar.top > 0 ? Math.max(140, window.innerHeight - bottom - 8) : undefined;
    const maxRight = Math.max(8, window.innerWidth - 260 - 8);
    const right = ar.right > 0 ? Math.max(8, Math.min(Math.round(window.innerWidth - ar.right), maxRight)) : 8;
    setPos((prev) =>
      prev.bottom === bottom && prev.right === right && prev.maxHeight === maxHeight ? prev : { bottom, right, maxHeight },
    );
  }, []);

  useLayoutEffect(() => {
    if (!isOpen) return;
    measure();
    window.addEventListener("resize", measure);
    document.addEventListener("scroll", measure, true);
    const host = hostRef.current;
    const anchor = (host?.closest(".editor-corner") as HTMLElement | null) ?? host;
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && anchor) {
      ro = new ResizeObserver(measure);
      ro.observe(anchor);
      if (anchor.parentElement) ro.observe(anchor.parentElement);
    }
    return () => {
      window.removeEventListener("resize", measure);
      document.removeEventListener("scroll", measure, true);
      ro?.disconnect();
    };
  }, [isOpen, measure]);

  return (
    <div
      ref={hostRef}
      style={{ position: "relative", display: "inline-flex", alignItems: "center" }}
      onMouseEnter={openHover}
      onMouseLeave={scheduleCloseHover}
    >
      <button
        type="button"
        className="icon-btn icon-btn--sm icon-btn--glow"
        data-testid="cheatsheet-toggle"
        data-pinned={pinned ? "true" : undefined}
        aria-pressed={pinned}
        onClick={() =>
          setPinned((p) => {
            if (p) {
              clearCloseTimer();
              setHovered(false);
            }
            return !p;
          })
        }
        style={{ padding: 0 }}
        title={title}
      >
        <IconHelp size={14} strokeWidth={2.1} />
      </button>
      {isOpen &&
        createPortal(
          <div
            className="overlay"
            data-testid="cheatsheet-panel"
            onMouseEnter={openHover}
            onMouseLeave={scheduleCloseHover}
            onMouseDown={(e) => e.preventDefault()}
            style={{
              position: "fixed",
              bottom: pos.bottom,
              right: pos.right,
              zIndex: "var(--z-popover)",
              width: "min(260px, calc(100vw - var(--space-6)))",
              maxHeight: pos.maxHeight,
              display: "flex",
              flexDirection: "column",
              padding: "var(--space-3)",
              boxShadow: "var(--shadow-lg)",
              fontSize: "var(--text-xs)",
            }}
          >
            <div style={{ fontWeight: 600, marginBottom: "var(--space-2)", color: "var(--text)", flexShrink: 0 }}>{title}</div>
            {info && (
              <div
                data-testid="cheatsheet-info"
                style={{ marginBottom: "var(--space-2)", color: "var(--muted)", fontSize: "var(--text-2xs)", display: "flex", flexWrap: "wrap", gap: "0 var(--space-3)", flexShrink: 0 }}
              >
                {info}
              </div>
            )}
            {/* className="scroll" 병기 — noscroll 은 쓰지 않는다 (여기서는 스크롤 가능하다는 시각적 단서 필요).
                제목 줄은 상단에 고정된 채 목록만 스크롤되도록 목록 컨테이너에 maxHeight 및 overflowY 적용. */}
            <div
              className="scroll"
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 4,
                minHeight: 0,
                maxHeight: "min(46vh, 360px)",
                overflowY: "auto",
              }}
            >
              {items.map((item, i) => {
                if ("heading" in item) {
                  return (
                    <div
                      key={i}
                      style={{
                        fontSize: "var(--text-2xs)",
                        color: "var(--muted)",
                        fontWeight: 600,
                        marginTop: i === 0 ? 0 : "var(--space-2)",
                        padding: "var(--space-1) var(--space-1)",
                      }}
                    >
                      {item.heading}
                    </div>
                  );
                }
                return (
                  <div
                    key={i}
                    data-testid="cheatsheet-row"
                    style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}
                  >
                    <span style={{ color: "var(--muted)" }}>{item.desc}</span>
                    <RuleCell rule={item.rule} />
                  </div>
                );
              })}
            </div>
          </div>,
          popoverRoot(hostRef.current),
        )}
    </div>
  );
}
