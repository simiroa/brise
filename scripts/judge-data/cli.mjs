// 사용: node scripts/judge-data/cli.mjs prompts [kind] [n]   → 생성 프롬프트 출력(원격 모델에 넣기 전 공급자 약관 확인)
//       node scripts/judge-data/cli.mjs prepare in.jsonl outDir [evalPct] → outDir/train.jsonl · eval.jsonl + 요약
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { KINDS, buildPrompt, prepare, labelCounts } from './lib.mjs';

const [cmd, a, b, c] = process.argv.slice(2);
if (cmd === 'prompts') {
  for (const k of a ? [a] : KINDS) console.log(`### ${k}\n${buildPrompt(k, Number(b) || 50)}\n`);
} else if (cmd === 'prepare' && a && b) {
  const r = prepare(readFileSync(a, 'utf8'), c ? Number(c) : 10);
  mkdirSync(b, { recursive: true });
  const jl = (rows) => rows.map((x) => JSON.stringify(x)).join('\n') + (rows.length ? '\n' : '');
  writeFileSync(join(b, 'train.jsonl'), jl(r.train));
  writeFileSync(join(b, 'eval.jsonl'), jl(r.eval));
  console.log(JSON.stringify({ train: r.train.length, eval: r.eval.length, rejected: r.rejected, labels: labelCounts([...r.train, ...r.eval]) }, null, 2));
} else {
  console.error('usage: cli.mjs prompts [kind] [n] | prepare in.jsonl outDir [evalPct]');
  process.exit(2);
}
