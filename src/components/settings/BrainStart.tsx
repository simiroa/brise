/**
 * 세컨드 브레인 시작 창 — 좌우 2단(PLAN-2026-12-19 G1, 오너 확정). 왼쪽 = 고르기(① 무엇을 + 조건 ② 어떤 방식으로 + 돌아보기), 오른쪽 = "이렇게 쌓여요"
 * (고른 방식의 실제 폴더 이름 + 예시 메모) + 정리 주기. 모든 칸에 기본값이 있어 [시작하기] 한 번이면 켜진다.
 * 방식 8종·미리 보기·적용은 이미 있는 것(`methods.json` · `brain_method_*`)을 그대로 쓴다. 순서·실패 처리는 `brainStartFlow`.
 * 고른 정리 주기는 시작해도 켜지지 않는다 — 정돈은 '직접'으로 서고, 변경 미리보기에서 동의한 뒤에 이 주기가 켜진다(`brainStartPlan`).
 */
import { useRef, useState } from "react";
import { t } from "../../i18n/t";
import { ModalShell } from "../ModalShell";
import { CYCLE_TIMES, type Cycle } from "../../lib/brainStartPlan";
import { folderDisplayName } from "../../lib/folderScope";
import { preloadIntentProps } from "../../lib/lazyPreload";
import { TidyPreviewModal } from "../../lazySurfaces";
import type { Folder } from "../../lib/commands.gen";
import type { RunNowResult } from "./useBrain";
import {
  BrainContextFields,
  countOnboardingDraft,
  emptyOnboardingDraft,
  hasOnboardingDraft,
  saveOnboardingDraft,
  type OnboardingDraft,
} from "./BrainOnboardingModal";
import { METHOD_IDS, methodName, methodUse } from "./BrainPageCards";
import { abandonStart, freshProgress, runBrainStart, type ReviewChoice } from "./brainStartFlow";
import { buildStartConds, columnFor, sampleMatchesKind, SAMPLES, startColumns, type AgeFilter, type KindFilter, type TagOp } from "./brainStartModel";
import "./brainStart.css";

const previewIntent = preloadIntentProps(TidyPreviewModal);

export interface StartPicks {
  tidy: boolean;
  report: boolean;
}

// 키는 리터럴로(i18n 미사용 키 검사가 동적 키를 못 본다).
const audience = (id: string): string =>
  ({
    basic: t("brain.bs_for_basic"),
    para: t("brain.bs_for_para"),
    zettel: t("brain.bs_for_zettel"),
    llm: t("brain.bs_for_llm"),
    gtd: t("brain.bs_for_gtd"),
    jd: t("brain.bs_for_jd"),
    lyt: t("brain.bs_for_lyt"),
    daily: t("brain.bs_for_daily"),
  })[id] ?? "";
const sampleText = (key: (typeof SAMPLES)[number]["key"]): string =>
  ({
    bs_sample_0: t("brain.bs_sample_0"),
    bs_sample_1: t("brain.bs_sample_1"),
    bs_sample_2: t("brain.bs_sample_2"),
    bs_sample_3: t("brain.bs_sample_3"),
    bs_sample_4: t("brain.bs_sample_4"),
    bs_sample_5: t("brain.bs_sample_5"),
  })[key];
const CYCLES: { id: Cycle; label: () => string }[] = [
  { id: "arrive", label: () => t("brain.bs_cycle_arrive") },
  { id: "daily", label: () => t("brain.bs_cycle_daily") },
  { id: "weekly", label: () => t("brain.bs_cycle_weekly") },
];
const REVIEWS: { id: ReviewChoice; label: () => string }[] = [
  { id: "none", label: () => t("brain.bs_review_none") },
  { id: "weekly", label: () => t("brain.bs_review_weekly") },
  { id: "daily", label: () => t("brain.bs_review_daily") },
];
const KIND_OPTS: { id: KindFilter; label: () => string }[] = [
  { id: "all", label: () => t("brain.bs_kind_all") },
  { id: "clip", label: () => t("brain.bs_kind_clip") },
  { id: "voice", label: () => t("brain.bs_kind_voice") },
  { id: "memo", label: () => t("brain.bs_kind_memo") },
];
const AGE_OPTS: { id: AgeFilter; label: () => string }[] = [
  { id: "all", label: () => t("brain.bs_age_all") },
  { id: "7d", label: () => t("brain.bs_age_7d") },
  { id: "30d", label: () => t("brain.bs_age_30d") },
];
const TAG_OPS: { id: TagOp; label: () => string }[] = [
  { id: "none", label: () => t("brain.bs_tag_none") },
  { id: "has", label: () => t("brain.bs_tag_has") },
  { id: "not", label: () => t("brain.bs_tag_not") },
];

/** 오른쪽 무대 — 칸마다 그 칸으로 갈 예시만 담는다. key 가 방식·종류라 바뀌면 애니메이션이 처음부터 다시 돈다. */
function Stage({ method, kind, inbox }: { method: string; kind: KindFilter; inbox: string }) {
  const cols = startColumns(method);
  const shown = SAMPLES.map((s, k) => ({ s, k })).filter(({ s }) => sampleMatchesKind(kind, s.origin));
  return (
    <div className="bs-stage" data-testid="brain-start-stage" aria-hidden="true">
      <div className="bs-inbox">{inbox}</div>
      {cols.map((c, i) => (
        <div key={`${c.name}-${i}`} className="bs-fo" data-testid="brain-start-folder">
          <span className="bs-fn">{c.name}</span>
          <span className="bs-chips">
            {shown.filter(({ s }) => columnFor(cols, s.origin) === i).map(({ s, k }) => (
              <span key={s.key} className="bs-chip" style={{ ["--dy" as string]: `${(i + 1) * 36 + 12}px`, ["--d" as string]: `${k * 0.35}s` }}>
                {sampleText(s.key)}
              </span>
            ))}
          </span>
        </div>
      ))}
    </div>
  );
}

export function BrainStartModal({
  workspaceId,
  folders,
  pending = null,
  onClose,
  onStarted,
  onRunTen,
  onPreview,
  onCustom,
}: {
  workspaceId: string;
  folders: Folder[];
  /** 정돈 대기 노트 수 — 완료 화면 안내용. */
  pending?: number | null;
  onClose: () => void;
  /** false 를 돌려주면 기기 스위치 저장 실패로 보고 시작 화면을 남긴다. */
  onStarted: (picks: StartPicks) => Promise<boolean> | boolean | void;
  onRunTen?: () => Promise<RunNowResult>;
  onPreview?: () => Promise<RunNowResult>;
  /** 직접 고르기 — 예전 시작 제안 모달(액션 목록·AI 다듬기). */
  onCustom?: () => void;
}) {
  const [method, setMethod] = useState("basic");
  const [review, setReview] = useState<ReviewChoice>("none");
  const [kind, setKind] = useState<KindFilter>("all");
  const [age, setAge] = useState<AgeFilter>("all");
  const [tagOp, setTagOp] = useState<TagOp>("none");
  const [tagValue, setTagValue] = useState("");
  const [cycle, setCycle] = useState<Cycle>("daily");
  const [time, setTime] = useState<string>(CYCLE_TIMES[0]);
  const [moreOpen, setMoreOpen] = useState(false);
  const [draft, setDraft] = useState<OnboardingDraft>(emptyOnboardingDraft);
  const [phase, setPhase] = useState<"setup" | "ready">("setup");
  const [runError, setRunError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const progress = useRef(freshProgress());
  // 폴더 이름은 데이터에서 — 아직 시작 전이면 받은편지함 폴더가 없어 기존 문구 키를 쓴다(곧 이름이 바뀔 자리라 직접 쓰지 않는다).
  const inbox = folderDisplayName(folders.find((f) => f.auto_role === "source")) || t("brain.rs_inbox");
  const draftCount = countOnboardingDraft(draft);

  const start = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const conds = buildStartConds(kind, age, { op: tagOp, value: tagValue });
      await runBrainStart(workspaceId, { method, review, cycle, time, conds }, progress.current);
      if (!progress.current.contextSaved && hasOnboardingDraft(draft)) {
        await saveOnboardingDraft(draft, folders);
        progress.current.contextSaved = true;
      }
      const ok = await onStarted({ tidy: true, report: review !== "none" });
      if (ok !== false) setPhase("ready");
    } catch {
      // silent-ok: call() 이 토스트·진단 로그를 남겼다 — 창은 남고, 다시 누르면 끝낸 단계는 건너뛰고 이어서 한다.
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  // 닫기 — 이미 선 것이 있으면 이 노트북만 끈다(정돈은 '직접'이라 돌지 않았다). 실패해도 창은 닫는다(call() 이 알렸다).
  const close = async () => {
    if (phase === "ready") {
      onClose();
      return;
    }
    try {
      await abandonStart(workspaceId, progress.current);
    } catch {
      // silent-ok: call() 이 토스트·진단 로그를 남겼다 — 창은 닫는다
    }
    onClose();
  };

  if (phase === "ready") {
    const n = pending == null ? null : Math.min(pending, 10);
    const runAction = async (go: () => Promise<RunNowResult>) => {
      setBusy(true);
      setRunError(null);
      try {
        const r = await go();
        if (r.ok) onClose();
        else setRunError(r.error);
      } finally {
        setBusy(false);
      }
    };
    return (
      <ModalShell title={t("brain.bs_ready_title")} onClose={onClose} width={480} busy={busy}>
        <div data-testid="brain-start-done" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
          <p data-testid="brain-start-run-explain" style={{ margin: 0, fontSize: "var(--text-sm)" }}>
            {n === 0 ? t("brain.onb_run_none", { folder: inbox }) : t("brain.onb_run_explain", { n: n ?? 10 })}
          </p>
          {runError && (
            <p role="alert" data-testid="brain-start-run-error" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--danger)" }}>
              {runError}
            </p>
          )}
          <div style={{ display: "flex", gap: "var(--space-2)", justifyContent: "flex-end" }}>
            <button type="button" className="btn" data-testid="brain-start-later" disabled={busy} onClick={onClose}>
              {t("brain.onb_later")}
            </button>
            {n !== 0 && onRunTen && (
              <button type="button" className={onPreview ? "btn" : "btn btn-primary"} data-testid="brain-start-run-ten" disabled={busy} onClick={() => void runAction(onRunTen)}>
                {t("brain.onb_run_ten")}
              </button>
            )}
            {n !== 0 && onPreview && (
              <button type="button" className="btn btn-primary" data-testid="brain-start-preview" disabled={busy} {...previewIntent} onClick={() => void runAction(onPreview)}>
                {t("tidyPreview.preview_button")}
              </button>
            )}
          </div>
        </div>
      </ModalShell>
    );
  }

  const cycleRow = (
    <div className="bs-group" data-testid="brain-start-cycle">
      <span className="bs-sub">{t("brain.bs_cycle")}</span>
      <div className="bs-seg" role="group" aria-label={t("brain.bs_cycle")}>
        {CYCLES.map((c) => (
          <button key={c.id} type="button" className="chip-btn" aria-pressed={cycle === c.id} data-active={cycle === c.id} data-testid={`brain-start-cycle-${c.id}`} disabled={busy} onClick={() => setCycle(c.id)}>
            {c.label()}
          </button>
        ))}
      </div>
      {cycle !== "arrive" && (
        <div className="bs-seg" role="group" aria-label={t("brain.bs_time")}>
          {CYCLE_TIMES.map((h) => (
            <button key={h} type="button" className="chip-btn" aria-pressed={time === h} data-active={time === h} data-testid={`brain-start-time-${h}`} disabled={busy} onClick={() => setTime(h)}>
              {h}
            </button>
          ))}
        </div>
      )}
      <p className="bs-note">{t("brain.bs_cycle_note")}</p>
    </div>
  );

  return (
    <ModalShell
      title={t("brain.proposal_title_start")}
      onClose={() => void close()}
      width={880}
      busy={busy}
      footer={
        <div style={{ display: "flex", gap: "var(--space-2)", alignItems: "center" }}>
          {onCustom && (
            <button type="button" className="btn btn--sm" data-testid="brain-start-custom" disabled={busy} onClick={onCustom}>
              {t("brain.st_custom")}
            </button>
          )}
          <span className="bs-foot" style={{ flex: 1 }}>{t("brain.bs_foot")}</span>
          <button type="button" className="btn" disabled={busy} onClick={() => void close()}>
            {t("common.cancel")}
          </button>
          <button type="button" className="btn btn-primary" data-testid="brain-start-go" disabled={busy} onClick={() => void start()}>
            {t("brain.bs_start")}
          </button>
        </div>
      }
    >
      <div className="bs-cols" data-testid="brain-start">
        <div className="bs-left">
          <h2 className="bs-title">{t("brain.bs_title")}</h2>
          <div className="bs-group">
            <b>
              <i className="bs-num">1</i>
              {t("brain.bs_step1")}
            </b>
            <p className="bs-where" data-testid="brain-start-where">
              {t("brain.bs_where", { folder: inbox })}
            </p>
            <label className="bs-field">
              <span>{t("brain.bs_kind")}</span>
              <select className="field" data-testid="brain-start-kind" value={kind} disabled={busy} onChange={(e) => setKind(e.target.value as KindFilter)}>
                {KIND_OPTS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label()}
                  </option>
                ))}
              </select>
            </label>
            <label className="bs-field">
              <span>{t("brain.bs_age")}</span>
              <select className="field" data-testid="brain-start-age" value={age} disabled={busy} onChange={(e) => setAge(e.target.value as AgeFilter)}>
                {AGE_OPTS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label()}
                  </option>
                ))}
              </select>
            </label>
            <label className="bs-field">
              <span>{t("brain.bs_tag")}</span>
              <div className="bs-tag-row">
                <select className="field" data-testid="brain-start-tag-op" value={tagOp} disabled={busy} onChange={(e) => setTagOp(e.target.value as TagOp)}>
                  {TAG_OPS.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label()}
                    </option>
                  ))}
                </select>
                {tagOp !== "none" && (
                  <input
                    className="field"
                    data-testid="brain-start-tag-value"
                    value={tagValue}
                    maxLength={100}
                    disabled={busy}
                    placeholder={t("brain.bs_tag_ph")}
                    onChange={(e) => setTagValue(e.target.value)}
                  />
                )}
              </div>
            </label>
          </div>
          <div className="bs-group">
            <b>
              <i className="bs-num">2</i>
              {t("brain.bs_step2")}
            </b>
            <label className="bs-field">
              <span>{t("brain.bs_method")}</span>
              <select className="field" data-testid="brain-start-method" value={method} disabled={busy} onChange={(e) => setMethod(e.target.value)}>
                {METHOD_IDS.map((id) => (
                  <option key={id} value={id}>
                    {methodName(id)}
                  </option>
                ))}
              </select>
              <small>{audience(method)}</small>
            </label>
            <label className="bs-field">
              <span>{t("brain.bs_review")}</span>
              <select className="field" data-testid="brain-start-review" value={review} disabled={busy} onChange={(e) => setReview(e.target.value as ReviewChoice)}>
                {REVIEWS.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label()}
                  </option>
                ))}
              </select>
              {review !== "none" && <small>{t("brain.bs_review_hint")}</small>}
            </label>
          </div>
          <div className="bs-more">
            <button
              type="button"
              className="bs-more__toggle"
              aria-expanded={moreOpen}
              data-testid="brain-start-more-toggle"
              disabled={busy}
              onClick={() => setMoreOpen((o) => !o)}
            >
              <span>{moreOpen ? "▾" : "▸"} {t("brain.bs_more_context")}</span>
              {draftCount > 0 && <span className="bs-more__badge">{draftCount}</span>}
            </button>
            {moreOpen && (
              <div className="bs-more__body" data-testid="brain-start-context">
                <p className="bs-note">{t("brain.bs_more_hint")}</p>
                <BrainContextFields draft={draft} onChange={setDraft} folders={folders} disabled={busy} />
              </div>
            )}
          </div>
        </div>
        <div className="bs-right">
          <b>{t("brain.bs_right")}</b>
          <p className="bs-sub" data-testid="brain-start-use">{methodUse(method)}</p>
          <Stage key={`${method}-${kind}`} method={method} kind={kind} inbox={inbox} />
          <p className="bs-note">{t("brain.bs_sample_note")}</p>
          {cycleRow}
          {failed && (
            <p className="bs-err" role="alert" data-testid="brain-start-failed">
              {t("brain.bs_failed")}
            </p>
          )}
        </div>
      </div>
    </ModalShell>
  );
}
