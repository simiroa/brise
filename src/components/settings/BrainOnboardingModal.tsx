import { useState } from "react";
import { ModalShell } from "../ModalShell";
import { call } from "../../lib/invoke";
import { isAiExcluded } from "../../lib/folderScope";
import { t } from "../../i18n/t";
import type { Folder, NotebookContext } from "../../lib/commands.gen";

// 키는 리터럴로 쓴다(i18n 미사용 키 검사가 동적 키를 못 본다 — BrainSection dayOptions 와 같은 방식).
const KINDS: [string, string][] = [
  ["design", "brain.onb_kind_design"],
  ["dev", "brain.onb_kind_dev"],
  ["planning", "brain.onb_kind_planning"],
  ["research", "brain.onb_kind_research"],
  ["writing", "brain.onb_kind_writing"],
  ["ops", "brain.onb_kind_ops"],
  ["other", "brain.onb_kind_other"],
];
const LENGTHS: [string, string][] = [
  ["short", "brain.onb_length_short"],
  ["normal", "brain.onb_length_normal"],
  ["detailed", "brain.onb_length_detailed"],
];
const TONES: [string, string][] = [
  ["plain", "brain.onb_tone_plain"],
  ["friendly", "brain.onb_tone_friendly"],
  ["formal", "brain.onb_tone_formal"],
];
const PERIODS: [string, string][] = [
  ["daily", "brain.onb_period_daily"],
  ["weekly", "brain.onb_period_weekly"],
  ["monthly", "brain.onb_period_monthly"],
];
const keyOf = (list: [string, string][], v: string | null) => list.find(([k]) => k === v)?.[1];

/**
 * 세컨드 브레인 전용 온보딩(장기 유지 L5, 2026-11-03 오너 결정) — 설정에서 켤 때 연다. 몇 문항, 객관식 + 주관식:
 * 하는 일 종류 + 한 줄 · 결과물 길이/말투 · 진행 중인 일 한 줄 · 정돈 주기 · AI 에서 뺄 폴더. 답은 노트북 맥락(L4 — 나와 내 일·
 * 결과물 기준·진행 중)·주기·폴더 제외로 간다. 건너뛰기 = 아무것도 쓰지 않는다. 끝 화면의 [지금 10개 정돈해 보기] = 지금 정돈(개수 10).
 * 첫 실행 온보딩 마지막 단계의 추천 카드는 온보딩 세션 커밋 뒤(PLAN L5).
 */
export function BrainOnboardingModal({
  folders,
  period,
  onSavePeriod,
  onRunTen,
  onClose,
}: {
  folders: Folder[];
  period: string;
  onSavePeriod: (p: string) => Promise<unknown>;
  onRunTen: () => Promise<unknown>;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<string | null>(null);
  const [workLine, setWorkLine] = useState("");
  const [length, setLength] = useState<string | null>(null);
  const [tone, setTone] = useState<string | null>(null);
  const [ongoing, setOngoing] = useState("");
  const [tidy, setTidy] = useState(period);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  // 역할이 없는 사용자 폴더만 — 역할 폴더는 AI 제외를 켤 수 없다(folder_set_exclusions VALIDATION folder_ai_role:).
  const plain = folders.filter((f) => !f.auto_role && f.name.trim() && !isAiExcluded(f));

  const pill = (on: boolean, label: string, onClick: () => void, testId: string) => (
    <button type="button" className="pet-chip" aria-pressed={on} data-testid={testId} style={on ? { borderColor: "var(--accent)", color: "var(--accent)" } : undefined} onClick={onClick}>
      {label}
    </button>
  );

  const save = async () => {
    setBusy(true);
    try {
      const label = (list: [string, string][], v: string | null) => {
        const k = keyOf(list, v);
        return k ? t(k) : "";
      };
      const me = [label(KINDS, kind), workLine.trim()].filter(Boolean).join(" — ");
      const standards = [label(LENGTHS, length), label(TONES, tone)].filter(Boolean).join(", ");
      for (const [section, text] of [["me", me], ["standards", standards], ["ongoing", ongoing.trim()]] as const) {
        if (text) await call<NotebookContext>("notebook_context_append", { section, text });
      }
      if (tidy !== period) await onSavePeriod(tidy);
      for (const id of excluded) {
        const f = folders.find((x) => x.id === id);
        await call<Folder>("folder_set_exclusions", { id, search_excluded: f?.search_excluded ?? false, ai_excluded: true });
      }
      setDone(true);
    } catch {
      // call() 이 토스트 — 저장된 앞 문항은 그대로, 다시 누를 수 있다.
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <ModalShell title={t("brain.onb_title")} onClose={onClose} width={480}>
        <div data-testid="brain-onboarding-done" style={{ display: "flex", gap: "var(--space-2)", justifyContent: "flex-end" }}>
          <button type="button" className="btn" onClick={onClose}>
            {t("brain.onb_later")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="brain-onboarding-run-ten"
            onClick={() => {
              void onRunTen();
              onClose();
            }}
          >
            {t("brain.onb_run_ten")}
          </button>
        </div>
      </ModalShell>
    );
  }

  const label = (key: string) => <div style={{ fontSize: "var(--text-xs)", color: "var(--muted)", marginBottom: "var(--space-1)" }}>{t(key)}</div>;
  const row = { display: "flex", flexWrap: "wrap" as const, gap: "var(--space-1)" };

  return (
    <ModalShell
      title={t("brain.onb_title")}
      onClose={onClose}
      width={520}
      busy={busy}
      footer={
        <div style={{ display: "flex", gap: "var(--space-2)", justifyContent: "flex-end" }}>
          <button type="button" className="btn" data-testid="brain-onboarding-skip" onClick={onClose}>
            {t("brain.onb_skip")}
          </button>
          <button type="button" className="btn btn-primary" data-testid="brain-onboarding-save" disabled={busy} onClick={() => void save()}>
            {t("brain.onb_save")}
          </button>
        </div>
      }
    >
      <div data-testid="brain-onboarding" style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
        <section>
          {label("brain.onb_q_kind")}
          <div style={row}>{KINDS.map(([k, key]) => pill(kind === k, t(key), () => setKind(kind === k ? null : k), `onb-kind-${k}`))}</div>
          <input className="field" data-testid="onb-work-line" value={workLine} maxLength={200} placeholder={t("brain.onb_work_ph")} onChange={(e) => setWorkLine(e.target.value)} style={{ marginTop: "var(--space-2)", width: "100%" }} />
        </section>
        <section>
          {label("brain.onb_q_output")}
          <div style={row}>{LENGTHS.map(([k, key]) => pill(length === k, t(key), () => setLength(length === k ? null : k), `onb-length-${k}`))}</div>
          <div style={{ ...row, marginTop: "var(--space-1)" }}>{TONES.map(([k, key]) => pill(tone === k, t(key), () => setTone(tone === k ? null : k), `onb-tone-${k}`))}</div>
        </section>
        <section>
          {label("brain.onb_q_ongoing")}
          <input className="field" data-testid="onb-ongoing" value={ongoing} maxLength={200} onChange={(e) => setOngoing(e.target.value)} style={{ width: "100%" }} />
        </section>
        <section>
          {label("brain.onb_q_period")}
          <div style={row}>{PERIODS.map(([p, key]) => pill(tidy === p, t(key), () => setTidy(p), `onb-period-${p}`))}</div>
        </section>
        {plain.length > 0 && (
          <section>
            {label("brain.onb_q_exclude")}
            <div style={row}>
              {plain.map((f) => pill(excluded.includes(f.id), f.name, () => setExcluded((x) => (x.includes(f.id) ? x.filter((y) => y !== f.id) : [...x, f.id])), `onb-exclude-${f.id}`))}
            </div>
          </section>
        )}
      </div>
    </ModalShell>
  );
}
