/**
 * 액션(저장 그룹) 화면의 순수 계산 — 저장 그룹 → 줄·낱말, 에디터 문서 → 줄, 줄 → `automation_save` 칸 (PLAN-2026-11-11 4차 V1b, 시안 F).
 * **저장된 것만 낱말로 그린다**: 행동은 옮기기·메타 둘(질문 답변·보고서·정돈은 잠긴 표시), 입력은 `input_source`, 폴더는 scope, 결과는 `result.move_to`.
 * 줄 → 저장 칸 변환은 서버 한 곳(`automation_card_save_lines` → Rust `automation::compile`, PLAN-2026-11-17 D4) — 여기에는 칸을 만드는 함수가 없다(질문 답변 단계의 글 칸 `stepTextPayload` 만).
 */
import { t } from "../../i18n/t";
import type { AutomationGroup, AutomationStep, Folder, StatusEntry } from "../../lib/commands.gen";
import type { BrainSettings } from "../settings/useBrain";
import { condLabel, condOf, lineWithConds } from "./condModel";
import { emptyTok, folderGroupLabel, glueTok, obj, refsOf, sentence, str, tokensText, type Tok } from "./sentenceKit";
import { trigStateOf, trigToks, type TrigState } from "./triggerModel";
import { verbPreviewLabel, verbResultField } from "./verbCatalog";

export type { Tok, TokKind } from "./sentenceKit";


export type LineKind = "trigger" | "step" | "result";
export interface Line {
  /** 단계 행 id — 새 줄은 "", 트리거 줄 "trigger", 결과 줄 "result". */
  id: string;
  type: LineKind;
  toks: Tok[];
  text: string;
  /** 저장된/입력된 자연어 원문 한 줄(config.line / trigger_text / notify_text). */
  raw?: string;
}

export interface LineCtx {
  /** 상태 키 → 이름(조건 낱말) — 없으면 키 그대로. */
  statusName?: (key: string) => string;
  /** 이 노트북의 커스텀 상태 — 조건 메뉴의 칸반 상태 목록. */
  statuses?: StatusEntry[];
  folders: Folder[];
  groups: AutomationGroup[];
  settings: BrainSettings;
  presetName: (id: string) => string | undefined;
  /** 자연어 지침 노트 자동 완성 · `「노트」` 매칭용 제목 목록. */
  notes?: string[];
}

/** 레지스트리의 정돈 계열 단계 유형(Z1) — 분류·위키 가꾸기·위키 점검·보고서. 어느 카드에든 넣는 보통 단계다. */
export const SPECIAL_KINDS = ["tidy", "wiki", "lint", "report"] as const;
export type SpecialKind = (typeof SPECIAL_KINDS)[number];
export const isSpecialKind = (k: string): k is SpecialKind => (SPECIAL_KINDS as readonly string[]).includes(k);

// ── 낱말 라벨 ────────────────────────────────────────────

export const inputLabel = (v: string) => (v === "prev" ? t("roles.input_prev") : t("roles.input_folder"));

/** 문장 속 낱말 — 동사형 행동, 입력 낱말. 메뉴는 위 명사형 그대로. */
export const actionVerb = (v: string): string => verbPreviewLabel(v);
export const inputWord = (v: string) => (v === "prev" ? t("roles.in_prev") : t("roles.in_all"));

// ── 트리거 ───────────────────────────────────────────────

/** 그룹 트리거 한 문장 — 실행 시각은 카드의 "언제" 줄(그룹 트리거)이 소유한다(Z3). */
export function triggerText(g: AutomationGroup, ctx: LineCtx, draft?: TrigState | null): string {
  return tokensText(trigToks(draft ?? trigStateOf(g), g, ctx.groups, ctx.folders));
}

// ── 줄 ───────────────────────────────────────────────────

const actTok = (value: string, locked = false): Tok => ({ kind: "action", value, label: actionVerb(value), ...(locked ? { locked } : {}) });

/** 단계 행의 글 칸 — 지침이 있거나 조건도 비었으면 지침, 아니면 조건(옮기기는 조건이 매칭 규칙이다). 보일 글과 저장 칸을 같은 규칙으로 정한다. */
export const textFieldOf = (r: { instruction: string; condition: string }): "instruction" | "condition" => (r.instruction.trim() || !r.condition.trim() ? "instruction" : "condition");

/** 단계 행의 글(지침 또는 조건) — 내장·질문 답변 줄도 글은 보이고 고친다. */
const stepText = (s: AutomationStep): string => (textFieldOf(s) === "instruction" ? s.instruction : s.condition).trim();

export function stepLine(s: AutomationStep, ctx: LineCtx): Line {
  const savedLine = str(obj(s.config).line).trim();
  if (s.kind === "answer") {
    const preset = ctx.presetName(str(obj(s.config).preset_id)) ?? t("roles.answer_preset_missing");
    return { id: s.id, type: "step", text: stepText(s), toks: sentence(t("roles.sent_answer"), { action: [actTok("answer", true)], dest: [glueTok(preset)] }), ...(savedLine ? { raw: savedLine } : {}) };
  }
  const base = stepLineOf(partsOfStep(s), ctx);
  // 조건은 있는데 저장된 글에 안 보이면(메뉴로 단 조건 · 옛 행) 글에 넣어 보인다 — 그래야 글에서 지우는 것이 조건을 지우는 것이 된다.
  return savedLine ? { ...base, raw: s.kind === "wiki" || s.kind === "report" ? savedLine : lineWithConds(savedLine, condOf(s.scope), ctx.statusName) } : base;
}

/** 사용자 단계 한 줄의 칸 — 저장된 행과 에디터 줄(DocLine)이 같은 모양으로 오간다(`stepLineOf` 가 문장으로 그린다). */
export interface StepParts {
  id: string;
  /** "" = 행동 칩을 지운 빈칸(저장 못 함 — 검사가 판정). */
  kind: "move" | "meta" | SpecialKind | "";
  /** 폴더 참조(`f:<id>`·`r:<role>`). */
  folders: string[];
  dests: string[];
  input: "folder" | "prev";
  /** `condModel` 낱말 값 — "" = 조건 없음. */
  cond: string;
  text: string;
  /** 가져오기에서 못 맞춘 폴더 이름(없으면 없음) — 그 칩은 "「이름」 폴더 없음" 주황 점선. 채우면 서버가 표를 지운다. */
  missing?: { folder?: string; dest?: string };
}
/** 가져오기가 남긴 이름 표(`missing_folders`/`missing_folder`) → 첫 이름. 문자열·배열·객체 어느 모양이든 읽는다. */
export function missingName(o: unknown): string | undefined {
  const m = obj(o).missing_folders ?? obj(o).missing_folder;
  if (typeof m === "string") return m || undefined;
  if (Array.isArray(m)) return m.find((x): x is string => typeof x === "string" && !!x);
  const vals = Object.values(obj(m));
  return vals.find((x): x is string => typeof x === "string" && !!x) ?? Object.keys(obj(m))[0];
}
export function partsOfStep(s: AutomationStep): StepParts {
  return {
    id: s.id,
    kind: isSpecialKind(s.kind) ? s.kind : s.kind === "meta" ? "meta" : "move",
    folders: refsOf(s.scope, "scope"),
    dests: refsOf(s.result, verbResultField(s.kind, obj(s.config)) ?? "move_to"),
    input: s.input_source === "prev" ? "prev" : "folder",
    cond: condOf(s.scope),
    text: stepText(s),
    missing: { folder: missingName(s.scope), dest: missingName(s.result) },
  };
}
/**
 * 사용자 단계 한 줄 — 화면이 줄에 쓰는 문장(R1 왕복 픽스처가 지킨다). 빈 폴더·옮길 곳은 빈칸 `‹…›`(파서가 빈칸으로 읽는다),
 * 고르지 않은 조건은 글에 넣지 않는다. 이전 결과를 받는 줄은 폴더를 말하지 않는다(폴더는 그 줄의 대상이 아니다).
 */
export function stepLineOf(p: StepParts, ctx: LineCtx): Line {
  const folder = p.folders.length ? { kind: "folder" as const, value: p.folders.join(","), label: folderGroupLabel(p.folders, ctx.folders) } : emptyTok("folder", "", p.missing?.folder ? t("roles.ph_missing", { name: p.missing.folder }) : t("roles.ph_folder"), true);
  const dest = p.dests.length ? { kind: "dest" as const, value: p.dests.join(","), label: folderGroupLabel(p.dests, ctx.folders) } : emptyTok("dest", "", p.missing?.dest ? t("roles.ph_missing", { name: p.missing.dest }) : t("roles.ph_dest"), true);
  if (isSpecialKind(p.kind)) return specialLine(p, p.kind, ctx);
  const prev = p.input === "prev";
  const key = p.kind === "meta" ? (prev ? "roles.sent_meta_prev" : "roles.sent_meta") : prev ? "roles.sent_move_prev" : "roles.sent_move";
  const toks = sentence(t(key), {
    folder: [folder],
    cond: p.cond ? [{ kind: "cond" as const, value: p.cond, label: condLabel(p.cond, ctx.statusName) }] : [],
    input: [{ kind: "input", value: p.input, label: inputWord(p.input) }],
    action: [p.kind ? actTok(p.kind) : emptyTok("action", "", t("roles.ph_action"), true)],
    dest: p.kind !== "meta" ? [dest] : [],
  });
  return { id: p.id, type: "step", toks, text: p.text };
}

/** 정돈 계열 단계 한 줄 — 행동 낱말은 단계 유형이라 고정. 둘 곳이 비면 엔진 기본(분류 = AI 가 고름 · 위키 = 위키 폴더 · 보고서 = 기록 폴더)이라 둘 곳을 말하지 않는 문장. */
function specialLine(p: StepParts, kind: SpecialKind, ctx: LineCtx): Line {
  const refs = (list: string[], slot: "folder" | "dest"): Tok => ({ kind: slot, value: list.join(","), label: folderGroupLabel(list, ctx.folders) });
  const act = actTok(kind, true);
  const src = p.folders.length ? refs(p.folders, "folder") : emptyTok("folder", "", kind === "lint" ? t("roles.tidy_wiki") : t("roles.tidy_source"), true);
  const any = !p.dests.length;
  let toks: Tok[];
  if (kind === "tidy") {
    toks = sentence(t(any ? "roles.sent_tidy_ai" : "roles.sent_tidy"), { folder: [src], action: [act], dest: any ? [] : [refs(p.dests, "dest")] });
  } else if (kind === "wiki") {
    toks = sentence(t(any ? "roles.sent_wiki_any" : "roles.sent_wiki"), { action: [act], dest: any ? [] : [refs(p.dests, "dest")] });
  } else if (kind === "lint") {
    toks = sentence(t("roles.sent_check"), { folder: [src], action: [act] });
  } else {
    toks = sentence(t(any ? "roles.sent_report_any" : "roles.sent_report"), { action: [act], dest: any ? [] : [refs(p.dests, "dest")] });
  }
  return { id: p.id, type: "step", toks, text: p.text };
}

export function triggerLine(g: AutomationGroup, ctx: LineCtx, draft?: TrigState | null): Line {
  const savedTrig = str(obj(g.trigger).trigger_text).trim();
  return { id: "trigger", type: "trigger", toks: trigToks(draft ?? trigStateOf(g), g, ctx.groups, ctx.folders), text: "", ...(savedTrig ? { raw: savedTrig } : {}) };
}

export function groupLines(g: AutomationGroup, ctx: LineCtx, trigDraft?: TrigState | null): Line[] {
  const lines = [triggerLine(g, ctx, trigDraft), ...g.step_rows.map((s) => stepLine(s, ctx))];
  const res = resultLine(g);
  return res ? [...lines, res] : lines;
}

/** 결과 줄(알림) — 단계 행이 아니라 그룹 맨 끝의 표시 줄. 질문 답변만 있는 그룹은 알림을 읽지 않아 줄이 없다. */
export const notifyTargets = (g: AutomationGroup): AutomationStep[] => g.step_rows.filter((s) => s.kind !== "answer");
export const NOTIFY_VALUES = ["chat", "report", "fail", "approve", "silent"] as const;
/** 문장 속 알림 낱말 — 메뉴도 같은 문장. */
export const notifyLabel = (v: string): string => t(`roles.notify_s_${(NOTIFY_VALUES as readonly string[]).includes(v) ? v : "report"}`);
/** 단계들이 달라도 머리의 값을 보인다. */
export const groupNotify = (g: AutomationGroup): string => notifyTargets(g)[0]?.notify || "silent";
function resultLine(g: AutomationGroup): Line | null {
  const targets = notifyTargets(g);
  if (targets.length === 0) return null;
  const v = groupNotify(g);
  const savedNotify = targets.map((s) => str(obj(s.result).notify_text).trim()).find(Boolean) ?? "";
  return { id: "result", type: "result", toks: [{ kind: "notify", value: v, label: notifyLabel(v) }], text: "", ...(savedNotify ? { raw: savedNotify } : {}) };
}

// ── 줄 글 ──────────────────────────────────────────────

/** 구조화 토큰(`Line.toks`) 또는 저장된 자연어 원문(`Line.raw`)을 순수 글 한 줄로 만든다(§8). */
export function linePlainText(l: { toks: { label?: string }[]; text: string; raw?: string }): string {
  if (l.raw !== undefined) return l.raw;
  const head = l.toks.map((k) => k.label ?? "").join("").replace(/\s+/g, " ").trim();
  if (!head) return l.text;
  return l.text ? `${head} · ${l.text}` : head;
}

/** 줄 서명 — 저장된 줄과 문서의 줄이 같은지 비교한다. */
export const lineSig = (l: { toks: { kind: string; value: string; label?: string; empty?: boolean }[]; text: string; raw?: string }) =>
  JSON.stringify([
    l.toks.filter((k) => k.kind !== "glue" && !k.empty).map((k) => `${k.kind}:${k.value}`),
    l.text,
    l.raw ?? linePlainText(l),
  ]);
