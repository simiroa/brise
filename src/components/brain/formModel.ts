/**
 * ✎ 모달 "양식" 탭의 순수 부분 — 양식 = `automation_group_export` 글(v1·v2)과 같은 JSON. 기본 제공 프리셋(데이터) · 못 맞춘 폴더 찾기·잇기.
 * 가져오기는 새 액션을 만든다(꺼짐·검사 전) — 지금 카드를 덮어쓰는 길은 백엔드에 없다(ponytail: 카드 덮어쓰기는 `automation_group_replace` 같은 커맨드가 생길 때).
 */

export interface FormPreset {
  id: string;
  name: string;
  desc: string;
  /** 내보내기 글 그대로(문자열). */
  json: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** 기본 제공 — LLM 위키 기본 세트(`repo/automation/def.rs` DEFAULT_GROUPS 의 "정돈"). 폴더는 역할로 적어 노트북마다 그 역할의 폴더로 풀린다(이름 잇기 불필요).
 *  지침 글은 SEED_TEXT 의 요약 — 원문 SSOT 는 def.rs. ponytail: 원문과 어긋나면 이 표를 갱신(생성은 안 한다). */
const wikiSet = {
  v: 2,
  name: "LLM 위키 정돈",
  trigger_kind: "manual",
  trigger: {},
  notify: "report",
  steps: [
    { kind: "tidy", name: "분류", instruction: "원본은 사실 그대로의 출처다 — 본문을 고치지 않는다. 자료와 기록 중 맞는 폴더로 옮기고 메타데이터만 붙인다.", condition: "", scope: { roles: ["source"] }, result: { where: "note_itself", notify: "report", move_to: { roles: ["material", "record", "rules"] } }, config: {}, input_source: "folder" },
    { kind: "wiki", name: "위키 가꾸기", instruction: "새로 들어온 노트와 관련된 주제 노트의 요약을 지금 근거에 맞게 다시 쓰고 기록에 한 줄을 더한다. 옛 내용과 엇갈리면 둘 다 남기고 어긋남을 밝힌다.", condition: "", scope: {}, result: { where: "new_note", notify: "report", into: { roles: ["wiki"] } }, config: {}, input_source: "prev" },
    { kind: "lint", name: "위키 점검", instruction: "외톨이 주제, 출처가 사라진 기록 줄, 깨진 링크, 제목이 겹치는 주제를 찾아 표시한다. 노트 자체는 그대로 둔다.", condition: "", scope: { roles: ["wiki"] }, result: { notify: "report" }, config: {}, input_source: "folder" },
  ],
};

export const BUILTIN_FORM_PRESETS: FormPreset[] = [{ id: "builtin:llm-wiki", name: "LLM 위키 정돈", desc: "분류 → 위키 가꾸기 → 위키 점검", json: JSON.stringify(wikiSet, null, 1) }];

export type ParsedForm = { ok: true; form: Obj } | { ok: false; err: string };

/** 글 → 양식. 객체이고 v 가 1·2 가 아니면 거절(백엔드 `unknown_version` 과 같은 규칙 — 가져오기 전에 알린다). */
export function parseForm(raw: string): ParsedForm {
  try {
    const f = JSON.parse(raw) as unknown;
    if (!isObj(f)) return { ok: false, err: "object" };
    if (f.v !== 1 && f.v !== 2) return { ok: false, err: "version" };
    return { ok: true, form: f };
  } catch {
    return { ok: false, err: "json" };
  }
}

/** 양식이 이름으로 가리키는 폴더들(나온 순서·중복 없이) — 트리거 `folder_name`, 단계 범위·결과의 `folder_names`. */
export function folderNamesOf(form: Obj): string[] {
  const out: string[] = [];
  const add = (n: unknown) => typeof n === "string" && n.trim() && !out.includes(n.trim()) && out.push(n.trim());
  if (isObj(form.trigger)) add(form.trigger.folder_name);
  for (const s of Array.isArray(form.steps) ? form.steps : []) {
    if (!isObj(s)) continue;
    for (const part of [s.scope, isObj(s.result) ? s.result.move_to : null, isObj(s.result) ? s.result.into : null]) {
      if (isObj(part) && Array.isArray(part.folder_names)) part.folder_names.forEach(add);
    }
  }
  return out;
}

/** 이 노트북에 없는 폴더 이름(앞뒤 공백 무시 — 백엔드와 같은 맞춤). */
export const missingFolders = (form: Obj, have: string[]): string[] => {
  const h = new Set(have.map((n) => n.trim()));
  return folderNamesOf(form).filter((n) => !h.has(n));
};

/** 고른 이름으로 폴더 이름을 바꾼 새 양식 글. map 에 없거나 같은 이름이면 그대로(빈칸으로 들어온다). */
export function applyFolderMap(form: Obj, map: Record<string, string>): string {
  const sub = (n: unknown) => (typeof n === "string" && map[n.trim()] ? map[n.trim()] : n);
  const walk = (v: unknown, key?: string): unknown => {
    if (Array.isArray(v)) return v.map((x) => (key === "folder_names" ? sub(x) : walk(x)));
    if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "folder_name" ? sub(x) : walk(x, k)]));
    return v;
  };
  return JSON.stringify(walk(form), null, 1);
}
