/**
 * 세컨드 브레인 액션(저장 그룹)의 데이터 훅 — `automation_list` 한 번에서 roles(평평한 칸) · builtins · groups(원천)를 읽고, 그룹 켜기·이름/트리거·순서·단계 옮기기·지우기, 단계 저장, [지금 실행]을 맡는다.
 * 켜기·순서는 낙관적 갱신 + 실패 시 되돌리기(함정 9), 나머지는 성공한 뒤에 다시 읽거나(단계 옮기기는 돌려받은 groups 로 바꾼다).
 * 사용자 역할 폼(`RoleForm`)은 자기 저장을 직접 한다 — 끝나면 `reload()`.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { call, callSilent, emitNotice } from "../../lib/invoke";
import { listenMany } from "../../lib/tauriListen";
import { BRAIN_RUN_FINISHED_EVENT } from "../../lib/brain";
import type { AgentRules, AutomationGroup, AutomationSaveInput, RoleRow } from "../../lib/commands.gen";
import { refusalMessage, runRefusal, runRefusalText } from "./checkModel";

/** brain 소속 내장 줄(정돈·보고서) — 생성 타입 그대로(id·켜짐·알림·AI 프로필·폴더 이름). 줄 토글이 쓴다(Q11). */
export function useRoles(workspaceId: string | null) {
  const [roles, setRoles] = useState<RoleRow[]>([]);
  // 노트북 스위치(brain_on)가 꺼짐 — 모든 역할은 켜짐과 무관하게 멈춰 있다(Rust `roles::notebook_on`).
  const [paused, setPaused] = useState(false);
  // 저장 그룹(V1a, 원천) — 같은 automation_list 한 번에서 온다. 옛 응답(필드 없음)은 빈 목록.
  const [groups, setGroups] = useState<AutomationGroup[]>([]);
  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const reloadSeq = useRef(0);
  const reload = useCallback(async () => {
    if (!workspaceId) return;
    const seq = ++reloadSeq.current; // 늦게 온 옛 응답이 새 응답을 덮지 않게 — 마지막 요청만 반영
    // silent-ok: callSilent 가 진단 로그를 남겼다 — 목록은 지난 값 그대로.
    const r = await callSilent<{ roles: RoleRow[]; paused: boolean; groups?: AutomationGroup[] }>("automation_list", { workspace_id: workspaceId }).catch(() => null);
    if (r && alive.current && seq === reloadSeq.current) {
      setRoles(r.roles);
      setPaused(r.paused === true);
      setGroups(r.groups ?? []);
    }
  }, [workspaceId]);

  useEffect(() => {
    void reload();
  }, [reload]);
  // 실행이 끝나면(시험 운행 남은 횟수·상태가 바뀔 수 있다) 다시 읽는다.
  useEffect(() => listenMany([[BRAIN_RUN_FINISHED_EVENT, () => void reload()]]), [reload]);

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

  /**
   * 그룹 [지금 실행](X1 `brain_run_group`) — 통과 버전이 지금 정의와 같을 때만 받는다. 거절(VALIDATION 메시지 첫 토큰)은 문구로 바꿔 알리고 그 토큰을 돌려준다.
   * 돌려주는 값: true = 큐에 들어감 · 거절 토큰 · false = 그 밖의 오류(알림은 이미 띄웠다).
   */
  const runGroup = useCallback(async (groupId: string): Promise<true | NonNullable<ReturnType<typeof runRefusal>> | false> => {
    try {
      await callSilent("brain_run_group", { group_id: groupId });
      return true;
    } catch (e) {
      const r = runRefusal(e);
      emitNotice(r ? runRefusalText(r) : String((e as { message?: unknown } | null)?.message ?? e));
      return r ?? false;
    }
  }, []);

  /** [전체 실행] — 켜진 최상위 줄을 위에서부터 큐에(W5 `brain_run_all`). 다른 노트북의 질문 답변은 건너뛴 개수를 돌려준다. */
  const runAll = useCallback(async (): Promise<{ queued: number; skipped_answer: number; skipped_unchecked: number } | null> => {
    if (!workspaceId) return null;
    try {
      return await call<{ queued: number; skipped_answer: number; skipped_unchecked: number }>("brain_run_all", { workspace_id: workspaceId });
    } catch {
      return null;
    }
  }, [workspaceId]);

  /** 그룹 켜짐 — 머리 단계의 automation_set_enabled 가 그룹 켜짐을 쓴다(V1a). 낙관적 갱신 + 실패 시 되돌리기. */
  const setGroupEnabled = useCallback(async (groupId: string, enabled: boolean): Promise<boolean> => {
    const prev = groupsRef.current;
    const head = prev.find((g) => g.id === groupId)?.steps[0];
    if (!head) return false;
    setGroups(prev.map((g) => (g.id === groupId ? { ...g, enabled } : g)));
    try {
      await callSilent("automation_set_enabled", { id: head, enabled });
      return true;
    } catch (e) {
      // 켜기 거절(`folder_ping_pong:` — 다른 켜진 액션과 폴더를 맞바꿈)은 문구로, 그 밖은 서버 메시지 그대로.
      const r = runRefusal(e);
      emitNotice(r ? runRefusalText(r) : String((e as { message?: unknown } | null)?.message ?? e));
      if (alive.current) setGroups(prev);
      return false;
    }
  }, []);

  /** 그룹 이름·트리거 — 저장된 값을 그대로 실어 보낸다(내장 그룹은 이름·켜짐만 바뀐다). 돌려받은 그룹으로 바꾼다. */
  const groupSave = useCallback(
    async (g: AutomationGroup, patch: { name?: string; trigger_kind?: string; trigger?: unknown; rules?: AgentRules }): Promise<boolean> => {
      if (!workspaceId) return false;
      try {
        const saved = await call<AutomationGroup>("automation_group_save", {
          workspace_id: workspaceId,
          group_id: g.id,
          name: patch.name ?? g.name,
          trigger_kind: patch.trigger_kind ?? g.trigger_kind,
          trigger: patch.trigger ?? g.trigger ?? {},
          enabled: g.enabled,
          ...(patch.rules ? { rules: patch.rules } : {}), // 준 칸만 바뀐다
        });
        if (alive.current) setGroups((cur) => cur.map((x) => (x.id === saved.id ? saved : x)));
        return true;
      } catch (e) {
        if (runRefusal(e)) emitNotice(refusalMessage(e)); // 지침으로 못 쓰는 노트 등 이유가 있는 거절 — call() 이 진단·토스트를 남겼다
        return false;
      }
    },
    [workspaceId],
  );

  /** 그룹 끌어서 순서 — 낙관적 갱신 + 실패 시 되돌리기. */
  const groupReorder = useCallback(
    async (ids: string[]): Promise<boolean> => {
      if (!workspaceId) return false;
      const prev = groupsRef.current;
      const byId = new Map(prev.map((g) => [g.id, g]));
      setGroups([...ids.map((id) => byId.get(id)).filter((g): g is AutomationGroup => !!g), ...prev.filter((g) => !ids.includes(g.id))]);
      try {
        await call("automation_group_reorder", { workspace_id: workspaceId, group_ids: ids });
        return true;
      } catch {
        if (alive.current) setGroups(prev);
        return false;
      }
    },
    [workspaceId],
  );

  /** 단계 옮기기 — 돌려받은 groups 가 옮긴 뒤의 전부다(다시 읽지 않는다). */
  const stepMove = useCallback(async (automationId: string, groupId: string, stepNo: number): Promise<boolean> => {
    try {
      const r = await call<{ groups: AutomationGroup[] }>("automation_step_move", { automation_id: automationId, group_id: groupId, step_no: stepNo });
      if (alive.current) setGroups(r.groups);
      return true;
    } catch {
      return false;
    }
  }, []);

  const groupDelete = useCallback(
    async (groupId: string): Promise<boolean> => {
      try {
        await call("automation_group_delete", { group_id: groupId });
        await reload();
        return true;
      } catch {
        return false;
      }
    },
    [reload],
  );

  /** 단계 저장(`automation_save`) — 줄 글이 아닌 칸만(질문 답변 단계의 글 · 검사 모달의 입력 바로잡기). 줄 글 → 칸은 `automation_card_save_lines`. 성공하면 다시 읽는다. */
  const stepSave = useCallback(
    async (payload: AutomationSaveInput): Promise<string | null> => {
      try {
        const r = await callSilent<{ id: string }>("automation_save", payload as unknown as Record<string, unknown>);
        await reload();
        return r.id;
      } catch (e) {
        emitNotice(refusalMessage(e)); // `automation_save: move_out_folder: …` 같은 거절은 문구로(callSilent 가 진단은 남겼다)
        return null;
      }
    },
    [reload],
  );

  return { roles, paused, groups, reload, setGroupEnabled, groupSave, groupReorder, stepMove, groupDelete, stepSave, remove, runAll, runGroup };
}
