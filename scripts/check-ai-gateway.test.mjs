import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// 음성 테스트: 관문을 우회하는 호출이 새로 생기면 래칫이 실패해야 한다 (PLAN-2026-11-14-ai-gateway W0).
const SCRIPT = join(import.meta.dirname, 'check-ai-gateway.mjs');
let root;
let baseline;

function run(...extra) {
  return spawnSync(process.execPath, [SCRIPT, '--root', root, '--baseline', baseline, ...extra], { encoding: 'utf8' });
}
function put(rel, text) {
  const p = join(root, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, text);
}

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'aigw-'));
  root = join(dir, 'src-tauri', 'src');
  baseline = join(dir, 'allow.json');
  mkdirSync(root, { recursive: true });
  put('feature.rs', 'fn a() { let t = RealTextTransport::new(None); }\n');
  expect(run('--update').status).toBe(0);
  return () => rmSync(dir, { recursive: true, force: true });
});

describe('check-ai-gateway', () => {
  it('passes on the recorded baseline', () => {
    expect(run().status).toBe(0);
  });

  it('fails when a new direct transport is created outside repo/ai', () => {
    put('other.rs', 'fn b() { let t = RealVisionTransport::new(None); }\n');
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('other.rs: transport-new 0 -> 1');
  });

  it('fails when a hand-rolled gate or usage write is added to an allowed file', () => {
    put('feature.rs', 'fn a() { RealTextTransport::new(None); privacy_gate_ok(&p, &e, true); record_usage(c); }\n');
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('privacy-gate');
    expect(r.stderr).toContain('record-usage');
  });

  it('ignores repo/ai, comments and inline test modules', () => {
    put('repo/ai/inside.rs', 'fn x() { RealTextTransport::new(None); privacy_gate_ok(a, b, c); }\n');
    put('commented.rs', '// RealTextTransport::new(None)\n');
    put('with_tests.rs', 'fn real() {}\n#[cfg(test)]\nmod tests {\n    fn t() { privacy_gate_ok(a, b, c); }\n}\n');
    put('my_eval.rs', 'fn e() { RealTextTransport::new(None); }\n');
    expect(run().status).toBe(0);
  });

  it('counts code after a cfg(test) function or `mod x;` declaration', () => {
    put('late.rs', '#[cfg(test)]\nmod helper;\n#[cfg(test)]\nfn only_test() {}\nfn after() { privacy_gate_ok(a, b, c); }\n');
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('late.rs: privacy-gate 0 -> 1');
  });

  it('fails when production code borrows the eval-only transport constructor', () => {
    put('prod.rs', 'fn p() { let t = Gateway::eval_text(); }\n');
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('prod.rs: eval-transport 0 -> 1');
  });

  it('fails when a call site records usage by hand instead of Gateway::settled', () => {
    put('manual.rs', 'fn m() { ai::budget::record(&conn, ws, p, "x"); }\n');
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('manual.rs: budget-record 0 -> 1');
  });

  it('fails when the old static transport factory or a bare audio transport value comes back', () => {
    put('static.rs', 'fn s() { let t = Gateway::text_db(&db, Deadline::Interactive); let a = &ai::RealAudioTransport; }\n');
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('static.rs: gateway-factory 0 -> 1');
    expect(r.stderr).toContain('static.rs: audio-transport 0 -> 1');
  });

  it('fails when notebook context is read directly outside the allowed callers', () => {
    put('ctx.rs', 'fn c() { let b = notebook_context::prompt_block(conn, ws); }\n');
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('ctx.rs: prompt-block 0 -> 1');
  });

  it('fails when a caller-supplied privacy verdict, native search or a raw creds read is added', () => {
    put('g5.rs', 'fn g() { Gateway::check_privacy("x", &p, &e, true); native_web_search(pass, p); ai::read_ai_creds_for(&s, "k"); ai::budget::cap(&c); }\n');
    const r = run();
    expect(r.status).toBe(1);
    for (const k of ['check-privacy', 'native-web-search', 'read-ai-creds', 'budget-cap']) expect(r.stderr).toContain(`g5.rs: ${k} 0 -> 1`);
  });

  it('fails when SQL checks only the folder\'s own ai_excluded flag (레드팀 P1)', () => {
    put('own.rs', 'fn q() { conn.prepare("SELECT 1 FROM folders f WHERE f.ai_excluded=0"); }\n');
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('own.rs: ai-excluded-self-only 0 -> 1');
    put('own.rs', 'fn q() { conn.prepare(concat!("SELECT 1 FROM folders f WHERE f.ai_excluded=0 AND ", not_excluded_by_parent!("f.", "ai_excluded"))); }\n');
    expect(run().status).toBe(0);
  });

  it('passes (and hints) when a call is removed', () => {
    put('feature.rs', 'fn a() {}\n');
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('--update');
  });
});
