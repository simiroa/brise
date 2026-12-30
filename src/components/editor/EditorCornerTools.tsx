/**
 * 본문 우하단에 떠 있는 도구(2026-11-25 오너) — [어시스트·첨부 접기/펼치기] [?]. 예전엔 본문 아래 한 줄(상태줄)이 이 둘과 글자 수·
 * 종류 표시를 위해 자리를 차지했다: 그 줄을 없애고 정보는 ? 안(info)으로 넣었다. 노트 글·시트·관계도가 같은 것을 쓴다.
 * 놓는 쪽은 position:relative 인 본문 칸이어야 한다(스크롤러 **밖** — 스크롤해도 제자리).
 */
import type { CSSProperties, ReactNode } from "react";
import { BodyCollapseToggle } from "../BodyCollapseToggle";
import { CheatsheetPopover, type CheatsheetItem } from "../common/CheatsheetPopover";

export function EditorCornerTools({
  title,
  items,
  info,
  style,
}: {
  title: string;
  items: CheatsheetItem[];
  /** ? 를 열었을 때 제목 아래 한 줄(글자 수·행/열 수 …) — 열린 동안만 마운트된다. */
  info?: ReactNode;
  style?: CSSProperties;
}) {
  return (
    // mousedown 을 막아 누르는 동안 본문 포커스·선택이 풀리지 않는다(선택 글자 수를 ? 에서 본다).
    <div className="editor-corner float-tool" data-testid="editor-corner" style={style} onMouseDown={(e) => e.preventDefault()}>
      <BodyCollapseToggle />
      <CheatsheetPopover title={title} items={items} info={info} />
    </div>
  );
}
