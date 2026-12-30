/**
 * W6 `brain_card_refine` 흐름 공유 헬퍼 — 카드(`ActionCard`)와 모달 검사 칸(`DetailCheckSection`)이 같은 로직을 쓴다.
 *
 * - 서명 일치 + 시스템 검사 통과(`skipped_ai: true`)면 AI 호출 생략을 알린다(`usability.yaml`).
 * - AI 고침(`changes.length > 0`)이 오면 즉시 반영하고 `USABILITY.undo_toast_ms`(8초) 되돌리기 토스트를 띄운다.
 * - 질문은 `USABILITY.max_questions_per_check`(최대 3개)까지만 순서대로 보여 준다.
 */
import { normalizeLang } from "../../i18n/locales";
import { t } from "../../i18n/t";
import { reportFallback } from "../../lib/diag";
import { call, callSilent } from "../../lib/invoke";
import { BUILT_IN_STATUSES, statusLabel } from "../../lib/status";
import { useTaxonomyStore } from "../../stores/taxonomy";
import { showUndoToast } from "../../lib/undo";
import type {
  AutomationGroup,
  BrainCardRefine,
  BrainNlSystemProblem,
  BrainRefineOption,
  BrainRefineQuestion,
  RoleRow,
} from "../../lib/commands.gen";
import { useSettingsStore } from "../../stores/settings";
import { groupLines, linePlainText, notifyTargets, type LineCtx } from "./actionModel";
import { obj, str } from "./sentenceKit";
import { USABILITY } from "./usability";

export interface CardLineSnapshot {
  when: string;
  steps: string[];
  notify: string;
}

/** 서버 줄 참조(`t` · 단계 번호 0.. · `n`) → 그 줄 글 — 질문·시스템 문제가 같은 참조를 쓴다. */
export const lineOfRef = (l: CardLineSnapshot, ref: string): string => (ref === "t" ? l.when : ref === "n" ? l.notify : /^\d+$/.test(ref) ? (l.steps[Number(ref)] ?? "") : "");
/** 줄 참조 → 화면 줄 번호(언제 = 1, 단계 i = i+2, 알림 = 끝) — `checkRows` 와 같은 번호. */
export const lineNoOfRef = (ref: string, steps: number): number => (ref === "t" ? 1 : ref === "n" ? steps + 2 : /^\d+$/.test(ref) ? Number(ref) + 2 : 1);

export interface RefineSaveApi {
  /** 저장 뒤 그룹을 다시 읽는다(없으면 안 읽음). */
  reload?: () => Promise<unknown> | unknown;
}

export interface RefineRunOutcome {
  refined: BrainCardRefine | null;
  skippedAi: boolean;
  /** AI 제안이 검사(지어내기·누락)를 못 넘어 원문을 그대로 둠 */
  aiRejected: boolean;
  /** AI 가 필요한 카드인데 AI 를 못 불렀다 — 오류 코드(꺼짐·한도·시간 초과·오류). 코드 다듬기 결과·질문은 그대로 온다(R1). */
  aiUnavailable: string | null;
  applied: boolean;
  questions: BrainRefineQuestion[];
  systemProblems: BrainNlSystemProblem[];
}

export function extractCardLines(group: AutomationGroup, ctx?: LineCtx): CardLineSnapshot {
  const savedWhen = str(obj(group.trigger).trigger_text).trim();
  const savedSteps = group.step_rows.map((s) => str(obj(s.config).line).trim());
  const savedNotify = notifyTargets(group).map((s) => str(obj(s.result).notify_text).trim()).find(Boolean) ?? "";

  if (!ctx) {
    return { when: savedWhen, steps: savedSteps, notify: savedNotify };
  }
  const lines = groupLines(group, ctx);
  const when = savedWhen || linePlainText(lines.find((l) => l.type === "trigger") ?? { toks: [], text: "" });
  const stepLines = lines.filter((l) => l.type === "step");
  const steps = group.step_rows.map((_s, i) => savedSteps[i] || (stepLines[i] ? linePlainText(stepLines[i]) : ""));
  const resLine = lines.find((l) => l.type === "result");
  const notify = savedNotify || (resLine ? linePlainText(resLine) : "");
  return { when, steps, notify };
}

/** 조건 낱말의 상태 이름 → 키 — 내장 3종(사용자가 바꾼 이름 포함)과 이 노트북의 커스텀 상태. 서버(`compile`)가 줄의 상태 이름을 키로 풀 때 쓴다. */
export function statusKeys(): Record<string, string> {
  const custom = useTaxonomyStore.getState().statuses;
  const out: Record<string, string> = {};
  for (const key of [...BUILT_IN_STATUSES.map((b) => b.key as string), ...custom.map((c) => c.id)]) out[statusLabel(key, custom)] = key;
  return out;
}

/**
 * 카드 줄 저장 — **줄 글만** 서버(`automation_card_save_lines`)로 보낸다. 줄 → 실행 칸 변환(kind·scope·result·config·트리거)은 Rust `compile` 한 곳이라
 * 줄과 칸이 어긋나지 않는다(옛 손 조립은 `config.line` 만 덮어 검사와 실행이 다른 것을 보게 했다). 서버가 지금 DB 와 비교해 바뀐 것만 쓰므로 되돌리기도 같은 길(옛 글을 보낸다).
 * 단계 수는 줄 수를 따른다(줄이 늘면 새 단계, 줄이 줄면 사용자 단계가 사라진다). 쓰고 나면 `api.reload` 로 다시 읽는다. 실패는 호출자가 붙잡는다(`call` 이 토스트).
 */
export async function persistCardLines(group: AutomationGroup, workspaceId: string, _roles: RoleRow[], api: RefineSaveApi, next: CardLineSnapshot, _baseline?: CardLineSnapshot): Promise<void> {
  void workspaceId;
  const steps = next.steps.map((line, i) => {
    const row = group.step_rows[i];
    return { ...(row ? { id: row.id } : {}), ...(line.trim() ? { line } : {}) };
  });
  await call("automation_card_save_lines", { group_id: group.id, when: next.when, steps, notify: next.notify, status_keys: statusKeys() });
  await api.reload?.();
}

function isValidRefinePayload(v: unknown): v is BrainCardRefine {
  if (!v || typeof v !== "object") return false;
  const o = v as Partial<BrainCardRefine>;
  return Array.isArray(o.steps) && Array.isArray(o.questions) && Array.isArray(o.changes);
}

export function clampRefineQuestions(questions: BrainRefineQuestion[]): BrainRefineQuestion[] {
  return questions.slice(0, USABILITY.max_questions_per_check);
}

export async function runCardRefine({
  group,
  workspaceId,
  roles,
  api,
  currentLines,
  onApplied,
}: {
  group: AutomationGroup;
  workspaceId: string;
  roles: RoleRow[];
  api: RefineSaveApi;
  currentLines: CardLineSnapshot;
  onApplied?: (next: CardLineSnapshot) => void;
}): Promise<RefineRunOutcome> {
  const hasAny =
    currentLines.when.trim() !== "" ||
    currentLines.steps.some((s) => s.trim() !== "") ||
    currentLines.notify.trim() !== "";
  if (!hasAny) {
    return { refined: null, skippedAi: false, aiRejected: false, aiUnavailable: null, applied: false, questions: [], systemProblems: [] };
  }

  const locale = normalizeLang(useSettingsStore.getState().uiLang || "ko");
  const raw = await callSilent<BrainCardRefine>("brain_card_refine", {
    workspace_id: workspaceId,
    group_id: group.id,
    name: group.name,
    when: currentLines.when,
    steps: currentLines.steps,
    notify: currentLines.notify,
    locale,
  }).catch(() => null); // silent-ok: refine falls back to system check alone

  if (!isValidRefinePayload(raw)) {
    return { refined: null, skippedAi: false, aiRejected: false, aiUnavailable: null, applied: false, questions: [], systemProblems: [] };
  }

  const questions = clampRefineQuestions(raw.questions);
  const systemProblems = raw.system_problems ?? [];
  const nextLines: CardLineSnapshot = {
    when: raw.when ?? currentLines.when,
    steps: raw.steps.length ? raw.steps : currentLines.steps,
    notify: raw.notify ?? currentLines.notify,
  };
  const changed =
    !raw.skipped_ai &&
    (raw.changes.length > 0 ||
      nextLines.when !== currentLines.when ||
      nextLines.notify !== currentLines.notify ||
      JSON.stringify(nextLines.steps) !== JSON.stringify(currentLines.steps));

  if (changed) {
    const prevSnapshot: CardLineSnapshot = {
      when: currentLines.when,
      steps: [...currentLines.steps],
      notify: currentLines.notify,
    };
    onApplied?.(nextLines);
    await persistCardLines(group, workspaceId, roles, api, nextLines);
    showUndoToast(
      t("roles.undo_ai_refined", { count: Math.max(1, raw.changes.length) }),
      () => {
        onApplied?.(prevSnapshot);
        void persistCardLines(group, workspaceId, roles, api, prevSnapshot, nextLines);
      },
      { delayMs: USABILITY.undo_toast_ms },
    );
  }

  return {
    refined: raw,
    skippedAi: Boolean(raw.skipped_ai && USABILITY.skip_ai_on_matching_signature),
    aiRejected: Boolean(raw.ai_rejected),
    aiUnavailable: raw.ai_unavailable ?? null,
    applied: changed,
    questions,
    systemProblems,
  };
}

/** 질문이 겨냥한 줄의 정체 — 원문 텍스트가 아니라 자리(when / notify / 단계 인덱스). 질문 세트가 도착한 시점에 한 번 정한다. */
export type RefineLineRef = "when" | "notify" | number;

export interface RefineTargets {
  refs: (RefineLineRef | null)[];
  /** 질문 i 를 처음 적용하기 직전 그 줄의 글. 다시 고르면 여기서 출발하고 "그대로" 는 여기로 되돌린다. */
  before: (string | undefined)[];
}

function lineAt(cur: CardLineSnapshot, ref: RefineLineRef): string {
  return ref === "when" ? cur.when : ref === "notify" ? cur.notify : (cur.steps[ref] ?? "");
}

/** 해석 기록에 남길 답 — 단계 줄을 겨냥한 Q-verb·Q-folder 질문에서 보기를 고른 전·후 줄(§5.2b). 기록할 게 아니면 null. */
export function decisionOf(
  q: BrainRefineQuestion | undefined,
  targets: RefineTargets,
  qIndex: number,
  cur: CardLineSnapshot,
  next: CardLineSnapshot,
): { kind: string; before: string; after: string } | null {
  const ref = targets.refs[qIndex];
  if (!q || typeof ref !== "number" || (q.kind !== "Q-verb" && q.kind !== "Q-folder")) return null;
  const before = targets.before[qIndex] ?? lineAt(cur, ref);
  const after = next.steps[ref] ?? "";
  return before && after && before !== after ? { kind: q.kind, before, after } : null;
}

/** 질문 세트가 도착했을 때(줄이 아직 질문 전 상태) 각 질문의 대상 줄을 확정한다. 못 찾으면 null — 폴백으로 다른 줄을 건드리지 않는다. */
export function resolveRefineTargets(cur: CardLineSnapshot, questions: BrainRefineQuestion[]): RefineTargets {
  const refs = questions.map((q): RefineLineRef | null => {
    const target = (q.line || q.options.find((o) => o.line)?.line || "").trim();
    if (!target) return null;
    if (cur.when.trim() === target) return "when";
    const idx = cur.steps.findIndex((s) => s.trim() === target);
    if (idx >= 0) return idx;
    if (cur.notify.trim() === target) return "notify";
    return null;
  });
  return { refs, before: questions.map(() => undefined) };
}

/**
 * 질문 `qIndex` 의 보기를 줄에 반영한다. 다시 고르면 같은 줄을 새 보기로 덮어쓰고,
 * `text === null`("그대로")은 그 질문 적용 전 글로 되돌린다. 바꿀 게 없거나 대상을 못 찾으면 null.
 * `targets.before` 를 갱신한다(호출자가 세션 동안 같은 객체를 들고 있어야 한다).
 */
export function applyOptionToLines(
  cur: CardLineSnapshot,
  targets: RefineTargets,
  qIndex: number,
  option: BrainRefineOption,
): CardLineSnapshot | null {
  const ref = targets.refs[qIndex] ?? null;
  if (ref === null || (typeof ref === "number" && ref >= cur.steps.length)) {
    reportFallback("brain.refine", "target_unresolved", `q${qIndex}`);
    return null;
  }
  const before = targets.before[qIndex];
  if (option.text === null && before === undefined) return null;
  if (before === undefined) targets.before[qIndex] = lineAt(cur, ref);
  const text = option.text ?? (before as string);
  const next: CardLineSnapshot = { when: cur.when, steps: [...cur.steps], notify: cur.notify };
  if (ref === "when") next.when = text;
  else if (ref === "notify") next.notify = text;
  else next.steps[ref] = text;
  return next;
}
