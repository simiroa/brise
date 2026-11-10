import { useEffect } from "react";
import { flushAll, registerFlush } from "../lib/invoke";
import { useNotesStore } from "./notes";

/** 창이 닫힐 때 충돌 게이트에 쥔 본문을 사본 섹션으로 남긴다 — 본 창과 분리 창이 각자 자기 게이트를 가진다.
 *  먼저 나머지 flush 를 끝내 마지막 편집까지 게이트에 모은다. 안쪽 flushAll 은 reason 이 없어 이 콜백이 재귀하지 않는다. */
export function useConflictCloseGuard(): void {
  useEffect(() => {
    const unregister = registerFlush(async (reason) => {
      if (reason !== "close") return;
      await flushAll();
      await useNotesStore.getState().preserveConflictOnClose();
    });
    return () => {
      unregister();
    };
  }, []);
}
