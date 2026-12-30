/** 줄 하나의 변화 — 섹션 고치기 미리보기(chat-answer-ui W3)가 전/후를 그린다. */
export type DiffLine = { op: "same" | "add" | "del"; text: string };

/** 양쪽 줄 상한 — 넘는 꼬리는 비교하지 않고 잘렸다고 알린다. ponytail: O(n·m) LCS 표, 400×400 = 16만 칸. 더 긴 섹션은 Myers 로. */
export const DIFF_MAX_LINES = 400;

/** 줄 단위 LCS diff. 같은 줄은 `same`, 지운 줄은 `del`(전), 넣은 줄은 `add`(후) — 바뀐 줄은 del 다음 add. */
export function lineDiff(before: string, after: string): { lines: DiffLine[]; truncated: boolean } {
  const a0 = before.split("\n");
  const b0 = after.split("\n");
  const truncated = a0.length > DIFF_MAX_LINES || b0.length > DIFF_MAX_LINES;
  const a = a0.slice(0, DIFF_MAX_LINES);
  const b = b0.slice(0, DIFF_MAX_LINES);
  const n = a.length;
  const m = b.length;
  // lcs[i][j] = a[i..], b[j..] 의 LCS 길이(한 줄 배열로).
  const w = m + 1;
  const lcs = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = a[i] === b[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push({ op: "same", text: a[i] });
      i++;
      j++;
    } else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) lines.push({ op: "del", text: a[i++] });
    else lines.push({ op: "add", text: b[j++] });
  }
  while (i < n) lines.push({ op: "del", text: a[i++] });
  while (j < m) lines.push({ op: "add", text: b[j++] });
  return { lines, truncated };
}
