import { useEffect, useState, type ReactNode } from "react";
import { callSilent } from "../../lib/invoke";
import { copyWithNotice } from "../../lib/clipboard";
import type { ShellInstallInfoOutput, SyncStatusOutput } from "../../lib/commands.gen";
import { openExternalUrl } from "../../lib/urls";
import { isLoopback } from "../../lib/syncAddr";
import "../../i18n/lazyNamespaces";
import { t } from "../../i18n/t";
import { IconLink } from "../icons";
import { Badge } from "./Badge";
import { Banner } from "./Banner";
import { SettingsCard } from "./SettingsCard";
import { QrBox } from "./QrBox";
import { CopyRow } from "./CopyRow";

const TAILSCALE_DOWNLOAD_URL = "https://tailscale.com/download";
const mutedXs = { fontSize: "var(--text-xs)", color: "var(--muted)", lineHeight: 1.6 } as const;
const summaryStyle = { cursor: "pointer", fontWeight: 600, userSelect: "none" } as const;

/**
 * 설정 > 동기화 — "폰 연결하기" 카드 하나. QR 은 하나(`status.qr_svg` = PC 의 /connect 안내 페이지 주소): 폰 카메라로 스캔하면
 * 안내 페이지에서 앱 설치 · 앱으로 열기 · 브라우저로 열기를 고른다. 서버 상태·포트·토큰 같은 서버 컨트롤은 SyncSection 이 쥐고 있어
 * `children`(고급 접이식 안)으로 받는다 — 이 컴포넌트는 폰 연결 안내만 맡는다.
 * 토큰이 든 주소(QR·접속 URL·설치 주소)는 로그·진단에 남기지 않는다. APK 메타(`shell_install_info`)는 번들에 APK 가 있을 때만 available.
 */
export function PhoneConnectCard({ status, children }: { status: SyncStatusOutput; children?: ReactNode }) {
  const [info, setInfo] = useState<ShellInstallInfoOutput | null>(null);
  useEffect(() => {
    let alive = true;
    // 조용한 조회 — 실패하면 APK 없음으로 본다(토스트 불필요). 로그는 callSilent 가 남긴다.
    void (async () => {
      let r: ShellInstallInfoOutput | null = null;
      try {
        r = (await callSilent<ShellInstallInfoOutput>("shell_install_info")) ?? null;
      } catch {
        // callSilent 가 이미 진단 로그에 남겼다.
      }
      if (alive) setInfo(r);
    })();
    return () => {
      alive = false;
    };
  }, [status.url]);

  const apk = !!info?.available;
  const loopback = isLoopback(status.bound_addr);
  const qr = status.running && !loopback && status.qr_svg ? status.qr_svg : null;
  return (
    <SettingsCard
      title={t("phoneInstall.title")}
      icon={<IconLink size={14} strokeWidth={2} />}
      testId="phone-install-card"
      badge={apk ? <Badge>{t("phoneInstall.version", { version: info?.version_name ?? "" })}</Badge> : undefined}
    >
      <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-4)", alignItems: "flex-start" }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <ol data-testid="phone-install-steps" aria-label={t("phoneInstall.steps_title")} style={{ ...mutedXs, margin: 0, paddingLeft: "var(--space-6)" }}>
            <li>
              {t("phoneInstall.step1")}{" "}
              <button type="button" className="btn-link" onClick={() => void openExternalUrl(TAILSCALE_DOWNLOAD_URL)} data-testid="phone-install-tailscale-link">
                {t("phoneInstall.tailscale_link")}
              </button>
            </li>
            <li data-testid="phone-install-step2">{t(apk ? "phoneInstall.step2_apk" : "phoneInstall.step2_web")}</li>
          </ol>
          {loopback && status.running && (
            <div data-testid="phone-install-loopback" style={{ marginTop: "var(--space-3)" }}>
              <Banner tone="warn">{t("phoneInstall.loopback")}</Banner>
            </div>
          )}
          {!status.running && <div style={{ ...mutedXs, marginTop: "var(--space-3)" }}>{t("phoneInstall.off")}</div>}
          {apk && (
            <details data-testid="phone-install-trouble" style={{ marginTop: "var(--space-3)", ...mutedXs }}>
              <summary style={{ ...summaryStyle, color: "var(--accent)" }}>{t("phoneInstall.trouble_title")}</summary>
              <ul style={{ margin: "var(--space-2) 0 0", paddingLeft: "var(--space-6)" }}>
                <li>{t("phoneInstall.trouble_browser")}</li>
                <li>{t("phoneInstall.trouble_protect")}</li>
                <li>{t("phoneInstall.trouble_unknown")}</li>
                <li>{t("phoneInstall.trouble_url")}</li>
                <li>{t("phoneInstall.trouble_nolink")}</li>
              </ul>
            </details>
          )}
        </div>
        {qr && (
          <div style={{ flex: "none" }} data-testid="phone-install-qr">
            <QrBox svg={qr} />
          </div>
        )}
      </div>
      <details data-testid="phone-install-advanced" style={{ marginTop: "var(--space-4)", ...mutedXs }}>
        <summary style={summaryStyle}>{t("phoneInstall.advanced_title")}</summary>
        <div style={{ marginTop: "var(--space-2)" }}>
          {children}
          {apk && info?.sha256 && (
            <div title={info.sha256} data-testid="phone-install-sha" style={{ fontFamily: "monospace", padding: "var(--space-2) 0" }}>
              {t("phoneInstall.sha", { sha: info.sha256.slice(0, 12) })}
            </div>
          )}
          {apk && info?.install_url && (
            <CopyRow
              label={t("phoneInstall.url_label")}
              value={info.install_url}
              testId="phone-install-url"
              onCopy={() => copyWithNotice(info.install_url!, t("settings.sync_value_copied", { label: t("phoneInstall.url_label") }))}
            />
          )}
        </div>
      </details>
    </SettingsCard>
  );
}
