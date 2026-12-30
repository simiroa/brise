import { Suspense, useState } from "react";
import { t } from "../../i18n/t";
import { preloadIntentProps } from "../../lib/lazyPreload";
import { BrainReviewModal, RoleProposalModal, TidyPreviewModal } from "../../lazySurfaces";
import { AUTOMATION_CLASSIFY_ID, AUTOMATION_KNOWLEDGE_ID } from "../../stores/automationPrompts";
import { useSettingsStore } from "../../stores/settings";
import { AiInternalInstructionsEditor } from "./AiSettings";
import { AiOffLink } from "./AiOffLink";
import { BrainRunHistory } from "./BrainRunHistory";
import { Toggle } from "./Toggle";
import { SettingsCard } from "./SettingsCard";
import { IconBrain, IconLock, IconScroll } from "../icons";
import { beginLongPress, cancelLongPress, moveLongPress } from "../../lib/longPress";
import { expectedCallsToday, pickTidyGroup, useBrain } from "./useBrain";
import { BrainOnboardingModal } from "./BrainOnboardingModal";
import { BrainFeatureList, BrainReadFeatures } from "./BrainFeatures";
import { BrainStartModal, type StartPicks } from "./BrainStart";
import { BrainFoldersCard, BrainUsageCard, type BrainMethodShown } from "./BrainPageCards";
import { StackCollectLane, StackNav } from "./StackLane";
import { BandAccordion } from "../brain/BandAccordion";
import { RolesCard } from "../brain/RolesCard";
import { formatDateTime } from "../../lib/dateUtils";
import type { ProposedRole } from "../../lib/commands.gen";

const INSTRUCTION_IDS = [AUTOMATION_CLASSIFY_ID, AUTOMATION_KNOWLEDGE_ID] as const;
const reviewIntent = preloadIntentProps(BrainReviewModal);
const proposalIntent = preloadIntentProps(RoleProposalModal);

/**
 * 내부 지침 잠금(W7, R5) — 잠긴 동안 선택·편집창을 숨긴다. 길게 눌러(포인터) 열거나 Enter → 확인(키보드). 설정 창·섹션을 닫으면(언마운트) 다시 잠긴다.
 * 툴팁 = 지침 JSON 형식 주의 문구(예전 상단 배너).
 */
function InstructionsLock() {
  const [unlocked, setUnlocked] = useState(false);
  const [ask, setAsk] = useState(false);
  if (unlocked) return <AiInternalInstructionsEditor only={INSTRUCTION_IDS} initialId={AUTOMATION_CLASSIFY_ID} hideWarning />;
  return (
    <div data-testid="brain-instructions-locked" style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
      <button
        type="button"
        className="btn btn--sm"
        data-testid="brain-instructions-lock"
        aria-label={t("brain.instructions_lock")}
        title={t("ai.internal_instructions_warning")}
        onPointerDown={(e) => beginLongPress(() => setUnlocked(true), undefined, e)}
        onPointerUp={cancelLongPress}
        onPointerCancel={cancelLongPress}
        onPointerLeave={cancelLongPress}
        onPointerMove={moveLongPress}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          setAsk(true);
        }}
      >
        <IconLock size={14} aria-hidden />
      </button>
      <span style={{ fontSize: "var(--text-sm)", color: "var(--muted)" }}>{t("brain.instructions_unlock_hint")}</span>
      {ask && (
        <div role="alertdialog" data-testid="brain-instructions-unlock-confirm" style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
          <span style={{ fontSize: "var(--text-sm)" }}>{t("brain.instructions_unlock_confirm")}</span>
          <button type="button" className="btn btn--sm" data-testid="brain-instructions-unlock-yes" onClick={() => setUnlocked(true)}>
            {t("brain.instructions_unlock_yes")}
          </button>
          <button type="button" className="btn btn--sm" onClick={() => setAsk(false)}>
            {t("common.cancel")}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * 설정 > AI > 세컨드 브레인 (GRILL-2026-11-11 Q6′, 2026-11-18 M1 카드 재편, PLAN-2026-12-14 W5 첫 화면 단순화) — 제목 줄(이름 · 도움말 · 스위치) +
 * 상태 띠(대기 · 하는 일(`BrainFeatureList`) · [승인 대기] · [최근 실행·되돌리기]) · 사용법(다음 예약) 아래 [고급 설정]: 호출 한도 · 방식·폴더 · 액션 편집(`RolesCard`) · 쓸 때 지침.
 * 꺼져 있으면 제목 줄만. 스위치는 이 PC 의 기기 설정과 이 노트북 준비(brain_enable)를 함께 본다 — 켜짐 = 둘 다.
 */
/** 한 화면에 몰리지 않게 장으로 나눠 그린다(PLAN-2026-12-19 G2) — 없으면 예전 한 장짜리 전체(딥링크 `brain` 의 모양). */
export type BrainSectionView = "summary" | "how" | "log" | "advanced";

export function BrainSection({ onNavigate, section }: { onNavigate?: (page: string) => void; section?: BrainSectionView } = {}) {
  const workspaceId = useSettingsStore((s) => s.activeWorkspaceId);
  const aiEnabled = useSettingsStore((s) => s.aiEnabled);
  const brain = useBrain(workspaceId);
  const { settings, on, neverStarted, reviewCount, status, runs, folders, groups, busy, save, enable, disable, runNow, previewTidy, enableAutoTidy, setGroupOn, undoRun, reload } = brain;
  /** 고급 설정(W5) — 관리 방식·역할 폴더·액션 편집·지침·호출 한도. 접혀도 마운트는 그대로(사용법 카드가 방식 카드의 「하기」를 받는다). */
  const [advanced, setAdvanced] = useState(false);
  /** 첫 화면 스위치로 그룹을 바꾸면 액션 카드를 새로 읽게 한다(카드는 자기 목록을 따로 들고 있다). */
  const [rolesKey, setRolesKey] = useState(0);
  // 방식을 고르면 옛 내장 정돈 그룹은 꺼져 있고 새 정돈 카드가 받는 일을 한다 — 켜진 쪽을 본다(useBrain.pickTidyGroup).
  const tidyGroup = pickTidyGroup(groups);
  // 자동 정돈 = 정돈 액션이 켜져 있고 '직접'이 아님(처음 시작은 '직접'으로 선다 — W5). 목록을 못 읽었으면 켜짐으로 본다(버튼을 숨긴다).
  const autoTidyOn = !tidyGroup || (tidyGroup.enabled && tidyGroup.trigger_kind !== "manual");
  const openAdvanced = () => {
    setAdvanced(true);
    requestAnimationFrame(() => document.querySelector('[data-testid="brain-advanced"]')?.scrollIntoView?.({ block: "start" }));
  };
  /** 열린 변경 미리보기의 실행 id(W2). */
  const [previewRun, setPreviewRun] = useState<string | null>(null);
  // 켠 직후 세컨드 브레인 온보딩(L5) — 건너뛸 수 있다.
  const [onboarding, setOnboarding] = useState(false);
  const [modal, setModal] = useState<"review" | null>(null);
  /** 사용법 「하기」 줄의 방식 — 폴더 카드가 알려 준다(미리 보기 중이면 바꿀 방식). */
  const [methodShown, setMethodShown] = useState<BrainMethodShown>();
  // 하루 호출 상한 인라인 편집 — 0 은 세컨드 브레인을 하루 멈추므로 한 번 되묻는다(Q12).
  const [capDraft, setCapDraft] = useState<string | null>(null);
  const [capZeroAsk, setCapZeroAsk] = useState(false);
  const commitCap = (n: number) => {
    setCapDraft(null);
    setCapZeroAsk(false);
    if (n !== settings.brain_daily_call_cap) void save({ brain_daily_call_cap: n });
  };
  const onCapBlur = () => {
    const n = Number(capDraft);
    if (capDraft === null || capDraft.trim() === "" || !Number.isInteger(n) || n < 0 || n > 10_000) return setCapDraft(null);
    if (n === 0 && settings.brain_daily_call_cap !== 0) return setCapZeroAsk(true);
    commitCap(n);
  };

  // 처음 켜기 = 기능 고르기(W5) — [직접 고르기]는 예전 시작 제안 모달(W4, Q3′). 닫으면 저장 0 — 스위치는 꺼진 채다.
  const [starting, setStarting] = useState<"pick" | "custom" | null>(null);
  const onFirstEnable = () => setStarting("pick");
  /**
   * 시작 성공 뒤 — `useBrain.enable` 처럼 기기 스위치를 켜고 다시 읽는다.
   * 기본 시작 창(`BrainStartModal`)은 창 안에서 바로 준비 완료 화면으로 넘어가므로 닫지 않고, [직접 고르기](`RoleProposalModal`)만 기존 온보딩을 연다.
   */
  const onStartModalComplete = async (): Promise<boolean> => {
    const ok = await save({ brain_enabled: true });
    await reload();
    return ok;
  };
  const onCustomStarted = async (picks: StartPicks) => {
    setStarting(null);
    if ((await save({ brain_enabled: true })) && picks.tidy) setOnboarding(true);
    await reload();
  };
  const onToggle = (next: boolean) => {
    if (!next) return void disable();
    if (neverStarted) return onFirstEnable();
    void enable();
  };

  const uiLang = useSettingsStore.getState().uiLang;
  const lastRun = runs.find((r) => !r.dry_run);
  const lastWhen = lastRun ? formatDateTime(lastRun.finished_at ?? lastRun.started_at, uiLang) || lastRun.started_at : status?.last_tidy_at ? formatDateTime(status.last_tidy_at, uiLang) || status.last_tidy_at : null;
  const forecast = status ? expectedCallsToday(status) : null;
  const closeModal = () => setModal(null);
  const all = !section;
  const summary = section === "summary";

  const pendingTop = (
    <div className="bsb__top">
      <span data-testid="brain-sum-pending">
        {status ? t("brain.sum_pending_value", { n: status.pending }) : ""}
        {forecast && <span data-testid="brain-forecast"> · {t(forecast.overflow ? "brain.status_forecast_over" : forecast.lowerBound ? "brain.status_forecast_min" : "brain.status_forecast", { calls: forecast.calls })}</span>}
      </span>
    </div>
  );
  const featureList = (
    <BrainFeatureList
      groups={groups}
      folders={folders}
      settings={settings}
      busy={busy}
      onToggle={(g, next) => void setGroupOn(g, next).then((ok) => ok && setRolesKey((k) => k + 1))}
      onAutoTidy={() => void enableAutoTidy().then((ok) => ok && setRolesKey((k) => k + 1))}
      onEdit={() => (all ? openAdvanced() : onNavigate?.("brain_adv"))}
    />
  );
  // ponytail: 승인 대기 = 확인 요청 덱(BrainReviewModal) 한 곳에서 처리한다 — 합치기·지침 제안을 같은 덱에서 보여 주는 인라인 목록은 덱을 쪼갤 때.
  const reviewBand = (
    <BandAccordion testId="brain-band-review" label={t("brain.band_review", { n: reviewCount })} dot={reviewCount > 0} summary={reviewCount === 0 ? t("brain.band_review_none") : undefined}>
      <span data-testid="brain-sum-review">{reviewCount}</span>
      <div>
        <button type="button" className="btn btn--sm" data-testid="brain-review-open" disabled={reviewCount === 0} onClick={() => setModal("review")} {...reviewIntent}>
          {t("brain.review_open")}
        </button>
      </div>
    </BandAccordion>
  );
  const runsBand = (
    <BandAccordion
      testId="brain-band-runs"
      label={t("brain.band_runs")}
      summary={<span data-testid="brain-sum-recent">{lastWhen ? (lastRun ? t("brain.sum_recent_value", { when: lastWhen, n: lastRun.applied_count }) : lastWhen) : t("brain.status_never")}</span>}
    >
      <BrainRunHistory runs={runs} onUndo={undoRun} />
    </BandAccordion>
  );
  const usageCard = <BrainUsageCard folders={folders} groups={groups} settings={settings} reviewCount={reviewCount} onReview={() => setModal("review")} digestAt={settings.brain_review_digest_at} onDigestAt={(v) => void save({ brain_review_digest_at: v })} method={methodShown} />;
  const readCard = workspaceId ? (
    <SettingsCard title={t("brain.rf_title")} icon={<IconBrain size={14} strokeWidth={2} />} testId="brain-read-features-card">
      <BrainReadFeatures workspaceId={workspaceId} folders={folders} />
    </SettingsCard>
  ) : null;

  return (
    <>
      <AiOffLink onNavigate={onNavigate} />
      {onboarding && (
        <BrainOnboardingModal
          folders={folders}
          pending={status?.pending ?? null}
          onRunTen={() => runNow(10)}
          onPreview={async () => {
            const r = await previewTidy(10);
            if (r.ok) setPreviewRun(r.runId);
            return r;
          }}
          onClose={() => setOnboarding(false)}
        />
      )}
      {previewRun && (
        <Suspense fallback={null}>
          <TidyPreviewModal
            runId={previewRun}
            autoOn={autoTidyOn}
            onEnableAuto={enableAutoTidy}
            onUndo={(id) => undoRun(id)}
            onClose={() => {
              setPreviewRun(null);
              void reload();
            }}
          />
        </Suspense>
      )}
      {starting === "pick" && workspaceId && (
        <BrainStartModal
          workspaceId={workspaceId}
          folders={folders}
          pending={status?.pending ?? null}
          onClose={() => setStarting(null)}
          onStarted={() => onStartModalComplete()}
          onRunTen={() => runNow(10)}
          onPreview={async () => {
            const r = await previewTidy(10);
            if (r.ok) setPreviewRun(r.runId);
            return r;
          }}
          onCustom={() => setStarting("custom")}
        />
      )}
      {starting === "custom" && workspaceId && (
        <Suspense fallback={null}>
          <RoleProposalModal
            workspaceId={workspaceId}
            mode="start"
            folders={folders}
            onNavigate={onNavigate}
            onClose={() => setStarting(null)}
            onApplied={(defs: ProposedRole[]) => void onCustomStarted({ tidy: defs.some((d) => d.builtin === "tidy"), report: defs.some((d) => d.builtin === "report") })}
          />
        </Suspense>
      )}
      {modal === "review" && (
        <Suspense fallback={null}>
          <BrainReviewModal
            onClose={() => {
              closeModal();
              void reload();
            }}
          />
        </Suspense>
      )}

      {/* 첫 장(summary)·한 장짜리(전체) — 제목 줄 스위치. 전체 모양은 딥링크 `brain` 이 그대로 연다(앵커 이름 불변). */}
      {(all || summary) && (
        <>
          {summary && <StackCollectLane onNavigate={onNavigate} />}
          <SettingsCard
            title={t("brain.toggle")}
            hint={t("brain.help")}
            icon={<IconBrain size={14} strokeWidth={2} />}
            testId="settings-brain-card"
            anchor="brain_enabled"
            actions={
              <>
                <span style={{ display: "inline-flex" }} {...(neverStarted ? proposalIntent : {})}>
                  <Toggle checked={on} busy={busy} disabled={!workspaceId || (!aiEnabled && !on)} onChange={onToggle} aria-label={t("brain.toggle")} data-testid="brain-enabled-toggle" />
                </span>
              </>
            }
          >
            {on && all && (
              <div className="bsb" data-testid="brain-summary">
                {pendingTop}
                {featureList}
                {reviewBand}
                {runsBand}
              </div>
            )}
            {summary && (
              <div className="bsb" data-testid="brain-summary-lines">
                {on ? (
                  <>
                    {pendingTop}
                    <StackNav testId="stack-nav-how" label={t("brain.sk_how")} value={t("brain.sk_how_hint")} onClick={() => onNavigate?.("brain_how")} />
                    <StackNav testId="stack-nav-log" label={t("brain.sk_log")} value={lastWhen ?? t("brain.status_never")} onClick={() => onNavigate?.("brain_log")} />
                  </>
                ) : (
                  <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)" }}>{!aiEnabled ? t("brain.sk_ai_off") : t("brain.sk_off")}</p>
                )}
              </div>
            )}
          </SettingsCard>
          {summary && on && <StackNav testId="stack-nav-adv" label={t("brain.adv_title")} value={t("brain.sk_adv_hint")} onClick={() => onNavigate?.("brain_adv")} />}
        </>
      )}

      {!all && !summary && !on && (
        <p data-testid="brain-section-off" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)" }}>
          {t("brain.sk_off")}
        </p>
      )}

      {on && section === "how" && (
        <>
          <SettingsCard title={t("brain.sk_features")} icon={<IconBrain size={14} strokeWidth={2} />} testId="brain-features-card">
            {featureList}
          </SettingsCard>
          {usageCard}
          {workspaceId && <BrainFoldersCard folders={folders} reloadFolders={reload} workspaceId={workspaceId} onMethod={setMethodShown} />}
          {readCard}
        </>
      )}

      {on && section === "log" && (
        <SettingsCard title={t("brain.sk_log")} icon={<IconBrain size={14} strokeWidth={2} />} testId="brain-log-card">
          <div className="bsb">
            {pendingTop}
            {reviewBand}
            {runsBand}
          </div>
        </SettingsCard>
      )}

      {on && all && usageCard}
      {on && all && readCard}

      {on && (all || section === "advanced") && (
        <>
          {all && (
            <button type="button" className="btn btn--sm" style={{ alignSelf: "flex-start" }} aria-expanded={advanced} data-testid="brain-advanced-toggle" onClick={() => setAdvanced((o) => !o)}>
              {advanced ? "▾" : "▸"} {t("brain.adv_title")}
            </button>
          )}
          {/* 접혀도 마운트는 그대로 — 여닫기는 저장하지 않는다(W5). 고급 장(advanced)은 늘 펼쳐 있다. */}
          <div data-testid="brain-advanced" style={{ display: advanced || !all ? "flex" : "none", flexDirection: "column", gap: "var(--space-4)" }}>
            <div className="bsb__top">
              <label className="bsb__cap" title={t("brain.cap_hint")}>
                {t("brain.cap_label")}
                <input
                  type="number"
                  className="field"
                  min={0}
                  max={10000}
                  aria-label={t("brain.cap_label")}
                  data-testid="brain-cap"
                  value={capDraft ?? String(settings.brain_daily_call_cap)}
                  onChange={(e) => setCapDraft(e.target.value)}
                  onBlur={onCapBlur}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                  }}
                />
              </label>
            </div>
            {capZeroAsk && (
              <div role="alertdialog" data-testid="brain-cap-zero-confirm" style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
                <span style={{ fontSize: "var(--text-sm)", color: "var(--muted)" }}>{t("brain.cap_zero_confirm")}</span>
                <button type="button" className="btn btn--sm" data-testid="brain-cap-zero-yes" onClick={() => commitCap(0)}>
                  {t("brain.cap_zero_yes")}
                </button>
                <button type="button" className="btn btn--sm" data-testid="brain-cap-zero-no" onClick={() => { setCapZeroAsk(false); setCapDraft(null); }}>
                  {t("common.cancel")}
                </button>
              </div>
            )}
            {all && workspaceId && <BrainFoldersCard folders={folders} reloadFolders={reload} workspaceId={workspaceId} onMethod={setMethodShown} />}
            {workspaceId && <RolesCard key={rolesKey} workspaceId={workspaceId} folders={folders} reloadFolders={reload} aiEnabled={aiEnabled} builtin={{ settings, save }} onNavigate={onNavigate} history={{ runs, onUndo: undoRun }} />}
            <SettingsCard title={t("brain.instructions_title")} hint={t("brain.instructions_hint")} icon={<IconScroll size={14} strokeWidth={2} />} testId="brain-instructions-card">
              <InstructionsLock />
            </SettingsCard>
          </div>
        </>
      )}
    </>
  );
}
