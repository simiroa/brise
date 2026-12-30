import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { accentHex, ACCENT_CHROMA_STEPS, contrastRatio, mixHex } from "../lib/accentPalette";

/**
 * 챗 답변 카드의 CSS 계약(chat-answer-ui W5) — jsdom 은 특이도 다툼을 믿을 만하게 풀지 못해 선택자를 직접 센다.
 *  ① 답 본문 규칙 `.mdbody ol/ul/li`(클래스 1 + 요소 1)가 카드 목록의 여백 0 을 덮지 못한다.
 *  ② 배치는 메시지 폭에 반응하고(W6), 알약 칩이 돌아오지 않으며, 채운 버튼 글자는 모든 강조색에서 4.5:1 이상이다.
 */
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const CHAT = strip(["chat", "chatBlocks"].map((f) => readFileSync(`src/components/leftpanel/chat/${f}.css`, "utf8")).join("\n"));
const PET = strip(readFileSync("src/plugins/pet/pet.css", "utf8"));
const TOKENS = strip(readFileSync("src/styles/tokens.css", "utf8"));

/** `:is()` 는 안의 선택자 하나 몫(여기선 전부 클래스 하나)으로 센다. */
function specificity(sel: string): [number, number] {
  const flat = sel.replace(/:is\(([^,)]+)[^)]*\)/g, "$1");
  return [(flat.match(/\.[\w-]+|\[[^\]]+\]|:[\w-]+/g) ?? []).length, (flat.match(/(?:^|[\s>+~])[a-z]+/g) ?? []).length];
}

const rules = [...CHAT.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));

describe("chat answer card css", () => {
  it.each(["chat-rows", "chat-cmp", "chat-cmp__pc"])(".%s: padding 0 and li margin 0 beat the .mdbody list rules (0,1,1)", (cls) => {
    const beats = (want: RegExp, li: boolean) =>
      rules.some((r) => r.sel.startsWith(".chat-card :is(") && r.sel.includes(cls) && /> li$/.test(r.sel) === li && want.test(r.body) && specificity(r.sel)[0] >= 2);
    expect(beats(/padding:\s*0/, false)).toBe(true);
    expect(beats(/margin:\s*0/, false)).toBe(true);
    expect(beats(/margin:\s*0/, true)).toBe(true);
  });

  it("layout answers to the message width (container queries), never the viewport", () => {
    expect(CHAT).toContain("container: chat-msg / inline-size");
    expect([...CHAT.matchAll(/@media\s*([^{]+)/g)].map((m) => m[1].trim())).toEqual(["(prefers-reduced-motion: reduce)"]);
  });

  it("no pill chips left in the chat — actions are .btn/.chip-btn, states are .badge", () => {
    expect(PET + CHAT).not.toContain("pet-chip");
    expect(CHAT).not.toContain("--radius-pill");
  });

  it("the one filled action (.btn-primary) is readable (>= 4.5:1) for every accent, in both themes", () => {
    expect(TOKENS).toContain("--btn-primary-bg:color-mix(in srgb,var(--accent) 35%,black)");
    expect(TOKENS).toContain("--btn-primary-bg:var(--accent)");
    let worst = 99;
    for (let h = 0; h < 360; h += 10)
      for (const c of ACCENT_CHROMA_STEPS) {
        worst = Math.min(worst, contrastRatio("#e0deda", mixHex("#000000", accentHex(h, c, "dark"), 0.35)), contrastRatio("#06211f", accentHex(h, c, "light")));
      }
    expect(worst).toBeGreaterThanOrEqual(4.5);
  });
});
