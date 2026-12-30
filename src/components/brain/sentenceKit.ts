/**
 * 문장 낱말의 공용 부품 — 낱말(Tok)·문장 틀(`sentence`)·폴더 라벨. 액션 줄(`actionModel`)과 트리거 줄(`triggerModel`)이 같이 쓴다.
 * 문장 틀은 로케일마다 어순이 다르다(`roles.sent_*`·`roles.st_*`) — 한국어 어순으로 이어 붙이지 않는다.
 */
import { t } from "../../i18n/t";
import { roleLabel } from "../../lib/brain";
import { folderDisplayName } from "../../lib/folderScope";
import type { Folder } from "../../lib/commands.gen";

export type TokKind = "trigger" | "folder" | "action" | "dest" | "input" | "glue" | "notify" | "cond";
export interface Tok {
  kind: TokKind;
  /** 저장값 — 폴더/결과 `f:<id>`·`r:<role>`(여럿이면 `,` 로 이음), 행동 `move`·`meta`, 입력 `prev`·`folder`, 조건 `stale_days:90`…(`condModel`), 트리거 = 칸 이름(`kind`·`days`·`times`…, 내장은 `trigger`). */
  value: string;
  label: string;
  /** 눌러도 메뉴가 안 열린다(고정 줄의 행동 낱말). `glue` 는 늘 잠김. */
  locked?: boolean;
  /** 빈칸 — 점선 칩. `need` 면 꼭 채워야 하는 칸(주황). 빈칸은 줄(DocLine)에 들지 않는다. */
  empty?: boolean;
  need?: boolean;
}

export const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
export const str = (v: unknown) => (typeof v === "string" ? v : "");

export const glueTok = (label: string): Tok => ({ kind: "glue", value: "", label, locked: true });

/**
 * 문장 틀 — 원문을 `{{slot}}` 으로 쪼개 글(glue 낱말, 못 고침)과 칸(낱말)을 번갈아 낸다.
 * `t()` 는 넘긴 params 만 바꾸므로 틀 원문은 params 없이 받아 여기서 쪼갠다. 빈 칸은 뺀다. 칸에 낱말이 여럿이면 ", " glue 로 잇는다.
 */
export function sentence(template: string, slots: Record<string, Tok[]>): Tok[] {
  const out: Tok[] = [];
  template.split(/\{\{(\w+)\}\}/).forEach((part, i) => {
    if (i % 2 === 0) {
      if (part) out.push(glueTok(part));
      return;
    }
    (slots[part] ?? []).forEach((tok, j) => {
      if (j) out.push(glueTok(", "));
      out.push(tok);
    });
  });
  return out;
}

/** 낱말들을 이은 문장 글 — 메뉴 미리보기·접힌 요약. */
export const tokensText = (toks: Tok[]): string => toks.map((k) => k.label).join("").replace(/\s+/g, " ").trim();

/** 빈칸 낱말 — 글에는 `‹이름›`(파서가 빈칸으로 읽는 꼴, 자리표시 글이 진짜 낱말로 읽히지 않게). */
export const emptyTok = (kind: TokKind, value: string, label: string, need = false): Tok => ({ kind, value, label: `‹${label}›`, empty: true, ...(need ? { need } : {}) });

export function folderRefLabel(ref: string, folders: Folder[]): string {
  if (ref.startsWith("f:")) return folderDisplayName(folders.find((f) => f.id === ref.slice(2))) || "?";
  const role = ref.slice(2);
  const names = folders.filter((f) => f.auto_role === role).map((f) => folderDisplayName(f));
  return names.length ? names.join("·") : role === "source" ? t("brain.rs_inbox") : (roleLabel(role) ?? role);
}

/** 폴더 여럿 — 가운뎃점 목록 "자료·기록"(파서가 폴더 목록으로 읽는 꼴, PLAN-2026-11-17 D3). */
export function folderGroupLabel(refs: string[], folders: Folder[]): string {
  return refs.map((r) => folderRefLabel(r, folders)).join("·");
}

/** 낱말 값 `a,b` → 참조 목록. */
export const refsOfTok = (v: string): string[] => v.split(",").filter(Boolean);

export const refsOf = (o: unknown, key: "scope" | "move_to" | "into"): string[] => {
  const v = key === "scope" ? obj(o) : obj(obj(o)[key]);
  return [...strs(v.roles).map((r) => `r:${r}`), ...strs(v.folders).map((f) => `f:${f}`)];
};
