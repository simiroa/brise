/**
 * "일정이 바뀌었다" 신호 — 하루 타임라인(브리프·달력 우측 패널·사이드바 달력)과 브리프 카드가 다시 읽는 한 길
 * (PLAN-2026-10-19 §2.4 ④ → PLAN-2026-11-25 W4).
 *
 * 신호의 출처 셋이 전부 여기로 모인다:
 *  ① 이 창의 노트 변경 — `bumpNoteQueryVersion`(달력 쓰기·트리 재적재). **모듈이 로드될 때 한 번** 붙는다: 마운트된 축이 하나도 없어도
 *    캐시가 낡지 않고, 어느 화면(달력·사이드바)을 먼저 열든 브리프 없이 갱신된다.
 *  ② 독립 브리핑 창의 `remote-note-write`(출처 무관) — BriefingWindowApp 이 `bumpScheduleVersion` 을 부른다.
 *  ③ 반복 루틴 변경 — 이 창의 `bumpTimelineRoutineVersion` + 다른 창(설정)의 Tauri 이벤트.
 *
 * 하는 일은 둘뿐: 창 단위 요청 캐시의 일정·알림 항목을 버리고(cal:·od:, 루틴이면 rt:), 구독자에게 알린다.
 * 구독자(일정·알림 훅)는 **같은 대상의 재조회**(reload)로 받는다 — 화면이 로딩으로 깜빡이지 않고,
 * 새 배열이 와서 축의 plan 이 바뀌어야 TimeAxis 가 낙관적 미리보기를 버린다(DayAxis.tsx 의 [timed] effect).
 * 숨은 화면(BriefActiveContext=false)은 재조회하지 않고 다시 보일 때 한 번 맞춘다(useLoad).
 *
 * 연속 쓰기(맞닿은 이웃이 같이 움직이는 연동 이동은 행 여럿을 쓴다)는 COALESCE_MS 창 안에서 한 번으로 합친다. ① 은 noteQuery 가
 * 이미 250ms 로 합친 뒤라 바로 알린다.
 */
import { useSyncExternalStore } from "react";
import { subscribeNoteQueryVersion } from "../lib/noteQuery";
import { subscribeTimelineRoutines, TIMELINE_ROUTINES_EVENT } from "../lib/timelineRoutines";
import { listenMany } from "../lib/tauriListen";
import { invalidate } from "./requestCache";

export const SCHEDULE_COALESCE_MS = 200;

let version = 0;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;

function invalidateSchedule(): void {
  invalidate("cal:");
  invalidate("od:");
}

function notify(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  version++;
  for (const l of [...listeners]) l();
}

/** 캐시는 즉시 버리고, 알림은 짧은 창으로 합친다. */
export function bumpScheduleVersion(): void {
  invalidateSchedule();
  if (!timer) timer = setTimeout(notify, SCHEDULE_COALESCE_MS);
}

function onRoutinesChanged(): void {
  invalidate("rt:");
  notify();
}

subscribeNoteQueryVersion(() => {
  invalidateSchedule();
  notify();
});
subscribeTimelineRoutines(onRoutinesChanged);

// 다른 창(설정)의 루틴 변경 — 보고 있는 축이 있는 동안만 듣는다. 없는 동안의 변경은 창 포커스가 rt: 를 비운다(requestCache).
let unlistenRoutines: (() => void) | null = null;

function subscribe(l: () => void): () => void {
  listeners.add(l);
  unlistenRoutines ??= listenMany([[TIMELINE_ROUTINES_EVENT, onRoutinesChanged]]);
  return () => {
    listeners.delete(l);
    if (listeners.size > 0) return;
    unlistenRoutines?.();
    unlistenRoutines = null;
  };
}

/** 바뀔 때마다 새 숫자 — 훅이 effect deps 에 넣고 "첫 값이 아니면 reload" 로 쓴다. */
export function useScheduleVersion(): number {
  return useSyncExternalStore(subscribe, () => version);
}

/** 테스트 간 오염 방지. */
export function resetScheduleVersion(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  version = 0;
  listeners.clear();
  unlistenRoutines?.();
  unlistenRoutines = null;
}
