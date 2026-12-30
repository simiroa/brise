import { t } from "../i18n/t";
import { useWorkspacesStore } from "../stores/workspaces";
import type { QueueStatus } from "./syncQueue";

/**
 * 상태줄(32px, 목업 `renderStatus()`): 왼쪽 = 지금 노트북 이름, 오른쪽 = 연결.
 * 평소엔 숨 쉬는 점 하나(글자 없음) · 보낼 것이 있으면 ↑n · 끊겼을 때만 글자로 또렷하게("PC 연결 안 됨 · 대기 n").
 * 누르면 연결 화면. 점은 작아도 누르는 자리는 44px 이상(목업 원칙).
 * `status === null`(셸 없음) 이면 연결 정보가 없으니 점만 idle 톤으로 둔다.
 */
export function MobileStatusBar({ status, onOpenSync }: { status: QueueStatus | null; onOpenSync: () => void }) {
  // = 노트북 (내부 식별자: useWorkspacesStore / active_workspace_id)
  const notebook = useWorkspacesStore((s) => s.workspaces.find((w) => w.id === s.activeId)?.name ?? "");
  const off = status?.reachable === false || status?.lastError === "auth";
  const n = status ? status.pending + status.stuck : 0;
  const tone = off ? "warn" : status?.reachable === true ? "live" : "idle";
  const label = status?.reachable == null ? t("mobile.sync_checking") : off ? t("mobile.status_pc_off") : t("mobile.status_pc_on");
  return (
    <div className="mobile-status">
      <span className="mobile-status-name">
        <b>{notebook}</b>
      </span>
      <button
        type="button"
        className="mobile-status-conn"
        data-off={off || undefined}
        aria-label={`${label}${n ? ` · ${t("mobile.status_pending_aria", { n })}` : ""} — ${t("mobile.status_open_sync")}`}
        onClick={onOpenSync}
      >
        <span className="mobile-dot" data-tone={tone} />
        {off ? (
          <>
            {t("mobile.status_pc_off")}
            {n ? ` · ${t("mobile.status_pending", { n })}` : ""}
          </>
        ) : (
          n > 0 && <span className="mobile-status-q">↑{n}</span>
        )}
      </button>
    </div>
  );
}
