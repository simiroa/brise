import { emit } from "@tauri-apps/api/event";

/**
 * 타임라인 루틴(설정 > 달력, `TimelineRoutineSection.tsx`) 변경 신호 — 루틴은 노트가 아니라 `noteQuery.ts` 의 신호를 빌리지 않는다
 * (빌리면 노트 변경마다 루틴까지 다시 읽는다). 시간축 쪽 구독은 `src/briefing/scheduleVersion.ts` 한 곳이다(rt: 캐시 무효화 + 재조회).
 *
 * 설정은 별도 OS 창이라 모듈 신호가 본 창에 닿지 않는다 — 같은 변경을 Tauri 이벤트로도 낸다(설정 창 → 본 창·브리핑 창).
 */
export const TIMELINE_ROUTINES_EVENT = "timeline-routines-changed";

const listeners = new Set<() => void>();

export function bumpTimelineRoutineVersion(): void {
  for (const l of listeners) l();
  void emit(TIMELINE_ROUTINES_EVENT).catch(() => {}); // silent-ok: Tauri 밖(테스트·브라우저)엔 이벤트 버스가 없다 — 창 포커스 때 다시 읽는다
}

export function subscribeTimelineRoutines(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}
