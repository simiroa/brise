#!/usr/bin/env node
/**
 * 미정의 클래스 래칫 — JSX `className` 에 쓰였는데 어떤 CSS 에도 정의되지 않은 클래스.
 *
 * 배경(2026-12-11): 페이지 섹션 찾기창(`doc-input`)·선택 메뉴 링크 입력(`field-input`)이 정의 없는
 * 클래스라 브라우저 기본 입력창으로 그려졌고, `btn--primary` 오타(실제 `btn-primary`)로 기본 버튼
 * 2개가 강조 없이 그려졌다. 화면에선 "디자인이 안 먹은 곳"으로만 보여 사람이 찾아야 했다.
 *
 * 정의로 치는 것: src 의 모든 .css 셀렉터의 클래스 + TS/TSX 문자열 안의 CSS 셀렉터(주입 스타일).
 * 세지 않는 것: `is-`/`has-` 상태 표지, 라이브러리 훅(LIB_HOOKS), 테스트 파일.
 * 템플릿 조각(`ac__pill--${x}`)은 접두어로 보고, 그 접두어로 시작하는 정의가 있으면 통과.
 *
 * 베이스라인은 **파일별 미정의 클래스 목록**. 목록에 없던 (파일, 클래스) 쌍이 생기면 실패한다.
 * 기존 85건은 대부분 상태·테스트용 이름이라 무해하지만, 새로 생기는 것은 오타·누락일 확률이 높다.
 *
 * 고치는 법: 클래스를 정의하거나, 오타면 실제 클래스로 고치거나, 스타일 없는 표지라면 지우고
 * `data-*` 속성을 쓴다. 정말 의도된 표지면 `node scripts/check-class-defs.mjs --update`.
 */
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const SRC = "src";
const BASELINE = "scripts/check-class-defs.allow.json";
// 라이브러리가 동작 표지로 읽는 클래스(스타일 없음이 정상).
const LIB_HOOKS = new Set(["nodrag", "nopan", "nowheel"]);

const posix = (p) => p.replace(/\\/g, "/");
const isTest = (p) => /\.test\.tsx?$/.test(p) || /(^|\/)__tests__\//.test(p);
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = posix(join(dir, name));
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const files = walk(SRC);
const defined = new Set();
for (const f of files.filter((f) => f.endsWith(".css")))
  for (const m of readFileSync(f, "utf8").matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) defined.add(m[1]);
// 문자열 안의 셀렉터(`<style>` 주입·CSS-in-JS) — 중괄호가 있는 문자열에서만.
for (const f of files.filter((f) => /\.(ts|tsx)$/.test(f) && !isTest(f)))
  for (const m of readFileSync(f, "utf8").matchAll(/[`'"][^`'"\n]*\{[^`'"\n]*/g))
    for (const c of m[0].matchAll(/\.(-?[_a-zA-Z][\w-]*)\s*[{,:\s>]/g)) defined.add(c[1]);
const definedList = [...defined];

function isUndefined(c) {
  if (defined.has(c) || LIB_HOOKS.has(c) || /^(is|has)-/.test(c)) return false;
  if (/-$/.test(c)) return !definedList.some((d) => d.startsWith(c)); // 템플릿 접두어
  return true;
}

// className 값에서 클래스 토큰 추출: "a b" / {`a ${x} b`} / {cond ? "a" : "b"} / {cx("a", ...)}
function classTokens(expr) {
  // 비교 피연산자(`kind === "image" ? …`)·인덱스 키는 클래스가 아니다.
  expr = expr.replace(/[!=]==?\s*("[^"]*"|'[^']*')/g, " ").replace(/("[^"]*"|'[^']*')\s*[!=]==?/g, " ").replace(/\[\s*("[^"]*"|'[^']*')\s*\]/g, " ");
  const strs = expr.startsWith('"') ? [expr.slice(1, -1)] : [...expr.matchAll(/"([^"]*)"|'([^']*)'|`([^`]*)`/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  return strs
    .join(" ")
    .replace(/\$\{[^}]*\}/g, " ")
    .split(/\s+/)
    .filter((t) => /^-?[_a-zA-Z][\w-]*$/.test(t));
}

const current = {}; // file -> Set(class)
const where = {}; // `${file}|${class}` -> line
for (const f of files.filter((f) => f.endsWith(".tsx") && !isTest(f))) {
  const src = readFileSync(f, "utf8");
  for (const m of src.matchAll(/className=("[^"]*"|\{(?:[^{}]|\{[^{}]*\})*\})/g)) {
    for (const c of classTokens(m[1])) {
      if (!isUndefined(c)) continue;
      (current[f] ??= new Set()).add(c);
      where[`${f}|${c}`] ??= src.slice(0, m.index).split("\n").length;
    }
  }
}
const asJson = Object.fromEntries(Object.keys(current).sort().map((f) => [f, [...current[f]].sort()]));
const total = Object.values(asJson).reduce((n, a) => n + a.length, 0);

if (process.argv.includes("--update")) {
  writeFileSync(BASELINE, JSON.stringify(asJson, null, 2) + "\n");
  console.log(`check-class-defs: 베이스라인 갱신 — 미정의 클래스 ${total}건(${Object.keys(asJson).length}개 파일).`);
  process.exit(0);
}
if (!existsSync(BASELINE)) {
  console.error(`check-class-defs: 베이스라인이 없습니다(${BASELINE}). 먼저 --update 로 만드세요.`);
  process.exit(2);
}
const base = JSON.parse(readFileSync(BASELINE, "utf8"));
const added = [];
for (const [f, set] of Object.entries(current))
  for (const c of set) if (!(base[f] ?? []).includes(c)) added.push(`${f}:${where[`${f}|${c}`]}  .${c}`);
const baseTotal = Object.values(base).reduce((n, a) => n + a.length, 0);

console.log(`check-class-defs: className 에 쓰였지만 CSS 에 정의 없는 클래스 — 현재 ${total}건, 베이스라인 ${baseTotal}건.`);
if (added.length) {
  console.error(`\ncheck-class-defs: 새 미정의 클래스 ${added.length}건 — 스타일이 안 먹는다(오타·누락 의심).`);
  for (const a of added) console.error(`  - ${a}`);
  console.error(
    "\n클래스를 정의하거나 실제 클래스 이름으로 고치세요(예: btn--primary → btn-primary). 스타일 없는 표지라면 data-* 로," +
      "\n정말 의도된 것이면 `node scripts/check-class-defs.mjs --update`."
  );
  process.exit(1);
}
console.log("check-class-defs: OK — 새 미정의 클래스 없음.");
if (total < baseTotal) console.log("정리된 항목이 있습니다 — `node scripts/check-class-defs.mjs --update` 로 베이스라인을 내려 주세요.");
