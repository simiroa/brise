/**
 * 액션의 [✎] 모달(시안 H3·J) — 머리줄 하나(이름 · 상태 알약 = 검사 단추 · ✕) + 검사 결과 한 목록 + 탭 셋(양식 · 실행 설정 · 기록).
 * 모든 그룹(내장·사용자)의 틀 하나. 카드엔 상태 줄만 남기고 검사·규칙·변환·파일은 전부 여기서 한다. Esc·초점 가둠·바깥 클릭은 `ModalShell`(저장 중엔 `busy` 로 닫기 잠금).
 *  - 이름: 머리의 입력 — 벗어나면 저장(`automation_group_save`, 이름은 정의가 아니라 상태라 검사 불필요).
 *  - 양식 탭 = 가져오기·내보내기·프리셋·지금 값 글(`DetailFormSection`).
 *  - AI 모델: 단계마다 고르는 즉시 저장(`automation_set_profile`) — 실패하면 이전 값으로 되돌린다.
 *  - 기록: 이 그룹 단계들의 최근 실행(`brain_runs_list` 를 단계 id 로 거른다).
 *  - 탭 패널은 전부 마운트해 두고 `hidden` 으로 가린다 — 양식 글·규칙 편집이 탭을 옮겨도 남는다.
 */
import { useEffect, useRef, useState } from "react";
import { t } from "../../i18n/t";
import { call, callSilent } from "../../lib/invoke";
import type { AgentRules, AutomationGroup, AutomationSaveInput, AutomationStep, BrainRun, BrainRunsListOutput, Folder, GroupCheckReport, RoleRow, UndoReport } from "../../lib/commands.gen";
import { ModalShell } from "../ModalShell";
import { BrainRunHistory } from "../settings/BrainRunHistory";
import { AiProfileSelect } from "../settings/AiProfileSelect";
import { DetailCheckSection, type CheckHandle } from "./DetailCheckSection";
import { DetailFormSection } from "./DetailFormSection";
import { DetailRulesSection, rulesOf } from "./DetailRulesSection";
import { verbHistoryLabel, verbSupportsAiProfile } from "./verbCatalog";
import "./actionDetail.css";

/** 열 때 맞출 곳 — "check" 는 카드의 [✎ 검사하기](결과 목록은 검사한 뒤 머리줄 아래에 뜬다). */
export type DetailSection = "prompt" | "check";
type Tab = "form" | "run" | "log";
const TABS: { k: Tab; label: string }[] = [
  { k: "form", label: "roles.frm_tab" },
  { k: "run", label: "roles.dm_run" },
  { k: "log", label: "roles.history" },
];

/** 모달이 쓰는 저장 길 — `useRoles` 의 것을 그대로 받는다(모달이 자기 저장 로직을 따로 갖지 않는다). */
export interface DetailApi {
  stepSave: (p: AutomationSaveInput) => Promise<string | null>;
  removeStep: (id: string) => Promise<boolean>;
  stepMove: (id: string, groupId: string, stepNo: number) => Promise<boolean>;
  groupSave: (g: AutomationGroup, patch: { name?: string; trigger_kind?: string; trigger?: unknown; rules?: AgentRules }) => Promise<boolean>;
  reload: () => Promise<void>;
}

const cfgProfile = (s: AutomationStep): string => {
  const p = (s.config as Record<string, unknown> | null)?.profile_id;
  return typeof p === "string" ? p : "";
};
/** 자기 AI 호출을 따로 하는 단계 — 카탈로그의 `profile_id` 지원 및 `uses_ai` 기준(분류에 실린 메타는 제외, 질문 답변 포함). */
const usesAi = (s: AutomationStep) => verbSupportsAiProfile(s.kind, { ridesTidy: s.rides_tidy, config: s.config as Record<string, unknown> | null });

export function ActionDetailModal({
  group,
  groups,
  roles,
  folders,
  workspaceId,
  aiEnabled,
  needsCheck,
  section,
  api,
  onChecked,
  onChanged,
  onClose,
}: {
  group: AutomationGroup;
  groups: AutomationGroup[];
  roles: RoleRow[];
  folders: Folder[];
  workspaceId: string;
  aiEnabled: boolean;
  /** 열 때 맞출 곳(호환용 — 지금은 탭이 양식으로 열린다). */
  section?: DetailSection;
  /** 지금 정의가 통과 버전과 다르거나 실패 — 머리 알약의 상태. */
  needsCheck: boolean;
  api: DetailApi;
  /** 명시적 검사가 끝났다 — 카드 상태를 맞추고 다시 읽는다. */
  onChecked: (rep: GroupCheckReport) => void;
  /** 정의가 바뀌었다(적용·규칙·고치기·가져오기) — 카드 상태를 "검사 필요"로 하고 다시 읽는다. */
  onChanged: () => void;
  onClose: () => void;
}) {
  const aiSteps = group.step_rows.filter(usesAi);
  const startProfile = cfgProfile;
  const [name, setName] = useState(group.name);
  const [profiles, setProfiles] = useState<Record<string, string>>(() => Object.fromEntries(aiSteps.map((s) => [s.id, startProfile(s)])));
  const [runs, setRuns] = useState<BrainRun[]>([]);
  const [busyN, setBusyN] = useState(0);
  const [tab, setTab] = useState<Tab>("form");
  const [failed, setFailed] = useState(false);
  const check = useRef<CheckHandle>(null);
  const alive = useRef(true);
  const ids = group.step_rows.map((s) => s.id);
  const busy = busyN > 0;
  const setBusy = (b: boolean) => alive.current && setBusyN((n) => Math.max(0, n + (b ? 1 : -1)));

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const loadRuns = async () => {
    try {
      const r = await callSilent<BrainRunsListOutput>("brain_runs_list", { workspace_id: workspaceId, limit: 100 });
      if (alive.current) setRuns((r?.runs ?? []).filter((x) => ids.includes(x.automation_id)));
    } catch {
      // silent-ok: callSilent 가 진단을 남겼다 — 기록은 빈 채로.
    }
  };
  useEffect(() => {
    void loadRuns();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 검사 칸으로 열면(상태 알약·통과 카드) 바로 검사한다 — 예전엔 칸만 열려 사용자가 [검사] 를 한 번 더 눌러야 했다(2026-11-17 감사 C).
  useEffect(() => {
    if (section === "check") void check.current?.run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const undo = async (runId: string, noteIds?: string[]): Promise<UndoReport | null> => {
    try {
      const rep = await call<UndoReport>("brain_run_undo", { run_id: runId, ...(noteIds ? { note_ids: noteIds } : {}) });
      await loadRuns();
      return rep;
    } catch {
      return null;
    }
  };

  const commitName = async () => {
    const n = name.trim();
    if (!n) return setName(group.name);
    if (n !== group.name && !(await api.groupSave(group, { name: n }))) setName(group.name);
  };

  /** 프로필 — 고르는 즉시 저장, 거절되면 이전 값으로. */
  const pickProfile = async (s: AutomationStep, v: string) => {
    const prev = profiles[s.id] ?? "";
    setProfiles((p) => ({ ...p, [s.id]: v }));
    try {
      await call("automation_set_profile", { id: s.id, profile_id: v });
    } catch {
      if (alive.current) setProfiles((p) => ({ ...p, [s.id]: prev })); // call() 이 토스트·진단 로그를 남겼다 — 화면만 되돌린다
    }
  };

  /** 검사 결과가 실패면 알약이 "검사 실패" — 정의가 바뀌면(적용·규칙·고치기) 다시 "검사 필요". */
  const checked = (r: GroupCheckReport) => {
    setFailed(!r.ok);
    onChecked(r);
  };
  const changed = () => {
    setFailed(false);
    onChanged();
  };

  const saveRules = async (rules: AgentRules): Promise<boolean> => {
    const ok = await api.groupSave(group, { rules });
    if (ok) changed();
    return ok;
  };

  const passedAt = group.passed_at ? group.passed_at.slice(5, 10) : "";
  const pill = failed ? { kind: "bad", text: t("roles.pill_bad") } : group.passed === true && !needsCheck ? { kind: "ok", text: t("roles.pill_ok", { at: passedAt }) } : { kind: "need", text: t("roles.pill_need") };

  return (
    <ModalShell
      title={
        <span className="dm__title">
          <input className="dm__name" data-testid="detail-name" aria-label={t("roles.name")} spellCheck={false} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} onBlur={() => void commitName()} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
          <button type="button" className={`dm__pill dm__pill--${pill.kind}`} data-testid="detail-check" disabled={busy} onClick={() => void check.current?.run()}>
            {pill.text}
          </button>
        </span>
      }
      ariaLabel={t("roles.edit_detail")}
      onClose={onClose}
      busy={busy}
      width="min(720px, calc(100vw - 32px))"
      height={560}
    >
      <div className="dm" data-testid="action-detail">
        <DetailCheckSection group={group} groups={groups} folders={folders} roles={roles} workspaceId={workspaceId} api={api} handle={check} onChecked={checked} onChanged={changed} onBusy={setBusy} />
        <nav className="dm__tabs" role="tablist" aria-label={t("roles.edit_detail")}>
          {TABS.map(({ k, label }) => (
            <button key={k} type="button" role="tab" id={`dm-tab-${k}`} aria-selected={tab === k} aria-controls={`dm-panel-${k}`} className={`dm__tab${tab === k ? " dm__tab--on" : ""}`} data-testid={`detail-tab-${k}`} onClick={() => setTab(k)}>
              {t(label)}
            </button>
          ))}
        </nav>
        <div className="dm__panel" role="tabpanel" id="dm-panel-form" aria-labelledby="dm-tab-form" hidden={tab !== "form"}>
          <DetailFormSection group={group} folders={folders} workspaceId={workspaceId} onImported={() => void api.reload()} onBusy={setBusy} />
        </div>
        <div className="dm__panel" role="tabpanel" id="dm-panel-run" aria-labelledby="dm-tab-run" hidden={tab !== "run"}>
          <DetailRulesSection key={JSON.stringify(rulesOf(group))} group={group} onSave={saveRules} />
          <section className="dm__sec" data-testid="detail-sec-prof">
            <div className="dm__g">{t("roles.rl_models")}</div>
            {aiSteps.length === 0 ? (
              <p className="dm__faint" data-testid="detail-no-ai">
                {t("roles.detail_no_ai")}
              </p>
            ) : (
              aiSteps.map((s) => (
                <div key={s.id} className="dm__prof">
                  <span className="dm__faint">{s.name || verbHistoryLabel(s.kind, s.config as Record<string, unknown> | null) || s.kind}</span>
                  <AiProfileSelect value={profiles[s.id] ?? ""} onChange={(v) => void pickProfile(s, v)} localOnly={!aiEnabled} testid={`detail-profile-${s.id}`} />
                </div>
              ))
            )}
          </section>
        </div>
        <div className="dm__panel" role="tabpanel" id="dm-panel-log" aria-labelledby="dm-tab-log" hidden={tab !== "log"}>
          <div data-testid="detail-history">
            <BrainRunHistory runs={runs} onUndo={undo} />
          </div>
        </div>
      </div>
    </ModalShell>
  );
}
