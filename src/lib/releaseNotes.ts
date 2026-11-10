/**
 * 업데이트 변경 로그 보관(`release_notes_pending`, 기기 전역 설정 키 — Rust 검증과 같은 모양).
 * 업데이터는 "새 버전"의 notes 만 주므로, 설치 직전에 버전과 함께 저장해 두었다가 재시작한 첫 브리프가
 * "이번 버전에서 바뀐 것"으로 보여 준다(PLAN-2026-11-08-brief-window-design-feedback §8.5).
 */
export const RELEASE_NOTES_MAX = 8000;

export interface PendingReleaseNotes {
  version: string;
  notes: string;
}

/** 저장용 JSON 문자열. 버전이 비었거나 notes 가 없으면 ""(저장 안 함). */
export function encodeReleaseNotes(version: string, notes: string | null | undefined): string {
  const body = (notes ?? "").trim().slice(0, RELEASE_NOTES_MAX);
  if (!version || !body) return "";
  return JSON.stringify({ version, notes: body });
}

/** 저장값 읽기 — 모양이 틀리면 null(낡은·손상 값은 없는 것과 같다). */
export function parseReleaseNotes(raw: string): PendingReleaseNotes | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { version?: unknown; notes?: unknown };
    return typeof v.version === "string" && v.version && typeof v.notes === "string" && v.notes
      ? { version: v.version, notes: v.notes }
      : null;
  } catch {
    // silent-ok: 손상된 값은 "없음"으로 읽는다 — 브리프가 구역을 안 그리고 다음 [확인]/업데이트가 덮는다.
    return null;
  }
}
