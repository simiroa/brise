import type { ReactNode } from "react";

/**
 * 오류 한 줄 — role="alert" + --danger + --text-sm 한 벌(감사 2026-11-09 D7). 인라인으로 다시 쓰지 않는다.
 * **클라이언트 검증 문구만** — `call()` 실패는 이미 토스트가 떴으므로 여기 다시 쓰지 않는다(같은 오류가 두 번 보이던 것을 고쳤다).
 */
export function FormError({ children, id, "data-testid": testId }: { children: ReactNode; id?: string; "data-testid"?: string }) {
  return (
    <div role="alert" id={id} data-testid={testId} style={{ margin: 0, color: "var(--danger)", fontSize: "var(--text-sm)" }}>
      {children}
    </div>
  );
}
