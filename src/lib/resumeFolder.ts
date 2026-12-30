// 이어서 보기(W3)의 고른 폴더 — 이 기기·노트북별 보기 취향이라 설정 키가 아니라 localStorage 에 둔다(firstSnow·QuoteLine 과 같은 자리).
// 브리핑 카드와 세컨드 브레인 첫 시작(W5)이 같은 키를 쓴다.
const keyOf = (ws: string | null) => `brise.resumeFolder:${ws ?? ""}`;

export function readResumeFolder(ws: string | null): string {
  try {
    return localStorage.getItem(keyOf(ws)) ?? "";
  } catch {
    return ""; // silent-ok: 저장소를 못 읽으면 폴더를 다시 고르면 된다.
  }
}

export function writeResumeFolder(ws: string | null, id: string): void {
  try {
    localStorage.setItem(keyOf(ws), id);
  } catch {
    // silent-ok: 저장 실패 — 다음에 열 때 다시 고른다.
  }
}
