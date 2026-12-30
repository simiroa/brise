// 노트마다 마지막으로 본 섹션 id 를 이 기기의 localStorage 에만 보관한다(Q3, 동기화·내보내기 대상 아님).
const KEY = "brise.lastSection";
export const LAST_SECTION_CAP = 500;

function parseRaw(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(
        ([k, v]) => typeof k === "string" && k.length > 0 && typeof v === "string" && v.length > 0,
      ),
    ) as Record<string, string>;
  } catch {
    return {}; // silent-ok: 저장된 마지막 섹션 기록이 깨졌으면 빈 상태로 시작한다.
  }
}

let cachedRaw: string | null | undefined = undefined;
let cachedMap: Record<string, string> = {};

function loadMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === cachedRaw) return cachedMap;
    cachedRaw = raw;
    cachedMap = parseRaw(raw);
    return cachedMap;
  } catch {
    return cachedMap; // silent-ok: 저장소가 막혔으면 메모리 사본을 쓴다.
  }
}

function persist(nextMap: Record<string, string>): void {
  const keys = Object.keys(nextMap);
  if (keys.length > LAST_SECTION_CAP) {
    for (const k of keys.slice(0, keys.length - LAST_SECTION_CAP)) delete nextMap[k]; // 오래된 기록부터 정리
  }
  cachedMap = nextMap;
  const json = JSON.stringify(nextMap);
  try {
    localStorage.setItem(KEY, json);
    cachedRaw = json;
  } catch {
    // silent-ok: 저장소가 막힌 환경 — 이번 실행 동안만 기억한다.
  }
}

export function getLastSection(noteId: string | null | undefined): string | null {
  if (!noteId || noteId === "__draft__") return null;
  return loadMap()[noteId] ?? null;
}

export function setLastSection(
  noteId: string | null | undefined,
  sectionId: string | null | undefined,
): void {
  if (!noteId || !sectionId || noteId === "__draft__" || sectionId === "draft_sec") return;
  const cur = loadMap();
  const keys = Object.keys(cur);
  if (cur[noteId] === sectionId && keys[keys.length - 1] === noteId) return;
  const next = { ...cur };
  delete next[noteId]; // 최근에 본 노트를 뒤로(LRU)
  next[noteId] = sectionId;
  persist(next);
}

/** 노트를 처음 열 때 보여줄 섹션: 마지막으로 본 섹션(존재·미분리일 때) → 맨 뒤 섹션 폴백. */
export function pickInitialSection<T extends { id: string }>(
  noteId: string | null | undefined,
  sections: readonly T[],
  isDetached?: (sectionId: string) => boolean,
): T | undefined {
  if (!sections.length) return undefined;
  const savedId = getLastSection(noteId);
  if (savedId && !isDetached?.(savedId)) {
    const hit = sections.find((s) => s.id === savedId);
    if (hit) return hit;
  }
  return sections[sections.length - 1];
}

/** 테스트용 — localStorage 변경 뒤 메모리 캐시를 다시 채워 재시작을 흉내낸다. */
export function reloadLastSectionFromStorage(): void {
  cachedRaw = undefined;
  cachedMap = {};
  loadMap();
}
