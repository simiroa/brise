/**
 * 액션 한 장(시안 H2) — 머리줄: 손잡이 · 이름(같은 자리 글자, 눌러야 그 자리 편집) · 검사 상태 · 켜짐 · [▶] · [✎] · ✕ · ▾.
 * 펼침 = 틀 편집기(`FrameCard`, PLAN-2026-11-17-card-frame K3 — 주어·조건·행동·알림 칸). 칸이 원본이라 고칠 때마다 그 칸이 저장되고(`automation_card_save_frame`),
 * 저장은 통과 버전을 바꾸지 않는다 — [검사하고 저장](서버 검사)을 통과해야 그 정의가 "통과 버전"이 되고 예약·[지금 실행]이 돈다. 고친 뒤 잠깐 가만히 있으면 미리 보기 검사(dry)로 문제만 보여 준다.
 */
import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent, type PointerEvent } from "react";
import { t } from "../../i18n/t";
import { call, callSilent } from "../../lib/invoke";
import { scheduleUndoableDelete, showUndoToast } from "../../lib/undo";
import type { AutomationGroup, AutomationSaveInput, BrainRun, Folder, GroupCheckReport, GroupEstimate, RoleRow, UndoReport } from "../../lib/commands.gen";
import { BrainRunHistory } from "../settings/BrainRunHistory";
import { IconEdit, IconGrip, IconPlay } from "../icons";
import { Toggle } from "../settings/Toggle";
import type { LineCtx } from "./actionModel";
import { checkRows } from "./checkModel";
import { CheckList } from "./CheckList";
import { FrameCard, type FrameCardHandle } from "./FrameCard";
import type { DetailSection } from "./ActionDetailModal";
import { verbPreviewLabel } from "./verbCatalog";
import { extractCardLines, persistCardLines, runCardRefine } from "./refineFlow";

export type Status = "ok" | "needs" | "fail";
export const STEP_DRAG = "application/x-brise-step";
export const GROUP_DRAG = "application/x-brise-group";

interface Props {
  group: AutomationGroup;
  groups: AutomationGroup[];
  roles: RoleRow[];
  ctx: LineCtx;
  folders: Folder[];
  workspaceId: string;
  open: boolean;
  status: Status;
  /** ✎ 모달의 명시적 검사 결과 — 카드의 줄 표시·문제 목록이 같은 결과를 쓴다. */
  checkReport?: GroupCheckReport | null;
  runDisabled: boolean;
  /** [지금 실행] 이 잠긴 이유(툴팁) — 꺼짐·AI 꺼짐. */
  runOffReason?: string;
  dragging: boolean;
  over: boolean;
  onToggleOpen: () => void;
  onStatus: (s: Status) => void;
  onEnabled: (v: boolean) => void;
  onRename: (name: string) => void;
  onRun: () => void;
  onDeleteGroup: () => void;
  /** [✎] — 양식·검사·규칙·AI·기록 모달(모든 그룹, `section` 칸으로). 줄의 낱말은 모달을 열지 않는다. */
  onDetail: (section?: DetailSection) => void;
  reload: () => Promise<void>;
  onGear: (stepId: string) => void;
  stepSave: (p: AutomationSaveInput) => Promise<string | null>;
  removeStep: (id: string) => Promise<boolean>;
  canDrop: (stepId: string) => boolean;
  onStepDrop: (stepId: string, stepNo: number) => void;
  gripProps: { onDragStart: (e: DragEvent) => void; onDragEnd: () => void };
  dropProps: { onDragOver: (e: DragEvent) => void; onDragLeave: () => void; onDrop: (e: DragEvent) => void };
  /** 이 액션 단계들의 실행 기록(바닥 줄 [실행 이력]) — 없으면 단추도 없다. */
  /** 카드 지침 문서 저장(그룹 규칙 `guide_notes`) — 성공하면 true. */
  onGuides: (ids: string[]) => Promise<boolean>;
  history?: { runs: BrainRun[]; onUndo: (runId: string, noteIds?: string[]) => Promise<UndoReport | null> };
}

export function ActionCard(p: Props) {
  const { group, ctx, workspaceId, open, status } = p;
  const frame = useRef<FrameCardHandle>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [askDelete, setAskDelete] = useState(false);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 마지막 서버 검사 결과 — 고치면 지운다(낡은 문제를 보이지 않게). */
  const [report, setReport] = useState<GroupCheckReport | null>(null);
  /** 견적(시안 J 바닥 비용 한 줄 · [미리 돌려보기]) — 펼친 카드만, 정의가 바뀔 때마다 다시 센다. 못 받으면 줄을 숨긴다(저장·실행과 무관한 안내). */
  const [estimate, setEstimate] = useState<GroupEstimate | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [askReset, setAskReset] = useState(false);
  /** 고친 액션이 지금 돌고 있다(D6 — 취소는 엔진 커맨드가 생기면, 지금은 알리기만). */
  const [runWarn, setRunWarn] = useState(false);
  const alive = useRef(true);
  const gRef = useRef(group);
  gRef.current = group;
  const busyRef = useRef(false);
  const autoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (autoTimer.current) clearTimeout(autoTimer.current);
    };
  }, []);

  // 통과 버전이 바뀌면(모달의 [검사] 포함) 카드가 들고 있던 지난 검사 결과는 낡았다.
  useEffect(() => setReport(null), [group.passed_at]);
  useEffect(() => {
    if (p.checkReport) setReport(p.checkReport);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.checkReport]);

  /** 이 액션의 단계가 지금 돌고 있으면(끝나지 않은 실행) 한 줄 알린다 — 실행은 시작 때의 정의로 끝까지 간다. 못 읽으면 조용히 넘어간다(진단은 callSilent 가). */
  const warnIfRunning = async () => {
    const ids = new Set(gRef.current.step_rows.map((s) => s.id));
    const r = await callSilent<{ runs: { automation_id: string; finished_at: string | null }[] }>("brain_runs_list", { workspace_id: workspaceId, limit: 20 }).catch(() => null); // silent-ok: callSilent 가 진단 로그를 남겼다 — 경고는 알림일 뿐
    if (alive.current && r?.runs?.some((x) => ids.has(x.automation_id) && !x.finished_at)) setRunWarn(true);
  };
  /** 견적의 단계별 노트 수 → 행동 끝 "대상 N개" 띠. */

  /**
   * 서버 검사 — ✓ 는 통과하면 지금 정의가 통과 버전이 된다. 자동(`auto`)은 미리 보기(`dry`): 문제만 보여 주고 통과 버전·예약은 그대로(2026-11-12 오너 결정 — 예약은 ✓ 를 누를 때만).
   * 돌려주는 값 = 통과했는가.
   */
  const checkGroup = async (auto: boolean): Promise<boolean> => {
    let rep: GroupCheckReport;
    try {
      rep = auto ? await callSilent<GroupCheckReport>("automation_group_check", { group_id: group.id, dry: true }) : await call<GroupCheckReport>("automation_group_check", { group_id: group.id });
    } catch {
      return false; // silent-ok: call()/callSilent() 가 토스트·진단 로그를 남겼다 — 검사 결과 없음
    }
    if (!alive.current) return rep.ok;
    setReport(rep);
    // 자동 검사 통과는 아직 "검사 필요"(✓ 를 눌러야 예약에 오른다) — 실패만 표시를 바꾼다.
    p.onStatus(rep.ok ? (auto ? "needs" : "ok") : "fail");
    if (!auto) await p.reload(); // passed·passed_at 갱신
    return rep.ok;
  };

  /** 고친 뒤 가만히 있으면 한 번 더 — 마지막 고침 1.5초 뒤. */
  function scheduleAuto() {
    if (autoTimer.current) clearTimeout(autoTimer.current);
    autoTimer.current = setTimeout(() => {
      autoTimer.current = null;
      if (alive.current && !busyRef.current) void checkGroup(true);
    }, 1500);
  }
  /** 틀 저장이 끝났다 — 다시 읽고, 검사 필요 · 잠깐 뒤 미리 보기 검사. */
  const onFrameSaved = async () => {
    await p.reload();
    if (!alive.current) return;
    setReport(null);
    p.onStatus("needs");
    scheduleAuto();
    void warnIfRunning();
  };
  /**
   * 설명 칸 [AI로 만들기](2026-11-18 오너) — 쓴 글 → 줄(첫 줄 언제 · 사이 행동 · 마지막 끝나면, 한두 줄이면 행동만) → AI 다듬기(한 줄을 행동 여럿으로 나눔) → 서버가 줄을 칸으로.
   * 새 길 없음: `brain_card_refine` + `automation_card_save_lines`(검사 칸·카드 줄 저장과 같은 길). 되돌리기 = 고치기 전 줄로.
   * ponytail: 되돌리기는 줄 글로 다시 짓는다 — 줄에 안 드러나는 단계 칸은 돌아오지 않는다(카드 지침 문서는 그룹 규칙이라 그대로). 필요해지면 그룹 정의 스냅숏 커맨드로.
   */
  /** 카드 지침 문서 — 보이는 목록 = 그룹 규칙 + 옛 단계 칸(엔진이 읽는 그대로). 저장하면 규칙에 쓰고 옛 단계 칸은 걷는다(한 곳으로 모인다). */
  const guideIds = useMemo(() => {
    const ids = [...(group.rules?.guide_notes ?? [])];
    for (const s of group.step_rows) {
      const g = (s.config as { guide_note_id?: unknown } | null)?.guide_note_id;
      if (typeof g === "string" && g && !ids.includes(g)) ids.push(g);
    }
    return ids;
  }, [group]);
  const onGuides = async (ids: string[]) => {
    if (!(await p.onGuides(ids))) return;
    const legacy = group.step_rows.filter((s) => (s.config as { guide_note_id?: unknown } | null)?.guide_note_id);
    if (legacy.length) {
      try {
        await call("automation_card_save_frame", { group_id: group.id, steps: legacy.map((s) => ({ id: s.id, guide: "" })) });
      } catch {
        // silent-ok: call() 이 토스트·진단을 남겼다 — 규칙은 저장됐고 옛 칸은 다음 저장 때 걷힌다(엔진은 둘을 합쳐 읽는다)
      }
    }
    await onFrameSaved();
  };
  const composeSeed = () => {
    const l = extractCardLines(group, ctx);
    return [l.when, ...l.steps, l.notify].filter((x) => x.trim()).join("\n");
  };
  const onCompose = async (text: string): Promise<string | null> => {
    const ls = text.split("\n").map((x) => x.trim()).filter(Boolean);
    const before = extractCardLines(group, ctx);
    const lines = ls.length >= 3 ? { when: ls[0], steps: ls.slice(1, -1), notify: ls[ls.length - 1] } : { when: before.when, steps: ls, notify: before.notify };
    const api = { reload: onFrameSaved };
    try {
      const out = await runCardRefine({ group, workspaceId, roles: p.roles, api, currentLines: lines });
      if (!out.applied) await persistCardLines(group, workspaceId, p.roles, api, lines);
      const undo = async () => {
        try {
          await persistCardLines(gRef.current, workspaceId, p.roles, api, before);
        } catch {
          // silent-ok: call() 이 토스트·진단을 남겼다 — 칸은 지금 그대로
        }
      };
      showUndoToast(t("roles.compose_done"), () => void undo());
      if (out.aiUnavailable) return t("roles.refine_ai_unavailable");
      return out.questions.length || out.systemProblems.length ? t("roles.compose_check") : null;
    } catch {
      return t("roles.compose_failed"); // call() 이 토스트·진단을 남겼다 — 칸은 그대로
    }
  };
  const onReset = async () => {
    setAskReset(false);
    try {
      await call("automation_group_reset", { group_id: group.id });
    } catch {
      return; // silent-ok: call() 이 토스트·진단을 남겼다(기본 모양 없음 등) — 카드는 그대로
    }
    await onFrameSaved();
  };
  /** [검사하고 저장] · 머리줄 알약 — 서버 검사(칸이 원본이라 따로 저장할 초안이 없다 — 칸은 고칠 때마다 이미 저장됐다). */
  const onCheck = async (): Promise<boolean> => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    if (autoTimer.current) clearTimeout(autoTimer.current);
    try {
      return await checkGroup(false);
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  };

  /** 저장된 행동 지우기 — 지연 커밋(5초 안 되돌리면 서버는 건드리지 않는다). */
  const onRemoveStep = (id: string, restore: () => void) => {
    const name = group.step_rows.find((s) => s.id === id)?.name ?? "";
    // ponytail: 5초 안 "취소"만 된다 — 서버에서 지운 뒤 복원은 하지 않는다(실행 기록이 FK 로 함께 지워진다).
    scheduleUndoableDelete({
      label: t("roles.undo_removed", { name: name || group.name }),
      onRestore: restore,
      commit: async () => {
        const ok = await p.removeStep(id);
        if (!ok) restore();
      },
    });
  };

  const onDrop = (e: DragEvent) => {
    if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes(STEP_DRAG)) {
      e.preventDefault();
      let payload: { id: string } | null = null;
      try {
        payload = JSON.parse(e.dataTransfer.getData(STEP_DRAG));
      } catch {
        payload = null;
      }
      if (payload?.id && p.canDrop(payload.id)) {
        const els = Array.from(bodyRef.current?.querySelectorAll<HTMLElement>("[data-testid=frame-step][data-step-id]") ?? []).filter((el) => el.dataset.stepId !== payload!.id);
        const ins = els.filter((el) => {
          const r = el.getBoundingClientRect();
          return r.top + r.height / 2 < e.clientY;
        }).length;
        const head = group.step_rows[0];
        const min = head && head.kind === "answer" ? 1 : 0;
        p.onStepDrop(payload.id, Math.max(min, ins));
      }
      return;
    }
    p.dropProps.onDrop(e);
  };
  const onOver = (e: DragEvent) => {
    if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes(STEP_DRAG)) {
      e.preventDefault();
      return;
    }
    p.dropProps.onDragOver(e);
  };

  const commitName = () => {
    const n = (nameDraft ?? "").trim();
    setNameDraft(null);
    if (n && n !== group.name) p.onRename(n);
  };
  const toggleOpen = () => p.onToggleOpen();
  /** 머리줄 아무 데나 누르면 펼치고 접는다(2026-11-18 오너) — 단추·스위치·편집 중 이름·삭제 확인은 제 일을 한다. */
  const onHeadClick = (e: ReactMouseEvent) => {
    if ((e.target as HTMLElement).closest("button, [role=switch], .ac__ask, input:not([readonly])")) return;
    toggleOpen();
  };
  const pressRun = (e: PointerEvent) => e.stopPropagation();
  const needsCheck = status !== "ok" || group.passed === false;
  // 검사 전이면 눌렀을 때 먼저 검사한다 — 통과하면 이어서 실행, 아니면 문제를 보인다.
  const runOff = p.runDisabled;
  const runTip = p.runDisabled && p.runOffReason ? p.runOffReason : needsCheck ? t("roles.run_check_first") : t("roles.run_now");
  const onRunClick = async () => {
    if (needsCheck && !(await onCheck())) {
      if (alive.current && !open) p.onToggleOpen(); // 접힌 카드에서 검사가 실패하면 펼쳐 이슈를 보인다
      return;
    }
    if (alive.current) p.onRun();
  };
  const passedAt = group.passed_at ? group.passed_at.slice(0, 10) : "";
  /** 한 번도 통과한 적 없다 — 통과 버전이 없으면 예약·실행할 정의가 없다(고친 뒤 재검사 중인 통과 이력 그룹은 해당 없음). */
  const neverPassed = group.passed === false && !group.passed_at;
  const checkRowsNow = useMemo(() => checkRows(report, [], group, p.folders, p.groups), [report, group, p.folders, p.groups]);
  const blockingCount = checkRowsNow.filter((r) => r.blocking).length;
  const badSteps = useMemo(() => new Set((report?.issues ?? []).map((i) => i.step_id ?? "").filter(Boolean)), [report]);

  const dotKind = needsCheck ? (status === "fail" ? "fail" : "needs") : group.passed === true ? "ok" : null;
  const stText = status === "fail" ? t("roles.st_fail") : needsCheck ? t("roles.st_needs") : t("roles.st_passed");

  /** 정의가 바뀌면 견적을 다시 센다. */
  const defKey = useMemo(() => JSON.stringify([group.trigger_kind, group.trigger, group.step_rows.map((s) => [s.id, s.kind, s.scope, s.result, s.config, s.input_source])]), [group]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    callSilent<GroupEstimate>("automation_group_estimate", { group_id: group.id })
      .then((e) => live && setEstimate(e && Array.isArray(e.steps) && typeof e.notes === "number" && typeof e.tokens === "number" ? e : null)) // 모양이 다르면(옛 판 백엔드 등) 줄만 숨긴다 — 카드가 렌더 중에 죽지 않게
      .catch(() => live && setEstimate(null)); // callSilent 가 진단 로그를 남겼다 — 비용 줄만 숨긴다
    return () => {
      live = false;
    };
  }, [open, group.id, defKey]);
  const fmtTokens = (n: number) => (n >= 10_000 ? t("roles.est_tokens_man", { n: Math.round(n / 10_000) }) : t("roles.est_tokens", { n: n.toLocaleString() }));

  return (
    <li
      data-testid="action-card"
      data-group-id={group.id}
      data-open={open}
      className={`ac${group.enabled ? "" : " ac--off"}${p.dragging ? " ac--drag" : ""}${p.over ? " ac--over" : ""}`}
      onDragOver={onOver}
      onDragLeave={p.dropProps.onDragLeave}
      onDrop={onDrop}
    >
      <div className="ac__head" onClick={onHeadClick}>
        <span className="ac__grip" data-testid="action-grip" draggable title={t("roles.drag")} {...p.gripProps}>
          <IconGrip size={14} aria-hidden />
        </span>
        {/* 접어도 펴도 같은 자리 같은 글자 — 한 번 누르면 펼치기(머리줄), 두 번 눌러야 그 자리에서 이름 편집. */}
        <input
          className="ac__name-input"
          data-testid="action-name-input"
          aria-label={t("roles.name")}
          title={nameDraft === null ? t("roles.name_dblclick") : undefined}
          spellCheck={false}
          readOnly={nameDraft === null}
          value={nameDraft ?? group.name}
          size={Math.max(4, (nameDraft ?? group.name).length + 1)}
          maxLength={200}
          onDoubleClick={(e) => {
            setNameDraft(group.name);
            e.currentTarget.select();
          }}
          onChange={(e) => setNameDraft(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => {
            if (e.key === "Enter" && nameDraft !== null) e.currentTarget.blur();
            else if (e.key === "F2" && nameDraft === null) setNameDraft(group.name);
            else if (e.key === "Escape") setNameDraft(null);
          }}
        />
        {/* 오른쪽 끝 = 고정 열(2026-11-18 오너 "그리드가 안 맞다") — 가끔 쓰는 단추 · 상태 · 켜짐 칸(통과 전에도 자리는 남긴다) · ▸. */}
        <span className="ac__tail">
          {/* 통과 전엔 실행 단추(켜짐·▶)를 숨긴다 — 바닥 줄의 [검사하고 저장] 이 먼저. ▶(지금 실행)는 시안에 없지만 있는 기능이라 남긴다. */}
          {!neverPassed && (
            <button type="button" className={`ac__ibtn${needsCheck ? " ac__run--dim" : ""}`} data-testid="action-run" disabled={runOff || busy} title={runTip} aria-label={t("roles.run_now")} onPointerDown={pressRun} onClick={() => void onRunClick()}>
              <IconPlay size={12} aria-hidden />
            </button>
          )}
          <button type="button" className="ac__ibtn" data-testid="action-edit" title={t("roles.edit_detail")} aria-label={t("roles.edit_detail")} onClick={() => p.onDetail()}>
            <IconEdit size={12} aria-hidden />
          </button>
          {askDelete ? (
            <span role="alertdialog" className="ac__ask" data-testid="action-delete-confirm">
              {t("roles.delete_group_ask", { name: group.name })}
              <button type="button" className="btn btn--sm" data-testid="action-delete-yes" onClick={() => p.onDeleteGroup()}>
                {t("roles.delete")}
              </button>
              <button type="button" className="btn btn--sm" onClick={() => setAskDelete(false)}>
                {t("roles.cancel")}
              </button>
            </span>
          ) : (
            <button type="button" className="ac__ibtn" data-testid="action-delete" title={t("roles.delete_group")} aria-label={t("roles.delete_group")} onClick={() => setAskDelete(true)}>
              ✕
            </button>
          )}
          {/* 상태 알약(시안 J pillOf) — 통과 · 날짜 / 문제 N · 돌고 있는 통과본 / 고치는 중 · 돌고 있는 통과본. 누르면 검사 칸. */}
          {dotKind && (
            <button type="button" className={`ac__pill ac__pill--${dotKind}`} data-testid="action-status" data-status={dotKind} aria-label={stText} title={dotKind === "ok" ? undefined : passedAt ? t("roles.pill_running", { at: passedAt }) : t("roles.pill_never")} onClick={() => (dotKind === "ok" ? p.onDetail("check") : void onCheck())}>
              {/* 머리엔 짧게 — "돌고 있는 통과본" 설명은 title 로(2026-11-18 오너: 줄이 읽히지 않는다). */}
              {dotKind === "ok" ? t("roles.pill_ok", { at: passedAt }) : blockingCount > 0 ? <span data-testid="action-problem-count">{t("roles.ckl_count", { n: blockingCount })}</span> : t("roles.pill_editing")}
            </button>
          )}
          <span className="ac__tog">{!neverPassed && <Toggle checked={group.enabled} onChange={p.onEnabled} aria-label={t("roles.enabled")} data-testid="action-enabled" />}</span>
          <button type="button" className="ac__chev" data-testid="action-toggle" aria-expanded={open} aria-label={t(open ? "roles.group_collapse" : "roles.group_expand")} onClick={toggleOpen}>
            {open ? "▾" : "▸"}
          </button>
        </span>
      </div>
      {open && (
        <div className="ac__body" ref={bodyRef}>
          <FrameCard
            ref={frame}
            group={group}
            groups={p.groups}
            folders={p.folders}
            statusName={ctx.statusName}
            onSaved={onFrameSaved}
            onRemoveStep={onRemoveStep}
            onMoveStep={(id, dir) => {
              // 끌어 놓기와 같은 길(onStepDrop = 다른 단계 중 몇 개 뒤에 둘지). 첫 행동 위·끝 행동 아래는 아무것도 안 한다.
              const idx = group.step_rows.findIndex((r) => r.id === id);
              const to = idx + dir;
              const min = group.step_rows[0]?.kind === "answer" ? 1 : 0;
              if (idx < 0 || to < min || to >= group.step_rows.length) return;
              p.onStepDrop(id, to);
            }}
            onGear={p.onGear}
            workspaceId={workspaceId}
            compose={{ seed: composeSeed, run: onCompose }}
            guides={{ value: guideIds, onChange: (ids) => void onGuides(ids) }}
            badSteps={badSteps}
          />
          {/* 고칠 것 한 목록(줄 순서) — ● 고쳐야 저장 · ○ 알아만 두기. 줄 번호를 누르면 그 칸으로(1 = 조건, i+2 = i번째 행동). */}
          <CheckList rows={checkRowsNow} onGo={(n) => frame.current?.focusLine(n)} testId="action-issues" />
          {runWarn && (
            <div className="ac__faint" role="status" data-testid="action-run-warn">
              {t("roles.run_edit_warn")}
            </div>
          )}
          {/* 바닥 줄(시안 J footHtml) — 글 줄 수 · (통과 전) "통과해야 실행이 보여요" + [검사하고 저장] · (고친 뒤) [검사하기]. 비용 한 줄은 검사 결과에 값이 없어 아직 없다. */}
          {/* 바닥 줄(2026-11-18 오너): 토큰 수 ………… [설정 초기화] [실행 이력] [검사하고 저장] — 펼치면 늘 보인다. */}
          <div className="ac__stline" data-testid="action-stline">
            {estimate && (
              <span className="ac__faint" data-testid="action-estimate">
                {t("roles.est_line", { notes: estimate.notes, tokens: fmtTokens(estimate.tokens) })}
              </span>
            )}
            <span className="ac__spacer" />
            {neverPassed && <span className="ac__faint">{t("roles.ckl_need_pass")}</span>}
            {/* [설정 초기화] — 기본 모양(처음 통과한 모양, 방식·기본 세트 카드는 만들어진 모양)으로. 두 번 눌러야(확인) 돈다. */}
            {askReset ? (
              <span className="ac__ask" role="alertdialog" data-testid="action-reset-confirm">
                {t("roles.reset_ask")}
                <button type="button" className="btn btn--sm" data-testid="action-reset-yes" disabled={busy} onClick={() => void onReset()}>
                  {t("roles.reset")}
                </button>
                <button type="button" className="btn btn--sm" onClick={() => setAskReset(false)}>
                  {t("roles.cancel")}
                </button>
              </span>
            ) : (
              <button type="button" className="btn btn--sm" data-testid="action-reset" title={t("roles.reset_hint")} onClick={() => setAskReset(true)}>
                {t("roles.reset")}
              </button>
            )}
            {p.history && (
              <button type="button" className="btn btn--sm" data-testid="action-history" aria-expanded={historyOpen} onClick={() => setHistoryOpen((v) => !v)}>
                {t("roles.run_history")}
              </button>
            )}
            {neverPassed ? (
              <button type="button" className="btn btn--sm btn-primary" data-testid="action-check-save" disabled={busy} onClick={() => void onCheck()}>
                {t("roles.ckl_save")}
              </button>
            ) : needsCheck ? (
              <button type="button" className="btn btn--sm btn-primary" data-testid="action-check-open" disabled={busy} onClick={() => void onCheck()}>
                {t("roles.ckl_save")}
              </button>
            ) : (
              estimate && (
                <button type="button" className="btn btn--sm" data-testid="action-preview" aria-expanded={previewOpen} onClick={() => setPreviewOpen((v) => !v)}>
                  {t("roles.est_preview")}
                </button>
              )
            )}
          </div>
          {historyOpen && p.history && (p.history.runs.length ? <BrainRunHistory runs={p.history.runs} onUndo={p.history.onUndo} /> : <div className="ac__faint">{t("roles.run_history_empty")}</div>)}
          {/* [미리 돌려보기](시안 J previewHtml) — 아무것도 바꾸지 않고 단계마다 무엇을 몇 개 건드릴지. 줄 번호 = 언제 1, 단계 i = i+2. */}
          {previewOpen && estimate && !needsCheck && (
            <div className="ac__preview" data-testid="action-preview-panel">
              <b>{t("roles.est_preview_title")}</b>
              {estimate.steps.map((st, i) => {
                const row = group.step_rows.find((r) => r.id === st.step_id);
                return (
                  <div key={st.step_id} className="ac__preview-row">
                    <span>{t("roles.est_row_head", { n: i + 2, verb: verbPreviewLabel(st.kind, row?.config as Record<string, unknown> | undefined) })}</span>
                    <span className="ac__faint">{st.calls ? t("roles.est_row_ai", { notes: st.notes, calls: st.calls }) : t("roles.est_row", { notes: st.notes })}</span>
                  </div>
                );
              })}
              <div className="ac__preview-foot">
                {!group.enabled && (
                  <button type="button" className="btn btn--sm btn-primary" data-testid="action-preview-on" onClick={() => { p.onEnabled(true); setPreviewOpen(false); }}>
                    {t("roles.est_turn_on")}
                  </button>
                )}
                <button type="button" className="btn btn--sm" onClick={() => setPreviewOpen(false)}>
                  {t("roles.close")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

