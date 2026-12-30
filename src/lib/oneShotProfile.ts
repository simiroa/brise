/**
 * 한도 실패 줄의 [다른 프로필로 다시] — 다음 AI 호출 **한 건**만 이 프로필로 보낸다(저장된 설정은 안 바뀐다).
 * 결과 게이트의 재시도가 generate 를 다시 돌 때 첫 `aiProfileArgs`(stores/ai.ts)가 `takeOneShotProfile` 로 집어 간다.
 * stores/ai 를 끌고 오지 않도록 따로 둔 작은 모듈이다(패널이 이 값만 쓰려고 스토어 그래프를 import 하지 않게).
 */
let armed: string | null = null;

export function armOneShotProfile(id: string): void {
  armed = id || null;
}

export function takeOneShotProfile(): string | null {
  const id = armed;
  armed = null;
  return id;
}

/** 걸어 둔 값을 비운다 — 재시도가 끝났거나 실패했을 때(첫 호출이 못 집어 갔어도 다음 무관한 호출로 새지 않게). */
export function clearOneShotProfile(): void {
  armed = null;
}
