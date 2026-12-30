// 세컨드 브레인 시작 때 고른 "정리 주기"의 기억 — 시작은 정돈을 '직접'으로 세우고(Rust `proposal::hold_note_changing_groups`),
// 고른 주기는 변경 미리보기에서 동의할 때에야 켠다. 그 사이 이 기기·노트북이 들고 있다가(resumeFolder 와 같은 자리 — 설정 키 아님)
// 동의 때 `useBrain.enableAutoTidy` 가 꺼내 쓴다. held = 방식이 만든 카드 중 노트를 바꾸는 것의 원래 일정(시작이 '직접'으로 눌러 둔 것) — 같은 때에 돌려놓는다.
import { todayIso } from "./dateUtils";

export type Cycle = "arrive" | "daily" | "weekly";
export type When = { trigger_kind: string; trigger: Record<string, unknown> };
export interface HeldGroup {
  group_id: string;
  trigger_kind: string;
  trigger: unknown;
}
export interface StartPlan {
  when: When;
  held: HeldGroup[];
}

export const CYCLE_TIMES = ["07:00", "09:00", "21:00"] as const;

/** 고른 주기 → `automation_card_save_frame` 의 when. 들어올 때마다 = 새 노트가 들어오고 잠잠해지면(triggerModel 의 'new' 와 같은 모양). */
export function cycleWhen(cycle: Cycle, time: string): When {
  if (cycle === "arrive") return { trigger_kind: "arrive", trigger: { event: "new", settle_min: 10 } };
  return { trigger_kind: "repeat", trigger: { rrule: cycle === "weekly" ? "FREQ=WEEKLY;BYDAY=SU" : "FREQ=DAILY", time, start: todayIso() } };
}

const keyOf = (ws: string | null) => `brise.brainStartPlan:${ws ?? ""}`;

export function readStartPlan(ws: string | null): StartPlan | null {
  try {
    const raw = localStorage.getItem(keyOf(ws));
    if (!raw) return null;
    const p = JSON.parse(raw) as StartPlan;
    return p && p.when && typeof p.when.trigger_kind === "string" ? { when: p.when, held: Array.isArray(p.held) ? p.held : [] } : null;
  } catch {
    return null; // silent-ok: 못 읽으면 기본 주기(매일 03:00)로 동의한다
  }
}

export function writeStartPlan(ws: string | null, plan: StartPlan): void {
  try {
    localStorage.setItem(keyOf(ws), JSON.stringify(plan));
  } catch {
    // silent-ok: 저장 실패 — 동의 때 기본 주기로 켠다
  }
}

export function clearStartPlan(ws: string | null): void {
  try {
    localStorage.removeItem(keyOf(ws));
  } catch {
    // silent-ok: 남아도 다음 동의가 덮어쓴다
  }
}
