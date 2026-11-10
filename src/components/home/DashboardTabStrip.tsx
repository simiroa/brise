import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { type HomeInnerTab } from "../../stores/ui";
import { DASHBOARD_TABS, renderDashboardTabIcon } from "../../lib/dashboardTabs";
import { t } from "../../i18n/t";
import { FluidHoverHighlight, useFluidHover } from "../common/FluidHover";

export interface DashboardTabStripProps {
  activeId?: HomeInnerTab;
  onSelect?: (id: HomeInnerTab) => void;
  /** 탭을 열 의도(마우스 올림·포커스·누르기 시작) — 그 탭의 지연 화면을 미리 받는다(HomeTab). */
  onTabIntent?: (id: HomeInnerTab) => void;
  interactive?: boolean;
  orderedTabs?: Array<{ id: HomeInnerTab; labelKey: string }>;
  className?: string;
  style?: CSSProperties;
}

/**
 * Dashboard inner tabs strip (칸반 / 캘린더 / 타임라인 / 지도 / 그래프).
 * HomeTab의 실 탭바 및 Settings / Onboarding의 실물 축소 미리보기(DashboardMiniPreview)가
 * 함께 공유하는 단일 렌더 소스.
 *
 * 이름 축약(아이콘만) 기준 = **실제로 넘칠 때**(2026-11-10). 예전엔 줄 폭 860px 고정 컨테이너 쿼리였는데, 이 줄의
 * 다른 내용이 빠져 탭만 남자 넉넉한 폭에서도 일찍 접혔다. 이름이 보일 때의 폭을 기억해 두고, 남은 폭이 그보다
 * 좁을 때만 접는다(접힌 상태에선 폭이 줄어 재측정하면 진동하므로 기억값과 비교). 로케일·글꼴에 따라 저절로 맞는다.
 */
export function DashboardTabStrip({
  activeId,
  onSelect,
  onTabIntent,
  interactive = true,
  orderedTabs = DASHBOARD_TABS,
  className,
  style,
}: DashboardTabStripProps) {
  const stripRef = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(stripRef, { axis: "x", itemSelector: "[data-home-tab]" });
  const [compact, setCompact] = useState(false);
  const fullW = useRef(0);
  const labelSig = orderedTabs.map((x) => x.labelKey).join();
  useLayoutEffect(() => {
    const strip = stripRef.current;
    const host = strip?.parentElement;
    if (!strip || !host || typeof ResizeObserver === "undefined") return;
    setCompact(false); // 탭 구성이 바뀌면 이름 있는 폭부터 다시 잰다
    fullW.current = 0;
    const check = () => {
      const cs = getComputedStyle(host);
      const avail = host.clientWidth - parseFloat(cs.paddingLeft || "0") - parseFloat(cs.paddingRight || "0");
      setCompact((was) => {
        if (was) return avail < fullW.current;
        if (strip.scrollWidth > avail + 1) {
          fullW.current = strip.scrollWidth;
          return true;
        }
        return false;
      });
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(host);
    return () => ro.disconnect();
  }, [labelSig]);

  return (
    <div
      ref={stripRef}
      data-testid="home-inner-tabs-left"
      data-compact={compact ? "true" : undefined}
      className={className ? `tag-strip-pan fh-host ${className}` : "tag-strip-pan fh-host"}
      {...hover.handlers}
      style={{
        display: "flex",
        alignItems: "center",
        gap: "var(--space-2)",
        minWidth: 0,
        flexWrap: "nowrap",
        overflowX: "auto",
        ...style,
      }}
    >
      <FluidHoverHighlight hover={hover} />
      {orderedTabs.map(({ id, labelKey }) => {
        const on = activeId === id;
        const intent = interactive && onTabIntent ? () => onTabIntent(id) : undefined;
        return (
          <button
            key={id}
            type="button"
            data-home-tab={id}
            data-fh-item="true"
            data-active={on ? "true" : undefined}
            onClick={interactive && onSelect ? () => onSelect(id) : undefined}
            onPointerEnter={intent}
            onFocus={intent}
            onPointerDown={intent}
            tabIndex={interactive ? 0 : -1}
            title={interactive ? t(labelKey) : undefined}
            aria-label={t(labelKey)}
            className="home-tab-btn"
            style={{
              fontFamily: "var(--font-heading)",
              fontSize: "var(--text-md)",
              fontWeight: 600,
              color: on ? "var(--accent)" : "var(--muted)",
              padding: "var(--space-2) var(--space-6)",
              borderRadius: "var(--radius-sm)",
              background: on ? "var(--sel)" : "transparent",
              border: on ? "1px solid var(--divider)" : "1px solid transparent",
              cursor: interactive ? "pointer" : "default",
              flex: "none",
              whiteSpace: "nowrap",
              display: "inline-flex",
              alignItems: "center",
              gap: "var(--space-2)",
              pointerEvents: interactive ? "auto" : "none",
            }}
          >
            <span className="home-tab-icon" aria-hidden="true">
              {renderDashboardTabIcon(id, 14)}
            </span>
            <span className="home-tab-label">
              {t(labelKey)}
            </span>
          </button>
        );
      })}
    </div>
  );
}
