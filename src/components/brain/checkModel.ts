/**
 * 검사(`automation_group_check`, X1)·실행(`brain_run_group`) 결과를 화면 문구로 — 서버는 고정 코드 + 짧은 params 만 준다(노트 본문 없음).
 * 문구는 `roles.ck_<code>`, 실행 거절은 VALIDATION 메시지 첫 토큰(`group_not_checked:` …)이 `roles.rn_<token>` 을 고른다.
 */
import { t } from "../../i18n/t";
import type { AutomationGroup, CheckIssue, Folder, GroupCheckReport } from "../../lib/commands.gen";
import { folderDisplayName } from "../../lib/folderScope";
import { obj, str } from "./sentenceKit";
import { verbCheckLabel } from "./verbCatalog";

export { verbCheckLabel };

export const CHECK_CODES = [
  "empty_group",
  "prev_on_first_step",
  "destructive_words",
  "trigger_cycle",
  "folder_ping_pong",
  "gate",
  "prev_ignored_riding",
  "self_arrive",
  "dup_step",
  "dup_group",
  "move_in_place",
  "opened_fallback",
  "missing_folder",
  "source_folder_missing",
  "tidy_not_source",
  "wiki_folder_missing",
  "record_folder_missing",
  "scope_excluded",
  "guide_missing",
  "guide_untrusted",
  "riding_without_classify",
  "nl_no_verb",
  "nl_multi_verb",
  "nl_hole",
  "nl_unknown",
  "nl_line_cols_mismatch",
  "nl_guide_is_folder",
  "nl_bad_subject",
  "nl_dest_required",
  "nl_loop",
  "nl_vague_end",
  "nl_no_guide",
  "nl_ambiguous_synonym",
  "nl_rewrite_caution",
  "nl_token_heavy",
  "nl_mixed_when",
  "nl_mixed_notify",
] as const;
// `nl_action_parse_failed` 는 검사 결과가 아니라 엔진 진단(diag.jsonl) 코드라 사용자 문구를 두지 않는다.
/** 문구가 따로 있는 새 거절 토큰 — `move_out_folder`(옮기기 원천 규칙 — 이제 검사 gate 메시지로도 온다) · `unknown_version`·`not_json`(가져오기) · `guide_untrusted`(지침으로 못 쓰는 노트). */
export const EXTRA_REFUSALS = ["move_out_folder", "unknown_version", "not_json", "scope_empty", "no_default", "guide_untrusted"] as const;
export const RUN_REFUSALS = ["group_not_checked", "group_off", "group_empty", "brain_off", "brain_paused", "step_off", "answer_other_notebook", "step_missing", "folder_ping_pong"] as const;
/** 저장 관문(gate) 오류 코드 — 서버의 영문 메시지는 붙이지 않고 코드별 문구로. */
const GATE_ERRORS = ["validation", "not_found"] as const;

export function checkIssueText(i: CheckIssue, folders: Folder[], groups: AutomationGroup[]): string {
  const code = (CHECK_CODES as readonly string[]).includes(i.code) ? i.code : "unknown";
  const p = obj(i.params);
  const folder = (id: unknown) => {
    const f = folders.find((x) => x.id === id);
    return f ? folderDisplayName(f) : str(id);
  };
  const group = (id: unknown) => groups.find((g) => g.id === id)?.name ?? str(id);
  const gate = i.code === "gate" ? str(p.error).toLowerCase() : "";
  const path = Array.isArray(p.path) ? p.path.map(group).join(" → ") : str(p.path);
  // 저장에서 검사로 옮겨 온 거절(Z1 후속) — `params.message` 가 옛 거절 문구 그대로. 문구가 있는 토큰(`move_out_folder:` …)이면 그 문구, 아니면 서버 영문은 붙이지 않고 코드별 일반 문구.
  if (code === "gate" && str(p.message)) {
    const r = runRefusal({ message: str(p.message) });
    if (r) return runRefusalText(r);
  }
  // 트리거 모양 거절(`on: trigger`)은 언제 줄의 문구로 — 일반 "폴더·조건·시각" 문구는 어느 줄인지 말하지 않았다(2026-11-17 감사).
  const key = code === "gate" && p.on === "trigger" ? "gate_trigger" : code === "gate" && (GATE_ERRORS as readonly string[]).includes(gate) ? `gate_${gate}` : code;
  const verb = str(p.verb) ? verbCheckLabel(str(p.verb), obj(p.config)) : "";
  const count = typeof p.count === "number" ? String(p.count) : str(p.count);
  return t(`roles.ck_${key}`, { code: i.code, word: str(p.word), path, from: folder(p.from), to: folder(p.to), folder: folder(p.folder_id), name: str(p.name) || (p.other_group_id ? group(p.other_group_id) : ""), count, ...(verb ? { verb } : {}) });
}

/** 검사 목록 한 줄 — 카드·모달이 같은 목록(`CheckList`)으로 그린다. `line` = 화면 줄 번호(언제=1, 단계 i=i+2, 알림=끝), 0 = 줄 없는 문제. */
export interface CheckRow {
  key: string;
  line: number;
  /** true = 고쳐야 저장(●), false = 알아만 두기(○). */
  blocking: boolean;
  text: string;
  issue?: CheckIssue;
}
export interface SysProblem {
  level: string;
  code: string;
  line: string;
  message: string;
  params?: unknown;
}
/**
 * 검사 결과 + AI 다듬기가 짚은 시스템 문제 → 줄 순서의 한 목록. 같은 (줄, 코드, 값)만 한 번으로 합친다 — 같은 줄의 다른 문제는 남는다.
 * `opened_fallback`·`infos` 는 알림(○).
 */
export function checkRows(rep: GroupCheckReport | null, sys: SysProblem[], group: AutomationGroup, folders: Folder[], groups: AutomationGroup[]): CheckRow[] {
  const out: CheckRow[] = [];
  const seen = new Set<string>();
  const add = (line: number, code: string, params: unknown, blocking: boolean, text: string, issue?: CheckIssue) => {
    const key = `${line}|${code}|${JSON.stringify(params ?? {})}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ key, line, blocking, text, issue });
  };
  const lineOf = (id: string | null) => {
    const n = id ? group.step_rows.findIndex((s) => s.id === id) : -1;
    return n < 0 ? 0 : n + 2;
  };
  if (rep) {
    const fromIssue = (i: CheckIssue, blocking: boolean) => add(obj(i.params).on === "trigger" ? 1 : lineOf(i.step_id), i.code, i.params, blocking, checkIssueText(i, folders, groups), i);
    (rep.issues ?? []).forEach((i) => fromIssue(i, true));
    (rep.warnings ?? []).forEach((i) => fromIssue(i, false));
    (rep.infos ?? []).forEach((i) => fromIssue(i, false));
  }
  for (const sp of sys) {
    const line = sp.line === "t" ? 1 : sp.line === "n" ? group.step_rows.length + 2 : /^\d+$/.test(sp.line) ? Number(sp.line) + 2 : 0;
    add(line, sp.code, sp.params, sp.level === "error" || sp.level === "fail", nlProblemText({ code: sp.code, message: sp.message, params: sp.params }, folders, groups));
  }
  return out.sort((a, b) => a.line - b.line || Number(b.blocking) - Number(a.blocking));
}

/** 서버 거절 메시지 → 문구 키(없으면 null — 모르는 오류는 호출부가 메시지 그대로). 토큰은 메시지 맨 앞이거나(`group_not_checked:`) `automation_save: ` 같은 접두 뒤에 올 수 있어 부분 문자열로 찾는다. */
export function runRefusal(e: unknown): (typeof RUN_REFUSALS)[number] | (typeof EXTRA_REFUSALS)[number] | null {
  const msg = e && typeof e === "object" ? str((e as { message?: unknown }).message) : typeof e === "string" ? e : "";
  for (const tok of [...RUN_REFUSALS, ...EXTRA_REFUSALS]) {
    if (msg.startsWith(`${tok}:`) || msg.includes(` ${tok}:`)) return tok;
  }
  return null;
}
export const runRefusalText = (r: (typeof RUN_REFUSALS)[number] | (typeof EXTRA_REFUSALS)[number]): string => t(`roles.rn_${r}`);
/** 거절을 사용자에게 — 문구가 있으면 문구, 없으면 서버 메시지 그대로. */
export const refusalMessage = (e: unknown): string => {
  const r = runRefusal(e);
  return r ? runRefusalText(r) : String((e as { message?: unknown } | null)?.message ?? e);
};

/** `brain_card_refine` 의 `system_problems` 항목을 사용자 문구로 바꾼다. */
export function nlProblemText(
  problem: { code: string; message: string; params?: unknown },
  folders: Folder[],
  groups: AutomationGroup[],
): string {
  if ((CHECK_CODES as readonly string[]).includes(problem.code)) {
    return checkIssueText({ step_id: null, code: problem.code, params: problem.params ?? {} }, folders, groups);
  }
  return problem.message;
}
