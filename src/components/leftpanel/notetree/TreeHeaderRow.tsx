import React from "react";
import { IconCaret, type CaretDir } from "../../icons";

export interface TreeHeaderRowProps {
  /** 라벨 왼쪽 글리프. 색·fill 은 호출부가 정한다(즐겨찾기 별은 열림에 따라 채워진다). */
  icon: React.ReactNode;
  /** 펼침/접힘 캐럿 방향(오른쪽 끝 칸에 그린다). 없으면(휴지통·아카이브처럼 펼칠 것이 없는 행) 칸만 비워 둔다. */
  caret?: CaretDir;
  label: string;
  /** 생략하면 개수 배지를 숨긴다(빈 정리 전 · 접힌 최근 등). 캐럿은 오른쪽 끝에 그대로 선다. */
  count?: number;
  onClick: () => void;
  /**
   * 미분류 행만 쓴다 — 우클릭·롱프레스(AI 진입점)와 드롭 타깃 속성. onClick/style/className 은
   * 이 컴포넌트가 소유하므로 받지 않는다.
   */
  buttonProps?: Omit<
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    "onClick" | "style" | "className" | "type" | "children"
  >;
}

/**
 * 헤더 4행이 손으로 복제해 오던 버튼 chrome(캐럿·아이콘·굵은 라벨·우측 개수 뱃지) 한 벌.
 * 훅이 없는 표시 컴포넌트다 — react-window 가 행 인스턴스를 인덱스마다 재사용하므로
 * 상태·구독은 TreeListRow 쪽에 두지 않는 규칙을 그대로 지킨다.
 */
export function TreeHeaderRow({
  icon,
  caret,
  label,
  count,
  onClick,
  buttonProps,
}: TreeHeaderRowProps): React.ReactElement {
  return (
    <button
      type="button"
      className="menu-row menu-item tr-row"
      onClick={onClick}
      {...buttonProps}
      style={{
        gap: "var(--tr-gap)",
        padding: "0 var(--tr-pad)",
        color: "var(--text)",
        height: "100%",
        width: "100%",
      }}
    >
      {icon}
      <span style={{ fontSize: "var(--text-sm)", fontWeight: 600, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
      {count !== undefined && (
        <span className="tr-count" style={{ marginLeft: "auto", flex: "none" }}>
          {count}
        </span>
      )}
      {/* 접기 화살표는 오른쪽 끝(숫자 뒤). 화살표가 없는 행(휴지통·아카이브)도 같은 폭의 빈 칸을 둬 숫자가 한 세로선에 선다. */}
      <span className="tr-caret" aria-hidden style={count === undefined ? { marginLeft: "auto" } : undefined}>
        {caret ? <IconCaret dir={caret} size={13} style={{ transition: "transform var(--dur-med)" }} /> : null}
      </span>
    </button>
  );
}
