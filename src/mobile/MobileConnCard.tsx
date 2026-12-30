import { t } from "../i18n/t";
import { syncAgoOf } from "./syncAgo";
import { queueFlush, type QueueStatus } from "./syncQueue";

function lastSeen(ts: number): string {
  if (!ts) return t("mobile.sync_never");
  const d = new Date(ts);
  return t("mobile.sync_last_seen", { time: `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}` });
}

/**
 * PC 연결 상태 한 장 — 연결 화면(`MobileSyncScreen`)과 설정 탭(`MobileSettings`) 첫 구역이 같은 컴포넌트를 쓴다.
 */
export function MobileConnCard({ status, noShell }: { status: QueueStatus | null; noShell: boolean }) {
  if (noShell) {
    return (
      <div className="mobile-conn" data-testid="mobile-conn-card">
        <span className="mobile-dot" data-tone="live" />
        <span className="mobile-row-title">
          <span>{t("mobile.sync_browser_mode")}</span>
          <small>{t("mobile.sync_browser_sub")}</small>
        </span>
      </div>
    );
  }
  const auth = status?.lastError === "auth";
  const off = auth || status?.reachable === false;
  const label = !status ? t("mobile.sync_checking")
    : !status.hasConn ? t("mobile.sync_setup_needed")
    : status.lastError === "device_changed" ? t("mobile.sync_device_changed")
    : auth ? t("mobile.queue_err_auth")
    : status.reachable == null ? t("mobile.sync_checking")
    : off ? t("mobile.status_pc_off_long") : t("mobile.status_pc_on");
  const canFlush = !!status?.hasConn;
  return (
    <div className="mobile-conn" data-testid="mobile-conn-card" data-off={off || undefined}>
      <span className="mobile-dot" data-tone={off ? "warn" : status?.reachable ? "live" : "idle"} />
      <span className="mobile-row-title">
        <span>{label}</span>
        <small>{off ? lastSeen(status?.lastOkAt ?? 0) : syncAgoOf(status?.lastOkAt ?? 0)}</small>
      </span>
      <button type="button" className="mobile-btn" data-primary={(!off && canFlush) || undefined} onClick={() => void queueFlush()} disabled={!canFlush}>
        {off ? t("mobile.sync_reconnect") : t("mobile.sync_now")}
      </button>
    </div>
  );
}
