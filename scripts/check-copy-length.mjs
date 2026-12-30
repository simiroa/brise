#!/usr/bin/env node
/**
 * 화면 문구 길이 래칫 (PLAN-2026-11-20-guide-structure W6, DESIGN.md §안내 "문구").
 *
 * 설명은 도해와 작동 안내가 맡고 화면 문구는 한 줄이다 — ko 문구가 LIMIT 자를 넘으면 실패한다.
 * 이미 넘는 것은 허용 목록(check-copy-length.allow.json)에 키로 적혀 있고, 줄어들기만 한다:
 *   - 목록에 없는 긴 문구가 새로 생기면 실패
 *   - 목록에 있는데 이제 짧아졌거나 사라진 키는 --update 로 지운다(지우지 않아도 실패하진 않는다)
 * AI 프롬프트처럼 화면에 안 나오는 문자열도 i18n 에 섞여 있다 — 그런 키는 허용 목록에 `"why": "prompt"` 로 남긴다.
 *
 *   node scripts/check-copy-length.mjs            # 검사
 *   node scripts/check-copy-length.mjs --update   # 허용 목록을 지금 상태로 다시 쓴다(새 긴 문구도 허용되니 이유를 커밋에)
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const allowFile = path.join(here, "check-copy-length.allow.json");
const LIMIT = 80;

function koStrings() {
  const dir = path.join(root, "src/i18n/ko");
  const out = new Map();
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    const ns = f.slice(0, -5);
    const walk = (o, pre) => {
      for (const [k, v] of Object.entries(o)) {
        const key = pre ? `${pre}.${k}` : k;
        if (typeof v === "string") out.set(`${ns}.${key}`, v);
        else if (v && typeof v === "object") walk(v, key);
      }
    };
    walk(JSON.parse(readFileSync(path.join(dir, f), "utf8")), "");
  }
  return out;
}

const strings = koStrings();
const long = [...strings].filter(([, v]) => [...v].length > LIMIT).map(([k]) => k).sort();
let allow = { limit: LIMIT, keys: {} };
try {
  allow = JSON.parse(readFileSync(allowFile, "utf8"));
} catch {
  /* 첫 실행: --update 가 만든다 */
}

if (process.argv.includes("--update")) {
  const keys = {};
  for (const k of long) keys[k] = allow.keys?.[k] ?? "baseline";
  writeFileSync(allowFile, JSON.stringify({ limit: LIMIT, keys }, null, 2) + "\n");
  console.log(`check-copy-length: 허용 목록 갱신 — ${LIMIT}자 초과 ${long.length}건`);
  process.exit(0);
}

const fresh = long.filter((k) => !(k in (allow.keys ?? {})));
const stale = Object.keys(allow.keys ?? {}).filter((k) => !long.includes(k));
if (fresh.length) {
  console.error(`check-copy-length: ${LIMIT}자를 넘는 화면 문구가 새로 생겼어요(래칫 위반) — 한 줄로 줄이고 설명은 작동 안내로.`);
  for (const k of fresh) console.error(`  - ${k} (${[...strings.get(k)].length}자): ${strings.get(k).slice(0, 60)}…`);
  console.error("의도한 예외(AI 프롬프트 등)면 --update 후 allow.json 의 값에 이유를 적는다.");
  process.exit(1);
}
console.log(`check-copy-length: OK — ${LIMIT}자 초과 ${long.length}건(허용 목록 이내)${stale.length ? `, 줄어든 ${stale.length}건은 --update 로 목록에서 지울 수 있음` : ""}.`);
