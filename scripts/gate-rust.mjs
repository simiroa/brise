#!/usr/bin/env node
// Rust 커밋 게이트 한 방: cargo check → cargo check --all-targets → cargo test --lib [필터] → 통합 테스트(tests/, 전량일 때만).
// 통합 테스트를 여기서 **실행**한다 — 컴파일만 하던 2026-11~12월에 오너 결정으로 바뀐 동작을 못 따라간 테스트 25개가 CI 에서만 빨갛게 쌓였다.
// 통과하면 OK 한 줄, 실패하면 그 단계의 실패 줄만. 전체 로그는 <target>/gate-rust/*.log.
// 전량(필터 없음) 통과 시 .git/gate-rust-pass 에 작업 트리 src-tauri 내용 해시를 남긴다 — "도는 중인데 완료" 보고를 가르는 근거.
//
//   npm run gate:rust                 # 전량
//   npm run gate:rust -- repo::ai     # 웨이브 중간: 자기 모듈만 (지문 안 남김)
//   npm run gate:rust -- --stamp      # 지금 트리가 마지막 전량 통과와 같은지만 확인 (exit 0/1)
//
// 타깃 폴더: CARGO_TARGET_DIR 가 있으면 그것, 없으면 D:/cache/cargo-target-v2. 다른 세션과 동시에 돌면
// 빌드 잠금을 서로 기다리므로 병행 세션은 CARGO_TARGET_DIR=D:/cache/cargo-target-agent 를 쓴다(C: 금지).
import { spawnSync, execSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const target = process.env.CARGO_TARGET_DIR || "D:/cache/cargo-target-v2";
const logDir = join(target, "gate-rust");
mkdirSync(logDir, { recursive: true });
// 통과 기록은 타깃 폴더가 아니라 저장소 하나에 — 세션마다 타깃이 달라도 같은 기록을 본다.
// 별도 워크트리에서는 .git 이 폴더가 아니라 파일이라 git 에게 실제 위치를 묻는다.
const gitDir = execSync("git rev-parse --path-format=absolute --git-common-dir", { cwd: root }).toString().trim();
const stampFile = join(gitDir, "gate-rust-pass");

function fingerprint() {
  // 작업 트리 src-tauri 의 **내용** 트리 해시 — 커밋 여부와 무관(예전 "HEAD 트리 + diff" 는 통과 직후 커밋하면 같은 내용인데 STALE 이 됐다),
  // 프런트만 바뀐 커밋도 기록을 낡게 만들지 않는다. 임시 인덱스라 진짜 인덱스(스테이징)는 건드리지 않는다.
  const idx = join(gitDir, "gate-rust-index");
  const git = (cmd) => execSync(cmd, { cwd: root, env: { ...process.env, GIT_INDEX_FILE: idx }, maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  git("git read-tree HEAD");
  git("git add -A -- src-tauri");
  const tree = git("git write-tree");
  return git(`git rev-parse ${tree}:src-tauri`);
}

const args = process.argv.slice(2);
if (args.includes("--stamp")) {
  const ok = existsSync(stampFile) && readFileSync(stampFile, "utf8").trim() === fingerprint();
  console.log(ok ? "OK gate:rust 지문 일치" : "STALE gate:rust — 지금 트리로 전량 통과 기록 없음");
  process.exit(ok ? 0 : 1);
}
const filter = args.filter((a) => !a.startsWith("--"));
const env = { ...process.env, CARGO_TARGET_DIR: target };

const steps = [
  ["check", ["check"], /^error/m],
  ["check-all", ["check", "--all-targets"], /^error/m],
  // 필터는 `--` 뒤(테스트 바이너리)로 — cargo 위치 인자는 하나만 받지만 바이너리는 여러 개를 OR 로 받는다.
  ["test-lib", ["test", "--lib", "--", ...filter, "--test-threads=16"], /FAILED|panicked|^error/m],
  // 앱 exe 도 다시 링크하지만 개발 앱은 src-tauri/target 을 쓰고 게이트는 D:/cache 라, 앱이 켜져 있어도 잠기지 않는다.
  ...(filter.length === 0 ? [["test-integration", ["test", "--test", "*", "--no-fail-fast"], /FAILED|panicked|^error/m]] : []),
];
for (const [name, cargoArgs, failRe] of steps) {
  const t0 = Date.now();
  const r = spawnSync("cargo", cargoArgs, { cwd: join(root, "src-tauri"), env, encoding: "utf8", maxBuffer: 1 << 28 });
  const out = `${r.stdout}\n${r.stderr}`;
  writeFileSync(join(logDir, `${name}.log`), out);
  const secs = Math.round((Date.now() - t0) / 1000);
  if (r.status !== 0) {
    console.log(`FAIL ${name} (${secs}s) — 전체 로그 ${join(logDir, name + ".log")}`);
    const lines = out.split("\n");
    const hits = lines.filter((l) => failRe.test(l) || /^test result|^\s+-->/.test(l));
    console.log((hits.length ? hits : lines.slice(-40)).slice(0, 60).join("\n"));
    process.exit(1);
  }
  const passed = [...out.matchAll(/^test result: ok\. (\d+) passed/gm)].reduce((n, m) => n + Number(m[1]), 0);
  console.log(`OK ${name} (${secs}s)${name.startsWith("test") ? ` ${passed} passed` : ""}`);
}
if (filter.length === 0) {
  writeFileSync(stampFile, fingerprint());
  console.log(`지문 기록: ${stampFile}`);
} else {
  console.log("필터 실행이라 지문을 남기지 않는다 — 커밋 전 전량은 필터 없이.");
}
