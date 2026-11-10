/**
 * 세컨드 브레인 사용자 역할(옮기기·메타)의 데이터 훅 — 목록 · 켜기 · 지우기 · 끌어서 순위 · [지금 실행] (PLAN-2026-11-10-brain-roles W4).
 * 저장은 `RoleForm` 이 직접 한다(폴더 만들기·기존 노트 처리 선택이 그 화면의 흐름이라). 끝나면 `reload()`.
 * 켜기·순위는 낙관적 갱신 + 실패 시 되돌리기(함정 9), 나머지는 성공한 뒤에 다시 읽는다.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { call, callSilent } from "../../lib/invoke";
import { listenMany } from "../../lib/tauriListen";
import { BRAIN_RUN_FINISHED_EVENT } from "../../lib/brain";
import type { RoleRow } from "../../lib/commands.gen";

export function useRoles(workspaceId: string | null) {
  const [roles, setRoles] = useState<RoleRow[]>([]);
  // 노트북 정돈이 꺼짐·없음 — 사용자 역할은 켜짐과 무관하게 멈춰 있다(Rust `roles::notebook_on`).
  const [paused, setPaused] = useState(false);
  const rolesRef = useRef(roles);
  rolesRef.current = roles;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    if (!workspaceId) return;
    // silent-ok: callSilent 가 진단 로그를 남겼다 — 목록은 지난 값 그대로.
    const r = await callSilent<{ roles: RoleRow[]; paused: boolean }>("automation_list", { workspace_id: workspaceId }).catch(() => null);
    if (r && alive.current) {
      setRoles(r.roles);
      setPaused(r.paused === true);
    }
  }, [workspaceId]);

  useEffect(() => {
    void reload();
  }, [reload]);
  // 실행이 끝나면(시험 운행 남은 횟수·상태가 바뀔 수 있다) 다시 읽는다.
  useEffect(() => listenMany([[BRAIN_RUN_FINISHED_EVENT, () => void reload()]]), [reload]);

  const setEnabled = useCallback(async (id: string, enabled: boolean): Promise<boolean> => {
    const prev = rolesRef.current;
    setRoles(prev.map((r) => (r.id === id ? { ...r, enabled } : r)));
    try {
      await call("automation_set_enabled", { id, enabled });
      return true;
    } catch {
      if (alive.current) setRoles(prev);
      return false;
    }
  }, []);

  const reorder = useCallback(
    async (ids: string[]): Promise<boolean> => {
      if (!workspaceId) return false;
      const prev = rolesRef.current;
      const byId = new Map(prev.map((r) => [r.id, r]));
      setRoles(ids.map((id) => byId.get(id)).filter((r): r is RoleRow => !!r));
      try {
        await call("automation_reorder", { workspace_id: workspaceId, ids });
        return true;
      } catch {
        if (alive.current) setRoles(prev);
        return false;
      }
    },
    [workspaceId],
  );

  const remove = useCallback(
    async (id: string): Promise<boolean> => {
      try {
        await call("automation_delete", { id });
        await reload();
        return true;
      } catch {
        // call() 이 토스트를 띄웠다 — 줄은 그대로 남는다.
        return false;
      }
    },
    [reload],
  );

  /** [지금 실행] — `includeExisting` 면 범위 안 기존 노트도(저장 때 쓴 기준선을 지운다). */
  const runNow = useCallback(
    async (id: string, includeExisting = false): Promise<boolean> => {
      if (!workspaceId) return false;
      try {
        await call("brain_run_now", { workspace_id: workspaceId, automation_id: id, ...(includeExisting ? { include_existing: true } : {}) });
        return true;
      } catch {
        return false;
      }
    },
    [workspaceId],
  );

  return { roles, paused, reload, setEnabled, reorder, remove, runNow };
}
