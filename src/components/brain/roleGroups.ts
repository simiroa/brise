/**
 * 역할 표의 그룹 계산(GRILL-2026-11-11 Q13′) — 저장 구조(`rides_tidy`·`trigger.after_id`)에서 **계산**하는 순수 함수, 스키마 변경 0.
 * 최상위 = 자기 트리거를 가진 줄(정돈·보고서·예약/도착/수동 역할). 자식 = 정돈에 실려 가는 역할 · "N 완료 후" 역할 · 정돈 고정 단계(위키·점검, 토글 없음).
 * 들여쓰기는 2단까지 — 더 깊은 "완료 후" 사슬은 2단에 평평하게 놓고 글자("N 완료 후")로 말한다.
 * 출력은 화면 순서의 평평한 줄 목록: 정돈 → 사용자 최상위(순위순) → 보고서, 각 줄 아래에 자식.
 */
import type { RoleRow } from "../../lib/commands.gen";

export interface BuiltinLike {
  id: string;
  key: string;
  enabled: boolean;
}

export type RowItem =
  | { type: "builtin"; key: "tidy" | "report"; id: string; enabled: boolean }
  | { type: "role"; role: RoleRow; id: string; enabled: boolean }
  /** 정돈 안의 고정 단계(위키 가꾸기·점검) — 토글도 [수정]도 없다. */
  | { type: "stage"; id: string; enabled: true };

export interface TableRow {
  item: RowItem;
  depth: 0 | 1 | 2;
  /** 이 줄의 부모 줄 id(최상위는 null). 끌어 바꾸기는 같은 부모 안에서만 — 정돈 자식은 정돈의 id. */
  parentId: string | null;
  /** 최상위 줄 번호(1부터). 자식은 undefined. */
  no?: number;
  /** 소속 최상위 줄 번호 — "N 완료 후" 의 N. */
  rootNo: number;
  /** 어떤 트리거인가 — 글자는 화면이 만든다. */
  via: "own" | "tidy" | "after" | "stage";
  /** 부모(조상) 중 하나가 꺼져 멈춤 — 자식 줄의 켜짐 값은 건드리지 않는다. */
  parentOff: boolean;
}

export function roleGroups(roles: RoleRow[], builtins: BuiltinLike[]): TableRow[] {
  const tidyB = builtins.find((b) => b.key === "tidy");
  const reportB = builtins.find((b) => b.key === "report");
  const ids = new Set(roles.map((r) => r.id));
  const afterOf = (r: RoleRow): string => (r.trigger && typeof r.trigger.after_id === "string" ? r.trigger.after_id : "");
  const ridesChild = (r: RoleRow) => !!tidyB && r.rides_tidy;
  const afterChild = (r: RoleRow) => !r.rides_tidy && r.trigger_kind === "after" && ids.has(afterOf(r)) && afterOf(r) !== r.id;

  const kids = new Map<string, RoleRow[]>();
  for (const r of roles) if (afterChild(r)) kids.set(afterOf(r), [...(kids.get(afterOf(r)) ?? []), r]);

  const out: TableRow[] = [];
  const seen = new Set<string>();
  let no = 0;

  const walkRole = (r: RoleRow, depth: 0 | 1 | 2, parentId: string | null, rootNo: number, via: TableRow["via"], off: boolean) => {
    if (seen.has(r.id)) return;
    seen.add(r.id);
    out.push({ item: { type: "role", role: r, id: r.id, enabled: r.enabled }, depth, parentId, ...(depth === 0 ? { no: rootNo } : {}), rootNo, via, parentOff: off });
    for (const k of kids.get(r.id) ?? []) walkRole(k, depth === 0 ? 1 : 2, r.id, rootNo, "after", off || !r.enabled);
  };

  if (tidyB) {
    const rootNo = ++no;
    out.push({ item: { type: "builtin", key: "tidy", id: tidyB.id, enabled: tidyB.enabled }, depth: 0, parentId: null, no: rootNo, rootNo, via: "own", parentOff: false });
    for (const r of roles) if (ridesChild(r)) walkRole(r, 1, tidyB.id, rootNo, "tidy", !tidyB.enabled);
    out.push({ item: { type: "stage", id: `${tidyB.id}:stage`, enabled: true }, depth: 1, parentId: tidyB.id, rootNo, via: "stage", parentOff: !tidyB.enabled });
  }
  for (const r of roles) if (!ridesChild(r) && !afterChild(r)) walkRole(r, 0, null, ++no, "own", false);
  if (reportB) {
    const rootNo = ++no;
    out.push({ item: { type: "builtin", key: "report", id: reportB.id, enabled: reportB.enabled }, depth: 0, parentId: null, no: rootNo, rootNo, via: "own", parentOff: false });
  }
  // 사슬이 고리를 이뤄 어느 최상위에서도 닿지 않는 역할 — 숨기지 않고 최상위로 둔다.
  for (const r of roles) if (!seen.has(r.id)) walkRole(r, 0, null, ++no, "own", false);
  return out;
}

/** 최상위 줄 하나와 그 아래 자식 줄들 — 접히는 그룹 카드 한 장(W7). */
export interface RoleGroup {
  head: TableRow;
  children: TableRow[];
}

export function groupRows(rows: TableRow[]): RoleGroup[] {
  const out: RoleGroup[] = [];
  for (const r of rows) {
    if (r.depth === 0) out.push({ head: r, children: [] });
    else out[out.length - 1]?.children.push(r);
  }
  return out;
}

/** 단계 칩 한 개. 고정 단계(정돈의 분류·위키·점검)는 세부 ▾ 없이 "고정" 으로 그린다(Q8). */
export interface Step {
  id: string;
  kind: "move" | "meta" | "answer" | "report" | "classify" | "wiki" | "check";
  fixed: boolean;
  row: TableRow;
  /** 저장된 켜짐 값이 꺼진 자식 — 흐리게 + "꺼짐"(단계별 토글은 화면에 없다, 켜기는 [수정] 모달). */
  off: boolean;
}

/** 그룹의 단계 목록 — 정돈: 분류 → 실린 역할 → 위키 → 점검 / 사용자 역할: 자기 자신 → 뒤따르는 역할 / 보고서: 자기 자신. */
export function groupSteps(g: RoleGroup): Step[] {
  const roleStep = (row: TableRow, off: boolean): Step => {
    const it = row.item;
    return { id: it.id, kind: it.type === "role" ? (it.role.kind === "answer" ? "answer" : it.role.kind === "meta" ? "meta" : "move") : "report", fixed: false, row, off };
  };
  const head = g.head.item;
  const mid = g.children.filter((c) => c.item.type !== "stage").map((c) => roleStep(c, !c.item.enabled));
  if (head.type === "builtin" && head.key === "tidy") {
    const stage = g.children.find((c) => c.item.type === "stage");
    const fixed = (kind: Step["kind"], row: TableRow): Step => ({ id: `${head.id}:${kind}`, kind, fixed: true, row, off: false });
    return [fixed("classify", g.head), ...mid, ...(stage ? [fixed("wiki", stage), fixed("check", stage)] : [])];
  }
  return [roleStep(g.head, false), ...mid];
}
