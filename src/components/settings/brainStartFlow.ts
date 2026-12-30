/**
 * [시작하기] 한 번이 부르는 순서(PLAN-2026-12-19 G1) — 새 기능을 만들지 않고 있는 명령만 잇는다.
 *   ① `brain_apply_roles`(start) — 정돈(+돌아보기)을 세운다. 정돈은 '직접'으로 선다(Rust `hold_note_changing_groups`). 한 트랜잭션.
 *   ② 돌아보기 예약 — `automation_card_save_frame` + `automation_group_check`(보고서는 노트를 바꾸지 않는다).
 *   ③ 방식 적용(기본이 아니면) — **노트북을 먼저 끄고**(`brain_disable`) `brain_method_preview` → `brain_method_apply`. 새 방식의 카드는 켜진 채 만들어지므로,
 *      노트를 바꾸는 새 카드를 '직접'으로 누르고(원래 일정은 기억) 검사까지 한 뒤에야 다시 켠다(`brain_enable`) — `hold_note_changing_groups` 가 프런트에서 못 닿는 자리.
 *      하나라도 못 누르면 방식을 되돌린다(`brain_method_undo` — 만든 카드를 지운다). 노트북은 꺼진 채라 되돌리기까지 실패해도 돌지 않는다.
 * 고른 정리 주기는 어디에도 쓰지 않고 기억만 한다(`brainStartPlan`) — 변경 미리보기에서 동의할 때 `useBrain.enableAutoTidy` 가 켠다.
 * 기기 스위치(`brain_enabled`)는 호출한 화면이 모두 성공한 뒤에 쓴다. 다른 노트북에서 이미 켜 두었을 수 있어 그것만 믿지 않는다 — ③ 이 노트북 스위치로 막는다.
 * ponytail: ①~③ 은 명령 셋이라 사이에서 멈출 수 있다. `progress` 가 끝낸 단계를 기억해 다시 누르면 이어서 한다. 단일 명령(`brain_start`)이 생기면 이 파일은 그 호출 하나로 줄어든다.
 */
import { call, callSilent } from "../../lib/invoke";
import { todayIso } from "../../lib/dateUtils";
import { clearStartPlan, cycleWhen, writeStartPlan, type Cycle, type HeldGroup } from "../../lib/brainStartPlan";
import { pickTidyGroup } from "./useBrain";
import type { AutomationGroup, BrainMethodPreview, GroupCheckReport } from "../../lib/commands.gen";
import type { Cond } from "../brain/condModel";
import { builtinDef } from "../brain/roleSentence";

const MAX_CONDS = 10;

export type ReviewChoice = "none" | "weekly" | "daily";
export interface StartChoice {
  method: string;
  review: ReviewChoice;
  cycle: Cycle;
  time: string;
  /** 정돈 단계 `scope.conds` — 비어 있으면 기본(조건 없음, 추가 저장 0). */
  conds?: Cond[];
}
/** 끝낸 단계 — 같은 모달에서 다시 누르면 건너뛴다. */
export interface StartProgress {
  roles: boolean;
  review: ReviewChoice;
  /** 카드까지 모두 누른 방식("basic" = 아직 안 바꿨다). */
  method: string;
  /** 조건(`scope.conds`)까지 저장·검사했는가. */
  condsApplied: boolean;
  /** 선택 입력(내 상황·제외 폴더)을 이미 저장했는가 — 재시도 중복 방지. */
  contextSaved: boolean;
  /** 방식을 바꾸기 전의 그룹 — 여기 없는 켜진 그룹이 "새 카드"다. 첫 시도 때 한 번만 찍는다(다시 찍으면 못 누른 카드가 옛것으로 보인다). */
  before: string[] | null;
  held: HeldGroup[];
  /** ③ 이 노트북을 꺼 두었다 — 끝에 다시 켠다. */
  paused: boolean;
}
export const freshProgress = (): StartProgress => ({ roles: false, review: "none", method: "basic", condsApplied: false, contextSaved: false, before: null, held: [], paused: false });

function mergeConds(existing: unknown, added: Cond[]): Cond[] {
  const base = Array.isArray(existing) ? (existing.filter((x): x is Cond => !!x && typeof x === "object") as Cond[]) : [];
  const seen = new Set(base.map((c) => JSON.stringify(c)));
  const out = [...base];
  for (const c of added) {
    const key = JSON.stringify(c);
    if (seen.has(key) || out.length >= MAX_CONDS) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

const REVIEW_WHEN: Record<Exclude<ReviewChoice, "none">, { rrule: string; time: string }> = {
  weekly: { rrule: "FREQ=WEEKLY;BYDAY=MO", time: "09:00" },
  daily: { rrule: "FREQ=DAILY", time: "21:00" },
};

const listGroups = async (ws: string): Promise<AutomationGroup[]> => (await call<{ groups: AutomationGroup[] }>("automation_list", { workspace_id: ws })).groups;
const headKind = (g: AutomationGroup): string => g.step_rows[0]?.kind ?? "";

/** 노트를 바꾸는 그룹인가 — Rust `hold_note_changing_groups` 와 같은 기준(보고서·질문 답변 머리는 제외, 들어오면·반복만). */
export const changesNotes = (g: AutomationGroup): boolean => (g.trigger_kind === "arrive" || g.trigger_kind === "repeat") && headKind(g) !== "report" && headKind(g) !== "answer";

export async function holdGroup(g: AutomationGroup, conds?: Cond[]): Promise<void> {
  const head = g.step_rows[0];
  const steps = head && conds?.length ? [{ id: head.id, conds: mergeConds(head.scope?.conds, conds) }] : undefined;
  await call("automation_card_save_frame", { group_id: g.id, when: { trigger_kind: "manual", trigger: {} }, ...(steps ? { steps } : {}) });
  // 예약은 통과 버전만 본다 — 검사까지 해야 '직접'이 통과 버전이 된다.
  await call<GroupCheckReport>("automation_group_check", { group_id: g.id });
}

export async function runBrainStart(ws: string, choice: StartChoice, progress: StartProgress): Promise<void> {
  const when = cycleWhen(choice.cycle, choice.time);
  const conds = choice.conds?.length ? choice.conds : undefined;
  const remember = () => writeStartPlan(ws, { when, held: progress.held });
  if (!progress.roles) {
    const defs = [builtinDef("tidy"), ...(choice.review !== "none" ? [builtinDef("report")] : [])];
    await call("brain_apply_roles", { workspace_id: ws, defs, start: true });
    progress.roles = true;
  }
  // 동의 때 쓸 주기는 정돈이 선 직후 기억한다 — 뒤 단계가 멈춰도 동의 길은 열려 있다.
  remember();
  if (choice.review !== "none" && progress.review !== choice.review) {
    const g = (await listGroups(ws)).find((x) => headKind(x) === "report");
    if (g) {
      const w = REVIEW_WHEN[choice.review];
      await call("automation_card_save_frame", { group_id: g.id, when: { trigger_kind: "repeat", trigger: { ...w, start: todayIso() } }, notify: "chat" });
      await call<GroupCheckReport>("automation_group_check", { group_id: g.id });
    }
    progress.review = choice.review;
  }
  if (choice.method !== progress.method) {
    progress.before ??= (await listGroups(ws)).map((g) => g.id);
    const before = new Set(progress.before);
    const pv = await call<BrainMethodPreview>("brain_method_preview", { workspace_id: ws, method: choice.method });
    await call("brain_disable", { workspace_id: ws });
    progress.paused = true;
    progress.held = [];
    let applied = false;
    try {
      await call("brain_method_apply", { workspace_id: ws, method: choice.method, map: Object.fromEntries(pv.rows.map((r) => [r.folder_id, r.suggested])), keep_acts: true });
      applied = true;
      for (const g of (await listGroups(ws)).filter((x) => !before.has(x.id) && x.enabled && changesNotes(x))) {
        const applyHere = headKind(g) === "tidy" ? conds : undefined;
        await holdGroup(g, applyHere);
        if (applyHere) progress.condsApplied = true;
        progress.held.push({ group_id: g.id, trigger_kind: g.trigger_kind, trigger: g.trigger });
      }
    } catch (e) {
      progress.held = [];
      progress.condsApplied = false;
      if (applied) {
        try {
          await callSilent("brain_method_undo", { workspace_id: ws });
          progress.method = "basic";
        } catch {
          // silent-ok: callSilent 가 진단 로그에 남겼다 — 노트북이 꺼져 있어 카드는 돌지 않고, 다시 누르면 남은 새 카드를 마저 누른다(`before`)
        }
      }
      throw e;
    }
    progress.method = choice.method;
    remember();
  }
  if (conds && !progress.condsApplied) {
    const groups = await listGroups(ws);
    const g = pickTidyGroup(groups);
    const head = g?.step_rows[0];
    if (g && head) {
      await call("automation_card_save_frame", { group_id: g.id, steps: [{ id: head.id, conds: mergeConds(head.scope?.conds, conds) }] });
      await call<GroupCheckReport>("automation_group_check", { group_id: g.id });
    }
    progress.condsApplied = true;
  }
  if (progress.paused) {
    await call("brain_enable", { workspace_id: ws });
    progress.paused = false;
  }
}

/** 시작을 그만두기 — 이미 선 것이 있으면 이 노트북만 끈다(기기 스위치는 쓰지 않았다). 정돈과 방식 카드는 '직접'이거나 되돌려져 있다. */
export async function abandonStart(ws: string, progress: StartProgress): Promise<void> {
  clearStartPlan(ws);
  if (!progress.roles) return;
  if (!progress.paused) await call("brain_disable", { workspace_id: ws });
}
