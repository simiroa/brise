/**
 * 폴더 필터(고급 필터 모달의 폴더 구역, PLAN-2026-11-08-brief-tab W6·W9)의 순수 계산 — 폴더 트리 행.
 * 폴더는 평면 목록(`useNotesStore.folders`)에 `parent_id` 만 있어서 트리로 펴는 일을 여기서 한 번 한다.
 */
import type { Folder } from "../../lib/commands.gen";

export interface FolderRow {
  folder: Folder;
  depth: number;
}

/**
 * 폴더를 부모 → 자식 순서의 평면 행으로 편다(형제는 `position` 순, 목록에서의 원래 순서가 동률을 깬다).
 * 부모가 목록에 없는 폴더(다른 노트북·삭제)는 최상위로 올린다. 순환 참조가 있어도 한 번씩만 방문해 끝나고, 폴더가 사라지지 않는다.
 */
export function folderTreeRows(folders: readonly Folder[]): FolderRow[] {
  const ids = new Set(folders.map((f) => f.id));
  const byParent = new Map<string | null, Folder[]>();
  folders.forEach((f) => {
    const parent = f.parent_id && ids.has(f.parent_id) && f.parent_id !== f.id ? f.parent_id : null;
    const list = byParent.get(parent) ?? [];
    list.push(f);
    byParent.set(parent, list);
  });
  const order = new Map(folders.map((f, i) => [f.id, i]));
  const sorted = (list: Folder[]) => [...list].sort((a, b) => a.position - b.position || (order.get(a.id)! - order.get(b.id)!));
  const out: FolderRow[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    for (const f of sorted(byParent.get(parent) ?? [])) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      out.push({ folder: f, depth });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  // 순환 참조로 최상위에 닿지 못한 폴더도 숨기지 않는다 — 남은 것을 최상위로 올려 한 번씩만 낸다.
  for (const f of sorted([...folders])) {
    if (seen.has(f.id)) continue;
    seen.add(f.id);
    out.push({ folder: f, depth: 0 });
    walk(f.id, 1);
  }
  return out;
}
