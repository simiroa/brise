/**
 * 대시보드 폴더 필터의 읽는 지점(W11) — 달력·타임라인·지역·관계·칸반이 `useSearchStore.folderFilter` 를 직접 읽지 않고 이걸 쓴다.
 * `id` = 목록에 실제로 있는 폴더 id(없으면 null), `scope` = 그 폴더 + 하위 폴더(`folderFilterScope`).
 */
import { useMemo } from "react";
import { useNotesStore } from "../stores/notes";
import { useSearchStore } from "../stores/search";
import { folderFilterScope } from "./folderScope";

export function useFolderFilter(): { id: string | null; scope: ReadonlySet<string> | null } {
  const raw = useSearchStore((s) => s.folderFilter);
  const folders = useNotesStore((s) => s.folders);
  return useMemo(() => {
    const scope = folderFilterScope(folders, raw);
    return { id: scope ? raw : null, scope };
  }, [folders, raw]);
}
