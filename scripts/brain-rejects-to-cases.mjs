#!/usr/bin/env node
// 거절 기록 → 사례 뼈대 (PLAN-2026-11-13 §5.2c).
// AI 다듬기·코드 다듬기가 보존 검사에 걸려 받지 않은 카드는 앱 data_dir 의 refine-rejects.jsonl 에 남는다.
// 이 스크립트는 그걸 읽어 ① 거절 까닭별 집계(무엇을 고쳐야 하나) ② specs/brain/ai-tidy-cases.json 에 붙일 사례 뼈대를 낸다.
// 뼈대의 output 은 비워 둔다 — 기대값은 사람이 채운다(지어내지 않는다).
//
//   node scripts/brain-rejects-to-cases.mjs                      # 기본: %APPDATA%/com.brise.app.dev
//   node scripts/brain-rejects-to-cases.mjs <data_dir|파일> [--json]
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const target = args.find((a) => !a.startsWith("--")) ?? join(process.env.APPDATA ?? "", "com.brise.app.dev");
const file = existsSync(target) && statSync(target).isDirectory() ? join(target, "refine-rejects.jsonl") : target;
if (!existsSync(file)) {
  console.error(`거절 기록이 없어요: ${file}`);
  process.exit(1);
}

const rows = readFileSync(file, "utf8")
  .split("\n")
  .filter(Boolean)
  .flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return []; // 쓰다 끊긴 줄
    }
  });

// 까닭 머리("lost scope new" → "lost scope")로 묶어 센다
const head = (w) => w.split(" ").slice(0, 2).join(" ");
const counts = new Map();
for (const r of rows) for (const w of r.why ?? []) counts.set(head(w), (counts.get(head(w)) ?? 0) + 1);

const seen = new Set();
const cases = [];
for (const r of rows) {
  const key = JSON.stringify(r.input);
  if (seen.has(key)) continue;
  seen.add(key);
  cases.push({
    id: `reject-${cases.length + 1}`,
    from: { ts: r.ts, source: r.source, provider: r.provider, why: r.why },
    input: { name: "", ...r.input },
    output: null,
  });
}

if (asJson) {
  console.log(JSON.stringify(cases, null, 2));
} else {
  console.log(`거절 ${rows.length}건 · 서로 다른 카드 ${cases.length}개 (${file})\n`);
  console.log("까닭별:");
  for (const [k, n] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${k}`);
  console.log("\n사례 뼈대는 --json 으로 받아 ai-tidy-cases.json 의 cases 에 붙이고 output 을 채우세요.");
}
