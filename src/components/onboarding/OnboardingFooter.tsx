import React from "react";
import type { OnboardingScreen } from "../../stores/onboardingSession";
import { t } from "../../i18n/t";
import { IconArrowLeft } from "../icons";

const backLinkStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  background: "none",
  border: "none",
  padding: 0,
  color: "var(--muted)",
  fontSize: "var(--text-sm)",
  fontWeight: 400,
  cursor: "pointer",
};

/** 설정 쪽의 주 버튼 — 라벨·활성·테스트 id 는 쪽마다 다르고(셸이 정한다), 자리와 모양은 같다. */
export interface FooterPrimary {
  label: string;
  disabled?: boolean;
  testId?: string;
  onClick: () => void;
}

/**
 * 모달 꼬리 — 화면/설정 쪽마다 뒤로·건너뛰기·주 버튼. 첫 화면은 꼬리가 없으므로 wizard 가 이걸 아예 안 그린다.
 * 동작은 전부 콜백으로 받는다(상태·저장은 wizard/onboardingFlow 몫). `busy` 동안(저장·채택·마무리가 도는 중)에는
 * 이동 버튼이 전부 잠긴다 — 끝나기 전에 뒤로/건너뛰기를 눌러 저장이 끝난 뒤 엉뚱한 쪽으로 끌려가는 일을 막는다.
 */
export function OnboardingFooter({
  screen,
  setupPage,
  busy,
  primary,
  onScreen,
  onBack,
  onSkip,
  onFinish,
}: {
  screen: OnboardingScreen;
  setupPage: number;
  busy: boolean;
  /** 설정 쪽의 주 버튼 */
  primary: FooterPrimary;
  onScreen: (s: OnboardingScreen) => void;
  onBack: () => void;
  onSkip: () => void;
  onFinish: () => void;
}) {
  const content =
    screen === "setup" ? (
      <>
        <button type="button" style={backLinkStyle} disabled={busy} onClick={onBack}>
          <IconArrowLeft size={14} />
          {setupPage === 1 ? t("onboarding.to_first") : t("onboarding.back")}
        </button>
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
          {/* 건너뛰기는 쪽마다 주 행동 바로 옆 같은 자리 — 이 쪽의 초안을 버리고 다음 쪽으로(5쪽은 요약 화면으로). */}
          <button type="button" className="btn" disabled={busy} onClick={onSkip} data-testid="onboarding-setup-skip">
            {t("onboarding.setup_skip")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || primary.disabled}
            onClick={primary.onClick}
            data-testid={primary.testId}
          >
            {primary.label}
          </button>
        </div>
      </>
    ) : screen === "import" ? (
      <button type="button" style={backLinkStyle} disabled={busy} onClick={() => onScreen("first")} data-testid="onboarding-import-back">
        <IconArrowLeft size={14} />
        {t("onboarding.to_first")}
      </button>
    ) : screen === "done" ? (
      <>
        <button type="button" style={backLinkStyle} disabled={busy} onClick={() => onScreen("setup")}>
          <IconArrowLeft size={14} />
          {t("onboarding.back")}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={onFinish}
          data-testid="onboarding-done-start"
        >
          {t("onboarding.setup_connect_finish")}
        </button>
      </>
    ) : null;

  return content ? <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>{content}</div> : null;
}
