import type { PetChatView } from "../../../lib/commands.gen";
import { t } from "../../../i18n/t";

/**
 * 보기 칩(PLAN-2026-11-02 W4)의 라벨. `PetChatView.data` 는 읽기 도구가 그 턴에 돌려준 값 그대로다 — 숫자는
 * 모델 글이 아니라 여기서 data 를 센 값이다(GRILL §3 원칙 3). 부팅 경로에 실리므로 작게 둔다 — 패널·정규화는
 * 지연 로드(ChatViewPanel).
 */
const ROWS_KEY: Record<string, string> = { dashboard_calendar: "items", routine_today: "items", habit_today: "items", note_query: "notes", note_related: "notes", collected_recent: "notes" };

function count(v: PetChatView): number | null {
  const d = (v.data ?? {}) as Record<string, unknown>;
  if (v.tool === "dashboard_board") {
    return Array.isArray(d.columns) ? d.columns.reduce((a: number, c: { notes?: unknown[] }) => a + (c?.notes?.length ?? 0), 0) : 0;
  }
  const rows = d[ROWS_KEY[v.tool]];
  return Array.isArray(rows) ? rows.length : null;
}

/** 칩 라벨 — "일정 5건 보기" · "태그 통계 보기". 모르는 도구는 "결과 보기". */
export function viewLabel(v: PetChatView): string {
  const key = `search.chat_view_${v.tool}`;
  const label = t(key, { n: count(v) ?? 0 });
  return label === key ? t("search.chat_view_generic") : label;
}
