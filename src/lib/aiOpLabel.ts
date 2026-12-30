/** AI 호출의 기능 id(`op`·사용량의 `feature`) → 사람이 읽는 이름. 호출 로그 탭과 프로필 사용량이 같은 규칙을 쓴다(둘째 표를 만들지 않는다). */
export function formatOp(op: string | undefined): string {
  if (!op) return "—";
  return op.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
