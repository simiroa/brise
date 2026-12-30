#!/usr/bin/env node
/**
 * AI 관문 우회 래칫 — docs/PLAN-2026-11-14-ai-gateway.md W0.
 *
 * `repo/ai/` 밖(테스트·eval 제외)에서 관문 단계를 손으로 반복하는 호출을 **파일×패턴별로 센다.**
 * 늘면 실패, 줄면 `--update` 를 권한다(check-silent-catch 와 같은 방식). 관문(W2~W3)이 호출부를 흡수하면
 * 허용 목록이 0 으로 수렴하고, 마지막엔 전송기 생성자가 `pub(in crate::repo::ai)` 가 되어 컴파일러가 대신 막는다.
 *
 * 하나 더(레드팀 P1, AUDIT-2026-11-30): `ai_excluded=0`(자기 칸)마다 상속 술어 `not_excluded_by_parent!` 짝이 없는 수 — `ai-excluded-self-only`.
 *
 * 세지 않는 것: `repo/ai/` 아래 전부, `//` 주석 줄, 첫 `#[cfg(test)]` 이후(테스트 모듈), `*_eval.rs`·`*_scenarios.rs`·`*_tests.rs`.
 * 쓰기: node scripts/check-ai-gateway.mjs --update   (스냅샷 다시 쓰기)
 * 옵션: --root <dir> --baseline <file>  (테스트용)
 */
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const ROOT = opt("--root", "src-tauri/src");
const BASELINE = opt("--baseline", "scripts/check-ai-gateway.allow.json");
const UPDATE = args.includes("--update");

const PATTERNS = {
  "transport-new": /\bReal(?:Text|Vision|Translate|Audio)Transport::(?:new|background)\b/g,
  // 전송기 공장은 판정 증표(`Admitted`)의 메서드뿐이다 — 옛 `Gateway::text*` 정적 공장이 되살아나면 실패(컴파일러 봉인의 이중 방어).
  "gateway-factory": /\bGateway::(?:text|text_with|text_db|vision_db|translate_db|audio)\b/g,
  // 필드 없는 unit struct 였던 시절의 `&ai::RealAudioTransport` 같은 맨 값 — `repo/ai` 밖에서는 이름조차 나오지 않는다.
  "audio-transport": /\bRealAudioTransport\b/g,
  // 노트북 맥락은 판정(관문 5단계)을 거쳐야 싣는다 — 직접 부르는 곳은 판정을 이미 지난 챗(pet.rs)·분류(run.rs)·위키(wiki.rs)뿐 — 관문(gateway.rs)은 repo/ai 라 세지 않는다(W5). 새 직접 호출은 실패.
  "prompt-block": /\bnotebook_context::prompt_block\s*\(/g,
  // G5(PLAN-2026-11-17 W5): 호출자가 ai_enabled 를 넣는 bool 판정 — 새 호출처는 대상 노트북을 관문이 읽는 `check_privacy_in`.
  "check-privacy": /\bcheck_privacy\s*\(/g,
  // 자체 웹 검색은 관문 증표를 받는다 — 직접 부르는 곳이 늘면 안 된다.
  "native-web-search": /\bnative_web_search\s*\(/g,
  // 자격을 관문 밖에서 읽는 곳(`read_ai_creds*`) — 판정 없이 자격을 다루는 길이 늘지 않게.
  "read-ai-creds": /\bread_ai_creds\w*\s*\(/g,
  // 한도 읽기는 관문 4단계 — 손으로 한도를 보는 곳이 늘지 않게.
  "budget-cap": /\bbudget::(?:cap|used_today)\s*\(/g,
  "eval-transport": /\bGateway::eval_(?:text|vision)\b/g, // 평가 하네스 전용 — 운영 코드에서 쓰면 안 된다(W3: 생성자는 컴파일러가 봉인)
  "budget-record": /\bbudget::record(?:_as)?\s*\(/g, // 기록은 Gateway::settled 만(W3)
  "privacy-gate": /\bprivacy_gate_ok\s*\(/g,
  "record-usage": /\brecord_usage\s*\(/g,
  "call-cap-read": /"brain_daily_call_cap"/g,
};

const posix = (p) => p.split("\\").join("/");
const skipFile = (p) => /(_eval|_scenarios|_tests?)\.rs$/.test(p) || p.includes("/repo/ai/") || p.endsWith("/repo/ai.rs");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = posix(join(dir, name));
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".rs") && !skipFile("/" + p.replace(/^.*?src-tauri\/src\//, ""))) out.push(p);
  }
  return out;
}

function countFile(text) {
  // 인라인 테스트 모듈(`#[cfg(test)] mod x {` … 닫는 중괄호)만 건너뛴다. `mod x;`·함수·use 에 붙은 cfg(test) 는 본문이다.
  // ponytail: 중괄호를 문자열·문자 리터럴 무시하고 센다 — 어긋나면 허용 목록 갱신 때 눈에 띈다.
  const lines = text.split("\n");
  const keep = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*#\[cfg\(test\)\]/.test(lines[i])) {
      let j = i + 1;
      while (j < lines.length && (!lines[j].trim() || /^\s*#\[/.test(lines[j]))) j++;
      if (/^\s*(pub(\([^)]*\))?\s+)?mod\s+\w+\s*\{/.test(lines[j] ?? "")) {
        let depth = 0;
        for (; j < lines.length; j++) {
          for (const ch of lines[j]) depth += ch === "{" ? 1 : ch === "}" ? -1 : 0;
          if (depth <= 0) break;
        }
        i = j;
        continue;
      }
    }
    if (!/^\s*\/\//.test(lines[i])) keep.push(lines[i]);
  }
  const body = keep.join("\n");
  const res = {};
  for (const [k, re] of Object.entries(PATTERNS)) {
    const n = (body.match(re) ?? []).length;
    if (n) res[k] = n;
  }
  // 레드팀 P1(AUDIT-2026-11-30): AI 가 읽는 SQL 이 폴더의 **자기** 제외 칸만 보면 부모에 건 제외를 지나친다 — 자기 칸(`ai_excluded=0`)마다
  // 상속 술어(`not_excluded_by_parent!(…, "ai_excluded")`)가 짝으로 있어야 한다. 파일별로 짝 없는 수를 센다.
  // ponytail: "제외 검사가 아예 없는 SQL" 은 못 본다 — 자기 칸을 쓴 곳만 센다.
  const own = (body.match(/\bai_excluded\s*=\s*0\b/g) ?? []).length;
  const inherit = (body.match(/not_excluded_by_parent!\(\s*"[^"]*"\s*,\s*"ai_excluded"\s*\)/g) ?? []).length;
  if (own > inherit) res["ai-excluded-self-only"] = own - inherit;
  return res;
}

const found = {};
for (const f of walk(ROOT)) {
  const c = countFile(readFileSync(f, "utf8"));
  if (Object.keys(c).length) found[posix(f).replace(posix(ROOT) + "/", "")] = c;
}

if (UPDATE) {
  const sorted = Object.fromEntries(Object.keys(found).sort().map((k) => [k, found[k]]));
  writeFileSync(BASELINE, JSON.stringify(sorted, null, 2) + "\n");
  console.log(`check-ai-gateway: baseline written (${Object.keys(sorted).length} files)`);
  process.exit(0);
}

const base = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : {};
const bad = [];
let lowered = false;
for (const [file, c] of Object.entries(found)) {
  for (const [k, n] of Object.entries(c)) {
    const allowed = base[file]?.[k] ?? 0;
    if (n > allowed) bad.push(`${file}: ${k} ${allowed} -> ${n}`);
  }
}
for (const [file, c] of Object.entries(base)) for (const [k, n] of Object.entries(c)) if ((found[file]?.[k] ?? 0) < n) lowered = true;

if (bad.length) {
  console.error("check-ai-gateway: 관문을 거치지 않는 AI 호출 단계가 늘었다 (docs/PLAN-2026-11-14-ai-gateway.md):");
  for (const b of bad) console.error("  " + b);
  console.error("→ repo/ai/gateway 를 거치게 하거나, 불가피하면 --update 와 함께 사유를 커밋 메시지에.");
  process.exit(1);
}
if (lowered) console.log("check-ai-gateway: 줄었다 — `node scripts/check-ai-gateway.mjs --update` 로 낮추자.");
console.log("check-ai-gateway: ok");
