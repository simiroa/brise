/**
 * 세컨드 브레인 액션 목록(PLAN-2026-11-11 4차 V1b, 시안 F) — 저장 그룹마다 한 장(`ActionCard`), 탭 없음. 접힌 줄 = 손잡이·켜짐·이름·요약·[▶ 지금 실행], 펼치면 줄 에디터.
 * 데이터는 `automation_list.groups` 한 벌(`useRoles`). 그룹은 손잡이로 끌어 순서를 바꾸고(`automation_group_reorder`), 단계 줄은 손잡이로 그룹 안팎에 끌어 놓는다(`automation_step_move`).
 * [+ 액션 추가] 는 W4 제안 모달 그대로. 줄의 ⚙ 는 사용자 단계의 역할 폼(AI 프로필·알림·등급). 내장 줄의 낱말(폴더 용도·일정)은 그 자리 드롭다운이고, 알림은 줄의 결과 낱말이고, [수정하기] 모달은 이름·AI·기록만 다룬다(모든 그룹).
 * ponytail: 승인 대기 점은 그룹별 승인 데이터가 없어 그리지 않는다(BrainProposals 에 automation id 없음) — 위 띠의 [승인 대기 N건] 이 대신한다.
 */
import { Suspense, useMemo, useState, type DragEvent } from "react";
import { scheduleUndoableDelete } from "../../lib/undo";
import { t } from "../../i18n/t";
import { emitNotice } from "../../lib/invoke";
import type { AutomationGroup, AutomationStep, BrainRun, Folder, GroupCheckReport, ProposedRole, UndoReport } from "../../lib/commands.gen";
import { preloadIntentProps } from "../../lib/lazyPreload";
import { RoleProposalModal } from "../../lazySurfaces";
import { SettingsCard } from "../settings/SettingsCard";
import { BRAIN_DEFAULTS, type BrainSettings } from "../settings/useBrain";
import { IconSparkles } from "../icons";
import { useAiPresetsStore } from "../../stores/aiPresets";
import { ActionCard, GROUP_DRAG, type Status } from "./ActionCard";
import { statusLabel } from "../../lib/status";
import { useTaxonomyStore } from "../../stores/taxonomy";
import type { LineCtx } from "./actionModel";
import { rulesOf } from "./DetailRulesSection";
import { ActionDetailModal, type DetailSection } from "./ActionDetailModal";
import { RoleForm } from "./RoleForm";
import { useRoles } from "./useRoles";
import "./actionList.css";

/** 표가 내장 줄(정돈·보고서)을 그리기 위해 받는 것 — 생략하면 기본 설정으로 그린다. */
export interface BuiltinRows {
  settings: BrainSettings;
  save: (patch: Partial<BrainSettings>) => Promise<boolean>;
}

const proposalIntent = preloadIntentProps(RoleProposalModal);

type Modal = { t: "propose" } | { t: "detail"; id: string; sec?: DetailSection } | { t: "role"; id: string };

export function RolesCard({
  workspaceId,
  folders,
  reloadFolders,
  aiEnabled,
  builtin,
  onNavigate,
  history,
}: {
  workspaceId: string;
  folders: Folder[];
  reloadFolders: () => Promise<void>;
  aiEnabled: boolean;
  builtin?: BuiltinRows;
  onNavigate?: (page: string) => void;
  /** 실행 기록(useBrain) — 카드마다 그 단계들의 것만 [실행 이력]으로. */
  history?: { runs: BrainRun[]; onUndo: (runId: string, noteIds?: string[]) => Promise<UndoReport | null> };
}) {
  const { roles, groups, reload, setGroupEnabled, groupSave, groupReorder, stepMove, groupDelete, stepSave, remove, runAll, runGroup } = useRoles(workspaceId);
  const presets = useAiPresetsStore((s) => s.list);
  const statuses = useTaxonomyStore((s) => s.statuses);
  const [modal, setModal] = useState<Modal | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [reports, setReports] = useState<Record<string, GroupCheckReport>>({});
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  /** 지우기를 미룬 카드(5초 되돌리기) — 화면에서만 숨긴다. */
  const [gone, setGone] = useState<Set<string>>(new Set());

  const settings = builtin?.settings ?? BRAIN_DEFAULTS;
  const ctx: LineCtx = useMemo(() => ({ folders, groups, settings, statuses, statusName: (k) => statusLabel(k, statuses), presetName: (id) => presets.find((p) => p.id === id)?.name }), [folders, groups, settings, statuses, presets]);
  const stepOf = (id: string): { step: AutomationStep; group: AutomationGroup } | undefined => {
    for (const g of groups) {
      const s = g.step_rows.find((x) => x.id === id);
      if (s) return { step: s, group: g };
    }
    return undefined;
  };
  const mark = (id: string, s: Status) => setStatus((m) => ({ ...m, [id]: s }));

  const closeModal = () => setModal(null);
  const done = () => {
    closeModal();
    emitNotice(t("roles.saved"));
    void reload();
  };
  // [추가] = 시작과 같은 제안 모달(Q4) — 첫 목록 = 사용자 역할 전부(기본 줄은 이제 보통 단계라 `roles` 에 든 것만).
  const currentDefs = (): ProposedRole[] => [
    ...roles.map((r) => ({ id: r.id, kind: r.kind, name: r.name, instruction: r.instruction, condition: r.condition, trigger_kind: r.trigger_kind, trigger: r.trigger, scope: r.scope, result: r.result, config: r.config, grade_overrides: r.grade_overrides })),
  ];

  const onRunAll = async () => {
    const r = await runAll();
    if (!r) return;
    emitNotice(t("roles.run_all_started"));
    if (r.skipped_answer > 0) emitNotice(t("roles.run_all_skipped"));
    if (r.skipped_unchecked > 0) emitNotice(t("roles.run_all_unchecked"));
  };
  // 그룹 [지금 실행] = `brain_run_group`(X1) — 머리부터 끝 단계까지 한 번, 통과 버전과 같을 때만. 거절은 훅이 문구로 알린다.
  const onRun = async (g: AutomationGroup) => {
    const r = await runGroup(g.id);
    if (r === true) emitNotice(t("roles.run_now_started"));
    else if (r === "group_not_checked") {
      mark(g.id, "needs");
      setOpen((s) => new Set(s).add(g.id)); // 카드를 펼쳐 검사 단추 자리를 보인다
    }
  };

  const onDropGroup = (e: DragEvent, targetId: string) => {
    e.preventDefault();
    setOverId(null);
    const from = dragId;
    setDragId(null);
    if (!from || from === targetId) return;
    const ids = groups.map((g) => g.id).filter((id) => id !== from);
    ids.splice(ids.indexOf(targetId), 0, from);
    void groupReorder(ids);
  };

  // 끌어 놓기 사전 거름 — 질문 답변 단계만 자기 그룹 머리 고정. 나머지는 어느 그룹·자리든 가고, 분류 없는 그룹에 실린 원천 범위 단계는 검사(`riding_without_classify`)가 말한다.
  const canDrop = (_to: AutomationGroup, stepId: string): boolean => {
    const f = stepOf(stepId);
    return !!f && f.step.kind !== "answer";
  };
  const onStepDrop = async (to: AutomationGroup, stepId: string, stepNo: number) => {
    const f = stepOf(stepId);
    if (!f) return;
    if (await stepMove(stepId, to.id, stepNo)) {
      mark(f.group.id, "needs");
      mark(to.id, "needs");
    }
  };

  const detailGroup = modal?.t === "detail" ? groups.find((g) => g.id === modal.id) : undefined;
  const editingRole = modal?.t === "role" ? roles.find((r) => r.id === modal.id) : undefined;

  return (
    <SettingsCard
      title={t("brain.roles_table_title")}
      hint={t("roles.hint")}
      icon={<IconSparkles size={14} strokeWidth={2} />}
      testId="brain-roles-card"
      actions={
        <>
          <button type="button" className="btn btn--sm" data-testid="roles-run-all" onClick={() => void onRunAll()}>
            {t("roles.run_all")}
          </button>
          <button type="button" className="btn btn--sm" data-testid="role-add" onClick={() => setModal({ t: "propose" })} {...proposalIntent}>
            {t("roles.add")}
          </button>
        </>
      }
    >
      {groups.length === 0 && <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)" }}>{t("roles.empty")}</p>}
      {groups.length > 0 && (
        <ul className="ac-list" data-testid="brain-roles-table">
          {groups.filter((g) => !gone.has(g.id)).map((g) => {
            const noAi = g.step_rows.length > 0 && g.step_rows.every((x) => x.kind === "report"); // 보고서만 있는 그룹은 AI 없이 돈다
            return (
              <ActionCard
                key={g.id}
                history={history && { runs: history.runs.filter((r) => g.step_rows.some((st) => st.id === r.automation_id)), onUndo: history.onUndo }}
                group={g}
                groups={groups}
                roles={roles}
                ctx={ctx}
                folders={folders}
                workspaceId={workspaceId}
                open={open.has(g.id)}
                status={status[g.id] ?? "ok"}
                checkReport={reports[g.id]}
                runDisabled={!g.enabled || (!noAi && !aiEnabled)}
                runOffReason={!g.enabled ? t("roles.run_off_group") : !noAi && !aiEnabled ? t("roles.run_off_ai") : undefined}
                dragging={dragId === g.id}
                over={overId === g.id}
                onToggleOpen={() =>
                  setOpen((s) => {
                    const n = new Set(s);
                    if (!n.delete(g.id)) n.add(g.id);
                    return n;
                  })
                }
                onStatus={(s) => mark(g.id, s)}
                onEnabled={(v) => void setGroupEnabled(g.id, v)}
                onRename={(name) => void groupSave(g, { name })}
                onGuides={(ids) => groupSave(g, { rules: { ...rulesOf(g), guide_notes: ids } })}
                onRun={() => void onRun(g)}
                onDeleteGroup={() => {
                  // 줄 지우기와 같은 길 — 5초 되돌리기, 지나면 서버에서 지운다(R5).
                  setGone((cur) => new Set(cur).add(g.id));
                  const back = () => setGone((cur) => {
                    const n = new Set(cur);
                    n.delete(g.id);
                    return n;
                  });
                  scheduleUndoableDelete({ label: t("roles.undo_removed", { name: g.name }), onRestore: back, commit: async () => void (await groupDelete(g.id)) });
                }}
                onDetail={(sec) => setModal({ t: "detail", id: g.id, sec })}
                reload={reload}
                onGear={(id) => setModal({ t: "role", id })}
                stepSave={stepSave}
                removeStep={remove}
                canDrop={(id) => canDrop(g, id)}
                onStepDrop={(id, no) => void onStepDrop(g, id, no)}
                gripProps={{
                  onDragStart: (e) => {
                    e.dataTransfer.setData(GROUP_DRAG, g.id);
                    e.dataTransfer.effectAllowed = "move";
                    setDragId(g.id);
                  },
                  onDragEnd: () => {
                    setDragId(null);
                    setOverId(null);
                  },
                }}
                dropProps={{
                  onDragOver: (e) => {
                    if (!dragId || dragId === g.id) return;
                    e.preventDefault();
                    setOverId(g.id);
                  },
                  onDragLeave: () => setOverId((o) => (o === g.id ? null : o)),
                  onDrop: (e) => onDropGroup(e, g.id),
                }}
              />
            );
          })}
        </ul>
      )}

      {modal?.t === "propose" && (
        <Suspense fallback={null}>
          <RoleProposalModal
            workspaceId={workspaceId}
            mode="add"
            initial={currentDefs()}
            folders={folders}
            onNavigate={onNavigate}
            onClose={closeModal}
            onApplied={() => {
              done();
              void reloadFolders();
            }}
          />
        </Suspense>
      )}
      {detailGroup && (
        <ActionDetailModal
          key={detailGroup.id}
          group={detailGroup}
          groups={groups}
          roles={roles}
          folders={folders}
          workspaceId={workspaceId}
          aiEnabled={aiEnabled}
          section={modal?.t === "detail" ? modal.sec : undefined}
          needsCheck={(status[detailGroup.id] ?? "ok") !== "ok" || detailGroup.passed === false}
          api={{ stepSave, removeStep: remove, stepMove, groupSave, reload }}
          onChecked={(rep) => {
            mark(detailGroup.id, rep.ok ? "ok" : "fail");
            setReports((m) => ({ ...m, [detailGroup.id]: rep }));
            void reload(); // passed·passed_at 갱신
          }}
          onChanged={() => {
            mark(detailGroup.id, "needs");
            void reload();
          }}
          onClose={closeModal}
        />
      )}
      {editingRole && (
        <RoleForm
          key={editingRole.id}
          workspaceId={workspaceId}
          folders={folders}
          roles={roles}
          initial={editingRole}
          onSaved={done}
          onCancel={closeModal}
          onDelete={() => void remove(editingRole.id).then((ok) => ok && closeModal())}
          reloadFolders={reloadFolders}
        />
      )}
    </SettingsCard>
  );
}
