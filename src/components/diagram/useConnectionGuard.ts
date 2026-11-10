// xyflow 의 연결 끌기(`+` 핸들)는 pointerup 처리 도중 onConnectEnd 가 예외를 던지면 cancelConnection 을 건너뛴다 —
// 진행 중 연결선이 허공에 남고(오너 보고: "선만 둥둥 떠 있고 멈춤"), 연결 중엔 모든 노드 위에 투명 핸들이 덮여 있어
// 클릭이 전부 먹힌다. 그 상태가 남지 않게 마우스를 놓은 뒤·창이 포커스를 잃을 때·Esc 에 진행 중 연결이 있으면 취소한다.
import { useEffect } from "react";
import { useStoreApi } from "@xyflow/react";
import { reportFallback } from "../../lib/diag";

export function useConnectionGuard(): void {
  const store = useStoreApi();
  useEffect(() => {
    const sweep = (why: string) => {
      const { connection, cancelConnection } = store.getState();
      if (!connection.inProgress) return;
      cancelConnection();
      reportFallback("diagram", "connection_stuck_cancelled", why);
    };
    // mouseup/touchend: xyflow 자신의 정리가 끝난 뒤(다음 틱)에도 남아 있으면 갇힌 것이다.
    const afterUp = () => void setTimeout(() => sweep("pointerup"), 0);
    const onBlur = () => sweep("blur");
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") sweep("escape");
    };
    document.addEventListener("mouseup", afterUp);
    document.addEventListener("touchend", afterUp);
    window.addEventListener("blur", onBlur);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mouseup", afterUp);
      document.removeEventListener("touchend", afterUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("keydown", onKey);
    };
  }, [store]);
}
