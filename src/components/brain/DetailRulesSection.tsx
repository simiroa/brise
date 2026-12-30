/**
 * ✎ 모달 "실행 설정" 탭의 안전 한도·늘 함께 줄 말(시안 H3) — 그룹 `rules_json`(Y1): 최근 사람이 고친 노트 건너뛰기 · 한 번에 최대 개수 · 연속 실패 건너뛰기 · AI 에 늘 함께 줄 말 · 고친 뒤 이미 처리한 노트 다시 보기(`reprocess_on_change`, 기본 끔).
 * 원본 노트 본문 불변은 엔진 상수라 끌 수 없는 잠긴 줄로만 보인다. 규칙은 실행 정의라 저장하면 통과 버전이 낡는다(검사 필요).
 * 화면 ≠ 실행: 계약에 있는 네 칸만 — 잠긴 노트 건너뛰기 같은 칸은 두지 않는다.
 */
import { useState } from "react";
import { t } from "../../i18n/t";
import type { AgentRules, AutomationGroup } from "../../lib/commands.gen";
import { Toggle } from "../settings/Toggle";

export const DEFAULT_RULES: AgentRules = { skip_recent_human_days: 7, max_per_run: 50, skip_after_failures: 3, agent_note: "", reprocess_on_change: false };
const RULE_LIMITS = { skip_recent_human_days: [0, 365], max_per_run: [1, 500], skip_after_failures: [0, 10], agent_note: 1000 } as const;
/** 그룹의 규칙 — 응답엔 네 칸(과 `reprocess_on_change`)이 채워 온다(없는 응답은 기본값). */
export const rulesOf = (g: AutomationGroup): AgentRules => ({ ...DEFAULT_RULES, ...(g.rules ?? {}) });

const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, Math.floor(v) || 0));

export function DetailRulesSection({ group, onSave }: { group: AutomationGroup; onSave: (r: AgentRules) => Promise<boolean> }) {
  const saved = rulesOf(group);
  const [r, setR] = useState<AgentRules>(saved);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(r) !== JSON.stringify(saved);
  const set = (p: Partial<AgentRules>) => setR((c) => ({ ...c, ...p }));

  const submit = async () => {
    if (busy || !dirty) return;
    setBusy(true);
    try {
      await onSave({ ...r, max_per_run: Math.max(1, r.max_per_run) });
    } finally {
      setBusy(false);
    }
  };

  const numRow = (key: "skip_recent_human_days" | "skip_after_failures", label: string, unit: string, testId: string) => (
    <div className="dm__rule">
      <div className="dm__rule-tx">
        <span>{label}</span>
      </div>
      {r[key] > 0 && (
        <span className="dm__num">
          <input className="field dm__n" data-testid={`${testId}-n`} aria-label={label} inputMode="numeric" value={r[key]} onChange={(e) => set({ [key]: clamp(Number(e.target.value.replace(/\D/g, "")), RULE_LIMITS[key]) || 1 })} />
          {unit}
        </span>
      )}
      <Toggle checked={r[key] > 0} onChange={(on) => set({ [key]: on ? DEFAULT_RULES[key] : 0 })} aria-label={label} data-testid={`${testId}-on`} />
    </div>
  );

  return (
    <section className="dm__sec" data-testid="detail-sec-rules">
      <div className="dm__g">{t("roles.rl_safety")}</div>
      <p className="dm__faint">{t("roles.rl_scope")}</p>
      <div className="dm__rule" data-testid="rule-original">
        <div className="dm__rule-tx">
          <span>{t("roles.rl_original")}</span>
        </div>
        <span className="dm__lock">{t("roles.rl_always")}</span>
      </div>
      {numRow("skip_recent_human_days", t("roles.rl_recent"), t("roles.rl_unit_days"), "rule-recent")}
      <div className="dm__rule">
        <div className="dm__rule-tx">
          <span>{t("roles.rl_max")}</span>
        </div>
        <span className="dm__num">
          <input className="field dm__n" data-testid="rule-max-n" aria-label={t("roles.rl_max")} inputMode="numeric" value={r.max_per_run} onChange={(e) => set({ max_per_run: clamp(Number(e.target.value.replace(/\D/g, "")), RULE_LIMITS.max_per_run) })} />
          {t("roles.rl_unit_notes")}
        </span>
      </div>
      {numRow("skip_after_failures", t("roles.rl_fail"), t("roles.rl_unit_times"), "rule-fail")}
      <div className="dm__rule">
        <div className="dm__rule-tx">
          <span>{t("roles.rl_reprocess")}</span>
        </div>
        <Toggle checked={r.reprocess_on_change === true} onChange={(on) => set({ reprocess_on_change: on })} aria-label={t("roles.rl_reprocess")} data-testid="rule-reprocess-on" />
      </div>
      <div className="dm__g">{t("roles.rl_note")}</div>
      <label className="dm__note">
        <textarea aria-label={t("roles.rl_note")} className="field dm__agent" data-testid="rule-note" maxLength={RULE_LIMITS.agent_note} placeholder={t("roles.rl_note_ph")} value={r.agent_note} onChange={(e) => set({ agent_note: e.target.value })} />
      </label>
      <div className="dm__row">
        <span className="dm__faint">{dirty ? t("roles.rl_dirty") : ""}</span>
        <span className="dm__sp" />
        <button type="button" className="btn btn-primary btn--sm" data-testid="rules-save" disabled={busy || !dirty} onClick={() => void submit()}>
          {t("roles.save")}
        </button>
      </div>
    </section>
  );
}
