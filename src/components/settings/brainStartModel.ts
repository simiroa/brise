/**
 * 시작 창 오른쪽 "이렇게 쌓여요"의 순수 모델 — 고른 방식의 **실제 폴더 이름**(`specs/brain/methods.json` 골격)으로 칸을 만들고,
 * 예시 메모가 어느 칸으로 갈지 정한다. 이름은 데이터라 번역하지 않는다(사용자가 바꾸는 폴더 이름과 같은 자리).
 */
import type { Cond } from "../brain/condModel";
import { LAYERS, METHODS } from "./BrainPageCards";

export interface StartColumn {
  name: string;
  /** 골격 성격(material·record·wiki·work·archive) 또는 "keep" = 받은편지함에 '임시'로 남는 칸. */
  kind: string;
}
/** 예시 메모의 출신 — 직접 쓴 것 · 웹에서 모은 것 · 음성. 어느 성격의 칸을 먼저 좋아하는지가 도착 칸을 정한다. */
export type SampleOrigin = "memo" | "web" | "voice";
export type KindFilter = "all" | "clip" | "voice" | "memo";
export type AgeFilter = "all" | "7d" | "30d";
export type TagOp = "none" | "has" | "not";
export interface TagFilter {
  op: TagOp;
  value: string;
}
export const SAMPLES: { key: "bs_sample_0" | "bs_sample_1" | "bs_sample_2" | "bs_sample_3" | "bs_sample_4" | "bs_sample_5"; origin: SampleOrigin }[] = [
  { key: "bs_sample_0", origin: "memo" },
  { key: "bs_sample_1", origin: "memo" },
  { key: "bs_sample_2", origin: "memo" },
  { key: "bs_sample_3", origin: "web" },
  { key: "bs_sample_4", origin: "web" },
  { key: "bs_sample_5", origin: "voice" },
];
const PREFS: Record<SampleOrigin, string[]> = {
  memo: ["keep", "work", "material", "record"],
  web: ["material", "work", "record"],
  voice: ["work", "material", "record"],
};

/** 종류 필터가 예시 메모 출신과 맞는지 — 오른쪽 무대 미리보기용. */
export function sampleMatchesKind(kind: KindFilter, origin: SampleOrigin): boolean {
  switch (kind) {
    case "clip":
      return origin === "web";
    case "voice":
      return origin === "voice";
    case "memo":
      return origin === "memo";
    default:
      return true;
  }
}

/** 시작 창 조건(종류·날짜·태그) → 엔진 `scope.conds` 배열. 빈 값·기본값은 줄을 만들지 않는다. */
export function buildStartConds(kind: KindFilter, age: AgeFilter, tag: TagFilter): Cond[] {
  const conds: Cond[] = [];
  if (kind === "clip") conds.push({ field: "type", op: "is", value: "clip" });
  else if (kind === "voice") conds.push({ field: "type", op: "is", value: "voice" });
  else if (kind === "memo") {
    conds.push({ field: "type", op: "not", value: "clip" });
    conds.push({ field: "type", op: "not", value: "voice" });
  }
  if (age === "7d") conds.push({ field: "created", op: "within", n: 7, unit: "day", from: "today" });
  else if (age === "30d") conds.push({ field: "created", op: "within", n: 30, unit: "day", from: "today" });
  if (tag.op !== "none") {
    const cleaned = tag.value.trim().replace(/^#+/, "").trim();
    if (cleaned) conds.push({ field: "tag", op: tag.op, value: cleaned });
  }
  return conds;
}

/** 방식의 칸들 — 기본은 자료·기록·위키, 제텔카스텐은 '임시'가 맨 앞. 지침·보관은 받는 칸이 아니라 뺀다(보관은 나중에 옮겨 온다). */
export function startColumns(method: string): StartColumn[] {
  const m = METHODS[method];
  if (!m) return [];
  const cols: StartColumn[] = [];
  if (m.inbox_keep) cols.push({ name: m.inbox_keep, kind: "keep" });
  for (const s of m.skel) if (s[2] !== "archive" && s[2] !== "guide") cols.push({ name: s[1], kind: s[2] });
  if (method === "basic") cols.push({ name: LAYERS.r[1], kind: "record" }, { name: LAYERS.w[1], kind: "wiki" });
  return cols;
}

/** 예시 i 가 갈 칸 번호 — 좋아하는 성격 순서대로 처음 맞는 칸, 없으면 첫 칸. */
export function columnFor(cols: StartColumn[], origin: SampleOrigin): number {
  for (const k of PREFS[origin]) {
    const i = cols.findIndex((c) => c.kind === k);
    if (i >= 0) return i;
  }
  return 0;
}
