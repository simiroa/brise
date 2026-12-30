/**
 * 왕복 불변식 생성기(PLAN-2026-11-17-brain-one-model R1) — 화면이 그리는 문장(언제 · 알림 · 단계 문장 틀 — ✎ 모달의 검사·다듬기가 이 글을 서버로 보낸다)을
 * ko·en·fr 로 뽑아 **의도**(그 글을 쓴 메뉴의 입력에서 계산 — 파서 출력이 아니다)와 함께 `specs/fixtures/brain-ui-lines.json` 에 고정한다.
 * Rust `automation::ui_lines` 시험이 그 글을 파서·변환에 넣어 의도와 같은 구조가 나오는지 본다.
 * 카드 편집기는 틀(칸)로 바뀌어 메뉴가 글을 쓰지 않는다(PLAN-2026-11-17-card-frame K4) — 자리 메뉴·@ 제안·[+ 줄 추가] 틀 글 경우는 뺐다.
 * 글을 바꾸면 여기가 먼저 빨갛다 — `UPDATE_UI_LINES=1 npx vitest run src/components/brain/uiLines.fixture.test.ts` 로 다시 쓰고 Rust 시험을 돌린다.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ensureLocale } from "../../i18n/locales";
import { useSettingsStore } from "../../stores/settings";
import type { AutomationGroup, Folder } from "../../lib/commands.gen";
import { condsOf } from "./condModel";
import { linePlainText, NOTIFY_VALUES, notifyLabel, stepLineOf, type Line, type LineCtx, type StepParts } from "./actionModel";
import { BRAIN_DEFAULTS } from "../settings/useBrain";
import { trigToks, trigToSave, type TrigState } from "./triggerModel";
import { tokensText } from "./sentenceKit";

const FIXTURE = path.resolve(__dirname, "../../../specs/fixtures/brain-ui-lines.json");
const LOCALES = ["ko", "en", "fr"] as const;

const folder = (id: string, name: string, role: string): Folder => ({ id, workspace_id: "w", name, position: 0, is_open: true, note_count: 0, color_hue: null, icon: null, rules: null, search_excluded: false, ai_excluded: false, auto_role: role });
const FOLDERS: Folder[] = [folder("fa", "자료", "material"), folder("fb", "기록", "record"), folder("fw", "위키", "wiki"), folder("fi", "받은편지함", "source")];
const PREV_GROUP = { id: "g1", name: "주간 정리", trigger_kind: "manual", trigger: {}, rank: 0, enabled: true, preset_id: null, preset_version: null, steps: [], step_rows: [] } as AutomationGroup;
const GROUP = { ...PREV_GROUP, id: "g0", name: "이 액션" } as AutomationGroup;
const GROUPS = [GROUP, PREV_GROUP];
const NOTES = ["요약 지침"];

const ctx: LineCtx = { folders: FOLDERS, groups: GROUPS, settings: BRAIN_DEFAULTS, presetName: () => undefined, notes: NOTES };

const T0: TrigState = { kind: "time", days: [0, 1, 2, 3, 4, 5, 6], times: ["07:00"], every: 3, quiet: true, folder: "", delay: 10, count: 10, afterId: "" };
const TRIGGERS: [string, Partial<TrigState>][] = [
  ["time-daily", {}],
  ["time-weekdays", { days: [0, 1, 2, 3, 4] }],
  ["time-weekend", { days: [5, 6] }],
  ["time-mon-wed", { days: [0, 2] }],
  ["time-two-times", { days: [0, 2], times: ["09:00", "18:00"] }],
  ["interval-1", { kind: "interval", every: 1 }],
  ["interval-3-night", { kind: "interval", every: 3, quiet: false }],
  ...[0, 5, 10, 30, 60, 1440].map((d): [string, Partial<TrigState>] => [`new-${d}`, { kind: "new", folder: "fi", delay: d }]),
  ["edit", { kind: "edit", folder: "fa" }],
  ["tag", { kind: "tag", folder: "fa" }],
  ["status", { kind: "status", folder: "fa" }],
  ["moved", { kind: "moved", folder: "fa" }],
  ["count-5", { kind: "count", folder: "fi", count: 5 }],
  ["count-1", { kind: "count", folder: "fi", count: 1 }],
  ["after-done", { kind: "done", afterId: "g1" }],
  ["after-ok", { kind: "ok", afterId: "g1" }],
  ["after-fail", { kind: "fail", afterId: "g1" }],
  ["manual", { kind: "manual" }],
];

const P0: StepParts = { id: "", kind: "move", folders: ["f:fa"], dests: ["f:fb"], input: "folder", cond: "", text: "" };
const TAG = JSON.stringify([{ field: "tag", op: "has", value: "급함" }]);
const OLD = JSON.stringify([{ field: "created", op: "before", n: 7, unit: "day", from: "today" }]);
const STEPS: [string, Partial<StepParts>][] = [
  ["move", {}],
  ["move-two-folders", { folders: ["f:fa", "f:fb"], dests: ["f:fw"] }],
  ["move-prev", { input: "prev" }],
  ["move-cond-tag", { cond: TAG }],
  ["move-cond-date", { cond: OLD }],
  ["move-empty", { folders: [], dests: [] }],
  ["move-instruction", { text: "결정사항만" }],
  ["meta", { kind: "meta", dests: [] }],
  ["meta-prev", { kind: "meta", dests: [], input: "prev" }],
  ["meta-cond-tag", { kind: "meta", dests: [], cond: TAG }],
  ["tidy", { kind: "tidy", folders: ["f:fi"], dests: ["f:fa", "f:fb"] }],
  ["tidy-ai-dest", { kind: "tidy", folders: ["f:fi"], dests: [] }],
  ["tidy-empty", { kind: "tidy", folders: [], dests: [] }],
  ["wiki", { kind: "wiki", folders: [], dests: ["f:fw"] }],
  ["wiki-empty", { kind: "wiki", folders: [], dests: [] }],
  ["lint", { kind: "lint", folders: ["f:fw"], dests: [] }],
  ["report", { kind: "report", folders: [], dests: ["f:fb"] }],
  ["report-empty", { kind: "report", folders: [], dests: [] }],
];

const ids = (refs: string[]) => refs.map((r) => r.slice(2));
/** 단계 의도 — 그 문장 틀에 넣은 칸 그대로. 빈 폴더·둘 곳 칸(점선 칩)은 글에 빈칸(`‹…›`)으로 남아야 한다(`holes`). */
function stepIntent(p: StepParts, line: Line) {
  const scoped = p.kind !== "wiki" && p.kind !== "report";
  // 빈칸 = 꼭 채울 칸이 빈 것 — 대상 폴더(이전 결과가 아닐 때) · 옮기기의 옮길 곳. 정돈 계열의 빈 둘 곳은 엔진 기본(빈칸 아님).
  const holes = (scoped && p.input !== "prev" && !p.folders.length) || (p.kind === "move" && !p.dests.length);
  return {
    kind: p.kind,
    input: p.input,
    folders: scoped && p.input !== "prev" ? ids(p.folders) : [],
    dests: p.kind === "meta" ? [] : ids(p.dests),
    conds: condsOf(p.cond),
    ...(p.text ? { instruction: p.text } : {}),
    ...(holes ? { holes: true } : {}),
    // 고르지 않은 조건 칸의 자리표시("+ 조건") — 글에 들어가면 안 된다.
    ...(line.toks.some((k) => k.empty && k.kind === "cond") ? { forbid: line.toks.filter((k) => k.empty && k.kind === "cond").map((k) => k.label.trim()) } : {}),
  };
}

function trigIntent(s: TrigState) {
  const { trigger_kind, trigger } = trigToSave(s, GROUP);
  const { start: _start, ...rest } = trigger;
  // 지켜볼 폴더를 못 정한 줄(머리 단계도 없다) — 글에 빈칸이 남아야 한다.
  const holes = trigToks(s, GROUP, GROUPS, FOLDERS).some((k) => k.empty);
  return { trigger_kind, trigger: rest, ...(holes ? { holes: true } : {}) };
}

type Case = { id: string; locale: string; role: "when" | "step" | "notify"; text: string; intent: unknown };

async function generate(): Promise<Case[]> {
  const out: Case[] = [];
  for (const locale of LOCALES) {
    await ensureLocale(locale);
    useSettingsStore.setState({ uiLang: locale } as never);
    for (const [id, patch] of TRIGGERS) {
      const s = { ...T0, ...patch };
      out.push({ id: `when/${id}`, locale, role: "when", text: tokensText(trigToks(s, GROUP, GROUPS, FOLDERS)), intent: trigIntent(s) });
    }
    for (const v of NOTIFY_VALUES) out.push({ id: `notify/${v}`, locale, role: "notify", text: notifyLabel(v), intent: { channel: v } });
    for (const [id, patch] of STEPS) {
      const p = { ...P0, ...patch };
      const line = stepLineOf(p, ctx);
      // 글은 문서에 들어가는 그대로(`linePlainText`) — 빈칸 줄이기만 메뉴 글과 맞춘다.
      out.push({ id: `step/${id}`, locale, role: "step", text: tokensText([{ kind: "glue", value: "", label: linePlainText(line) }]), intent: stepIntent(p, line) });
    }
  }
  return out;
}

describe("brain UI lines fixture", () => {
  afterAll(() => useSettingsStore.setState({ uiLang: "en" } as never));

  it("matches specs/fixtures/brain-ui-lines.json (regenerate with UPDATE_UI_LINES=1)", async () => {
    const cases = await generate();
    expect(cases.filter((c) => c.locale === "ko").every((c) => /[가-힣]/.test(c.text)), "ko 사전이 안 실렸다(en 폴백)").toBe(true);
    const doc = {
      _doc: "화면이 줄에 쓰는 글 → 의도(PLAN-2026-11-17-brain-one-model R1). 생성기 src/components/brain/uiLines.fixture.test.ts — 손으로 고치지 않는다. Rust automation::ui_lines 가 파서·변환으로 의도를 다시 만든다. folders/groups/notes = 시험 어휘.",
      folders: FOLDERS.map((f) => ({ id: f.id, name: f.name })),
      groups: GROUPS.map((g) => ({ id: g.id, name: g.name })),
      notes: NOTES,
      cases,
    };
    const next = `${JSON.stringify(doc, null, 1)}\n`;
    if (process.env.UPDATE_UI_LINES) fs.writeFileSync(FIXTURE, next);
    const cur = fs.existsSync(FIXTURE) ? fs.readFileSync(FIXTURE, "utf8").replace(/\r\n/g, "\n") : "";
    expect(cur, "화면 글이 픽스처와 다르다 — UPDATE_UI_LINES=1 로 다시 쓰고 Rust ui_lines 시험을 돌려라").toBe(next);
  });
});
