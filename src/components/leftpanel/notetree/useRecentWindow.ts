import { useCallback, useEffect, useRef, useState } from "react";
import type { NoteSummary } from "../../../lib/commands.gen";
import type { FilterAxes } from "../../../stores/search";
import { useNoteQueryVersion } from "../../../lib/noteQuery";

export const RECENT_NOTE_LIMIT = 10;

export interface RecentWindowInput {
  searchActive: boolean;
  filterAxesKey: string;
  axes: FilterAxes;
}

/**
 * 빠른 보기 "최근" 줄(B3) — 펼쳤을 때 최근 수정된 노트 최대 10개를 읽는다.
 * 닫히면 비우고, 노트 변경(`useNoteQueryVersion`)이나 필터 변경 시 다시 읽는다.
 */
export function useRecentWindow(input: RecentWindowInput) {
  const { searchActive, filterAxesKey, axes } = input;
  const [recentOpen, setRecentOpen] = useState(false);
  const [recentNotes, setRecentNotes] = useState<NoteSummary[]>([]);
  const queryVersion = useNoteQueryVersion();
  const axesRef = useRef(axes);
  axesRef.current = axes;

  useEffect(() => {
    if (searchActive || !recentOpen) {
      if (!recentOpen) setRecentNotes([]);
      return;
    }
    const axesNow = axesRef.current;
    let cancelled = false;

    void (async () => {
      try {
        const { noteQuery } = await import("../../../lib/noteQuery");
        const r = await noteQuery({
          ...axesNow,
          sort: "updated_desc",
          offset: 0,
          limit: RECENT_NOTE_LIMIT,
        });
        if (!cancelled) setRecentNotes(r.notes.slice(0, RECENT_NOTE_LIMIT));
      } catch {
        // silent-ok: noteQuery 안의 call() 이 실패 토스트·진단 로그를 남겼다
        if (!cancelled) setRecentNotes([]);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [searchActive, recentOpen, filterAxesKey, queryVersion]);

  const toggleRecent = useCallback(() => {
    setRecentOpen((prev) => !prev);
  }, []);

  return { recentOpen, recentNotes, toggleRecent };
}
