import { useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { ModalShell } from "../ModalShell";
import { useSettingsStore } from "../../stores/settings";
import { useWorkspacesStore } from "../../stores/workspaces";
import { useOnboardingSession } from "../../stores/onboardingSession";
import { OnboardingImportStep } from "./OnboardingImportStep";
import { OnboardingDataStep } from "./OnboardingDataStep";
import { OnboardingRegionStep } from "./OnboardingRegionStep";
import { OnboardingAiStep } from "./OnboardingAiStep";
import { OnboardingConnectStep, ConnectQr } from "./OnboardingConnectStep";
import { DataArt, RegionArt, AiArt, ConnectArt, ImportArt } from "./OnboardingArt";
import { OnboardingFirstScreen } from "./OnboardingFirstScreen";
import { OnboardingThemePage } from "./OnboardingThemePage";
import { OnboardingDoneScreen } from "./OnboardingDoneScreen";
import { OnboardingFooter, type FooterPrimary } from "./OnboardingFooter";
import {
  commitNotebookName,
  commitPage,
  completeAfterImport,
  discardPage,
  finishOnboarding,
  resolveNotebookName,
  settleAi,
} from "./onboardingFlow";
import "./onboarding.css";
import { t } from "../../i18n/t";

// 테마 → 데이터 관리 → 지역 → AI → 기기 연결 (PLAN-2026-09-28-onboarding-rebuild.md §6).
const SETUP_PAGE_COUNT = 5;
// 오너 2026-09-29: 창 전체 페이지(안 C)는 빈 공간이 너무 많았다 — 큰 모달로 되돌린다.
const WIZARD_WIDTH = 960;
// 높이 고정(오너 2026-09-29) — 쪽마다 창이 출렁이지 않게. 각 쪽 내용은 이 안에서 스크롤 없이 들어가게 짠다.
// 560 = 목업 정렬(2026-09-29) 뒤 실측: 가장 큰 쪽은 기기 연결(QR 카드) 본문 약 380, 요약 약 337, AI 약 300
// (1.25배 캡처 기준 CSS px). 본문 = 560 − 머리 65 − 꼬리 64 − 패딩 36 − 테두리 ≈ 424 라 스크롤 없이 든다.
// 첫 구현 추정치 600 은 위아래가 과하게 남았다. 더 작은 쪽은 본문 안에서 세로 가운데
// (onboarding.css .ob-setup-row / .ob-first / .ob-done) — 위쪽만 무거워 보이지 않게.
const WIZARD_HEIGHT = 560;

/**
 * 첫 실행 온보딩 — 큰 모달(PLAN-2026-09-28). App.tsx 가 표시 여부를 정한다
 * (useOnboardingSession.dismissed + onboardingCompleted). 이동 상태는 스토어에 있다 — 언어를 바꾸면
 * `.app`(key={uiLang}) 이 리마운트되어 컴포넌트 state 가 날아가기 때문(stores/onboardingSession.ts).
 *
 * 여기는 셸/조율만 맡는다: 화면 전환 · 머리 진행 표시 · 이동 잠금(busy). 쪽의 입력(초안)과 확정값은 세션 스토어에 있고
 * (stores/onboardingSession.ts 의 초안/확정 계약), 확정·폐기·마무리의 저장 순서는 onboardingFlow.ts 다.
 */
export function OnboardingWizard() {
  const onboardingCompleted = useSettingsStore((s) => s.onboardingCompleted);
  // 값은 안 쓰지만 구독은 유지한다 — 언어가 바뀌면 이 컴포넌트가 다시 그려져야 아래 t() 호출들(쪽 이름·이름 제안)이 갱신된다.
  useSettingsStore((s) => s.uiLang);
  const notebookNameLive = useWorkspacesStore((s) => s.workspaces.find((w) => w.id === s.activeId)?.name ?? ""); // = 노트북

  const {
    dismissed,
    screen,
    setupPage,
    notebookDraft,
    nameIdeaIdx,
    nameShuffled,
    pendingDataPath,
    regionDraft,
    confirmedRegion,
    aiAdopted,
    connect,
    dismiss,
    setScreen,
    setSetupPage,
    setNotebookDraft,
    shuffleNameIdea,
  } = useOnboardingSession(
    // 필요한 필드만 얕게 비교해 구독한다 — 전체를 구독하면 지역 검색어 한 글자마다 위저드와 숨은 다섯 쪽이 다시 그려진다.
    useShallow((st) => ({
      dismissed: st.dismissed,
      screen: st.screen,
      setupPage: st.setupPage,
      notebookDraft: st.notebookDraft,
      nameIdeaIdx: st.nameIdeaIdx,
      nameShuffled: st.nameShuffled,
      pendingDataPath: st.pendingDataPath,
      regionDraft: st.regionDraft,
      confirmedRegion: st.confirmedRegion,
      aiAdopted: st.aiAdopted,
      connect: st.connect,
      dismiss: st.dismiss,
      setScreen: st.setScreen,
      setSetupPage: st.setSetupPage,
      setNotebookDraft: st.setNotebookDraft,
      shuffleNameIdea: st.shuffleNameIdea,
    })),
  );

  // AI 쪽(4/5) 연결 테스트가 성공한 동안만 채워진다 — 비어 있지 않으면 셸의 주 버튼이
  // "이 연결로 켜고 다음"으로 바뀌어 이 함수를 부른다(오너 2026-09-29, OnboardingAiStep.tsx 참고).
  const [aiAdopt, setAiAdopt] = useState<(() => Promise<boolean>) | null>(null);

  // 이동 잠금 — 저장·채택·마무리가 도는 동안 뒤로/건너뛰기/다음/X 가 전부 막힌다. 끝나기 전에 다른 쪽으로
  // 가면 저장이 끝난 뒤 `setSetupPage` 가 사용자를 엉뚱한 쪽으로 끌고 가던 문제(검토 2026-10-28)의 한 곳 해결.
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const holdBusyRef = useRef(false); // 재시작이 창을 대신할 때는 잠금을 풀지 않는다
  const guarded = async (fn: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await fn();
    } finally {
      if (!holdBusyRef.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  if (onboardingCompleted || dismissed) return null;

  const { notebookName, hasOwnName } = resolveNotebookName({
    ideas: t("onboarding.notebook_name_ideas").split("|").filter(Boolean),
    ideaIdx: nameIdeaIdx,
    live: notebookNameLive,
    draft: notebookDraft,
    shuffled: nameShuffled,
  });

  // 바로 시작하기 / 요약 화면의 마지막 — 저장 순서(새 노트 초안 · 저장 위치 이동 D4)는 onboardingFlow.finishOnboarding.
  const runFinish = async () => {
    const result = await finishOnboarding();
    if (result === "restarting") holdBusyRef.current = true; // 재시작이 이 창을 대신할 것 — 더 이상 로컬 state 를 바꾸지 않는다.
  };

  // 첫 화면의 세 경로 모두 노트북 이름을 먼저 확정한다 — 이름 저장이 실패하면 첫 화면에 남는다.
  const goFrom = (next: () => Promise<void> | void) =>
    void guarded(async () => {
      if (await commitNotebookName(notebookName)) await next();
    });

  const advance = () => {
    if (setupPage < SETUP_PAGE_COUNT) setSetupPage(setupPage + 1);
    else setScreen("done");
  };

  // "다음/확인" — 이 쪽의 초안을 확정하고(실패하면 이 쪽에 머문다) 넘어간다. 4쪽은 테스트가 통과해 채택 함수가
  // 준비돼 있으면 그걸 먼저 부르고, 켜졌을 때만 간다.
  const goNext = () =>
    void guarded(async () => {
      const ok = setupPage === 4 && aiAdopt ? await aiAdopt() : await commitPage(setupPage);
      if (ok) advance();
    });

  // "건너뛰기" — 이 쪽의 초안을 버리고(설정에는 아무것도 하지 않는다) 넘어간다. 5쪽은 요약 화면으로 간다.
  const skip = () =>
    void guarded(async () => {
      await discardPage(setupPage);
      advance();
    });

  const back = () => (setupPage === 1 ? setScreen("first") : setSetupPage(setupPage - 1));

  // X — 채택하지 않은 AI 테스트 흔적은 되돌리고 닫는다(나머지 초안은 확정된 적이 없으니 저장된 것도 없다).
  const close = () => {
    void settleAi();
    dismiss();
  };

  const pageNames = [
    t("onboarding.setup_page_space"),
    t("onboarding.setup_page_data"),
    t("onboarding.setup_page_region"),
    t("onboarding.setup_page_ai"),
    t("onboarding.setup_page_connect"),
  ];

  const titleText = screen === "setup" || screen === "done" ? t("onboarding.setup_title") : t("onboarding.title");
  const progress =
    screen === "setup" ? (
      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flex: "none" }}>
        <span style={{ fontSize: "var(--text-sm)", fontWeight: 400, color: "var(--muted)", whiteSpace: "nowrap" }}>
          {t("onboarding.setup_step_label", { n: setupPage, name: pageNames[setupPage - 1] })}
        </span>
        <div style={{ display: "flex", gap: 6 }}>
          {Array.from({ length: SETUP_PAGE_COUNT }).map((_, i) => (
            <div
              key={i}
              aria-hidden="true"
              style={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                background: i + 1 === setupPage ? "var(--accent)" : "var(--divider)",
              }}
            />
          ))}
        </div>
      </div>
    ) : null;
  const title = progress ? (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", gap: "var(--space-4)" }}>
      <span>{titleText}</span>
      {progress}
    </div>
  ) : (
    titleText
  );

  const primary: FooterPrimary = (() => {
    const base = { onClick: goNext };
    switch (setupPage) {
      case 1:
        return { ...base, label: t("onboarding.next") };
      case 2:
        return { ...base, label: t("onboarding.next"), testId: "onboarding-setup-page2-next" };
      case 3:
        return { ...base, label: t("onboarding.setup_region_confirm"), disabled: !regionDraft, testId: "onboarding-setup-page3-confirm" };
      case 4:
        return { ...base, label: aiAdopt ? t("onboarding.aistep_adopt_next") : t("onboarding.next"), testId: "onboarding-setup-page4-next" };
      default:
        return { ...base, label: t("onboarding.next"), testId: "onboarding-setup-page5-next" };
    }
  })();

  const footer =
    screen === "first" ? undefined : (
      <OnboardingFooter
        screen={screen}
        setupPage={setupPage}
        busy={busy}
        primary={primary}
        onScreen={setScreen}
        onBack={back}
        onSkip={skip}
        onFinish={() => void guarded(runFinish)}
      />
    );

  return (
    <ModalShell
      title={title}
      ariaLabel={titleText}
      onClose={close}
      busy={busy}
      width={WIZARD_WIDTH}
      height={WIZARD_HEIGHT}
      footer={footer}
      dismissible={false}
    >
      <>
          {screen === "first" && (
            <OnboardingFirstScreen
              notebookName={notebookName}
              notebookNameLive={notebookNameLive}
              hasOwnName={hasOwnName}
              starting={busy}
              onNameChange={setNotebookDraft}
              onShuffleName={shuffleNameIdea}
              onKeepName={() => setNotebookDraft(notebookNameLive)}
              // 확정된 새 저장 위치가 있으면 "시작"이 복사 + 재시작이다 — 안내가 있는 요약 화면을 거친다.
              onStartBlank={() => goFrom(pendingDataPath ? () => setScreen("done") : runFinish)}
              onImport={() => goFrom(() => setScreen("import"))}
              onSetup={() =>
                goFrom(() => {
                  setSetupPage(1);
                  setScreen("setup");
                })
              }
            />
          )}

          {screen === "import" && (
            // 가져오기도 설정 쪽과 같은 2단(왼쪽 그림 / 오른쪽 끌어다 놓기·파일 선택) — 모달 크기가 고정된다.
            // 파일 선택을 취소해도 이 화면에 남는다(끌어다 놓기로 다시 시도할 수 있게). 첫 화면은 하단 "처음으로".
            <div className="ob-setup-row">
              <div className="ob-setup-art ob-import-left">
                <div>
                  <h2 className="ob-title ob-title--hero">{t("onboarding.import_heading")}</h2>
                  <p className="ob-sub">{t("onboarding.import_desc")}</p>
                </div>
                <ImportArt />
              </div>
              <div className="ob-setup-fields">
                <OnboardingImportStep
                  // 가져오기가 도는 중에 이전/X 로 떠났으면 그 뒤에 도착한 성공이 온보딩을 닫지 않는다.
                  onImported={() => {
                    const st = useOnboardingSession.getState();
                    if (!st.dismissed && st.screen === "import") void completeAfterImport();
                  }}
                  onCancel={() => {}}
                />
              </div>
            </div>
          )}

          {screen === "setup" && (
            <>
              {/* 입력 쪽은 전부 마운트된 채 hidden 으로 가려 초안을 지킨다. 그림은 보이는 쪽만 마운트 —
                  숨은 채 재생이 끝나버리지 않고, 쪽에 들어올 때마다 장면이 처음부터 돈다. */}
              <OnboardingThemePage active={setupPage === 1} />

              <div className="ob-setup-row" hidden={setupPage !== 2}>
                <div className="ob-setup-art">{setupPage === 2 && <DataArt />}</div>
                <div className="ob-setup-fields">
                  <OnboardingDataStep />
                </div>
              </div>

              <div className="ob-setup-row" hidden={setupPage !== 3}>
                <div className="ob-setup-art">{setupPage === 3 && <RegionArt />}</div>
                <div className="ob-setup-fields">
                  <OnboardingRegionStep />
                </div>
              </div>

              <div className="ob-setup-row" hidden={setupPage !== 4}>
                {/* AI 그림은 자체 카드(테두리·빔)가 이미 둥근 패널이다 — 한 겹 더 두르지 않는다. */}
                <div className="ob-setup-art">{setupPage === 4 && <AiArt />}</div>
                <div className="ob-setup-fields">
                  {/* setAiAdopt(fn) 로 바로 넘기면 안 된다 — useState 세터에 함수를 넘기면 React 가
                      "updater 함수"로 해석해 fn(prevState) 를 불러 그 반환값을 저장한다(값이 아니라
                      함수를 들고 있어야 하는 경우의 고전적 함정). () => fn 으로 감싸 fn 자체를 저장한다. */}
                  <OnboardingAiStep onAdoptReady={(fn) => setAiAdopt(() => fn)} />
                </div>
              </div>

              <div className="ob-setup-row" hidden={setupPage !== 5}>
                <div className="ob-setup-art">
                  <div className="ob-panel">
                    {setupPage === 5 && (connect.qrSvg ? <ConnectQr svg={connect.qrSvg} /> : <ConnectArt />)}
                  </div>
                </div>
                <div className="ob-setup-fields">
                  <OnboardingConnectStep />
                </div>
              </div>
            </>
          )}

          {screen === "done" && (
            <OnboardingDoneScreen
              confirmedRegion={confirmedRegion}
              aiAdopted={aiAdopted}
              connectEnabled={connect.enabled}
              pendingDataPath={pendingDataPath}
            />
          )}
      </>
    </ModalShell>
  );
}
