/**
 * 액션 카드 틀(PLAN-2026-11-17-card-frame K1, 오너 A안) — 카드 머리 = 언제, 줄마다 [어디의][무엇을][어떻게 → 어디에] + 덧붙일 말, 카드 끝 = 알림.
 * 카드 ↔ 칸 값 · 칸마다 메뉴 명세(항목 · 숨김 이유 · 필요 칸) · 문장 미리 보기 · 저장 묶음. 화면 없음(순수 함수).
 * 줄 = 단계 행 하나(StepRow.scope/input_source · scope_mode·conds · kind+결과 칸) — 뒤 줄이 앞 줄 결과를 읽는지는 그 줄의 [어디의] 칸이 정한다.
 * 칸이 원본(F1): 저장은 칸 값을 `automation_card_save_frame`(K2) 으로 — 문장은 여기서 매번 만들어 보이기만 하고 저장하지 않는다.
 * 칸 하나 = 값 하나(또는 목록), 칸 열쇠는 글자 하나(`when.kind` · `s0.dest` …) — 메뉴는 이 열쇠로만 찾는다(대상 객체를 직렬화해 열쇠로 쓰지 않는다 → 네모를 눌러도 다시 마운트되지 않는다).
 */
import { t } from "../../i18n/t";
import type { AutomationGroup, AutomationStep, Folder } from "../../lib/commands.gen";
import { folderDisplayName } from "../../lib/folderScope";
import { condLabel, condOf } from "./condModel";
import { folderGroupLabel, obj, refsOf, str, strs } from "./sentenceKit";
import { COUNT_PRESETS, DELAYS, EVERY_PRESETS, TIME_PRESETS, TRIG_COLUMNS, countLabel, daysLabel, delayLabel, everyLabel, trigSaveable, trigStateOf, trigToSave, type TrigKind, type TrigState } from "./triggerModel";
import { resolveVerb } from "./verbCatalog";

export type What = "new" | "changed" | "all";
export const WHATS: readonly What[] = ["new", "changed", "all"];
export const NOTIFIES = ["chat", "report", "fail", "approve", "silent"] as const;
export const META_FIELDS = ["tags", "status", "date", "region"] as const;
/** 줄의 동사 = 레지스트리의 브레인 단계 유형 그대로(위키 모드는 저장값을 지킨다 — 칸이 아니다). */
export const KINDS = ["tidy", "move", "meta", "summarize", "rewrite", "wiki", "lint", "report"] as const;
export type Kind = (typeof KINDS)[number];
/** [어디의] 메뉴의 "앞 줄 결과" 항목 값. */
export const PREV = "@prev";

export interface FrameStep {
  /** "" = 아직 저장하지 않은 새 행동. */
  id: string;
  /** "" = 동사를 아직 안 고른 빈 칸. */
  verb: Kind | "";
  /** 저장된 유형 — 틀이 다루지 않는 유형(질문 답변)은 칸이 잠긴다. */
  kind: string;
  folders: string[];
  what: What;
  input: "folder" | "prev";
  dests: string[];
  fields: string[];
  memo: string;
  /** 기본 세트 출신 — 동사를 바꿀 수 없다(저장 관문 `step_kind_locked`). */
  builtin: boolean;
  /** 틀이 다루지 않는 조건(읽기 전용으로 보인다, 저장은 서버가 그대로 둔다). */
  cond: string;
}
export interface Frame {
  when: TrigState;
  steps: FrameStep[];
  notify: string;
}
export interface FrameCtx {
  group: AutomationGroup;
  groups: AutomationGroup[];
  folders: Folder[];
  statusName?: (key: string) => string;
}

/** 빈 칸 표시(문장 미리 보기) — 화면이 이 글자를 빨간 "…" 로 그린다. */
export const GAP = "…";

// ── 카드 → 틀 ─────────────────────────────────────────

const verbOf = (s: AutomationStep): Kind | "" => ((KINDS as readonly string[]).includes(s.kind) ? (s.kind as Kind) : "");

export function stepOf(s: AutomationStep): FrameStep {
  const cfg = obj(s.config);
  const verb = verbOf(s);
  const resultKey = verb ? resolveVerb(verb, cfg)?.storageFields.resultFields[0] : undefined;
  const mode = str(cfg.scope_mode);
  return {
    id: s.id,
    verb,
    kind: s.kind,
    folders: refsOf(s.scope, "scope"),
    what: (WHATS as readonly string[]).includes(mode) ? (mode as What) : "new",
    input: s.input_source === "prev" ? "prev" : "folder",
    dests: resultKey === "move_to" || resultKey === "into" ? refsOf(s.result, resultKey) : [],
    fields: strs(cfg.fields),
    memo: s.instruction.trim() || !s.condition.trim() ? s.instruction : s.condition,
    builtin: !!s.builtin_key,
    cond: condOf(s.scope),
  };
}

export function frameOf(g: AutomationGroup): Frame {
  const head = g.step_rows.find((s) => s.kind !== "answer");
  return { when: trigStateOf(g), steps: g.step_rows.map(stepOf), notify: head?.notify || "silent" };
}

/** 새 줄 — 폴더에서 읽는다(앞 줄 결과는 [어디의] 메뉴에서 고른다). */
export const newStep = (): FrameStep => ({ id: "", verb: "", kind: "", folders: [], what: "new", input: "folder", dests: [], fields: [], memo: "", builtin: false, cond: "" });

// ── 동사가 만드는 칸 ───────────────────────────────────

const entry = (s: FrameStep) => (s.verb ? resolveVerb(s.verb) : undefined);
const takes = (s: FrameStep, field: string) => !!entry(s)?.storageFields.scopeFields.includes(field);
const takesMode = (s: FrameStep) => !!entry(s)?.storageFields.configFields.includes("scope_mode");
/** 동사가 둘 곳 칸을 갖는가 — 카탈로그 resultFields 첫 칸(move_to · into). */
export const destKey = (s: FrameStep): "move_to" | "into" | null => {
  const f = entry(s)?.storageFields.resultFields[0];
  return f === "move_to" || f === "into" ? f : null;
};
/** 칸을 비워 둬도 엔진 기본이 있는 동사 — 분류(원천 · AI 가 고름) · 점검(위키) · 위키(위키 폴더) · 보고서(기록 폴더). */
const subjectHasDefault = (s: FrameStep) => s.verb === "tidy" || s.verb === "lint";
const destRequired = (s: FrameStep) => entry(s)?.destRule === "required";
const locked = (s: FrameStep) => s.kind === "answer";

/** 이 줄이 지금 보이는 칸(순서대로) — [어디의](폴더 · 앞 줄 결과) [무엇을](어떤 노트 + 조건) [어떻게](동사 → 어디에·채울 칸). 위키·보고서는 읽을 곳 칸이 없다. */
export function stepSlots(s: FrameStep, i: number): string[] {
  if (locked(s)) return [`s${i}.verb`];
  const out: string[] = [];
  if (s.input === "prev" || !s.verb || takes(s, "folders")) out.push(`s${i}.subj`);
  if (s.input === "folder" && (!s.verb || takesMode(s))) out.push(`s${i}.what`);
  out.push(`s${i}.verb`);
  if (destKey(s)) out.push(`s${i}.dest`);
  if (s.verb === "meta") out.push(`s${i}.fields`);
  return out;
}

/** 조건 칸 — 종류 칸 하나가 문장 모양(`roles.ts_<모양>`)을 정하고 나머지 칸이 따라 생긴다. */
const WHEN_SUB: Record<TrigKind, string[]> = {
  time: ["days", "times"],
  interval: ["every", "quiet"],
  new: ["folder", "delay"],
  edit: ["folder", "delay"],
  tag: ["folder", "delay"],
  status: ["folder", "delay"],
  moved: ["folder", "delay"],
  count: ["folder", "count"],
  done: ["after"],
  ok: ["after"],
  fail: ["after"],
  manual: [],
};
export const whenSlots = (w: TrigState): string[] => {
  const sub = WHEN_SUB[w.kind].map((k) => `when.${k}`);
  // 어순은 로케일이 정한다(`roles.fr_when_order`) — 한국어는 대상(폴더·앞 액션)이 먼저 와야 읽힌다(2026-11-18 오너).
  const obj: string[] = sub.filter((k) => k === "when.folder" || k === "when.after");
  return obj.length && t("roles.fr_when_order") === "object_first" ? [...obj, "when.kind", ...sub.filter((k) => !obj.includes(k))] : ["when.kind", ...sub];
};

/** 카드의 칸 전부(키보드 이동 · ⌫ 앞 칸 순서) — 언제 → 줄마다 → 알림. */
export function frameSlots(f: Frame): string[] {
  return [...whenSlots(f.when), ...f.steps.flatMap((s, i) => stepSlots(s, i)), ...(f.steps.some((s) => !locked(s)) ? ["notify"] : [])];
}

const stepAt = (f: Frame, key: string): [FrameStep, number, string] | null => {
  const m = /^s(\d+)\.(\w+)$/.exec(key);
  if (!m) return null;
  const s = f.steps[Number(m[1])];
  return s ? [s, Number(m[1]), m[2]] : null;
};

/** 칸이 비었는가(필수 여부와 별개). */
export function isEmpty(f: Frame, key: string): boolean {
  if (key === "notify" || key === "when.kind") return false;
  if (key === "when.after") return !f.when.afterId;
  if (key === "when.folder") return false; // 비면 머리 행동의 주어 폴더
  if (key === "when.days") return !f.when.days.length;
  if (key === "when.times") return !f.when.times.length;
  if (key.startsWith("when.")) return false;
  const at = stepAt(f, key);
  if (!at) return true;
  const [s, , slot] = at;
  if (slot === "verb") return !s.verb && !locked(s);
  if (slot === "subj") return s.input === "folder" && !s.folders.length;
  if (slot === "dest") return !s.dests.length;
  if (slot === "fields") return !s.fields.length;
  return false;
}

/** 꼭 채워야 하는 칸인가 — 동사가 정한다(카탈로그 destRule · 메타 채울 칸 · 엔진 기본이 없는 주어). */
export function isRequired(f: Frame, key: string): boolean {
  if (key === "when.after" || key === "when.days" || key === "when.times") return true;
  const at = stepAt(f, key);
  if (!at) return false;
  const [s, , slot] = at;
  if (slot === "verb" || slot === "fields") return true;
  if (slot === "subj") return !subjectHasDefault(s);
  if (slot === "dest") return destRequired(s);
  return false;
}

/** 빈 필수 칸 — 0 이면 시스템 검사의 닫힌 값 쪽은 통과(서버 검사는 그대로 돈다). */
export const missingSlots = (f: Frame): string[] => frameSlots(f).filter((k) => isRequired(f, k) && isEmpty(f, k));

// ── 칸 글자 ───────────────────────────────────────────

const folderName = (id: string, folders: Folder[]) => folderDisplayName(folders.find((x) => x.id === id)) || "?";
const WHEN_KEYS: Record<string, string> = { "when.kind": "roles.fph_when", "when.after": "roles.ph_after", "when.days": "roles.fph_days", "when.times": "roles.fph_times" };

export function placeholder(f: Frame, key: string): string {
  if (key in WHEN_KEYS) return t(WHEN_KEYS[key]);
  const at = stepAt(f, key);
  if (!at) return t("roles.fph_notify");
  const [s, , slot] = at;
  if (slot === "subj") return s.verb === "tidy" ? t("roles.tidy_source") : s.verb === "lint" ? t("roles.tidy_wiki") : t("roles.ph_folder");
  if (slot === "verb") return t("roles.fph_verb");
  if (slot === "fields") return t("roles.fields");
  if (s.verb === "tidy") return t("roles.fph_tidy_any");
  if (s.verb === "wiki") return t("roles.fph_wiki_any");
  if (s.verb === "report") return t("roles.fph_report_any");
  return t(destKey(s) === "into" ? "roles.fph_into" : "roles.ph_dest");
}

/** 칸 값 글자 — 비었으면 null(화면은 `placeholder` 를 빨간 점선으로). */
export function slotLabel(f: Frame, key: string, ctx: FrameCtx): string | null {
  if (isEmpty(f, key)) return null;
  const w = f.when;
  switch (key) {
    case "when.kind":
      return t(`roles.tk_${w.kind}`);
    case "when.days":
      return daysLabel(w.days);
    case "when.times":
      return [...w.times].sort().join(", ");
    case "when.every":
      return everyLabel(w.every);
    case "when.quiet":
      return t(w.quiet ? "roles.t_quiet_on" : "roles.t_quiet_off");
    case "when.folder":
      return w.folder ? folderName(w.folder, ctx.folders) : f.steps[0]?.folders.length ? folderGroupLabel(f.steps[0].folders, ctx.folders) : t("roles.mi_watch_head");
    case "when.delay":
      return delayLabel(w.delay);
    case "when.count":
      return countLabel(w.count);
    case "when.after":
      return t("roles.q_name", { name: ctx.groups.find((g) => g.id === w.afterId)?.name ?? "?" });
    case "notify":
      return t(`roles.notify_s_${f.notify}`);
  }
  const at = stepAt(f, key);
  if (!at) return null;
  const [s, , slot] = at;
  if (slot === "subj") return s.input === "prev" ? t("roles.fr_prev_line") : folderGroupLabel(s.folders, ctx.folders);
  // 무엇을 = 어떤 노트 + 그 줄의 조건(conds — 지금은 읽기 전용, 고르는 칸은 SlotPicker 와 함께).
  if (slot === "what") return [t(`roles.fw_${s.what}`), condText(s, ctx)].filter(Boolean).join(" · ");
  if (slot === "verb") return locked(s) ? t("roles.v_answer") : t(`roles.fv_${s.verb}`);
  if (slot === "dest") return folderGroupLabel(s.dests, ctx.folders);
  if (slot === "fields") return s.fields.map((x) => t(`roles.field_${x}`)).join("·");
  return null;
}

// ── 메뉴 ──────────────────────────────────────────────

export interface MenuItem {
  v: string;
  label: string;
  sub?: string;
  on: boolean;
}
export interface MenuSpec {
  title: string;
  /** 여러 개 — 네모 = 더하기/빼기(메뉴 그대로), 이름 = 그것만 고르고 닫기. */
  multi: boolean;
  groups: { label?: string; items: MenuItem[] }[];
  /** 숨긴 항목마다 이유 하나 — 화면은 "N개 숨김 — 이유" 로 묶는다. */
  hidden: string[];
}

const roleOf = (ref: string, folders: Folder[]): string | null => (ref.startsWith("r:") ? ref.slice(2) : (folders.find((x) => `f:${x.id}` === ref)?.auto_role ?? null));
/** 참조(역할 포함)가 가리키는 폴더 id — 메뉴의 ✓ 와 더하기/빼기는 폴더 단위다. */
const idsOf = (refs: string[], folders: Folder[]): string[] =>
  refs.flatMap((r) => (r.startsWith("r:") ? folders.filter((x) => x.auto_role === r.slice(2)).map((x) => x.id) : [r.slice(2)]));
const isSource = (ref: string, folders: Folder[]) => roleOf(ref, folders) === "source";
const isWiki = (ref: string, folders: Folder[]) => roleOf(ref, folders) === "wiki";
/** 주어가 받은편지함(원천)뿐인가. */
export const subjectIsSource = (s: FrameStep, folders: Folder[]): boolean => s.folders.length > 0 && s.folders.every((r) => isSource(r, folders));

const usable = (folders: Folder[]) => folders.filter((x) => !x.ai_excluded);

function folderMenu(title: string, multi: boolean, chosen: string[], folders: Folder[], hide: (ref: string) => string | null): MenuSpec {
  const on = new Set(idsOf(chosen, folders));
  const hidden: string[] = [];
  const items: MenuItem[] = [];
  for (const x of usable(folders)) {
    const why = hide(`f:${x.id}`);
    if (why) {
      hidden.push(why);
      continue;
    }
    items.push({ v: x.id, label: folderDisplayName(x), sub: x.auto_role === "source" ? t("roles.fsub_source") : x.auto_role === "wiki" ? t("roles.fsub_wiki") : undefined, on: on.has(x.id) });
  }
  return { title, multi, groups: [{ items }], hidden };
}

export function menuOf(f: Frame, key: string, ctx: FrameCtx): MenuSpec | null {
  const w = f.when;
  const single = (title: string, items: MenuItem[], hidden: string[] = []): MenuSpec => ({ title, multi: false, groups: [{ items }], hidden });
  switch (key) {
    case "when.kind": {
      const head = f.steps[0];
      const hidden: string[] = [];
      const groups = TRIG_COLUMNS.map((c) => ({
        label: t(c.label),
        items: c.kinds
          .filter((k) => {
            if ((k === "new" || k === "count") && head && head.input === "folder" && takesMode(head) && head.what !== "new") {
              hidden.push(t("roles.fh_arrive_new", { kind: t(`roles.tk_${k}`) }));
              return false;
            }
            return true;
          })
          .map((k) => ({ v: k, label: t(`roles.tk_${k}`), on: w.kind === k })),
      }));
      return { title: t("roles.fph_when"), multi: false, groups, hidden };
    }
    case "when.days":
      return { title: t("roles.fph_days"), multi: true, groups: [{ items: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ v: String(d), label: t(`roles.d_${d}`), on: w.days.includes(d) })) }], hidden: [] };
    case "when.times": {
      const all = [...new Set([...TIME_PRESETS, ...w.times])].sort();
      return { title: t("roles.fph_times"), multi: true, groups: [{ items: all.map((x) => ({ v: x, label: x, on: w.times.includes(x) })) }], hidden: [] };
    }
    case "when.every":
      return single(t("roles.fph_every"), EVERY_PRESETS.map((n) => ({ v: String(n), label: everyLabel(n), on: w.every === n })));
    case "when.quiet":
      return single(t("roles.fph_quiet"), [true, false].map((q) => ({ v: q ? "on" : "off", label: t(q ? "roles.t_quiet_on" : "roles.t_quiet_off"), on: w.quiet === q })));
    case "when.delay":
      return single(t("roles.fph_delay"), DELAYS.map((n) => ({ v: String(n), label: delayLabel(n), on: w.delay === n })));
    case "when.count":
      return single(t("roles.fph_count"), COUNT_PRESETS.map((n) => ({ v: String(n), label: countLabel(n), on: w.count === n })));
    case "when.folder": {
      const m = folderMenu(t("roles.fph_watch"), false, w.folder ? [`f:${w.folder}`] : [], ctx.folders, () => null);
      m.groups[0].items.unshift({ v: "", label: t("roles.mi_watch_head"), on: !w.folder });
      return m;
    }
    case "when.after": {
      const others = ctx.groups.filter((g) => g.id !== ctx.group.id);
      return single(t("roles.ph_after"), others.map((g) => ({ v: g.id, label: g.name, on: w.afterId === g.id })), others.length ? [] : [t("roles.mi_no_other")]);
    }
    case "notify":
      return single(t("roles.fph_notify"), NOTIFIES.map((v) => ({ v, label: t(`roles.notify_s_${v}`), on: f.notify === v })));
  }
  const at = stepAt(f, key);
  if (!at) return null;
  const [s, i, slot] = at;
  const n = i + 1;
  if (slot === "what") return single(t("roles.fph_what"), WHATS.map((v) => ({ v, label: t(`roles.fw_${v}`), on: s.what === v })));
  if (slot === "fields") return { title: t("roles.fields"), multi: true, groups: [{ items: META_FIELDS.map((v) => ({ v, label: t(`roles.field_${v}`), on: s.fields.includes(v) })) }], hidden: [] };
  if (slot === "verb") {
    if (locked(s)) return null;
    const hidden: string[] = [];
    const items = KINDS.map((k) => ({ id: k, e: resolveVerb(k)! })).filter(({ id, e }) => {
      if (s.builtin && s.verb && id !== s.verb) {
        hidden.push(t("roles.fh_builtin", { verb: t(`roles.fv_${id}`) }));
        return false;
      }
      if (id === "tidy" && i > 0) {
        hidden.push(t("roles.fh_tidy_first"));
        return false;
      }
      if (id === "tidy" && s.folders.length && !subjectIsSource(s, ctx.folders)) {
        hidden.push(t("roles.fh_tidy_subject"));
        return false;
      }
      if (s.input === "prev" && e.storageFields.inputSource === "folder") {
        hidden.push(t("roles.fh_needs_folder", { verb: t(`roles.fv_${id}`) }));
        return false;
      }
      return true;
    }).map(({ id, e }) => {
      const dk = e.storageFields.resultFields[0];
      const needs = e.destRule === "required" ? t(dk === "into" ? "roles.fph_into" : "roles.ph_dest") : id === "meta" ? t("roles.fields") : "";
      return { v: id, label: t(`roles.fv_${id}`), sub: needs ? t("roles.fsub_needs", { slot: needs }) : undefined, on: s.verb === id };
    });
    return single(t("roles.fq_verb", { n }), items, hidden);
  }
  if (slot === "subj") {
    const subjOf = (ref: string): string | null => {
      const x = ctx.folders.find((y) => `f:${y.id}` === ref);
      const name = x?.name ?? "";
      if (s.verb === "tidy" && !isSource(ref, ctx.folders)) return t("roles.mi_tidy_source_only") + ` · ${name}`;
      if (s.verb === "lint" && !isWiki(ref, ctx.folders)) return t("roles.fh_wiki_only", { name });
      if ((s.verb === "move" || s.verb === "meta" || s.verb === "summarize" || s.verb === "rewrite") && isWiki(ref, ctx.folders)) return t("roles.mi_wiki_no_move") + ` · ${name}`;
      return null;
    };
    const m = folderMenu(t("roles.fq_subj"), true, s.input === "prev" ? [] : s.folders, ctx.folders, subjOf);
    // 앞 줄 결과 — 첫 줄엔 앞 줄이 없고, 폴더를 처음부터 읽어야 하는 동사(분류 등)는 받지 못한다.
    const prevWhy = i === 0 ? t("roles.fh_prev_first") : s.verb && entry(s)?.storageFields.inputSource === "folder" ? t("roles.fh_needs_folder", { verb: t(`roles.fv_${s.verb}`) }) : null;
    if (prevWhy) m.hidden.unshift(prevWhy);
    else m.groups.unshift({ items: [{ v: PREV, label: t("roles.fr_prev_line"), sub: t("roles.fsub_prev"), on: s.input === "prev" }] });
    return m;
  }
  if (slot === "dest") {
    const subj = i === 0 ? new Set(idsOf(s.folders, ctx.folders)) : new Set<string>();
    const wikiVerb = s.verb === "wiki";
    const hide = (ref: string): string | null => {
      const id = ref.slice(2);
      const name = folderName(id, ctx.folders);
      if (wikiVerb) return isWiki(ref, ctx.folders) ? null : t("roles.fh_wiki_only", { name });
      if (isWiki(ref, ctx.folders)) return t("roles.fh_wiki_dest", { name });
      if (isSource(ref, ctx.folders)) return t("roles.fh_source_dest", { name });
      if (subj.has(id)) return t("roles.fh_same_subject", { name });
      return null;
    };
    const title = t("roles.fq_dest", { n, slot: placeholder(f, key) });
    return folderMenu(title, s.verb === "tidy", s.dests, ctx.folders, hide);
  }
  return null;
}

// ── 고르기 · 비우기 ─────────────────────────────────────

const withStep = (f: Frame, i: number, p: Partial<FrameStep>): Frame => ({ ...f, steps: f.steps.map((s, j) => (j === i ? { ...s, ...p } : s)) });
const toggle = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

/**
 * 메뉴에서 고르기 — `toggle` = 네모(더하기/빼기, 메뉴 그대로), 아니면 이름(그것만). 돌려주는 `note` = 한 줄 안내(받은편지함 섞기 바꿈 · 비운 조건).
 * 칸 하나만 바꾼다 — 단, 동사를 바꾸면 그 동사의 둘 곳·채울 칸을 새로(필요 칸이 빈 칸으로 생긴다).
 */
export function pick(f: Frame, key: string, v: string, toggleMode: boolean, ctx: FrameCtx): { frame: Frame; note?: string } {
  const w = f.when;
  const setWhen = (p: Partial<TrigState>): { frame: Frame } => ({ frame: { ...f, when: { ...w, ...p } } });
  switch (key) {
    case "when.kind":
      return setWhen({ kind: v as TrigKind });
    case "when.days": {
      const d = Number(v);
      return setWhen({ days: (toggleMode ? toggle(w.days, d) : [d]).sort() });
    }
    case "when.times":
      return setWhen({ times: (toggleMode ? toggle(w.times, v) : [v]).sort() });
    case "when.every":
      return setWhen({ every: Number(v) });
    case "when.quiet":
      return setWhen({ quiet: v === "on" });
    case "when.delay":
      return setWhen({ delay: Number(v) });
    case "when.count":
      return setWhen({ count: Number(v) });
    case "when.folder":
      return setWhen({ folder: v });
    case "when.after":
      return setWhen({ afterId: v });
    case "notify":
      return { frame: { ...f, notify: v } };
  }
  const at = stepAt(f, key);
  if (!at) return { frame: f };
  const [s, i, slot] = at;
  if (slot === "what") {
    const next = withStep(f, i, { what: v as What });
    // 들어오면·쌓이면은 새 노트에만 — 주어를 바꾸면 조건을 직접으로 되돌리고 알린다.
    if (i === 0 && v !== "new" && (w.kind === "new" || w.kind === "count")) return { frame: { ...next, when: { ...w, kind: "manual" } }, note: t("roles.fn_when_cleared") };
    return { frame: next };
  }
  if (slot === "fields") return { frame: withStep(f, i, { fields: toggleMode ? toggle(s.fields, v) : [v] }) };
  if (slot === "verb") {
    if (s.verb === v) return { frame: f };
    const nv = v as Kind;
    const keepDest = destKey({ ...s, verb: nv }) === destKey(s) && !!destKey(s);
    return { frame: withStep(f, i, { verb: nv, kind: nv, dests: keepDest ? s.dests : [], fields: nv === "meta" ? (s.fields.length ? s.fields : ["tags"]) : [] }) };
  }
  if (slot === "subj" && v === PREV) return s.input === "prev" ? { frame: f } : { frame: withStep(f, i, { input: "prev", folders: [] }) };
  if (slot === "subj" || slot === "dest") {
    const cur = slot === "subj" && s.input === "prev" ? [] : idsOf(slot === "subj" ? s.folders : s.dests, ctx.folders).map((id) => `f:${id}`);
    const ref = `f:${v}`;
    let next = toggleMode ? toggle(cur, ref) : [ref];
    let note: string | undefined;
    // 받은편지함(원천)은 다른 폴더와 섞지 않는다(Y1) — 다른 종류를 더하면 선택이 그쪽으로 바뀐다.
    if (slot === "subj" && toggleMode && !cur.includes(ref) && cur.some((r) => isSource(r, ctx.folders) !== isSource(ref, ctx.folders))) {
      next = [ref];
      note = t("roles.fn_source_swap");
    }
    // 고른 폴더가 가리키는 것과 저장된 참조(역할 이름 포함)가 같으면 저장된 참조 그대로 — 같은 것을 다시 저장하지 않는다.
    const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
    if (same(next, cur) && (slot === "dest" || s.input === "folder")) return { frame: f };
    return { frame: withStep(f, i, slot === "subj" ? { folders: next, input: "folder" } : { dests: next }), note };
  }
  return { frame: f };
}

/** ⌫ 두 번째 — 칸 비우기. 동사 칸이면 그 행동을 지운다(`removed` = 되돌리기용). */
export function clearSlot(f: Frame, key: string): { frame: Frame; removed?: { index: number; step: FrameStep } } {
  if (key === "when.after") return { frame: { ...f, when: { ...f.when, afterId: "" } } };
  if (key === "when.days") return { frame: { ...f, when: { ...f.when, days: [] } } };
  if (key === "when.times") return { frame: { ...f, when: { ...f.when, times: [] } } };
  if (key.startsWith("when.") || key === "notify") return { frame: f };
  const at = stepAt(f, key);
  if (!at) return { frame: f };
  const [s, i, slot] = at;
  if (slot === "verb") return { frame: { ...f, steps: f.steps.filter((_, j) => j !== i) }, removed: { index: i, step: s } };
  if (slot === "subj") return { frame: withStep(f, i, { folders: [], input: "folder" }) };
  if (slot === "dest") return { frame: withStep(f, i, { dests: [] }) };
  if (slot === "fields") return { frame: withStep(f, i, { fields: [] }) };
  return { frame: f };
}

// ── 문장 미리 보기 ─────────────────────────────────────

const g = (s: string | null) => s ?? GAP;

/** ko 이음꼴 — "옮긴다 → 옮기고", "둔다 → 두고", "읽는다 → 읽고"(받침 ㄴ 을 뗀다). "다" 로 끝나지 않으면 그대로. */
export function connective(s: string): string {
  if (s.endsWith("는다")) return `${s.slice(0, -2)}고`;
  if (!s.endsWith("다") || s.length < 2) return s;
  const c = s.charCodeAt(s.length - 2) - 0xac00;
  const stem = c >= 0 && c < 11172 && c % 28 === 4 ? String.fromCharCode(0xac00 + c - 4) : s[s.length - 2];
  return `${s.slice(0, -2)}${stem}고`;
}

/** 칸 값 → 한 문장(ko · en · fr 각 라벨 틀). 빈 칸은 `GAP`. 저장하지 않는다. */
export function frameSentence(f: Frame, ctx: FrameCtx): string {
  const w = f.when;
  const shape = w.kind === "done" || w.kind === "ok" || w.kind === "fail" ? "after" : w.kind;
  const lab = (k: string) => g(slotLabel(f, `when.${k}`, ctx));
  const when = t(`roles.ts_${shape}`, { kind: lab("kind"), days: lab("days"), times: lab("times"), every: lab("every"), quiet: lab("quiet"), folder: lab("folder"), delay: lab("delay"), count: lab("count"), after: lab("after") });
  const lines = f.steps.map((s, i) => {
    if (locked(s)) return t("roles.v_answer");
    const slots = stepSlots(s, i);
    const subject = !slots.includes(`s${i}.subj`)
      ? ""
      : s.input === "prev"
        ? t("roles.fs_prev")
        : !s.folders.length && subjectHasDefault(s)
          ? ""
          : t("roles.fs_subject", { folders: g(slotLabel(f, `s${i}.subj`, ctx)), what: slots.includes(`s${i}.what`) ? g(slotLabel(f, `s${i}.what`, ctx)) : t("roles.fw_all") });
    if (!s.verb) return t("roles.fs_line", { subject, say: GAP });
    const dest = destKey(s) ? slotLabel(f, `s${i}.dest`, ctx) : null;
    const fields = s.verb === "meta" ? g(slotLabel(f, `s${i}.fields`, ctx)) : "";
    const say = !dest && (s.verb === "tidy" || s.verb === "wiki" || s.verb === "report") ? t(`roles.fsay_${s.verb}_any`) : t(`roles.fsay_${s.verb}`, { dest: g(dest), fields });
    return subject ? t("roles.fs_line", { subject, say }) : say;
  });
  // 행동 잇기 — 사이 말은 로케일 라벨, ko 는 앞 행동을 이음꼴로(en/fr 는 글이 "다" 로 끝나지 않아 그대로).
  const joined = lines.map((x, i) => (i < lines.length - 1 ? connective(x) : x)).join(t("roles.fs_sep"));
  const notify = f.steps.some((s) => !locked(s)) ? t(`roles.notify_s_${f.notify}`) : "";
  return t("roles.fs_sentence", { when: when.replace(/\s+/g, " ").trim(), steps: joined, notify }).replace(/\s+/g, " ").replace(/\s+([.,])/g, "$1").trim();
}

// ── 저장 묶음 ─────────────────────────────────────────

export interface FrameStepIn {
  id?: string;
  verb?: string;
  folders?: string[];
  scope_mode?: What;
  dests?: string[];
  fields?: string[];
  input?: "folder" | "prev";
  memo?: string;
}
export interface FramePayload {
  when?: { trigger_kind: string; trigger: Record<string, unknown> };
  steps?: FrameStepIn[];
  notify?: string;
}

/** 아직 서버에 보낼 수 없는 새 줄 — 동사가 없거나, 폴더를 읽는데 [어디의]가 비었다(저장 관문 scope_empty). 화면에만 둔다. */
export const isDraft = (s: FrameStep): boolean => !s.id && (!s.verb || (s.input === "folder" && takes(s, "folders") && !s.folders.length && !subjectHasDefault(s)));

const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 저장된 그룹에서 새로 생긴 단계 id 를 그 자리의 id 없는 행동에 입힌다 — 새 행동은 목록 자리에 생긴다(서버 `save_frame`).
 * 이것이 없으면 첫 저장이 끝나기 전에 같은 행동의 칸을 또 고를 때 줄 선 저장마다 "새 행동"을 다시 보내 같은 단계가 쌓였다(2026-11-18 QA: 같은 요약 12개).
 */
export function adoptNewIds(f: Frame, g: AutomationGroup): Frame {
  const known = new Set(f.steps.map((s) => s.id).filter(Boolean));
  let changed = false;
  const steps = f.steps.map((s, i) => {
    if (s.id || isDraft(s)) return s;
    const row = g.step_rows[i];
    if (!row || known.has(row.id)) return s;
    known.add(row.id);
    changed = true;
    return { ...s, id: row.id };
  });
  return changed ? { ...f, steps } : f;
}

/** 앞 틀 → 다음 틀의 저장 묶음(바뀐 칸만). 바뀐 것이 없으면 null. 초안 행동은 싣지 않는다. */
export function framePayload(prev: Frame, next: Frame, group: AutomationGroup): FramePayload | null {
  const out: FramePayload = {};
  // 빈 필수 조건 칸(요일·시각·앞 액션)이 있으면 아직 보내지 않는다 — 빈 요일은 깨진 BYDAY= 가 된다.
  const whenReady = trigSaveable(next.when) && !whenSlots(next.when).some((k) => isRequired(next, k) && isEmpty(next, k));
  if (!eq(prev.when, next.when) && whenReady) out.when = trigToSave(next.when, group);
  if (prev.notify !== next.notify) out.notify = next.notify;
  let stepChanged = false;
  const steps: FrameStepIn[] = [];
  for (const s of next.steps) {
    if (locked(s) && s.id) {
      steps.push({ id: s.id });
      continue;
    }
    if (isDraft(s)) continue;
    const p = s.id ? prev.steps.find((x) => x.id === s.id) : undefined;
    const d: FrameStepIn = s.id ? { id: s.id } : {};
    const diff = <K extends keyof FrameStep>(k: K) => !p || !eq(p[k], s[k]);
    if (diff("verb")) d.verb = s.verb;
    if (diff("folders") && s.folders.length) d.folders = s.folders;
    if (diff("what") && takesMode(s)) d.scope_mode = s.what;
    if (diff("dests") && destKey(s)) d.dests = s.dests;
    if (diff("fields") && s.verb === "meta" && s.fields.length) d.fields = s.fields;
    if (diff("input")) d.input = s.input;
    if (diff("memo")) d.memo = s.memo;
    if (Object.keys(d).length > (s.id ? 1 : 0)) stepChanged = true;
    steps.push(d);
  }
  if (stepChanged) out.steps = steps;
  return Object.keys(out).length ? out : null;
}

/** 그 줄의 조건(conds) 글자 — [무엇을] 칸에 읽기 전용으로 붙는다. */
export const condText = (s: FrameStep, ctx: FrameCtx): string => (s.cond ? condLabel(s.cond, ctx.statusName) : "");
