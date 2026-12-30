// 세컨드 브레인 실모델 시험(live_pack) 결과 비교 표 — node scripts/automation-eval/brain-compare.mjs <전.json> <후.json> …
// 입력 = .eval/brain-live/pack<접미사>.json (src-tauri/tests/brain_multiangle.rs 머리말 참고). 네트워크를 부르지 않는다.
import { readFileSync } from "node:fs";
import { basename } from "node:path";

export function summarize(r) {
  const cls = r.calls.filter((c) => c.kind === "classify");
  const sum = (k) => cls.reduce((a, c) => a + (c[k] ?? 0), 0);
  const folders = r.notes.filter((n) => n.want_folder.length);
  const dated = r.notes.filter((n) => n.want_date !== "none" && n.want_date !== "");
  const plain = r.notes.filter((n) => n.want_date === "none");
  return {
    "분류 호출": String(cls.length),
    "위키 호출": String(r.calls.length - cls.length),
    "분류 입력 토큰": String(sum("in")),
    "분류 출력 토큰": String(sum("out")),
    "분류 시간(초)": (sum("ms") / 1000).toFixed(1),
    "폴더 정답": `${folders.filter((n) => n.want_folder.includes(n.folder)).length}/${folders.length}`,
    "날짜 정답": `${dated.filter((n) => n.date === n.want_date).length}/${dated.length}`,
    "지어낸 날짜": `${plain.filter((n) => n.date !== "none").length}/${plain.length}`,
  };
}

const files = process.argv.slice(2);
if (files.length) {
  const cols = files.map((f) => [basename(f, ".json"), summarize(JSON.parse(readFileSync(f, "utf8")))]);
  console.log(`| | ${cols.map(([n]) => n).join(" | ")} |\n|---|${cols.map(() => "---|").join("")}`);
  for (const k of Object.keys(cols[0][1])) console.log(`| ${k} | ${cols.map(([, s]) => s[k]).join(" | ")} |`);
}
