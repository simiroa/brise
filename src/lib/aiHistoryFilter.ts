import { call } from "./invoke";

/**
 * 설정 › AI 프로필 › [기록 보기] → AI 히스토리 창을 이 프로필로 거른 호출 로그로 연다.
 * 히스토리 창은 별도 웹뷰라 인자를 URL 로 못 넘긴다(창 생성은 Rust 고정 URL). 같은 출처의 localStorage 를 우편함으로 쓴다 —
 * 이미 열려 있는 창은 `storage` 이벤트로, 새로 뜨는 창은 마운트 때 한 번 집어 간다. 집어 가면 지운다(한 번만 적용).
 */
const KEY = "brise.ai_history_profile";

export function requestHistoryProfile(id: string): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ id, at: Date.now() }));
  } catch {
    // silent-ok: 저장소를 못 쓰면(비공개 창 등) 필터 없이 창만 열린다.
  }
}

/** 대기 중인 요청을 꺼내며 지운다. 없으면 null. */
export function takeHistoryProfile(): string | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    localStorage.removeItem(KEY);
    const id = (JSON.parse(raw) as { id?: unknown }).id;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

/** 이 프로필의 기록 보기 — 요청을 남기고 히스토리 창을 연다(이미 있으면 앞으로). */
export async function openHistoryForProfile(id: string): Promise<void> {
  requestHistoryProfile(id);
  try {
    await call("ai_history_window_open", {});
  } catch {
    // call() 이 토스트를 띄웠다 — 창이 안 열렸으니 남은 요청을 거둔다.
    takeHistoryProfile();
  }
}

/** 창이 열려 있는 동안 새 요청을 받는다(다른 창이 localStorage 를 쓰면 storage 이벤트). 해제 함수를 돌려준다. */
export function subscribeHistoryProfile(cb: (id: string) => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY || !e.newValue) return;
    const id = takeHistoryProfile();
    if (id) cb(id);
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
