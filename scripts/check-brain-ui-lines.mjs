#!/usr/bin/env node
/**
 * 화면 글 ↔ 픽스처 표류 검사(PLAN-2026-11-17-brain-one-model R1) — 화면이 줄에 쓰는 글이 `specs/fixtures/brain-ui-lines.json` 과 같은지.
 * 생성기는 화면 코드(i18n·문장 틀)를 그대로 불러야 해서 vitest 파일이다 — 여기서는 그 한 파일만 돌린다.
 * 다르면: `UPDATE_UI_LINES=1 npx vitest run src/components/brain/uiLines.fixture.test.ts` 후 Rust `ui_lines` 시험(cargo test --lib ui_lines).
 */
import { spawnSync } from "node:child_process";

const r = spawnSync("npx vitest run src/components/brain/uiLines.fixture.test.ts", { stdio: ["ignore", "pipe", "pipe"], shell: true, encoding: "utf8" });
if (r.status !== 0) {
  process.stdout.write((r.stdout || "").split("\n").slice(-40).join("\n"));
  process.stderr.write(r.stderr || "");
  console.error("check:ui-lines — 화면 글이 픽스처와 다르다(위). UPDATE_UI_LINES=1 로 다시 쓰고 cargo test --lib ui_lines 를 돌려라.");
  process.exit(1);
}
console.log("check:ui-lines OK");
