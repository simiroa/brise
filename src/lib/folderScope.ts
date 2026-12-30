/**
 * 사용자가 고른 폴더 범위 = 고른 폴더 + 하위 폴더(PLAN-2026-10-29-subfolders 0-6). 서버 쪽 짝은 `folders::with_children`
 * (`note_query` 의 `include_children`). 트리 적재(useFolderWindows·useTreeLoadMore)는 폴더마다 자기 노트만 읽으므로 이 함수를 쓰지 않는다.
 */
import type { Folder } from "./commands.gen";
import { t } from "../i18n/t";

export const DEFAULT_INBOX_NAME = "Inbox";

/**
 * 폴더 화면 표시 이름 한 곳(QA2 B4) — DB 에 저장된 기본 이름("Inbox") 그대로인 원천/미분류 폴더만
 * 화면에서 현재 언어의 "정리 전"(Unsorted / À trier)으로 보인다. 사용자가 고친 이름은 그대로 존중한다.
 */
export function folderDisplayName(
  folder: { id?: string; name: string; auto_role?: string | null } | null | undefined,
  inboxId?: string | null
): string {
  if (!folder) return "";
  if (
    folder.name === DEFAULT_INBOX_NAME &&
    (folder.auto_role === "source" || (inboxId != null ? folder.id === inboxId : true))
  ) {
    return t("tree.inbox");
  }
  return folder.name;
}

type FolderRef = Pick<Folder, "id" | "parent_id"> & Partial<Pick<Folder, "auto_role" | "brain_bundle">>;

/** 묶음 안 골격 폴더의 역할 — 서버 `folders::BUNDLE_ROLES` 와 같다(자료·기록·위키 + 성격 작업·지침·보관, PLAN-2026-11-18-brain-methods M2). */
const BRAIN_LOCKED_ROLES: readonly (string | null | undefined)[] = ["material", "record", "wiki", "work", "guide", "archive"];

/** 묶음 안 골격 폴더 중 하위 폴더를 받는 것(작업·자료) — 서버 `guard_brain_bundle` 과 같은 규칙. */
export function acceptsBundleSubfolders(folders: readonly FolderRef[], f: FolderRef | undefined): boolean {
  return !!f?.parent_id && (f.auto_role === "work" || f.auto_role === "material") && !!folders.find((x) => x.id === f.parent_id)?.brain_bundle;
}

/** 골격 폴더 역할인가 — 세컨드 브레인 묶음 폴더 안에 들어갈 수 있는 폴더(그 하위 폴더는 작업·자료 폴더 밑의 일반 폴더). */
export function isBrainRoleFolder(f: FolderRef): boolean {
  return BRAIN_LOCKED_ROLES.includes(f.auto_role);
}

/**
 * 묶음 잠금(PLAN-2026-10-29-subfolders 0-10) — 묶음 폴더 안의 자료·기록·위키는 밖으로 못 나간다(안에서 순서만 바꾼다). 서버 쪽 짝은
 * `folders::guard_brain_bundle`(create·set_parent·move_to 가 모두 지난다) — 화면은 같은 규칙으로 메뉴·드래그를 숨길 뿐이다.
 */
export function isBrainLocked(folders: readonly FolderRef[], id: string): boolean {
  const f = folders.find((x) => x.id === id);
  if (!f?.parent_id || !isBrainRoleFolder(f)) return false;
  return !!folders.find((x) => x.id === f.parent_id)?.brain_bundle;
}

type ExclusionRef = Pick<Folder, "ai_excluded" | "search_excluded"> &
  Partial<Pick<Folder, "effective_ai_excluded" | "effective_search_excluded">>;

/** 유효 AI 제외(자기 OR 부모) — Rust 가 접어 보낸 값을 읽는다. 상속을 여기서 다시 계산하지 않는다(옛 픽스처처럼 값이 없으면 자기 칸). */
export function isAiExcluded(f: ExclusionRef): boolean {
  return f.effective_ai_excluded ?? f.ai_excluded;
}

export function isSearchExcluded(f: ExclusionRef): boolean {
  return f.effective_search_excluded ?? f.search_excluded;
}

/** 유효 AI 제외 노트를 뺀다 — 프롬프트를 프런트가 짜는 경로·일괄 AI 정리처럼 노트를 모아 AI 로 넘기는 곳이 모두 지난다. */
export function dropAiExcluded<N extends { folder_id: string }>(folders: readonly (ExclusionRef & Pick<Folder, "id">)[], notes: readonly N[]): N[] {
  const excluded = new Set(folders.filter(isAiExcluded).map((f) => f.id));
  return excluded.size === 0 ? [...notes] : notes.filter((n) => !excluded.has(n.folder_id));
}

/**
 * 폴더를 **고르는** 목록 — 받은편지함(미분류)은 목적지·상위 후보가 아니라 뺀다(노트를 미분류로 옮기는 경로는 노출하지 않는다).
 * `exceptId` = 지금 있는 폴더처럼 같이 빼는 하나. 컨텍스트 메뉴·트리·선택 바·모바일 트리/AI 시트·타임라인 이동 메뉴가 모두 이 한 곳을 지난다.
 */
export function pickableFolders<T extends { id: string }>(folders: readonly T[], inboxId: string | null | undefined, exceptId?: string | null): T[] {
  return folders.filter((f) => f.id !== inboxId && f.id !== exceptId);
}

/** 폴더 이름 한 곳 — 목록에 없거나 이름이 비면 `fallback`(없으면 빈 글자). 호출처마다 `?.name ?? id`·`|| 번역문` 으로 갈리던 것. */
export function folderLabel(
  folders: readonly { id: string; name: string; auto_role?: string | null }[],
  id: string | null | undefined,
  fallback = "",
  inboxId?: string | null
): string {
  const f = id ? folders.find((x) => x.id === id) : undefined;
  return (f ? folderDisplayName(f, inboxId) : "") || fallback;
}

/** `id` 와 그 하위 폴더의 id — 묶음 안은 깊이 2(V128)라 손주까지. */
export function folderScopeIds(folders: readonly FolderRef[], id: string): string[] {
  const kids = folders.filter((f) => f.parent_id === id).map((f) => f.id);
  return [id, ...kids.flatMap((k) => [k, ...folders.filter((f) => f.parent_id === k).map((f) => f.id)])];
}

/**
 * 대시보드 폴더 필터(`useSearchStore.folderFilter`)의 범위 — 고른 폴더 + 하위 폴더. null = 필터 없음, **목록에 없는 낡은 id(삭제·다른 노트북)도 null** —
 * 낡은 id 가 다섯 탭을 조용히 비우는 일이 없게 읽는 지점이 한 곳에서 거른다. 달력·타임라인·지역·관계·칸반이 모두 이 범위로 비교한다(W11 §4: 지도만 하위 폴더를 포함하던 불일치 해소).
 */
export function folderFilterScope(folders: readonly FolderRef[], id: string | null, exclude = false): ReadonlySet<string> | null {
  if (!id || !folders.some((f) => f.id === id)) return null;
  const picked = new Set(folderScopeIds(folders, id));
  // 제외(filter-axes W6) = 여집합 — 소비처는 `scope.has(...)` 그대로다.
  // ponytail: 여집합은 스토어에 실린 폴더 목록 기준이다. 목록에 없는 폴더의 노트는 제외 모드에서 빠진다(지금은 모든 폴더가 실린다).
  return exclude ? new Set(folders.filter((f) => !picked.has(f.id)).map((f) => f.id)) : picked;
}

/** 접힌 부모가 보여 줄 노트 수 — 자기 + 하위 폴더. `Folder.note_count` 는 폴더 자기 노트만 센다(전체 합 `totalNotes` 가 이중 계산되지 않게). */
export function folderNoteCountWithChildren(folders: readonly (FolderRef & Pick<Folder, "note_count">)[], id: string): number {
  const scope = new Set(folderScopeIds(folders, id));
  return folders.filter((f) => scope.has(f.id)).reduce((n, f) => n + (f.note_count ?? 0), 0);
}

/** 부모가 앞, 그 하위 폴더가 바로 뒤. 부모를 못 찾는 하위 폴더(예: 부모가 미분류라 목록에서 빠짐)는 최상위로 본다. 입력 순서를 지킨다. */
export function nestedFolderOrder<T extends FolderRef>(folders: readonly T[]): T[] {
  const ids = new Set(folders.map((f) => f.id));
  const isChild = (f: T) => !!f.parent_id && ids.has(f.parent_id);
  const out: T[] = [];
  for (const f of folders) {
    if (isChild(f)) continue;
    out.push(f);
    for (const c of folders.filter((c) => c.parent_id === f.id)) out.push(c, ...folders.filter((g) => g.parent_id === c.id));
  }
  return out;
}

/** 목록에서 하위 폴더는 "부모 / 자식" 으로 쓴다 — 노트 이동 대상처럼 폴더를 평평하게 늘어놓는 곳에서 어느 부모 밑인지 읽히게. */
export function folderPathLabel(
  folders: readonly (FolderRef & Pick<Folder, "name">)[],
  id: string,
  inboxId?: string | null
): string {
  const f = folders.find((x) => x.id === id);
  if (!f) return "";
  const p = f.parent_id ? folders.find((x) => x.id === f.parent_id) : undefined;
  const g = p?.parent_id ? folders.find((x) => x.id === p.parent_id) : undefined;
  return [g, p, f].map((x) => folderDisplayName(x, inboxId)).filter(Boolean).join(" / ");
}

/**
 * "상위 폴더" 로 고를 수 있는 폴더(깊이 1 — PLAN-2026-10-29-subfolders 0-1). 후보는 최상위 폴더뿐이고, 자기 자신은 뺀다.
 * 하위 폴더를 가진 폴더는 남의 하위 폴더가 될 수 없으므로 후보가 없다(DB 트리거 ④). `excludeIds` = 미분류처럼 목록에서 일부러 빼는 폴더.
 * `folderId` 가 없으면(새 폴더) 자식이 없는 셈이다.
 */
export function parentCandidates<T extends FolderRef>(
  folders: readonly T[],
  opts: { folderId?: string; excludeIds?: readonly (string | null | undefined)[] } = {}
): T[] {
  const { folderId, excludeIds = [] } = opts;
  if (folderId && (folders.some((f) => f.parent_id === folderId) || isBrainLocked(folders, folderId))) return [];
  // 묶음 폴더는 일반 폴더의 상위 후보가 아니다(잠금 0-10 — 골격 폴더만 들어가고, 그건 켜기·방식 적용이 넣는다).
  // 묶음 안 작업·자료 폴더는 상위 후보다(깊이 2, M2) — 역할 있는 폴더는 들어갈 수 없다.
  const self = folderId ? folders.find((f) => f.id === folderId) : undefined;
  return folders.filter(
    (f) =>
      f.id !== folderId &&
      !excludeIds.includes(f.id) &&
      ((!f.parent_id && !f.brain_bundle) || (!self?.auto_role && acceptsBundleSubfolders(folders, f))),
  );
}
