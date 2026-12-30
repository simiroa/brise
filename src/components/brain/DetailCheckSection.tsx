/**
 * ✎ 모달 머리줄 바로 아래 검사 결과 목록(시안 H3) — 검사 단추는 머리줄의 상태 알약이고 `handle.run` 이 그것이 부르는 길이다(검사 전엔 아무것도 그리지 않는다).
 * 명시적 검사 — 명시적 검사(`automation_group_check`, dry 아님): 통과하면 지금 정의가 통과 버전이 되고 예약·실행에 오른다.
 * 결과는 줄 순서의 한 목록(`CheckList` — ● 고쳐야 저장 · ○ 알아만 두기)으로 코드 문구로 그린다(`checkIssueText` — 모르는 새 코드는 "검사 결과: 코드"). 단순한 칩 값 하나로 고칠 수 있는 것(앞 단계 결과를 못 받는 첫 줄·정돈에 얹힌 줄)은 [고치기] 단추를 단다.
 */
import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { t } from "../../i18n/t";
import { call, callSilent } from "../../lib/invoke";
import type {
  AutomationGroup,
  BrainNlSystemProblem,
  BrainRefineOption,
  BrainRefineQuestion,
  CheckIssue,
  Folder,
  GroupCheckReport,
  RoleRow,
} from "../../lib/commands.gen";
import type { DetailApi } from "./ActionDetailModal";
import type { LineCtx } from "./actionModel";
import { checkRows } from "./checkModel";
import { CheckList } from "./CheckList";
import { rowPayload } from "./promptModel";
import {
  applyOptionToLines,
  decisionOf,
  extractCardLines,
  lineNoOfRef,
  lineOfRef,
  persistCardLines,
  resolveRefineTargets,
  runCardRefine,
  type CardLineSnapshot,
  type RefineTargets,
} from "./refineFlow";
import { RefineQuestionPanel } from "./RefineQuestionPanel";

export interface CheckHandle {
  /** 시스템 검사 + AI 다듬기 + 질문 + 서버 검사 — 통과(막는 것 없음 · 남은 질문 없음)면 true. */
  run: () => Promise<boolean>;
  /** 정의가 바뀌었다 — 낡은 결과·질문을 지운다. 다시 마운트(key)하면 막 부른 `run` 이 사라질 인스턴스에서 돌아 결과가 화면에 안 남았다(2026-11-17 감사 4c). */
  reset: () => void;
}

/** 칩 값 하나로 고칠 수 있는 코드 → 고치기(입력을 폴더 전체로). */
const FIXABLE = ["prev_on_first_step", "prev_ignored_riding"];

export function DetailCheckSection({
  group,
  groups,
  folders,
  roles,
  workspaceId,
  api,
  handle,
  onChecked,
  onChanged,
  onBusy,
  ctx,
  onGoLine,
}: {
  /** 검사 목록의 줄 번호 → 그 줄로(카드). */
  onGoLine?: (line: number) => void;
  /** 있으면 줄 글이 없는 옛 행도 화면 문장으로 다듬기에 넘긴다(카드 — 화면에 보이는 글 그대로). */
  ctx?: LineCtx;
  group: AutomationGroup;
  groups: AutomationGroup[];
  folders: Folder[];
  roles: RoleRow[];
  workspaceId: string;
  /** 카드(D5)와 모달이 같은 흐름을 쓴다 — 쓰는 저장 길은 둘뿐. */
  api: Pick<DetailApi, "stepSave" | "reload">;
  handle: Ref<CheckHandle>;
  onChecked: (rep: GroupCheckReport) => void;
  onChanged: () => void;
  onBusy: (b: boolean) => void;
}) {
  const [rep, setRep] = useState<GroupCheckReport | null>(null);
  const [questions, setQuestions] = useState<BrainRefineQuestion[]>([]);
  const [qIndex, setQIndex] = useState(0);
  const [sysProblems, setSysProblems] = useState<BrainNlSystemProblem[]>([]);
  const [skippedAi, setSkippedAi] = useState(false);
  const [aiRejected, setAiRejected] = useState(false);
  const [aiUnavailable, setAiUnavailable] = useState(false);
  const [lineDraft, setLineDraft] = useState<CardLineSnapshot | null>(null);
  const running = useRef(false);
  const targetsRef = useRef<RefineTargets | null>(null);

  /** `save=false` = 미리 보기(dry) — 통과 버전을 만들지 않는다. 저장을 막는 문제(●)에서 나온 질문이 남은 동안에는 통과본을 만들지 않는다(W4 R2, 오너 결정 3). */
  const runCheckOnly = async (save = true) => {
    const r = await call<GroupCheckReport>("automation_group_check", { group_id: group.id, ...(save ? {} : { dry: true }) });
    setRep(r);
    onChecked(r);
    return r;
  };

  const run = async (): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    onBusy(true);
    try {
      const baseLines = extractCardLines(group, ctx);
      setLineDraft(baseLines);
      let finalLines = baseLines; // refine 이 적용된 뒤의 줄 — 질문 대상 줄은 이 상태에서 확정한다
      const outcome = await runCardRefine({
        group,
        workspaceId,
        roles,
        api,
        currentLines: baseLines,
        onApplied: (next) => {
          finalLines = next;
          setLineDraft(next);
          onChanged();
        },
      });
      setSkippedAi(outcome.skippedAi);
      setAiRejected(outcome.aiRejected);
      setAiUnavailable(outcome.aiUnavailable !== null);
      targetsRef.current = outcome.questions.length ? resolveRefineTargets(finalLines, outcome.questions) : null;
      setQuestions(outcome.questions);
      setQIndex(0);
      setSysProblems(outcome.systemProblems);
      if (outcome.applied) onChanged();
      const r = await runCheckOnly(!outcome.questions.some((q) => q.blocking));
      return r.ok && outcome.questions.length === 0;
    } catch {
      // silent-ok: call() 이 토스트와 진단 로그를 남겼다 — 결과 칸은 그대로
      return false;
    } finally {
      running.current = false;
      onBusy(false);
    }
  };
  const reset = () => {
    setRep(null);
    setQuestions([]);
    setQIndex(0);
    setSysProblems([]);
    setSkippedAi(false);
    setAiRejected(false);
    setAiUnavailable(false);
    setLineDraft(null);
    targetsRef.current = null;
  };
  useImperativeHandle(handle, () => ({ run, reset }));

  const pickQuestionOption = async (opt: BrainRefineOption) => {
    const targets = targetsRef.current;
    if (running.current || !targets) return;
    running.current = true;
    onBusy(true);
    try {
      const cur = lineDraft ?? extractCardLines(group, ctx);
      const next = applyOptionToLines(cur, targets, qIndex, opt);
      if (next) {
        const decision = decisionOf(questions[qIndex], targets, qIndex, cur, next);
        setLineDraft(next);
        await persistCardLines(group, workspaceId, roles, api, next);
        onChanged();
        // §5.2b 해석 기록 — 다음 카드부터 같은 질문을 다시 하지 않게. 실패해도 답은 이미 줄에 들어갔다(진단 로그만).
        if (decision) void callSilent("brain_decision_record", { workspace_id: workspaceId, ...decision }).catch(() => {});
      }
      if (qIndex + 1 < questions.length) {
        setQIndex((i) => i + 1);
      } else {
        setQuestions([]);
        setQIndex(0);
        targetsRef.current = null;
        await runCheckOnly();
      }
    } catch {
      // silent-ok: 저장 오류는 call() 이 토스트와 진단 로그로 남긴다
    } finally {
      running.current = false;
      onBusy(false);
    }
  };

  const fix = async (i: CheckIssue) => {
    const row = roles.find((r) => r.id === i.step_id);
    if (!row) return;
    if ((await api.stepSave(rowPayload(row, workspaceId, group.id, { input_source: "folder" }))) !== null) {
      setRep(null);
      onChanged();
    }
  };

  const rows = checkRows(rep, sysProblems, group, folders, groups);

  if (!rep && questions.length === 0 && rows.length === 0) return null;
  return (
    <>
      {skippedAi && (
        <div className="dm__pad dm__faint" data-testid="refine-skipped-ai">
          {t("roles.refine_skipped_ai")}
        </div>
      )}
      {aiRejected && (
        <div className="dm__pad dm__faint" data-testid="refine-ai-rejected">
          {t("roles.refine_ai_rejected")}
        </div>
      )}
      {aiUnavailable && (
        <div className="dm__pad dm__faint" data-testid="refine-ai-unavailable">
          {t("roles.refine_ai_unavailable")}
        </div>
      )}
      {questions.length > 0 && (
        <div className="dm__pad">
          <RefineQuestionPanel
            questions={questions}
            index={qIndex}
            onIndexChange={setQIndex}
            onPickOption={(_q, opt) => void pickQuestionOption(opt)}
            onDismiss={() => {
              targetsRef.current = null;
              setQuestions([]);
            }}
            lineText={(ref) => lineOfRef(lineDraft ?? extractCardLines(group, ctx), ref)}
            onGoLine={onGoLine ? (ref) => onGoLine(lineNoOfRef(ref, group.step_rows.length)) : undefined}
          />
        </div>
      )}
      {(rep || rows.length > 0) && (
        <div className="dm__pad">
          <CheckList rows={rows} collapsed={questions.length > 0} okText={rep?.ok ? t("roles.ck_all_ok") : undefined} onFix={(i) => void fix(i)} onGo={onGoLine} fixable={FIXABLE} testId="detail-lint" />
        </div>
      )}
    </>
  );
}
