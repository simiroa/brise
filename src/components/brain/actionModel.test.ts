import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { useSettingsStore } from "../../stores/settings";
import type { AutomationGroup, AutomationStep, Folder } from "../../lib/commands.gen";
import { BRAIN_DEFAULTS } from "../settings/useBrain";
import { groupLines, linePlainText, lineSig, notifyLabel, NOTIFY_VALUES, stepLineOf, type LineCtx, type StepParts } from "./actionModel";
import { checkIssueText, checkRows, runRefusal } from "./checkModel";
import { t } from "../../i18n/t";
import { condLabel } from "./condModel";
import { trigSaveable, trigStateOf, trigToks, trigToSave, type TrigKind } from "./triggerModel";
import { tokensText } from "./sentenceKit";

const NEW_PARTS: StepParts = { id: "", kind: "move", folders: [], dests: [], input: "folder", cond: "", text: "" };
const folders = [
  { id: "inbox", name: "Inbox", auto_role: "source", rules: null },
  { id: "rec", name: "Record", auto_role: "record", rules: null },
  { id: "mat", name: "Material", auto_role: "material", rules: null },
] as unknown as Folder[];

const step = (id: string, extra: Partial<AutomationStep> = {}): AutomationStep => ({
  id, step_no: 0, kind: "move", builtin_key: null, name: id, instruction: "", condition: "", scope: { folders: ["inbox"] }, result: { where: "note_itself", move_to: { folders: ["rec"] } },
  config: {}, notify: null, input_source: "folder", held: false, rides_tidy: true, trial_left: 3, scope_folders: [], dest_folders: [], grade_overrides: {}, trigger_kind: "manual", trigger: {}, rank: 0, ...extra,
});
const group = (id: string, steps: AutomationStep[], extra: Partial<AutomationGroup> = {}): AutomationGroup => ({
  id, name: id, trigger_kind: "manual", trigger: {}, rank: 0, enabled: true, preset_id: null, preset_version: null, steps: steps.map((s) => s.id), step_rows: steps, ...extra,
});
const ctx = (groups: AutomationGroup[]): LineCtx => ({ folders, groups, settings: BRAIN_DEFAULTS, presetName: () => undefined });

describe("actionModel", () => {
  it("저장된 그룹 → 줄: 트리거 줄 + 단계 줄(폴더·입력·행동·결과 낱말 + 글), 정돈 계열 단계도 보통 줄이다", () => {
    const g = group("g1", [step("s1", { instruction: "회의록만" })]);
    const lines = groupLines(g, ctx([g]));
    expect(lines.map((l) => l.type)).toEqual(["trigger", "step", "result"]); // 결과(알림) 줄은 표시 줄 — 단계 행이 아니다
    // 문장 틀(en): 행동 → 입력 → 폴더 → 옮길 곳, 사이는 못 고치는 연결 글
    expect(lines[1].toks.filter((k) => k.kind !== "glue").map((k) => `${k.kind}:${k.value}`)).toEqual(["action:move", "input:folder", "folder:f:inbox", "dest:f:rec"]); // 고르지 않은 조건은 글에 넣지 않는다(R2)
    expect(lines[1].text).toBe("회의록만");
    const tidy = group("t", [step("tt", { builtin_key: "tidy", kind: "tidy" }), step("u", { step_no: 1 })]);
    expect(groupLines(tidy, ctx([tidy])).map((l) => l.id)).toEqual(["trigger", "tt", "u", "result"]); // UI 전용 위키·점검 줄은 없다 — 단계 행이 그린다
    expect(groupLines(tidy, ctx([tidy])).some((l) => "fixed" in l)).toBe(false); // 잠긴 줄은 없다 — 모든 줄을 고친다 (7차 Z1)
  });

  describe("트리거 칸 ↔ 계약(X2)", () => {
    const g = (kind: AutomationGroup["trigger_kind"], trigger: unknown) => group("g1", [step("s1")], { trigger_kind: kind, trigger });
    const save = (gr: AutomationGroup, patch: Partial<ReturnType<typeof trigStateOf>>) => trigToSave({ ...trigStateOf(gr), ...patch }, gr);

    it("repeat: 요일 묶음 = BYDAY · times[] 가 time 보다 우선 · 시작일 유지", () => {
      const gr = g("repeat", { rrule: "FREQ=WEEKLY;BYDAY=WE", time: "08:30", start: "2026-01-05" });
      const s = trigStateOf(gr);
      expect(s).toMatchObject({ kind: "time", days: [2], times: ["08:30"] });
      expect(trigToSave(s, gr)).toEqual({ trigger_kind: "repeat", trigger: { rrule: "FREQ=WEEKLY;BYDAY=WE", time: "08:30", times: ["08:30"], quiet: false, start: "2026-01-05" } });
      expect(save(gr, { days: [0, 1, 2, 3, 4], times: ["18:00", "09:00"] }).trigger).toMatchObject({ rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", time: "09:00", times: ["09:00", "18:00"] });
      expect(save(gr, { days: [0, 1, 2, 3, 4, 5, 6] }).trigger).toMatchObject({ rrule: "FREQ=DAILY" });
      expect(trigStateOf(g("repeat", { rrule: "FREQ=DAILY", times: ["07:00", "21:00"], start: "2026-01-05" })).times).toEqual(["07:00", "21:00"]);
    });

    it("repeat 간격: interval_hours + quiet, 시각은 쓰지 않는다", () => {
      const gr = g("repeat", { rrule: "FREQ=DAILY", interval_hours: 6, quiet: false, start: "2026-01-05" });
      expect(trigStateOf(gr)).toMatchObject({ kind: "interval", every: 6, quiet: false });
      expect(trigToSave(trigStateOf(gr), gr)).toEqual({ trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", interval_hours: 6, quiet: false, start: "2026-01-05" } });
    });

    it("arrive: 새 노트·바뀌면(edit·tag·status·moved) = event + settle_min(+folder), 쌓이면 = count", () => {
      const gr = g("arrive", {});
      expect(trigStateOf(gr)).toMatchObject({ kind: "new", delay: 10 }); // 없는 칸 = 지금 동작(새 노트·10분)
      expect(save(gr, { kind: "new", delay: 0 })).toEqual({ trigger_kind: "arrive", trigger: { event: "new", settle_min: 0 } });
      for (const k of ["edit", "tag", "status", "moved"] as TrigKind[]) expect(save(gr, { kind: k, delay: 30, folder: "inbox" })).toEqual({ trigger_kind: "arrive", trigger: { event: k, settle_min: 30, folder: "inbox" } });
      expect(save(gr, { kind: "count", count: 20 })).toEqual({ trigger_kind: "arrive", trigger: { event: "new", count: 20 } });
      expect(trigStateOf(g("arrive", { event: "status", settle_min: 5, folder: "rec" }))).toMatchObject({ kind: "status", delay: 5, folder: "rec" });
      expect(trigStateOf(g("arrive", { event: "new", count: 7 }))).toMatchObject({ kind: "count", count: 7 });
    });

    it("after: on(done·ok·fail) · 앞 액션을 안 골랐으면 저장할 수 없는 초안", () => {
      const gr = g("after", { after_group_id: "g9" });
      expect(trigStateOf(gr)).toMatchObject({ kind: "ok", afterId: "g9" });
      for (const k of ["done", "ok", "fail"] as TrigKind[]) expect(save(gr, { kind: k })).toEqual({ trigger_kind: "after", trigger: { after_group_id: "g9", on: k } });
      expect(trigStateOf(g("after", { after_group_id: "g9", on: "fail" })).kind).toBe("fail");
      expect(trigSaveable({ ...trigStateOf(gr), afterId: "" })).toBe(false);
      expect(save(g("manual", {}), { kind: "manual" })).toEqual({ trigger_kind: "manual", trigger: {} });
    });

    it("트리거 줄: 칸마다 칩 — 종류 칩 + 칸 칩, 빈 폴더/앞 액션은 필수 빈칸(점선)", () => {
      const gr = group("g1", [step("s1")], { trigger_kind: "arrive", trigger: { event: "edit", settle_min: 5, folder: "rec" } });
      const toks = trigToks(trigStateOf(gr), gr, [gr], folders);
      expect(tokensText(toks)).toBe("When a note in Record is edited, after 5 min");
      expect(toks.filter((k) => k.kind === "trigger").map((k) => k.value)).toEqual(["folder", "kind", "delay"]);
      const none = group("g2", [], { trigger_kind: "after", trigger: {} });
      const need = trigToks(trigStateOf(none), none, [none], folders).filter((k) => k.empty);
      expect(need.map((k) => [k.value, !!k.need])).toEqual([["after", true]]);
    });
  });

  describe("줄 칩 — 조건·여러 폴더·빈칸", () => {
    it("한 칩에 폴더 여럿(값은 쉼표, 글은 가운뎃점 D3) · 빈 폴더·옮길 곳은 빈칸 ‹…› · 고르지 않은 조건은 글에 없다", () => {
      const parts = { ...NEW_PARTS, id: "x" };
      const empty = stepLineOf(parts, ctx([]));
      expect(empty.toks.filter((k) => k.empty).map((k) => [k.kind, !!k.need])).toEqual([["folder", true], ["dest", true]]);
      expect(empty.toks.filter((k) => k.empty).every((k) => k.label.startsWith("‹") && k.label.endsWith("›"))).toBe(true);
      const two = stepLineOf({ ...parts, folders: ["f:inbox", "f:rec"], cond: JSON.stringify([{ field: "edited", op: "before", n: 90, unit: "day", from: "today" }]) }, ctx([]));
      const folderTok = two.toks.find((k) => k.kind === "folder")!;
      expect(folderTok.value).toBe("f:inbox,f:rec");
      expect(folderTok.label).toBe("Unsorted·Record");
      expect(condLabel(two.toks.find((k) => k.kind === "cond")!.value)).toContain("90");
    });

    it("알림 5값 — 문장이 전부 다르다", () => {
      expect([...NOTIFY_VALUES]).toEqual(["chat", "report", "fail", "approve", "silent"]);
      expect(new Set(NOTIFY_VALUES.map(notifyLabel)).size).toBe(5);
    });
  });

  describe("검사·실행 결과를 문구로", () => {
    it("검사 코드 → roles.ck_<code> (params 채움, 폴더·액션 id 는 이름으로) · 모르는 코드는 일반 문구", () => {
      const g1 = group("g1", [step("s1")]);
      expect(checkIssueText({ step_id: null, code: "destructive_words", params: { word: "delete" } }, folders, [g1])).toContain("delete");
      expect(checkIssueText({ step_id: "s1", code: "folder_ping_pong", params: { from: "inbox", to: "rec" } }, folders, [g1])).toMatch(/Unsorted.*Record/);
      expect(checkIssueText({ step_id: null, code: "trigger_cycle", params: { path: ["g1", "g2"] } }, folders, [g1])).toContain("g1");
      expect(checkIssueText({ step_id: null, code: "self_arrive", params: { folder_id: "inbox" } }, folders, [g1])).toContain("Unsorted");
      const gate = (error: string) => checkIssueText({ step_id: null, code: "gate", params: { error, message: "raw english server text" } }, folders, [g1]);
      expect(gate("VALIDATION")).not.toContain("raw english"); // 서버 영문은 붙이지 않는다 — 코드별 문구
      expect(gate("NOT_FOUND")).not.toBe(gate("VALIDATION"));
      expect(gate("WHATEVER")).not.toContain("roles."); // 모르는 코드는 일반 문구
      for (const code of ["empty_group", "prev_on_first_step", "prev_ignored_riding"]) expect(checkIssueText({ step_id: null, code, params: {} }, folders, [])).not.toContain("roles.");
      expect(checkIssueText({ step_id: null, code: "zzz", params: {} }, folders, [])).toContain("zzz");
      // Z1 새 코드 4종 — 문구가 있다(일반 문구로 새지 않는다)
      for (const code of ["source_folder_missing", "wiki_folder_missing", "record_folder_missing", "riding_without_classify"]) {
        const txt = checkIssueText({ step_id: "s1", code, params: {} }, folders, [g1]);
        expect(txt).not.toContain(code);
        expect(txt).not.toContain("roles.");
      }
      // 저장에서 검사로 옮겨 온 거절 — gate 의 message 에 문구 있는 토큰이 있으면 그 문구
      expect(checkIssueText({ step_id: "s1", code: "gate", params: { error: "VALIDATION", message: "automation_save: move_out_folder: wiki" } }, folders, [g1])).toContain("moved out");
      // 트리거 모양 거절(on: trigger) = 언제 줄 문구, 줄 번호 1(2026-11-17 감사: 일반 문구 + 줄 없음이었다)
      const trig = { step_id: null, code: "gate", params: { error: "VALIDATION", on: "trigger", message: "a repeating action needs trigger.rrule…" } };
      expect(checkIssueText(trig, folders, [g1])).toBe(t("roles.ck_gate_trigger"));
      expect(checkRows({ ok: false, issues: [trig], warnings: [], infos: [] } as never, [], g1, folders, [g1])[0].line).toBe(1);
      // 범위 빈 줄(scope_empty:) · 분류 범위가 원천 아님 — 일반 문구 대신 이 문제의 말로
      expect(checkIssueText({ step_id: "s1", code: "gate", params: { error: "VALIDATION", message: "validation: scope_empty: scope must name at least one folder" } }, folders, [g1])).toBe(t("roles.rn_scope_empty"));
      expect(checkIssueText({ step_id: "s1", code: "tidy_not_source", params: { name: "Culture" } }, folders, [g1])).toContain("Culture");
    });

    it("brain_run_group 거절 = 메시지 첫 토큰", () => {
      expect(runRefusal({ code: "VALIDATION", message: "group_not_checked: this action changed" })).toBe("group_not_checked");
      expect(runRefusal({ message: "group_off: x" })).toBe("group_off");
      expect(runRefusal("group_empty: x")).toBe("group_empty");
      expect(runRefusal({ message: "brain_off: x" })).toBe("brain_off");
      for (const tok of ["brain_paused", "step_off", "answer_other_notebook"]) expect(runRefusal({ message: `${tok}: x` })).toBe(tok);
      expect(runRefusal({ message: "something else: x" })).toBeNull();
    });
  });

  describe("문장 틀 — 로케일마다 어순, 연결 글(glue)은 저장·서명에서 빠진다", () => {
    afterEach(() => useSettingsStore.setState({ uiLang: "en" } as never));
    const text = (g: AutomationGroup, i: number) => groupLines(g, ctx([g]))[i].toks.map((k) => k.label).join("").replace(/\s+/g, " ").trim();

    it("en: 동사 먼저 / ko: 동사 끝 — 폴더 뒤에 '폴더' 가 붙어 조사가 폴더 이름과 무관하다", () => {
      const g = group("g1", [step("s1")]);
      expect(text(g, 1)).toBe("Move all notes in Unsorted to Record");
      useSettingsStore.setState({ uiLang: "ko" } as never);
      expect(text(g, 1)).toBe("정리 전 폴더의 노트 전체를 Record 폴더로 옮긴다");
      const meta = group("g2", [step("s2", { kind: "meta", result: {} })]);
      expect(text(meta, 1)).toBe("정리 전 폴더의 노트 전체에 태그를 단다");
    });

    it("트리거 줄: 칸마다 칩의 문장(로케일별 어순)", () => {
      const g = group("g1", [step("s1")], { trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", time: "03:00", start: "2026-01-01" } });
      expect(text(g, 0)).toBe("On schedule: every day at 03:00");
      useSettingsStore.setState({ uiLang: "ko" } as never);
      expect(text(g, 0)).toBe("매일 03:00 되면");
    });

    it("정돈 계열 단계 줄: 분류·위키·점검·보고서가 단계 유형(kind)으로 그려지고 폴더·옮길 곳은 낱말, 빈 칸은 점선 칩", () => {
      const tidy = group("t", [
        step("tt", { builtin_key: "tidy", kind: "tidy", scope: { roles: ["source"] }, result: { move_to: { roles: ["record"] } } }),
        step("ww", { step_no: 1, builtin_key: "wiki", kind: "wiki", scope: {}, result: {} }),
        step("ll", { step_no: 2, builtin_key: "lint", kind: "lint", scope: { roles: ["wiki"] }, result: {} }),
      ]);
      const lines = groupLines(tidy, ctx([tidy]));
      expect(lines.map((l) => l.id)).toEqual(["trigger", "tt", "ww", "ll", "result"]);
      expect(lines[1].toks.map((k) => k.label).join("")).toBe("Sort notes in Unsorted into Record");
      expect(lines[1].toks.filter((k) => k.kind !== "glue" && !k.locked).map((k) => k.kind)).toEqual(["folder", "dest"]);
      expect(lines[2].toks.find((k) => k.kind === "dest")).toBeUndefined(); // 둘 곳이 비면 엔진 기본(위키 역할 폴더) — 빈칸이 아니라 둘 곳을 말하지 않는 문장(R2)
      expect(lines[3].toks.find((k) => k.kind === "folder")!.value).toBe("r:wiki");
      const report = group("r", [step("rr", { builtin_key: "report", kind: "report", scope: {}, result: { into: { roles: ["record"] } } })]);
      expect(groupLines(report, ctx([report]))[1].toks.map((k) => k.label).join("")).toBe("Write the report in Record");
    });

    it("결과 줄: 머리 단계의 알림을 보이고, 질문 답변만 있는 그룹엔 없다 · ko 문구", () => {
      const g = group("g1", [step("s1", { notify: "chat" }), step("s2", { step_no: 1, notify: "silent" })]);
      const res = groupLines(g, ctx([g])).find((l) => l.type === "result")!;
      expect(res.toks.map((k) => `${k.kind}:${k.value}:${k.label}`)).toEqual(["notify:chat:Notify in chat"]);
      useSettingsStore.setState({ uiLang: "ko" } as never);
      expect(groupLines(g, ctx([g])).find((l) => l.type === "result")!.toks[0].label).toBe("챗 카드로 알린다");
      const answer = group("g2", [step("a", { kind: "answer" })]);
      expect(groupLines(answer, ctx([answer])).some((l) => l.type === "result")).toBe(false);
    });

    it("glue 는 lineSig 에서 빠진다 — raw 가 바뀌지 않으면 서명도 같다", () => {
      const tidy = group("t", [step("tt", { builtin_key: "tidy", kind: "tidy" }), step("u", { step_no: 1, instruction: "회의록만" })], { trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", time: "03:00", start: "2026-01-01" } });
      const lines = groupLines(tidy, ctx([tidy]));
      expect(lines.some((l) => l.toks.some((k) => k.kind === "glue"))).toBe(true);
      expect(lineSig(lines[1])).toBe(lineSig({ ...lines[1], raw: linePlainText(lines[1]), toks: lines[1].toks.filter((k) => k.kind !== "glue") }));
    });
  });
});

describe("글 줄의 조건 — 파서가 읽은 cond 칸 ↔ scope.conds (조용히 지우지 않는다)", () => {
  beforeEach(() => useSettingsStore.setState({ uiLang: "ko" } as never));
  afterEach(() => useSettingsStore.setState({ uiLang: "en" } as never));
  const tag = { field: "tag", op: "has", value: "급함" };
  const old = { field: "created", op: "before", n: 7, unit: "day", from: "today" };
  const future = { field: "future", op: "x" };
  const saved = "Inbox 폴더의 「급함」 태그가 있는 노트를 Record 폴더로 옮긴다";

  it("조건은 있는데 저장된 글에 없으면 파서가 읽는 자리(폴더의 뒤)에 넣어 보인다 · 이미 있으면 · 자리가 없으면 그대로", () => {
    const g = (line: string, conds: unknown[]) => group("g1", [step("s1", { scope: { folders: ["inbox"], conds }, config: { line } })]);
    const raw = (line: string, conds: unknown[]) => groupLines(g(line, conds), ctx([]))[1].raw;
    expect(raw("Inbox 폴더의 노트를 옮긴다", [tag, old])).toBe("Inbox 폴더의 「급함」 태그가 있는 · 만든 날 7일 넘게 지난 노트를 옮긴다");
    expect(raw(saved, [tag])).toBe(saved);
    expect(raw("노트를 옮긴다", [tag])).toBe("노트를 옮긴다");
    expect(raw("Inbox 폴더의 노트를 옮긴다", [future])).toBe("Inbox 폴더의 노트를 옮긴다"); // 계약 밖 모양은 글로 못 쓴다
  });
});
