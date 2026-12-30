import { describe, expect, it } from "vitest";
import { recognize } from "./ink";
import { scoreScenes, makeScene } from "./ink.corpus";

const range = (a: number, n: number) => Array.from({ length: n }, (_, i) => a + i);
const TUNED = range(1, 80);
const HELD = range(5000, 80);
const pct = (a: number, b: number) => `${a}/${b} = ${((100 * a) / b).toFixed(1)}%`;

function report(name: string, seeds: number[]) {
  const s = scoreScenes(seeds, recognize);
  console.log(`[${name}] 장면 ${s.scenes} · 노드 모양까지 ${pct(s.nodesKindOk, s.nodes)} (찾기만 ${pct(s.nodesFound, s.nodes)}) · 연결 ${pct(s.linksOk, s.links)} · 허위 노드 ${s.falseNodes} · 허위 연결 ${s.falseLinks}`);
  console.log(`  종류별 ` + Object.entries(s.byKind).map(([k, v]) => `${k} ${v.ok}/${v.n}`).join(" · "));
  if (process.env.INK_MISSES) console.log(s.misses.join("\n"));
  return s;
}

describe("ink 인식 — 합성 말뭉치(진짜 손글씨 아님)", () => {
  it("조정 세트", () => {
    const s = report("조정", TUNED);
    expect(s.nodesKindOk / s.nodes).toBeGreaterThan(0.9);
    expect(s.linksOk / s.links).toBeGreaterThan(0.8);
  });
  it("보류 세트(조정에 쓰지 않은 시드)", () => {
    const s = report("보류", HELD);
    expect(s.nodesKindOk / s.nodes).toBeGreaterThan(0.88);
    expect(s.linksOk / s.links).toBeGreaterThan(0.8);
  });
  it("획 200개 처리 시간", () => {
    const strokes = [];
    for (let k = 0; strokes.length < 200; k++) strokes.push(...makeScene(9000 + k).strokes.map((st) => ({ ...st, id: `${k}-${st.id}`, pts: st.pts.map((p) => ({ x: p.x + (k % 4) * 900, y: p.y + Math.floor(k / 4) * 700 })) })));
    const t0 = performance.now();
    recognize(strokes.slice(0, 200));
    expect(performance.now() - t0).toBeLessThan(2000);
    console.log(`[성능] 획 200개 ${(performance.now() - t0).toFixed(1)}ms`);
  });
});
