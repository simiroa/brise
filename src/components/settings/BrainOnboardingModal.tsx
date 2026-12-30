import { useState } from "react";
import { ModalShell } from "../ModalShell";
import { call } from "../../lib/invoke";
import { folderDisplayName, isAiExcluded } from "../../lib/folderScope";
import { t } from "../../i18n/t";
import type { Folder, NotebookContext } from "../../lib/commands.gen";
import type { RunNowResult } from "./useBrain";
import { preloadIntentProps } from "../../lib/lazyPreload";
import { TidyPreviewModal } from "../../lazySurfaces";

const previewIntent = preloadIntentProps(TidyPreviewModal);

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
const keyOf = (list: [string, string][], v: string | null) => list.find(([k]) => k === v)?.[1];

export interface OnboardingDraft {
  kind: string | null;
  workLine: string;
  length: string | null;
  tone: string | null;
  ongoing: string;
  excluded: string[];
}

export const emptyOnboardingDraft = (): OnboardingDraft => ({
  kind: null,
  workLine: "",
  length: null,
  tone: null,
  ongoing: "",
  excluded: [],
});

export function hasOnboardingDraft(d: OnboardingDraft): boolean {
  return Boolean(d.kind || d.workLine.trim() || d.length || d.tone || d.ongoing.trim() || d.excluded.length > 0);
}

export function countOnboardingDraft(d: OnboardingDraft): number {
  let n = 0;
  if (d.kind || d.workLine.trim()) n++;
  if (d.length || d.tone) n++;
  if (d.ongoing.trim()) n++;
  if (d.excluded.length > 0) n++;
  return n;
}

export async function saveOnboardingDraft(d: OnboardingDraft, folders: Folder[]): Promise<void> {
  const label = (list: [string, string][], v: string | null) => {
    const k = keyOf(list, v);
    return k ? t(k) : "";
  };
  const me = [label(KINDS, d.kind), d.workLine.trim()].filter(Boolean).join(" — ");
  const standards = [label(LENGTHS, d.length), label(TONES, d.tone)].filter(Boolean).join(", ");
  for (const [section, text] of [["me", me], ["standards", standards], ["ongoing", d.ongoing.trim()]] as const) {
    if (text) await call<NotebookContext>("notebook_context_append", { section, text });
  }
  for (const id of d.excluded) {
    const f = folders.find((x) => x.id === id);
    await call<Folder>("folder_set_exclusions", { id, search_excluded: f?.search_excluded ?? false, ai_excluded: true });
  }
}

export function BrainContextFields({
  draft,
  onChange,
  folders,
  disabled = false,
}: {
  draft: OnboardingDraft;
  onChange: (next: OnboardingDraft) => void;
  folders: Folder[];
  disabled?: boolean;
}) {
  // 역할이 없는 사용자 폴더만 — 역할 폴더는 AI 제외를 켤 수 없다(folder_set_exclusions VALIDATION folder_ai_role:).
  const plain = folders.filter((f) => !f.auto_role && f.name.trim() && !isAiExcluded(f));
  const pill = (on: boolean, label: string, onClick: () => void, testId: string) => (
    <button key={testId} type="button" className="chip-btn" aria-pressed={on} data-active={on} data-testid={testId} disabled={disabled} onClick={onClick}>
      {label}
    </button>
  );
  const label = (key: string) => <div style={{ fontSize: "var(--text-xs)", color: "var(--muted)", marginBottom: "var(--space-1)" }}>{t(key)}</div>;
  const row = { display: "flex", flexWrap: "wrap" as const, gap: "var(--space-1)" };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
      <section>
        {label("brain.onb_q_kind")}
        <div style={row}>{KINDS.map(([k, key]) => pill(draft.kind === k, t(key), () => onChange({ ...draft, kind: draft.kind === k ? null : k }), `onb-kind-${k}`))}</div>
        <input className="field" data-testid="onb-work-line" value={draft.workLine} maxLength={200} disabled={disabled} placeholder={t("brain.onb_work_ph")} onChange={(e) => onChange({ ...draft, workLine: e.target.value })} style={{ marginTop: "var(--space-2)", width: "100%" }} />
      </section>
      <section>
        {label("brain.onb_q_output")}
        <div style={row}>{LENGTHS.map(([k, key]) => pill(draft.length === k, t(key), () => onChange({ ...draft, length: draft.length === k ? null : k }), `onb-length-${k}`))}</div>
        <div style={{ ...row, marginTop: "var(--space-1)" }}>{TONES.map(([k, key]) => pill(draft.tone === k, t(key), () => onChange({ ...draft, tone: draft.tone === k ? null : k }), `onb-tone-${k}`))}</div>
      </section>
      <section>
        {label("brain.onb_q_ongoing")}
        <input className="field" data-testid="onb-ongoing" value={draft.ongoing} maxLength={200} disabled={disabled} onChange={(e) => onChange({ ...draft, ongoing: e.target.value })} style={{ width: "100%" }} />
      </section>
      {plain.length > 0 && (
        <section>
          {label("brain.onb_q_exclude")}
          <div style={row}>
            {plain.map((f) => pill(draft.excluded.includes(f.id), f.name, () => onChange({ ...draft, excluded: draft.excluded.includes(f.id) ? draft.excluded.filter((y) => y !== f.id) : [...draft.excluded, f.id] }), `onb-exclude-${f.id}`))}
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * 세컨드 브레인 전용 온보딩(장기 유지 L5, 2026-11-03 오너 결정) — 설정에서 켤 때 연다. 몇 문항, 객관식 + 주관식:
 * 하는 일 종류 + 한 줄 · 결과물 길이/말투 · 진행 중인 일 한 줄 · AI 에서 뺄 폴더(정돈 주기는 카드의 "언제" 줄이 정한다 — Z3). 답은 노트북 맥락(L4 — 나와 내 일·
 * 결과물 기준·진행 중)·폴더 제외로 간다. 건너뛰기 = 아무것도 쓰지 않는다. 끝 화면의 [지금 10개 정돈해 보기] = 지금 정돈(개수 10), [변경 미리보기] = 바꾸지 않고 10개 계획만(W2, 고른 것만 적용).
 * 첫 실행 온보딩 마지막 단계의 추천 카드는 온보딩 세션 커밋 뒤(PLAN L5).
 */
export function BrainOnboardingModal({
  folders,
  pending,
  onRunTen,
  onPreview,
  onClose,
}: {
  folders: Folder[];
  /** 받은편지함의 정돈 대기 노트 수 — null = 아직 모른다(상태를 못 읽음). */
  pending: number | null;
  onRunTen: () => Promise<RunNowResult>;
  /** 변경 미리보기를 넣는다 — 접수되면 부모가 미리보기 창을 연다. */
  onPreview?: () => Promise<RunNowResult>;
  onClose: () => void;
}) {
  const [runError, setRunError] = useState<string | null>(null);
  const [draft, setDraft] = useState<OnboardingDraft>(emptyOnboardingDraft);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      await saveOnboardingDraft(draft, folders);
      setDone(true);
    } catch {
      // silent-ok: call() 이 토스트를 남겼다 — 저장된 앞 문항은 그대로, 다시 누를 수 있다.
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    // 대상 = 받은편지함에서 아직 정돈하지 않은 노트(brain_status.pending) — 실제로 옮겨질 수 있음을 누르기 전에 알린다(PLAN-2026-12-14 W0).
    const n = pending == null ? null : Math.min(pending, 10);
    const inbox = folderDisplayName(folders.find((f) => f.auto_role === "source")) || t("tree.inbox");
    const runTen = async (go: () => Promise<RunNowResult> = onRunTen) => {
      setBusy(true);
      setRunError(null);
      const r = await go();
      setBusy(false);
      // 접수된 뒤에만 닫는다 — 거절이면 이유를 보이고 창을 남긴다. 결과는 「최근 실행」에 쌓인다.
      if (r.ok) onClose();
      else setRunError(r.error);
    };
    return (
      <ModalShell title={t("brain.onb_title")} onClose={onClose} width={480} busy={busy}>
        <div data-testid="brain-onboarding-done" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
          <p data-testid="brain-onboarding-run-explain" style={{ margin: 0, fontSize: "var(--text-sm)" }}>
            {n === 0 ? t("brain.onb_run_none", { folder: inbox }) : t("brain.onb_run_explain", { n: n ?? 10 })}
          </p>
          {runError && (
            <p role="alert" data-testid="brain-onboarding-run-error" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--danger)" }}>
              {runError}
            </p>
          )}
          <div style={{ display: "flex", gap: "var(--space-2)", justifyContent: "flex-end" }}>
            <button type="button" className="btn" disabled={busy} onClick={onClose}>
              {t("brain.onb_later")}
            </button>
            {/* 미리보기가 먼저(W5) — 처음 시작의 정돈은 '직접'으로 서 있어 미리보기 전에 실제 실행이 돌지 않는다. 지금 정돈(W0)은 명시적 실제 실행으로 남긴다. */}
            {n !== 0 && (
              <button type="button" className={onPreview ? "btn" : "btn btn-primary"} data-testid="brain-onboarding-run-ten" disabled={busy} onClick={() => void runTen()}>
                {t("brain.onb_run_ten")}
              </button>
            )}
            {n !== 0 && onPreview && (
              <button type="button" className="btn btn-primary" data-testid="brain-onboarding-preview" disabled={busy} {...previewIntent} onClick={() => void runTen(onPreview)}>
                {t("tidyPreview.preview_button")}
              </button>
            )}
          </div>
        </div>
      </ModalShell>
    );
  }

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
      <div data-testid="brain-onboarding">
        <BrainContextFields draft={draft} onChange={setDraft} folders={folders} disabled={busy} />
      </div>
    </ModalShell>
  );
}
