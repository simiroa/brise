/**
 * ✎ 모달 "프롬프트" 칸의 순수 계산 — 지금 줄 → 자연어 글(로케일 문장 틀 그대로), 변환 응답(`automation_group_draft`) → 줄마다 고침/새 줄/그대로 · 지울 단계, 응답 단계 → 저장 칸.
 * 변환은 저장하지 않는다 — [적용] 만 기존 저장 커맨드(`automation_save`·`automation_group_save`·`automation_delete`)를 부른다. 내장·질문 답변 단계는 건드리지 않는다(응답에 있어도 무시, 지우지도 않는다).
 */
import { t } from "../../i18n/t";
import type { AutomationGroup, AutomationSaveInput, AutomationStep, DraftStep, GroupDraft, RoleRow } from "../../lib/commands.gen";
import { lineSig, notifyLabel, groupNotify, partsOfStep, stepLine, stepLineOf, triggerText, type LineCtx } from "./actionModel";
import { obj, tokensText } from "./sentenceKit";

/** 사용자 단계 — 변환이 바꾸거나 지울 수 있는 것(옮기기·메타). 정돈 계열·질문 답변 단계는 건드리지 않는다. */
export const userSteps = (g: AutomationGroup): AutomationStep[] => g.step_rows.filter((s) => s.kind === "move" || s.kind === "meta");

const lineText = (toks: Parameters<typeof tokensText>[0], text: string) => `${tokensText(toks)}${text ? ` — ${text}` : ""}`;

/** 지금 정의 → 프롬프트 칸의 시작 글(한 줄에 한 문장: 언제 · 단계마다 · 결과). */
export function promptOf(g: AutomationGroup, ctx: LineCtx): string {
  const trigRaw = typeof (g.trigger as Record<string, unknown> | null)?.trigger_text === "string" ? String((g.trigger as Record<string, unknown>).trigger_text).trim() : "";
  const steps = g.step_rows.map((s) => stepLine(s, ctx));
  const notifyRaw = g.step_rows.map((s) => (typeof (s.result as Record<string, unknown> | null)?.notify_text === "string" ? String((s.result as Record<string, unknown>).notify_text).trim() : "")).find(Boolean) ?? "";
  const lines = [
    trigRaw || triggerText(g, ctx),
    ...steps.map((l) => (l.raw ? l.raw : lineText(l.toks, l.text))),
    notifyRaw || t("roles.pr_result", { result: notifyLabel(groupNotify(g)) }),
  ];
  return lines.join("\n");
}

export type DraftTag = "edit" | "new" | "same";
export interface DraftLineView {
  id: string | null;
  tag: DraftTag;
  text: string;
  /** 서버가 이 줄에 붙인 메모(`gate: steps[i] …`) — 저장 관문이 거절할 만한 곳. */
  notes: string[];
}
export interface DraftView {
  trigText: string;
  trigChanged: boolean;
  lines: DraftLineView[];
  removed: { id: string; text: string }[];
  notify: string;
  notifyChanged: boolean;
  /** 서버가 트리거에 붙인 메모(`trigger: …`). */
  trigNotes: string[];
  /** 줄에 안 붙는 나머지 메모. */
  notes: string[];
  /** 아무것도 안 바뀐다 — [적용] 이 할 일이 없다. */
  noop: boolean;
}

const stepOfDraft = (d: DraftStep): AutomationStep => ({
  id: d.id ?? "",
  step_no: 0,
  kind: d.kind,
  builtin_key: null,
  name: d.name ?? "",
  instruction: d.instruction ?? "",
  condition: d.condition ?? "",
  scope: d.scope,
  result: d.result,
  config: d.config ?? {},
  notify: null,
  input_source: d.input_source === "prev" ? "prev" : "folder",
  held: false,
  rides_tidy: false,
  trial_left: 0,
  scope_folders: [],
  dest_folders: [],
  grade_overrides: {},
  trigger_kind: "manual",
  trigger: {},
  rank: 0,
});

/** 응답에서 바꿀 수 있는 단계만 — 내장·질문 답변 id 는 무시한다. */
export const editableDraftSteps = (g: AutomationGroup, d: GroupDraft): DraftStep[] => {
  const fixed = new Set(g.step_rows.filter((s) => s.kind !== "move" && s.kind !== "meta").map((s) => s.id));
  return d.steps.filter((s) => !s.id || !fixed.has(s.id)).filter((s) => s.kind === "move" || s.kind === "meta");
};

export function draftView(g: AutomationGroup, d: GroupDraft, ctx: LineCtx): DraftView {
  const steps = editableDraftSteps(g, d);
  // 메모 접두 — `trigger: …` 는 트리거 줄, `gate: steps[i] …` 는 응답의 i 번째 단계(편집 가능한 단계로 걸러지기 전 순번)에.
  const notesAt = new Map<DraftStep, string[]>();
  const trigNotes: string[] = [];
  const restNotes: string[] = [];
  for (const n of d.notes ?? []) {
    const m = /^gate:\s*steps\[(\d+)\]\s*(.*)$/s.exec(n);
    const target = m ? d.steps[Number(m[1])] : undefined;
    if (m && target) notesAt.set(target, [...(notesAt.get(target) ?? []), m[2]]);
    else if (n.startsWith("trigger:")) trigNotes.push(n.slice(8).trim());
    else restNotes.push(n);
  }
  const byId = new Map(g.step_rows.map((s) => [s.id, s]));
  const lines = steps.map((ds): DraftLineView => {
    const line = stepLineOf(partsOfStep(stepOfDraft(ds)), ctx);
    const old = ds.id ? byId.get(ds.id) : undefined;
    const tag: DraftTag = !old ? "new" : lineSig(stepLine(old, ctx)) === lineSig(line) ? "same" : "edit";
    return { id: ds.id ?? null, tag, text: lineText(line.toks, line.text), notes: notesAt.get(ds) ?? [] };
  });
  const keep = new Set(steps.map((s) => s.id).filter(Boolean));
  const removed = userSteps(g)
    .filter((s) => !keep.has(s.id))
    .map((s) => {
      const l = stepLine(s, ctx);
      return { id: s.id, text: lineText(l.toks, l.text) };
    });
  const draftGroup = { ...g, trigger_kind: d.trigger_kind as AutomationGroup["trigger_kind"], trigger: d.trigger };
  const trigText = triggerText(draftGroup, ctx);
  const trigChanged = trigText !== triggerText(g, ctx);
  const notify = d.notify || groupNotify(g);
  const notifyChanged = notify !== groupNotify(g);
  return { trigText, trigChanged, lines, removed, notify, notifyChanged, trigNotes, notes: restNotes, noop: !trigChanged && !notifyChanged && removed.length === 0 && lines.every((l) => l.tag === "same") };
}

/** 응답 단계 → `automation_save` 칸. 기존 단계는 저장된 행 위에 바뀐 칸만(등급·프로필 보존), 새 단계는 서버가 시험 운행·기준선을 정한다. */
export function draftStepPayload(row: RoleRow | undefined, ds: DraftStep, workspaceId: string, groupId: string, stepNo: number, notify: string): AutomationSaveInput {
  const kind = ds.kind === "meta" ? "meta" : "move";
  const draftResult = obj(ds.result);
  const input = ds.input_source === "prev" ? "prev" : "folder";
  if (row) {
    const result = { ...obj(row.result), ...draftResult, ...(notify ? { notify } : {}) };
    const config = { ...(kind === "meta" && row.kind !== "meta" ? { fields: ["tags"] } : {}), ...obj(row.config), ...obj(ds.config) };
    return {
      workspace_id: workspaceId,
      id: row.id,
      kind,
      name: row.name,
      instruction: ds.instruction ?? "",
      condition: ds.condition ?? row.condition,
      trigger_kind: row.trigger_kind,
      trigger: row.trigger ?? {},
      scope: ds.scope ?? {},
      result,
      config,
      grade_overrides: row.grade_overrides ?? {},
      rank: row.rank,
      group_id: groupId,
      input_source: input,
    };
  }
  return {
    workspace_id: workspaceId,
    kind,
    name: ds.name || (kind === "meta" ? t("roles.detail_meta") : t("roles.detail_move")),
    instruction: ds.instruction ?? "",
    condition: ds.condition ?? "",
    trigger_kind: "manual",
    trigger: {},
    scope: ds.scope ?? {},
    result: { where: "note_itself", ...draftResult, notify: notify || "silent" },
    config: { ...(kind === "meta" ? { fields: ["tags"] } : {}), ...obj(ds.config) },
    grade_overrides: {},
    group_id: groupId,
    step_no: stepNo,
    input_source: input,
  };
}

/** 저장된 행 전체 + 바뀐 칸 몇 개 → `automation_save` 칸(빠진 칸은 서버가 비우므로 행 전체를 싣는다). 검사 [고치기] 가 쓴다. */
export function rowPayload(row: RoleRow, workspaceId: string, groupId: string, patch: Partial<AutomationSaveInput>): AutomationSaveInput {
  return {
    workspace_id: workspaceId,
    id: row.id,
    kind: row.kind,
    name: row.name,
    instruction: row.instruction,
    condition: row.condition,
    trigger_kind: row.trigger_kind,
    trigger: row.trigger ?? {},
    scope: row.scope,
    result: row.result,
    config: row.config,
    grade_overrides: row.grade_overrides ?? {},
    rank: row.rank,
    group_id: groupId,
    ...patch,
  };
}
