import { useEffect } from "react";
import { useSearchStore } from "../../stores/search";
import { useUiStore } from "../../stores/ui";

/**
 * 사이드바 검색 커서(↑↓ 로 고른 일치 노트)가 바뀌면 대시보드 패널도 그 노트로 따라간다(W12 D2) — 소비처는 다섯 탭의 `useDashboardReveal`.
 * HomeTab 에만 마운트한다(홈 탭이 보일 때만 HomeTab 이 있다 → 노트 탭에서는 신호를 쏘지 않는다). 브리프 탭은 소비처가 없으니 쏘지 않는다.
 * 단방향이다 — 트리는 이 신호를 무시한다(`source: "search-cursor"`), 그래서 커서 → 대시보드 → 트리 → 커서로 되돌아 도는 일이 없다.
 * 커서가 같은 노트에 머무는 동안(재렌더·목록 갱신)에는 다시 쏘지 않는다 — noteId 가 바뀔 때만.
 */
export function useSearchCursorReveal(): void {
  const noteId = useSearchStore((s) => (s.matchCursor !== null ? (s.matchIds[s.matchCursor] ?? null) : null));
  const inner = useUiStore((s) => s.homeInnerTab);
  useEffect(() => {
    if (!noteId || inner === "brief") return;
    useUiStore.getState().triggerDashboardReveal(noteId, "search-cursor");
  }, [noteId, inner]);
}
