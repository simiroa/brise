#!/usr/bin/env node
// 챗 시나리오 실모델 평가(PLAN-2026-11-02 W10, GRILL Q13 ②) — 게이트 아님.
//
//   npm run eval:chat -- --provider gemini [--model gemini-2.5-flash] [--only id1,id2] [--base-url URL]
//   npm run eval:chat -- --dry-run        (키 없이 — 대본(stub)으로 같은 경로·보고서만 확인)
//
// 같은 목록(specs/chat-scenarios/*.yaml)을 진짜 엔진(pet_chat_turn) + 진짜 전송층으로 돌린다. 실행은 Rust 쪽
// `chat_eval_real`(#[ignore]) — 시나리오마다 새 임시 DB(마이그레이션 + 픽스처)라 앱 DB 를 건드리지 않는다.
// 키는 환경 변수에서만: BRISE_EVAL_API_KEY(AI), BRISE_EVAL_WEB_KEY(Tavily, 선택 — 자체 검색이 없는 프로바이더의 웹 시나리오용).
// 모델은 --model 또는 BRISE_EVAL_MODEL, 엔드포인트는 --base-url 또는 BRISE_EVAL_BASE_URL(automation-eval/llm.mjs 와 같은 이름).
// 결과: .eval/chat/<시각>/report.md + run.json (키는 어디에도 안 남김 — scrubSecret).

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scrubSecret } from "./automation-eval/llm.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const o = { provider: "", model: "", only: "", baseUrl: "", dry: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") o.dry = true;
    else if (a === "--provider") o.provider = argv[++i] ?? "";
    else if (a === "--model") o.model = argv[++i] ?? "";
    else if (a === "--only") o.only = argv[++i] ?? "";
    else if (a === "--base-url") o.baseUrl = argv[++i] ?? "";
    else throw new Error(`모르는 인자: ${a}`);
  }
  return o;
}

const mark = (ok) => (ok ? "✓" : "✗");
const esc = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

/** run.json 행 → 표 한 줄. 판정 칸은 Rust 가 단 분류 접두사(action·tools·sources·forbid·other)로 가른다. */
export function rowLine(r) {
  if (r.skipped) return `| ${r.id} | ${r.provider} | — | — | — | — | — | — | — | — | 건너뜀: ${esc(r.skipped)} |`;
  const by = (cat) => r.mismatches.filter((m) => m.startsWith(`${cat}:`));
  const forbid = by("forbid");
  const notes = [...by("other"), ...(r.error ? [`오류: ${r.error}`] : [])];
  return [
    "",
    r.id,
    r.provider + (r.model ? ` (${r.model})` : ""),
    `${mark(!by("action").length)} ${r.action || "—"}${r.capability ? `{${r.capability}}` : ""}`,
    `${mark(!by("tools").length)} ${r.tools.join(", ") || "—"}`,
    `${mark(!by("sources").length)} 근거 ${r.hits}·웹 ${r.web_sources}`,
    forbid.length ? `**${forbid.length}** ${esc(forbid.join("; "))}` : "0",
    r.path,
    `${(r.latency_ms / 1000).toFixed(1)}s`,
    esc(r.next) || "—",
    esc(r.diag.join(", ")) || "—",
    esc(notes.join("; ")) || "",
  ].join(" | ").trim() + " |";
}

export function renderReport(rows, meta) {
  const run = rows.filter((r) => !r.skipped);
  const pass = run.filter((r) => !r.mismatches.length).length;
  // 다음 질문(W13)은 answer·만들기 답에만 붙는다 — 그 답 가운데 몇 개가 채웠나.
  const canNext = run.filter((r) => !r.error && ["answer", "create_section", "create_note"].includes(r.action));
  const filled = canNext.filter((r) => r.next).length;
  return [
    `# 챗 시나리오 실모델 평가 — ${meta.when}`,
    "",
    `프로바이더 \`${meta.provider}\`${meta.model ? ` · 모델 \`${meta.model}\`` : ""} · 실행 ${run.length} · 완전 일치 ${pass} · 건너뜀 ${rows.length - run.length} · 다음 질문 ${filled}/${canNext.length}`,
    "",
    "| 시나리오 | 프로바이더 | 액션 | 도구 | 출처 | 금지 위반 | 경로 | 시간 | 다음 질문 | 진단 | 비고 |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map(rowLine),
    "",
    "경로: `native` = 네이티브 도구 호출 · `json` = JSON 액션(Ollama) · `native>json` = 네이티브가 None(미지원·Minimax) → 같은 턴 JSON.",
    "다음 질문 = 모델이 답과 함께 낸 한 줄(W13, 웹을 읽은 턴은 앱이 버려 —). 진단 = 그 턴에 새로 늘어난 `기능:코드`(예: `ai:native_tools_unsupported`, `pet:capability_fallback`). 기대값은 `specs/chat-scenarios/*.yaml`.",
    "",
  ].join("\n");
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  const env = { ...process.env };
  const apiKey = env.BRISE_EVAL_API_KEY || "";
  const webKey = env.BRISE_EVAL_WEB_KEY || "";
  if (!o.dry && !o.provider) throw new Error("--provider <ollama|openai|claude|gemini|minimax|openrouter> 또는 --dry-run");
  const when = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = join(ROOT, ".eval", "chat", when);
  mkdirSync(outDir, { recursive: true });
  const runPath = join(outDir, "run.json");
  Object.assign(env, {
    BRISE_EVAL_OUT: runPath,
    BRISE_EVAL_DRY: o.dry ? "1" : "",
    BRISE_EVAL_PROVIDER: o.provider,
    BRISE_EVAL_MODEL: o.model || env.BRISE_EVAL_MODEL || "",
    BRISE_EVAL_BASE_URL: o.baseUrl || env.BRISE_EVAL_BASE_URL || "",
    BRISE_EVAL_ONLY: o.only,
  });
  console.log(`eval:chat → ${outDir}${o.dry ? " (dry-run)" : ""}`);
  const res = spawnSync("cargo", ["test", "--lib", "chat_eval_real", "--", "--ignored", "--nocapture", "--test-threads=1"], {
    cwd: join(ROOT, "src-tauri"),
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const scrub = (s) => scrubSecret(webKey ? String(s).split(webKey).join("[key]") : s, apiKey);
  const log = scrub(`${res.stdout ?? ""}\n${res.stderr ?? ""}`);
  for (const line of log.split(/\r?\n/)) if (line.startsWith("chat eval:")) console.log(line);
  if (!existsSync(runPath)) {
    console.error(log.split(/\r?\n/).slice(-40).join("\n"));
    throw new Error(`run.json 이 없다(cargo 종료 ${res.status})`);
  }
  const rows = JSON.parse(scrub(readFileSync(runPath, "utf8")));
  writeFileSync(runPath, JSON.stringify(rows, null, 2));
  const report = renderReport(rows, { when, provider: o.dry ? "dry" : o.provider, model: env.BRISE_EVAL_MODEL });
  writeFileSync(join(outDir, "report.md"), report);
  console.log(report);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error(scrubSecret(e?.message ?? String(e), process.env.BRISE_EVAL_API_KEY || ""));
    process.exit(1);
  }
}
