/**
 * 설정 > AI > 세컨드 브레인 카드의 데이터 훅 — 기기 설정 6종 · 상태 · 실행 기록 · 역할 폴더.
 * 설정 창은 본 창과 스토어가 따로라 노트 스토어를 쓰지 않는다: 폴더는 `folder_list_meta` 로 직접 읽는다.
 * 설정 필드 이름이 곧 설정 키다(`brain_*`) — 패치를 그대로 `settings_set.entries` 로 보낸다.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { call, callSilent } from "../../lib/invoke";
import { listenMany } from "../../lib/tauriListen";
import { BRAIN_RUN_FINISHED_EVENT } from "../../lib/brain";
import type { BrainEnableResult, BrainRun, BrainStatus, Folder, UndoReport } from "../../lib/commands.gen";

export interface BrainSettings {
  brain_enabled: boolean;
  brain_tidy_period: "daily" | "weekly" | "monthly";
  brain_tidy_at: string;
  brain_report_period: "twice_daily" | "daily" | "weekly" | "monthly";
  brain_report_day: number;
  brain_daily_call_cap: number;
  /** 분류·판정류에 쓸 가벼운 모델 id(같은 공급자) — 비면 기본 모델. */
  brain_light_model: string;
}

/** Rust settings_schema 기본값과 같다. */
export const BRAIN_DEFAULTS: BrainSettings = {
  brain_enabled: false,
  brain_tidy_period: "daily",
  brain_tidy_at: "03:00",
  brain_report_period: "daily",
  brain_report_day: 0,
  brain_daily_call_cap: 200,
  brain_light_model: "",
};

/**
 * 오늘 남은 예상 원격 호출(L1 ⓘ) — 정돈은 노트마다 분류 1회라 대기 노트 수가 호출 수의 바탕이고, 위키 쓰기는 최근 14일 실측 비율(`wiki_per_note`)만큼 더한다.
 * 하루 상한(기기 합계)에서 오늘 쓴 만큼을 뺀 데까지. 비율이 없으면(분류 기록 없음) 위키 쓰기를 뺀 하한이고 `lowerBound` 가 true.
 */
export function expectedCallsToday(s: Pick<BrainStatus, "pending" | "calls_today" | "call_cap" | "wiki_per_note">): { calls: number; overflow: boolean; lowerBound: boolean } {
  const left = Math.max(0, s.call_cap - s.calls_today);
  const want = Math.ceil(s.pending * (1 + (s.wiki_per_note ?? 0)));
  return { calls: Math.min(want, left), overflow: want > left, lowerBound: s.wiki_per_note == null };
}

const KEYS = Object.keys(BRAIN_DEFAULTS) as (keyof BrainSettings)[];
const RUN_LIMIT = 20;

export function useBrain(workspaceId: string | null) {
  const [settings, setSettings] = useState<BrainSettings>(BRAIN_DEFAULTS);
  const [status, setStatus] = useState<BrainStatus | null>(null);
  const [runs, setRuns] = useState<BrainRun[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  // 켜짐 = 이 PC 에서 켠 상태(기기 설정) **그리고** 이 노트북이 준비된 상태(brain_status.enabled). 켜기는 노트북마다 따로라,
  // 기기 스위치만 보면 다른 노트북에서도 켜져 보이는데 "지금 정돈"은 거절된다.
  const on = settings.brain_enabled && status?.enabled === true;
  // 역할이 하나도 없는 노트북(GRILL Q6) — 기기 스위치가 꺼져 있으면 처음 켜기 카드(기본 세트 / 빈 채로 시작), 켜져 있으면 빈 상태.
  // `roles` 가 없는(옛 응답) 상태는 처음 켜기로 보지 않는다 — 옛 토글 흐름 그대로.
  const noRoles = status?.roles === 0;
  const firstRun = noRoles && !settings.brain_enabled;
  const emptyOn = noRoles && settings.brain_enabled;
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

  const loadWorkspace = useCallback(async () => {
    if (!workspaceId) return;
    const [st, rl, fl] = await Promise.all([
      callSilent<BrainStatus>("brain_status", { workspace_id: workspaceId }).catch(() => null),
      callSilent<{ runs: BrainRun[] }>("brain_runs_list", { workspace_id: workspaceId, limit: RUN_LIMIT }).catch(() => null),
      callSilent<{ folders: Folder[] }>("folder_list_meta", { workspace_id: workspaceId }).catch(() => null),
    ]);
    if (!alive.current) return;
    if (st) setStatus(st);
    if (rl) setRuns(rl.runs);
    if (fl) setFolders(fl.folders);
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

  /** 빈 채로 시작(Q6) — 폴더·역할을 만들지 않고 기기 브레인 스위치만 켠다. 실패하면 save 가 되돌린다. */
  const startEmpty = useCallback(async (): Promise<boolean> => {
    if (busy) return false;
    const ok = await save({ brain_enabled: true });
    if (ok) await loadWorkspace();
    return ok;
  }, [busy, save, loadWorkspace]);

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
  const runNow = useCallback(async (limit?: number): Promise<boolean> => {
    if (!workspaceId) return false;
    try {
      await call("brain_run_now", { workspace_id: workspaceId, ...(limit ? { limit } : {}) });
      await loadWorkspace();
      return true;
    } catch {
      return false;
    }
  }, [workspaceId, loadWorkspace]);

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

  /** 폴더 역할 지정/해제(role=null). 규칙 위반(위키 중복·AI 제외 폴더 등)은 Rust 가 거부하고 call() 이 토스트로 말한다. */
  const setRole = useCallback(
    async (folderId: string, role: string | null): Promise<boolean> => {
      try {
        await call("folder_set_auto_role", { folder_id: folderId, role });
        await loadWorkspace();
        return true;
      } catch {
        return false;
      }
    },
    [loadWorkspace],
  );

  return { settings, on, firstRun, emptyOn, status, runs, folders, busy, save, enable, startEmpty, disable, runNow, undoRun, setRole, reload: loadWorkspace };
}
