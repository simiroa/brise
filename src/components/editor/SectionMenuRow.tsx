import type { CSSProperties, ReactNode } from "react";
import { rowStyle } from "../presets/presetConstants";

/**
 * 섹션 "+" 메뉴의 한 줄 — 종류(슬라이드·문서·페이지)와 AI 행이 프리셋 행(PresetRow 의 menu 모양)과 **같은 뼈대**를 쓴다:
 * 같은 행 패딩·간격·한 줄 라벨·15px 아이콘. 설명은 줄을 늘리지 않고 툴팁(title)로 둔다 — 행 높이가 제각각이면 한 메뉴가 세 가지 문법으로 읽힌다(오너 2026-12-05).
 */
export function SectionMenuRow({
  icon,
  label,
  hint,
  testId,
  onClick,
  style,
  ...rest
}: {
  icon: ReactNode;
  label: string;
  /** 툴팁으로만 — 한 줄 설명. */
  hint?: string;
  testId?: string;
  onClick: () => void;
  style?: CSSProperties;
} & Record<string, unknown>) {
  return (
    <button type="button" className="menu-row menu-item" data-testid={testId} title={hint} onClick={onClick} style={{ ...rowStyle, ...style }} {...rest}>
      {icon}
      <span>{label}</span>
    </button>
  );
}
