import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useSettingsStore } from "../../stores/settings";
import type { AutomationGroup, AutomationStep, Folder } from "../../lib/commands.gen";
import { resolveVerb } from "./verbCatalog";
import { adoptNewIds, clearSlot, connective, frameOf, KINDS, PREV, framePayload, frameSentence, frameSlots, isDraft, menuOf, missingSlots, newStep, pick, slotLabel, stepSlots, type Frame, type FrameCtx } from "./frameModel";

const folders = [
  { id: "inbox", name: "받은편지함", auto_role: "source", ai_excluded: false },
  { id: "mat", name: "자료", auto_role: "material", ai_excluded: false },
  { id: "rec", name: "기록", auto_role: "record", ai_excluded: false },
  { id: "wiki", name: "위키", auto_role: "wiki", ai_excluded: false },
  { id: "hid", name: "숨김", auto_role: null, ai_excluded: true },
] as unknown as Folder[];

const step = (id: string, extra: Partial<AutomationStep> = {}): AutomationStep => ({
  id, step_no: 0, kind: "summarize", builtin_key: null, name: id, instruction: "", condition: "", scope: { folders: ["inbox"] }, result: { where: "new_note", notify: "report", into: { folders: ["mat"] } },
  config: { scope_mode: "new" }, notify: "report", input_source: "folder", held: false, rides_tidy: false, trial_left: 3, scope_folders: [], dest_folders: [], grade_overrides: {}, trigger_kind: "manual", trigger: {}, rank: 0, ...extra,
});
const group = (steps: AutomationStep[], extra: Partial<AutomationGroup> = {}): AutomationGroup => ({
  id: "g", name: "아침 정리", trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", time: "07:00", times: ["07:00"], start: "2026-11-01" }, rank: 0, enabled: true, preset_id: null, preset_version: null, steps: steps.map((s) => s.id), step_rows: steps, ...extra,
});
const morning = () => group([step("s1"), step("s2", { step_no: 1, kind: "move", input_source: "prev", scope: {}, result: { where: "note_itself", notify: "report", move_to: { folders: ["rec"] } }, config: {} })]);
const ctxOf = (g: AutomationGroup): FrameCtx => ({ group: g, groups: [g, { ...g, id: "other", name: "주간 정리" }], folders });
const empty = (): Frame => ({ ...frameOf(group([])), steps: [newStep()] });

beforeEach(() => useSettingsStore.setState({ uiLang: "ko" } as never));
afterEach(() => useSettingsStore.setState({ uiLang: "en" } as never));

describe("frameModel — 카드 ↔ 틀", () => {
  it("저장된 카드를 칸으로 읽고, 그대로면 저장할 것이 없다(칸이 원본 — 왕복이 같다)", () => {
    const g = morning();
    const f = frameOf(g);
    expect(f.steps.map((s) => [s.verb, s.folders, s.dests, s.input])).toEqual([
      ["summarize", ["f:inbox"], ["f:mat"], "folder"],
      ["move", [], ["f:rec"], "prev"],
    ]);
    expect(f.notify).toBe("report");
    expect(framePayload(f, f, g)).toBeNull();
    // 언제 → 줄마다 [어디의][무엇을][어떻게 → 어디에] → 알림. 둘째 줄의 [어디의] = 앞 줄 결과(무엇을 칸 없음).
    expect(frameSlots(f)).toEqual(["when.kind", "when.days", "when.times", "s0.subj", "s0.what", "s0.verb", "s0.dest", "s1.subj", "s1.verb", "s1.dest", "notify"]);
    expect(slotLabel(f, "s1.subj", ctxOf(g))).toBe("앞 줄 결과");
    expect(missingSlots(f)).toEqual([]);
  });

  it("문장 미리 보기 — 칸 값에서 매번 만든다, 빈 칸은 …", () => {
    const g = morning();
    const ctx = ctxOf(g);
    expect(frameSentence(frameOf(g), ctx)).toBe("매일 07:00 되면 받은편지함 폴더의 새 노트를 요약해서 자료 폴더에 두고, 앞 줄 결과를 기록 폴더로 옮긴다. 보고서에 한 줄 남긴다.");
    const gap = clearSlot(frameOf(g), "s1.dest").frame;
    expect(frameSentence(gap, ctx)).toContain("… 폴더로 옮긴다");
    expect(["둔다", "옮긴다", "분류한다", "다시 쓴다", "읽는다", "move to x"].map(connective)).toEqual(["두고", "옮기고", "분류하고", "다시 쓰고", "읽고", "move to x"]);
    useSettingsStore.setState({ uiLang: "en" } as never);
    const en = frameSentence(frameOf(g), ctx);
    expect(en).not.toMatch(/roles\.|{{/);
    expect(en).toContain("new notes in 받은편지함: summarize into 자료, then the previous line’s result: move to 기록");
  });

  it("모든 동사(레지스트리 유형): 고르면 그 동사의 필요 칸이 빈 칸으로 생기고, 문장 라벨이 세 로케일에 있다", () => {
    for (const lang of ["ko", "en", "fr"]) {
      useSettingsStore.setState({ uiLang: lang } as never);
      for (const k of KINDS) {
        const v = { ...resolveVerb(k)!, id: k };
        const g = group([]);
        const ctx = ctxOf(g);
        const f = pick({ ...empty(), steps: [{ ...newStep(), folders: v.id === "lint" ? ["f:wiki"] : ["f:inbox"] }] }, "s0.verb", v.id, false, ctx).frame;
        const slots = stepSlots(f.steps[0], 0);
        const dk = v.storageFields.resultFields[0];
        expect(slots.includes("s0.dest"), v.id).toBe(dk === "move_to" || dk === "into");
        expect(slots.includes("s0.fields"), v.id).toBe(v.id === "meta");
        expect(missingSlots(f).includes("s0.dest"), v.id).toBe(v.destRule === "required");
        expect(slotLabel(f, "s0.verb", ctx), v.id).not.toMatch(/roles\./);
        expect(frameSentence(f, ctx), `${lang} ${v.id}`).not.toMatch(/roles\.|{{/);
        const m = menuOf(f, "s0.verb", ctx)!;
        expect(m.groups[0].items.find((x) => x.v === v.id)?.on, v.id).toBe(true);
      }
    }
  });
});

describe("frameModel — 숨김 이유 · 받은편지함 섞기", () => {
  it("분류는 첫 행동 · 주어가 받은편지함일 때만, 들어오면은 새 노트일 때만 — 숨기고 이유를 단다", () => {
    const g = morning();
    const ctx = ctxOf(g);
    const f = frameOf(g);
    expect(menuOf(f, "s0.verb", ctx)!.groups[0].items.some((x) => x.v === "tidy")).toBe(true);
    const second = menuOf(f, "s1.verb", ctx)!;
    expect(second.groups[0].items.some((x) => x.v === "tidy")).toBe(false);
    expect(second.hidden.join()).toContain("첫 행동에서만");
    const mat = pick(f, "s0.subj", "mat", false, ctx).frame;
    const m = menuOf(mat, "s0.verb", ctx)!;
    expect(m.groups[0].items.some((x) => x.v === "tidy")).toBe(false);
    expect(m.hidden.join()).toContain("‘정리 전’일 때만");
    const all = pick(f, "s0.what", "all", false, ctx).frame;
    const w = menuOf(all, "when.kind", ctx)!;
    expect(w.groups.flatMap((x) => x.items).some((x) => x.v === "new" || x.v === "count")).toBe(false);
    expect(w.hidden).toHaveLength(2);
  });

  it("둘 곳 메뉴 — 옮기기는 위키·받은편지함·주어와 같은 폴더를 숨기고, 위키 동사는 위키 폴더만. AI 제외 폴더는 아예 없다", () => {
    const g = morning();
    const ctx = ctxOf(g);
    const f = pick(frameOf(g), "s0.verb", "move", false, ctx).frame;
    const d = menuOf(f, "s0.dest", ctx)!;
    expect(d.groups[0].items.map((x) => x.v)).toEqual(["mat", "rec"]);
    expect(d.hidden).toHaveLength(2); // 받은편지함(원천 · 주어) · 위키
    const w = menuOf(pick(f, "s0.verb", "wiki", false, ctx).frame, "s0.dest", ctx)!;
    expect(w.groups[0].items.map((x) => x.v)).toEqual(["wiki"]);
  });

  it("주어 네모 — 더하기/빼기는 메뉴 그대로(값만), 받은편지함에 다른 폴더를 더하면 선택이 그쪽으로 바뀌고 한 줄 안내", () => {
    const g = morning();
    const ctx = ctxOf(g);
    const f = pick(frameOf(g), "s0.subj", "mat", false, ctx).frame;
    const two = pick(f, "s0.subj", "rec", true, ctx);
    expect(two.frame.steps[0].folders).toEqual(["f:mat", "f:rec"]);
    expect(two.note).toBeUndefined();
    expect(menuOf(two.frame, "s0.subj", ctx)!.groups[0].items.filter((x) => x.on).map((x) => x.v)).toEqual(["mat", "rec"]);
    const swap = pick(two.frame, "s0.subj", "inbox", true, ctx);
    expect(swap.frame.steps[0].folders).toEqual(["f:inbox"]);
    expect(swap.note).toContain("섞지 않아");
    // 역할 범위(r:source) 도 폴더로 보고 ✓ 한다.
    const role = frameOf(group([step("r", { scope: { roles: ["source"] } })]));
    expect(menuOf(role, "s0.subj", ctx)!.groups[0].items.find((x) => x.v === "inbox")?.on).toBe(true);
    expect(pick(role, "s0.subj", "inbox", false, ctx).frame).toBe(role); // 같은 것 → 바뀌지 않음
  });
});

describe("frameModel — 저장 묶음 · 비우기", () => {
  it("새 행동이 저장되면 줄 선 다음 저장은 그 id 로 고친다 — 같은 새 행동을 또 보내지 않는다(2026-11-18 QA: 같은 요약 12개)", () => {
    const g = morning();
    const ctx = ctxOf(g);
    const f = frameOf(g);
    const withNew = pick(pick({ ...f, steps: [...f.steps, newStep()] }, "s2.verb", "summarize", false, ctx).frame, "s2.subj", "mat", false, ctx).frame;
    expect(framePayload(f, withNew, g)!.steps![2]).not.toHaveProperty("id"); // 첫 저장 = 새 행동
    // 서버가 그 자리에 s3 를 만들었다 — 그 사이 화면은 둘 곳까지 골랐다(아직 id 없음).
    const saved = group([...g.step_rows, step("s3", { step_no: 2, scope: { folders: ["mat"] } })]);
    const later = pick(withNew, "s2.dest", "rec", false, ctx).frame;
    const adopted = adoptNewIds(later, saved);
    expect(adopted.steps[2].id).toBe("s3");
    const pl = framePayload(frameOf(saved), adopted, saved)!;
    expect(pl.steps!.filter((x) => !x.id)).toHaveLength(0); // 새 행동 0
    expect(pl.steps![2]).toMatchObject({ id: "s3", dests: ["f:rec"] });
    // 이미 id 가 있거나 아직 초안인 줄은 그대로, 바뀐 것이 없으면 같은 틀.
    expect(adoptNewIds(frameOf(saved), saved)).toEqual(frameOf(saved));
  });

  it("바뀐 칸만 싣고, 새 행동은 자리에, 초안(동사 없음)은 싣지 않는다. 조건은 저장 모양(trigToSave)으로", () => {
    const g = morning();
    const ctx = ctxOf(g);
    const f = frameOf(g);
    const next = pick(f, "s1.dest", "mat", false, ctx).frame;
    expect(framePayload(f, next, g)).toEqual({ steps: [{ id: "s1" }, { id: "s2", dests: ["f:mat"] }] });
    const added = { ...f, steps: [...f.steps, newStep()] };
    expect(isDraft(added.steps[2])).toBe(true);
    expect(framePayload(f, added, g)).toBeNull();
    // 새 줄은 폴더에서 읽는다 — [어디의]가 비면 아직 초안, "앞 줄 결과"를 고르면 그 자리에 저장된다.
    expect(added.steps[2].input).toBe("folder");
    const verb = pick(added, "s2.verb", "rewrite", false, ctx).frame;
    expect(framePayload(f, verb, g)).toBeNull();
    const prev = pick(verb, "s2.subj", PREV, false, ctx).frame;
    expect(framePayload(f, prev, g)!.steps![2]).toEqual({ verb: "rewrite", scope_mode: "new", input: "prev", memo: "" });
    // 첫 줄엔 앞 줄 결과가 없다(숨김 이유), 둘째 줄 메뉴엔 맨 위에.
    expect(menuOf(f, "s0.subj", ctx)!.hidden.join()).toContain("첫 줄");
    expect(menuOf(f, "s1.subj", ctx)!.groups[0].items[0]).toMatchObject({ v: PREV, on: true });
    // 폴더를 고르면 다시 폴더에서 읽는다.
    expect(pick(f, "s1.subj", "mat", false, ctx).frame.steps[1]).toMatchObject({ input: "folder", folders: ["f:mat"] });
    const when = pick(f, "when.times", "09:00", true, ctx).frame;
    expect(framePayload(f, when, g)).toEqual({ when: { trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", time: "07:00", times: ["07:00", "09:00"], quiet: false, start: "2026-11-01" } } });
    expect(framePayload(f, pick(f, "notify", "chat", false, ctx).frame, g)).toEqual({ notify: "chat" });
    // 빈 요일·시각은 보내지 않는다(깨진 BYDAY= 가 된다), 앞 액션을 안 고른 "끝나면" 도.
    expect(framePayload(f, clearSlot(f, "when.days").frame, g)).toBeNull();
    expect(framePayload(f, pick(f, "when.kind", "done", false, ctx).frame, g)).toBeNull();
  });

  it("⌫ 두 번째: 칸 비우기 — 동사 칸이면 그 행동을 지우고 되돌릴 행동을 돌려준다. 동사를 바꾸면 둘 곳이 새로(필요 칸 빈 칸)", () => {
    const g = morning();
    const ctx = ctxOf(g);
    const f = frameOf(g);
    const r = clearSlot(f, "s1.verb");
    expect(r.frame.steps).toHaveLength(1);
    expect(r.removed?.step.id).toBe("s2");
    expect(clearSlot(f, "s0.subj").frame.steps[0].folders).toEqual([]);
    expect(missingSlots(clearSlot(f, "s0.subj").frame)).toEqual(["s0.subj"]);
    const tag = pick(f, "s0.verb", "meta", false, ctx).frame;
    expect(tag.steps[0].dests).toEqual([]);
    expect(tag.steps[0].fields).toEqual(["tags"]);
    const mv = pick(f, "s0.verb", "move", false, ctx).frame;
    expect(missingSlots(mv)).toEqual(["s0.dest"]);
  });

  it("기본 세트 행동은 동사를 못 바꾼다(숨김 이유), 질문 답변은 칸이 잠긴다", () => {
    const g = group([step("t", { kind: "tidy", builtin_key: "tidy", scope: { roles: ["source"] }, result: { where: "note_itself", move_to: { roles: ["material"] } } })]);
    const ctx = ctxOf(g);
    const m = menuOf(frameOf(g), "s0.verb", ctx)!;
    expect(m.groups[0].items.map((x) => x.v)).toEqual(["tidy"]);
    expect(m.hidden.length).toBe(KINDS.length - 1);
    const a = frameOf(group([step("a", { kind: "answer" })]));
    expect(stepSlots(a.steps[0], 0)).toEqual(["s0.verb"]);
    expect(menuOf(a, "s0.verb", ctx)).toBeNull();
  });
});
