/**
 * 설정 > AI > 세컨드 브레인의 데이터 훅 — 기기 설정 6종 · 상태 · 실행 기록 · 역할 폴더 · 검토 요청 수.
 * 설정 창은 본 창과 스토어가 따로라 노트 스토어를 쓰지 않는다: 폴더는 `folder_list_meta` 로 직접 읽는다.
 * 설정 필드 이름이 곧 설정 키다(`brain_*`) — 패치를 그대로 `settings_set.entries` 로 보낸다.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { call, callSilent, emitNotice } from "../../lib/invoke";
import { todayIso } from "../../lib/dateUtils";
import { clearStartPlan, readStartPlan } from "../../lib/brainStartPlan";
import { listenMany } from "../../lib/tauriListen";
import { BRAIN_RUN_FINISHED_EVENT } from "../../lib/brain";
import { refusalMessage, runRefusal, runRefusalText } from "../brain/checkModel";
import { t } from "../../i18n/t";
import type { AutomationGroup, BrainEnableResult, BrainProposals, BrainRun, BrainStatus, Folder, GroupCheckReport, UndoReport } from "../../lib/commands.gen";

export type RunNowResult = { ok: true } | { ok: false; error: string };
export type PreviewResult = { ok: true; runId: string } | { ok: false; error: string };

export interface BrainSettings {
  brain_enabled: boolean;
  brain_daily_call_cap: number;
  /** 조용한 시간 "HH:MM-HH:MM"(기본 23:00-07:00, 빈 문자열 = 끔) — 반복 트리거의 `quiet` 가 이 구간을 건너뛴다(X2). */
  brain_quiet_hours: string;
  /** 승인 대기 모아 보기 시각(M4) — "" = 끔. */
  brain_review_digest_at: string;
}

/** Rust settings_schema 기본값과 같다. */
export const BRAIN_DEFAULTS: BrainSettings = {
  brain_enabled: false,
  brain_daily_call_cap: 200,
  brain_quiet_hours: "23:00-07:00",
  brain_review_digest_at: "09:00",
};

/** 원격 분류가 한 호출에 싣는 노트 수 — Rust `run.rs::CLASSIFY_PACK_NOTES` 와 같다. */
const NOTES_PER_CALL = 10;

/**
 * 오늘 남은 예상 원격 호출(L1 ⓘ) — 대기 노트 수 × 최근 14일 노트당 실측 호출 수(`calls_per_note`, 분류 + 위키 쓰기).
 * 하루 상한(기기 합계)에서 오늘 쓴 만큼을 뺀 데까지. 실측이 없으면 분류 묶음 수만 센 하한이고 `lowerBound` 가 true.
 */
export function expectedCallsToday(s: Pick<BrainStatus, "pending" | "calls_today" | "call_cap" | "calls_per_note">): { calls: number; overflow: boolean; lowerBound: boolean } {
  const left = Math.max(0, s.call_cap - s.calls_today);
  const want = Math.ceil(s.pending * (s.calls_per_note ?? 1 / NOTES_PER_CALL));
  return { calls: Math.min(want, left), overflow: want > left, lowerBound: s.calls_per_note == null };
}

const KEYS = Object.keys(BRAIN_DEFAULTS) as (keyof BrainSettings)[];
const RUN_LIMIT = 20;

/** 정돈 그룹은 켜진 것을 먼저 고른다 — 방식을 고르면 옛 내장 정돈 그룹은 꺼져 있고 새 정돈 카드가 받는 일을 한다. */
export function pickTidyGroup(groups: readonly AutomationGroup[] | null | undefined): AutomationGroup | undefined {
  if (!groups?.length) return undefined;
  const tidies = groups.filter((g) => g.step_rows[0]?.kind === "tidy");
  return tidies.find((g) => g.enabled) ?? tidies[0];
}

export function useBrain(workspaceId: string | null) {
  const [settings, setSettings] = useState<BrainSettings>(BRAIN_DEFAULTS);
  const [status, setStatus] = useState<BrainStatus | null>(null);
  const [runs, setRuns] = useState<BrainRun[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  /** 이 노트북의 액션(저장 그룹) — 사용법 카드가 실제로 켜진 예약만 말하도록(PLAN-2026-12-14 W0). */
  const [groups, setGroups] = useState<AutomationGroup[] | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  // 켜짐 = 이 PC 에서 켠 상태(기기 설정) **그리고** 이 노트북이 준비된 상태(brain_status.enabled). 켜기는 노트북마다 따로라,
  // 기기 스위치만 보면 다른 노트북에서도 켜져 보이는데 "지금 정돈"은 거절된다.
  const on = settings.brain_enabled && status?.enabled === true;
  // 이 노트북이 세컨드 브레인을 한 번도 시작하지 않았다(brain 소속 역할 행 0) — 처음 켜기. `roles` 가 없는(옛 응답) 상태는 처음으로 보지 않는다.
  const neverStarted = status?.roles === 0;
  const [reviewCount, setReviewCount] = useState(0);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const loadSettings = useCallback(async () => {
    try {
      const r = await callSilent<{ settings: Record<string, unknown> }>("settings_get_all");
      const next = { ...BRAIN_DEFAULTS };
      for (const k of KEYS) {
        const v = r.settings[k];
        if (typeof v === typeof BRAIN_DEFAULTS[k]) (next as Record<string, unknown>)[k] = v;
      }
      if (alive.current) setSettings(next);
    } catch {
      // silent-ok: callSilent 가 이미 진단 로그에 남겼다 — 기본값으로 그린다
    }
  }, []);

  const wsSeqRef = useRef(0);
  const loadWorkspace = useCallback(async () => {
    if (!workspaceId) return;
    const seq = ++wsSeqRef.current;
    const [st, rl, fl, pr, gl] = await Promise.all([
      callSilent<BrainStatus>("brain_status", { workspace_id: workspaceId }).catch(() => null),
      callSilent<{ runs: BrainRun[] }>("brain_runs_list", { workspace_id: workspaceId, limit: RUN_LIMIT }).catch(() => null),
      callSilent<{ folders: Folder[] }>("folder_list_meta", { workspace_id: workspaceId }).catch(() => null),
      callSilent<BrainProposals>("brain_proposals", { workspace_id: workspaceId }).catch(() => null),
      callSilent<{ groups: AutomationGroup[] }>("automation_list", { workspace_id: workspaceId }).catch(() => null),
    ]);
    if (!alive.current || wsSeqRef.current !== seq) return;
    if (st) setStatus(st);
    if (rl) setRuns(rl.runs);
    if (fl) setFolders(fl.folders);
    if (pr) setReviewCount(pr.items?.length ?? 0);
    if (gl) setGroups(gl.groups);
  }, [workspaceId]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);
  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);
  // 정돈이 끝나면(예약·수동 모두) 상태·기록·폴더를 다시 읽는다.
  useEffect(() => listenMany([[BRAIN_RUN_FINISHED_EVENT, () => void loadWorkspace()]]), [loadWorkspace]);

  /** 낙관적 저장 — 화면을 먼저 바꾸고 실패하면 되돌린다(함정 9). call() 이 토스트를 이미 띄웠다. */
  const save = useCallback(async (patch: Partial<BrainSettings>): Promise<boolean> => {
    const prev = settingsRef.current;
    setSettings({ ...prev, ...patch });
    try {
      await call("settings_set", { entries: patch });
      return true;
    } catch {
      if (alive.current) setSettings(prev);
      return false;
    }
  }, []);

  /** 켜기 — 노트북 준비(`brain_enable`)가 성공한 뒤에야 기기 스위치를 켠다. 한 번만 부른다. */
  const enable = useCallback(async (): Promise<boolean> => {
    if (!workspaceId || busy) return false;
    setBusy(true);
    try {
      await call<BrainEnableResult>("brain_enable", { workspace_id: workspaceId });
      await save({ brain_enabled: true });
      await loadWorkspace();
      return true;
    } catch {
      // call() 이 토스트를 띄웠다 — 스위치는 아직 안 바뀌었으니 되돌릴 것이 없다.
      return false;
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [workspaceId, busy, save, loadWorkspace]);

  /** 끄기 — 이 노트북만. 기기 스위치(brain_enabled)는 그대로 둔다: 거기서 끄면 다른 노트북의 정돈까지 멈춘다. */
  const disable = useCallback(async () => {
    if (!workspaceId || busy) return;
    setBusy(true);
    try {
      await call("brain_disable", { workspace_id: workspaceId });
      await loadWorkspace();
    } catch {
      // call() 이 토스트를 띄웠다 — 상태를 다시 읽지 않았으니 화면은 그대로 켜짐이다.
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [workspaceId, busy, loadWorkspace]);

  /** 지금 정돈 — 요청만 큐에 넣고 돌아온다. 끝은 `brain-run-finished` 가 알린다. */
  /** `limit` = 이번 실행에서 정돈할 노트 수 상한(온보딩의 "지금 10개", L5). 생략 = 평소 묶음. */
  /** 결과 = 접수(ok) 또는 사용자에게 보일 거절 문구 — 접수 전 실패를 성공으로 뭉개지 않는다(PLAN-2026-12-14 W0). */
  // 실행은 액션 단위 하나(오너 2026-11-17) — 머리가 분류인 정돈 액션을 찾아 그 액션을 돌린다. 검사 전이면 서버가 group_not_checked 로 거절한다.
  // callSilent: 거절은 호출부가 문구로 보인다(토스트에 엔진 영어 원문이 겹치지 않게).
  const queueTidy = useCallback(
    async (cmd: "brain_run_group" | "brain_tidy_preview", limit?: number): Promise<PreviewResult> => {
      if (!workspaceId) return { ok: false, error: t("brain.run_no_tidy") };
      try {
        const { groups } = await callSilent<{ groups: AutomationGroup[] }>("automation_list", { workspace_id: workspaceId });
        const head = pickTidyGroup(groups);
        if (!head) return { ok: false, error: t("brain.run_no_tidy") };
        const r = await callSilent<{ run_id: string }>(cmd, { group_id: head.id, ...(limit ? { limit } : {}) });
        await loadWorkspace();
        return { ok: true, runId: r.run_id };
      } catch (e) {
        return { ok: false, error: refusalMessage(e) };
      }
    },
    [workspaceId, loadWorkspace],
  );
  const runNow = useCallback((limit?: number): Promise<RunNowResult> => queueTidy("brain_run_group", limit), [queueTidy]);
  /** 첫 정돈 변경 미리보기(PLAN-2026-12-14 W2) — 노트를 바꾸지 않는 dry 실행을 넣고 그 실행 id 를 돌려준다. */
  const previewTidy = useCallback((limit: number) => queueTidy("brain_tidy_preview", limit), [queueTidy]);

  /**
   * 앞으로 자동 정돈 켜기(PLAN-2026-12-14 W5) — 처음 시작은 정돈 액션을 '직접'으로 둔다(`proposal::hold_note_changing_groups`).
   * 동의 = 그 액션에 '언제'를 주고 검사해 통과 버전으로 — 예약은 통과 버전만 보므로 검사가 걸리면 여전히 '직접'이다.
   * '언제' = 시작 창에서 고른 주기(`brainStartPlan`에 기억해 둔 것), 없으면 매일 03:00. 방식이 만든 다른 카드(시작이 '직접'으로 눌러 둔 것)의 원래 일정도 이때 돌려놓는다(G1).
   * 정돈 그룹은 켜진 것을 먼저 본다 — 방식을 고르면 옛 내장 정돈 그룹은 꺼져 있고 새 정돈 카드가 받는 일을 한다. 반환: 통과까지 갔나.
   */
  const enableAutoTidy = useCallback(async (): Promise<boolean> => {
    const g = pickTidyGroup(groups);
    if (!g) return false;
    const plan = readStartPlan(workspaceId);
    const when = plan?.when ?? { trigger_kind: "repeat", trigger: { rrule: "FREQ=DAILY", time: "03:00", start: todayIso() } };
    try {
      await call("automation_card_save_frame", { group_id: g.id, when });
      const rep = await call<GroupCheckReport>("automation_group_check", { group_id: g.id });
      if (rep.ok) {
        for (const h of plan?.held ?? []) {
          if (h.group_id === g.id || !groups?.some((x) => x.id === h.group_id)) continue;
          await call("automation_card_save_frame", { group_id: h.group_id, when: { trigger_kind: h.trigger_kind, trigger: h.trigger } });
          await call<GroupCheckReport>("automation_group_check", { group_id: h.group_id });
        }
        clearStartPlan(workspaceId);
      }
      await loadWorkspace();
      if (!rep.ok) emitNotice(t("brain.auto_tidy_check_failed"));
      return rep.ok;
    } catch {
      // call() 이 토스트 — 저장이 됐어도 검사 전이면 예약은 통과 버전('직접') 그대로다.
      await loadWorkspace();
      return false;
    }
  }, [groups, workspaceId, loadWorkspace]);

  /** 첫 화면 스위치(W5) — 액션 카드의 켜기와 같은 길(머리 단계의 `automation_set_enabled` 가 그룹 켜짐을 쓴다). 성공한 뒤 다시 읽는다. */
  const setGroupOn = useCallback(
    async (g: AutomationGroup, enabled: boolean): Promise<boolean> => {
      const head = g.steps[0];
      if (!head) return false;
      try {
        await callSilent("automation_set_enabled", { id: head, enabled });
        await loadWorkspace();
        return true;
      } catch (e) {
        // 켜기 거절(`folder_ping_pong:` 등)은 문구로 — useRoles.setGroupEnabled 와 같다. 화면은 다시 읽지 않았으니 그대로다.
        const r = runRefusal(e);
        emitNotice(r ? runRefusalText(r) : String((e as { message?: unknown } | null)?.message ?? e));
        return false;
      }
    },
    [loadWorkspace],
  );

  const undoRun = useCallback(
    async (runId: string, noteIds?: string[]): Promise<UndoReport | null> => {
      try {
        const rep = await call<UndoReport>("brain_run_undo", { run_id: runId, ...(noteIds ? { note_ids: noteIds } : {}) });
        await loadWorkspace();
        return rep;
      } catch {
        return null;
      }
    },
    [loadWorkspace],
  );

  return { settings, on, neverStarted, reviewCount, status, runs, folders, groups, busy, save, enable, disable, runNow, previewTidy, enableAutoTidy, setGroupOn, undoRun, reload: loadWorkspace };
}
