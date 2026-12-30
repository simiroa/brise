/**
 * 대시보드 폴더 필터의 읽는 지점(W11) — 달력·타임라인·지역·관계·칸반이 `useSearchStore.folderFilter` 를 직접 읽지 않고 이걸 쓴다.
 * `id` = 목록에 실제로 있는 폴더 id(없으면 null), `scope` = 그 폴더 + 하위 폴더(`folderFilterScope`).
 * `exclude` 면 scope 는 여집합(filter-axes W6) — 범위를 비교하는 곳은 무변경, id 를 키로 쓰는 곳만 exclude 도 같이 본다.
 */
import { useMemo } from "react";
import { useNotesStore } from "../stores/notes";
import { useSearchStore } from "../stores/search";
import { folderFilterScope } from "./folderScope";

export function useFolderFilter(): { id: string | null; exclude: boolean; scope: ReadonlySet<string> | null } {
  const raw = useSearchStore((s) => s.folderFilter);
  const exclude = useSearchStore((s) => s.folderFilterExclude);
  const folders = useNotesStore((s) => s.folders);
  return useMemo(() => {
    const scope = folderFilterScope(folders, raw, exclude);
    return { id: scope ? raw : null, exclude: !!scope && exclude, scope };
  }, [folders, raw, exclude]);
}
