/**
 * 앱 아이콘 길게 누르기 바로가기·빠른 설정 타일 → 새 노트 쓰기(셸 mobile-shell MainActivity 의 QUICK 인텐트).
 * 첫 실행(페이지가 아직 없음)은 주소의 `?quick=` 로, 이미 떠 있으면 `brise-quick` 이벤트로 온다. 주소 값은 읽자마자 지운다(새로고침이 되살리지 않게).
 */
import { useEffect, useRef } from "react";

export type QuickKind = "note" | "voice";
export const QUICK_EVENT = "brise-quick";
const KINDS: readonly string[] = ["note", "voice"];
const asKind = (v: unknown): QuickKind | null => (typeof v === "string" && KINDS.includes(v) ? (v as QuickKind) : null);

/** 주소의 quick 값을 한 번 꺼내고 주소에서 지운다. */
export function takeQuickFromUrl(): QuickKind | null {
  if (typeof window === "undefined") return null;
  const u = new URL(window.location.href);
  const k = asKind(u.searchParams.get("quick"));
  if (u.searchParams.has("quick")) {
    u.searchParams.delete("quick");
    window.history.replaceState(window.history.state, "", u.pathname + u.search + u.hash);
  }
  return k;
}

export function useQuickAction(enabled: boolean, onKind: (k: QuickKind) => void): void {
  const cb = useRef(onKind);
  cb.current = onKind;
  const booted = useRef(false);
  useEffect(() => {
    if (!enabled) return;
    if (!booted.current) {
      booted.current = true;
      const k = takeQuickFromUrl();
      if (k) cb.current(k);
    }
    const on = (e: Event) => {
      const k = asKind((e as CustomEvent).detail);
      if (k) cb.current(k);
    };
    window.addEventListener(QUICK_EVENT, on);
    return () => window.removeEventListener(QUICK_EVENT, on);
  }, [enabled]);
}
