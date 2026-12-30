import { reportFallback } from "../lib/diag";
import { emitNotice } from "../lib/invoke";

/**
 * 화면 이동처럼 `void` 로 부르는 비동기 동작의 한 입구 — 같은 key 가 도는 중이면 버리고(연타), 실패는 새지 않게
 * 기록하고 notice 가 있으면 알린다. reject 하지 않는다.
 */
export async function runGuarded(busy: Set<string>, key: string, fn: () => Promise<unknown>, notice?: string): Promise<void> {
  if (busy.has(key)) return;
  busy.add(key);
  try {
    await fn();
  } catch (e) {
    // key 의 ":" 뒤(노트 id 등)는 진단 코드에 넣지 않는다.
    reportFallback("mobile-nav", `${key.split(":")[0]}_failed`, e instanceof Error ? e.message.slice(0, 60) : "error");
    if (notice) emitNotice(notice);
  } finally {
    busy.delete(key);
  }
}
