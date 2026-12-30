/**
 * 그룹 트리거의 칸 모델(시안 G2, X2 계약) — 저장된 `trigger_kind`+`trigger` ↔ 칸마다 칩. 종류 칩(밑줄 실선) 하나가 문장 모양을 정하고 나머지 칸은 각자 칩이다.
 * 종류 칩의 값 = 계약 한 칸씩: time/interval → repeat(`times[]`·`interval_hours`), new/edit/tag/status/moved/count → arrive(`event`·`count`), done/ok/fail → after(`on`), manual.
 * event·outcome 이 별도 칩이 아니라 종류 칩의 값인 이유: 같은 `arrive` 라도 "새 노트가 오면" 과 "고쳐지면" 은 문장 모양이 다르다 — 모양을 바꾸는 칩이 곧 그 값을 고르는 칩이어야 다른 종류로 돌아갈 길이 있다.
 */
import { t } from "../../i18n/t";
import type { AutomationGroup, Folder } from "../../lib/commands.gen";
import { folderDisplayName } from "../../lib/folderScope";
import { emptyTok, folderRefLabel, obj, refsOf, sentence, str, strs, type Tok } from "./sentenceKit";
import { todayIso } from "../../lib/dateUtils";

export type TrigKind = "time" | "interval" | "new" | "edit" | "tag" | "status" | "moved" | "count" | "done" | "ok" | "fail" | "manual";
export const TRIG_COLUMNS: { label: string; kinds: TrigKind[] }[] = [
  { label: "roles.mg_time", kinds: ["time", "interval"] },
  { label: "roles.mg_change", kinds: ["new", "edit", "tag", "status", "moved", "count"] },
  { label: "roles.mg_flow", kinds: ["done", "ok", "fail", "manual"] },
];
export const DELAYS = [0, 5, 10, 30, 60, 1440];
export const EVERY_PRESETS = [1, 2, 3, 6, 12];
export const COUNT_PRESETS = [5, 10, 20, 50];
export const TIME_PRESETS = ["03:00", "07:00", "09:00", "12:00", "18:00", "22:00"];
const DAY_CODES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const ARRIVE_EVENTS = ["edit", "tag", "status", "moved"] as const;

export interface TrigState {
  kind: TrigKind;
  /** 0=월 … 6=일 */
  days: number[];
  times: string[];
  every: number;
  quiet: boolean;
  /** 지켜볼 폴더 id — 비면 머리 단계 범위 폴더. */
  folder: string;
  /** 정착 시간(분) — `settle_min`. */
  delay: number;
  count: number;
  afterId: string;
}
export type TrigSlot = "kind" | "days" | "times" | "every" | "quiet" | "folder" | "delay" | "count" | "after";

/** 문장 모양 = 종류마다 한 틀(`roles.ts_<모양>`) — 같은 arrive 라도 고쳐지면·태그·상태·옮겨지면 은 어순이 다르다. 끝남 3종만 한 틀. */
const shapeOf = (k: TrigKind): TrigKind | "after" => (k === "done" || k === "ok" || k === "fail" ? "after" : k);

export function trigStateOf(g: AutomationGroup): TrigState {
  const trig = obj(g.trigger);
  const base: TrigState = { kind: "manual", days: ALL_DAYS, times: ["07:00"], every: 3, quiet: true, folder: str(trig.folder), delay: 10, count: 10, afterId: str(trig.after_group_id) };
  if (g.trigger_kind === "repeat") {
    const rrule = str(trig.rrule);
    const m = /BYDAY=([A-Z,]+)/.exec(rrule);
    const days = m ? m[1].split(",").map((c) => DAY_CODES.indexOf(c)).filter((i) => i >= 0).sort() : ALL_DAYS;
    const times = strs(trig.times).length ? strs(trig.times) : [str(trig.time) || "07:00"];
    const interval = typeof trig.interval_hours === "number";
    return { ...base, kind: interval ? "interval" : "time", days: days.length ? days : ALL_DAYS, times, every: interval ? (trig.interval_hours as number) : 3, quiet: trig.quiet !== false };
  }
  if (g.trigger_kind === "arrive") {
    const ev = str(trig.event);
    const kind: TrigKind = typeof trig.count === "number" ? "count" : (ARRIVE_EVENTS as readonly string[]).includes(ev) ? (ev as TrigKind) : "new";
    return { ...base, kind, delay: typeof trig.settle_min === "number" ? trig.settle_min : 10, count: typeof trig.count === "number" ? trig.count : 10 };
  }
  if (g.trigger_kind === "after") return { ...base, kind: str(trig.on) === "done" || str(trig.on) === "fail" ? (str(trig.on) as TrigKind) : "ok" };
  return base;
}


/** 칸 → 저장할 (trigger_kind, trigger). 없는 칸은 지금 동작이라 쓰지 않는다 — 단 시각(time)은 `quiet:false` 를 늘 쓴다(엔진 기본이 켜짐이라 직접 고른 시각이 조용한 시간에 밀리지 않게). 반복은 저장돼 있던 시작일을 그대로 쓴다. */
export function trigToSave(s: TrigState, g: AutomationGroup): { trigger_kind: string; trigger: Record<string, unknown> } {
  const folder = s.folder ? { folder: s.folder } : {};
  switch (s.kind) {
    case "time": {
      const times = [...new Set(s.times)].sort();
      const days = [...new Set(s.days)].sort();
      const rrule = days.length === 7 ? "FREQ=DAILY" : `FREQ=WEEKLY;BYDAY=${days.map((i) => DAY_CODES[i]).join(",")}`;
      return { trigger_kind: "repeat", trigger: { rrule, time: times[0], times, quiet: false, start: str(obj(g.trigger).start) || todayIso() } };
    }
    case "interval":
      return { trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", interval_hours: s.every, quiet: s.quiet, start: str(obj(g.trigger).start) || todayIso() } };
    case "count":
      return { trigger_kind: "arrive", trigger: { event: "new", count: s.count, ...folder } };
    case "new":
    case "edit":
    case "tag":
    case "status":
    case "moved":
      return { trigger_kind: "arrive", trigger: { event: s.kind, settle_min: s.delay, ...folder } };
    case "done":
    case "ok":
    case "fail":
      return { trigger_kind: "after", trigger: { after_group_id: s.afterId, on: s.kind } };
    default:
      return { trigger_kind: "manual", trigger: {} };
  }
}

/** 저장할 수 있는 상태인가 — 앞 액션을 안 골랐으면 아직 초안이다. */
export const trigSaveable = (s: TrigState): boolean => !(shapeOf(s.kind) === "after" && !s.afterId);

export function daysLabel(days: number[]): string {
  const d = [...new Set(days)].sort();
  if (d.length === 7) return t("roles.td_all");
  if (d.length === 5 && d.join() === "0,1,2,3,4") return t("roles.td_weekdays");
  if (d.length === 2 && d.join() === "5,6") return t("roles.td_weekend");
  return t("roles.td_weekly", { days: d.map((i) => t(`roles.d_${i}`)).join("·") });
}
export const everyLabel = (n: number): string => (n === 1 ? t("roles.t_every_one") : t("roles.t_every", { n }));
export const countLabel = (n: number): string => (n === 1 ? t("roles.t_count_one") : t("roles.t_count", { n }));
export const delayLabel = (n: number): string => (n === 0 ? t("roles.t_delay_0") : n === 60 ? t("roles.t_delay_60") : n === 1440 ? t("roles.t_delay_1440") : t("roles.t_delay_n", { n }));

/** 폴더 칸 — 고른 폴더, 없으면 머리 단계 범위 폴더, 그것도 없으면 빈칸(필수). */
function watchFolder(s: TrigState, g: AutomationGroup, folders: Folder[]): Tok {
  const headRefs = g.step_rows[0] ? refsOf(g.step_rows[0].scope, "scope") : [];
  const label = s.folder ? (folderDisplayName(folders.find((f) => f.id === s.folder)) || "?") : headRefs.map((r) => folderRefLabel(r, folders)).join(", ");
  return label ? { kind: "trigger", value: "folder", label } : emptyTok("trigger", "folder", t("roles.ph_folder"), true);
}

/** 트리거 줄의 낱말들 — 문장 틀은 `roles.ts_<모양>`. */
export function trigToks(s: TrigState, g: AutomationGroup, groups: AutomationGroup[], folders: Folder[]): Tok[] {
  const tk = (slot: TrigSlot, label: string): Tok => ({ kind: "trigger", value: slot, label });
  const afterName = groups.find((x) => x.id === s.afterId)?.name;
  return sentence(t(`roles.ts_${shapeOf(s.kind)}`), {
    kind: [tk("kind", t(`roles.tk_${s.kind}`))],
    days: [tk("days", daysLabel(s.days))],
    times: [tk("times", [...s.times].sort().join(", "))],
    every: [tk("every", everyLabel(s.every))],
    quiet: [tk("quiet", t(s.quiet ? "roles.t_quiet_on" : "roles.t_quiet_off"))],
    folder: [watchFolder(s, g, folders)],
    delay: [tk("delay", delayLabel(s.delay))],
    count: [tk("count", countLabel(s.count))],
    after: [afterName ? tk("after", t("roles.q_name", { name: afterName })) : emptyTok("trigger", "after", t("roles.ph_after"), true)],
  });
}
