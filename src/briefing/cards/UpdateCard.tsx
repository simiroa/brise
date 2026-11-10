import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { t } from "../../i18n/t";
import { isTauri } from "../../lib/env";
import { parseReleaseNotes } from "../../lib/releaseNotes";
import { useSettingsStore } from "../../stores/settings";
import { useUpdateStatus } from "../../components/settings/updateStatus";
import { CardShell } from "./CardShell";

/**
 * 업데이트 구역(PLAN-2026-11-08-brief-window-design-feedback G1·§8.5). 둘 중 하나만 그린다, 둘 다 아니면 칸째 없음.
 *  ⓐ 새 버전이 있으면 "새 버전 x.y" + [설치] — 설정 제품 카드와 같은 관문(`useUpdateStatus.install`, 두 번째 구현 없음).
 *  ⓑ 업데이트 직후 첫 표시면 "이번 버전에서 바뀐 것"(설치 직전에 저장한 notes) + [확인] 으로 비운다.
 * 저장된 버전이 현재 앱 버전과 다르면 낡은 값이라 표시 없이 비운다. Tauri 밖(테스트·동기화 웹)에서는 아무것도 하지 않는다.
 */
export function UpdateCard() {
  const tauri = isTauri();
  const [appVersion, setAppVersion] = useState("");
  const pendingRaw = useSettingsStore((s) => s.releaseNotesPending);
  const setPending = useSettingsStore((s) => s.setReleaseNotesPending);
  const updateCheckAuto = useSettingsStore((s) => s.updateCheckAuto);
  const phase = useUpdateStatus((s) => s.phase);
  const version = useUpdateStatus((s) => s.version);
  const probe = useUpdateStatus((s) => s.probe);
  const install = useUpdateStatus((s) => s.install);

  useEffect(() => {
    if (!tauri) return;
    // silent-ok: 버전을 못 읽으면 ⓑ 구역만 안 뜬다.
    void getVersion().then(setAppVersion).catch(() => {});
  }, [tauri]);
  // 브리프 창은 본 창의 부팅 확인과 상태를 나누지 않는다 — 처음 한 번 스스로 무음 확인(자동 확인이 꺼져 있으면 안 한다).
  useEffect(() => {
    if (tauri && updateCheckAuto && useUpdateStatus.getState().phase === "idle") void probe();
  }, [tauri, updateCheckAuto, probe]);

  const pending = parseReleaseNotes(pendingRaw);
  const stale = Boolean(pendingRaw) && (!pending || (appVersion !== "" && pending.version !== appVersion));
  useEffect(() => {
    if (stale) void setPending(""); // 낡거나 손상된 값 — 표시 없이 비운다
  }, [stale, setPending]);

  if (!tauri) return null;
  const showNotes = pending !== null && appVersion !== "" && pending.version === appVersion;
  const showNew = phase === "available" || phase === "installing";
  if (!showNotes && !showNew) return null;

  return (
    <CardShell testId="brf-update" className="brf-update" title={t("briefing.update_title")}>
      {showNew && (
        <div className="brf-update-row" data-testid="brf-update-new">
          <span className="brf-update-line">{t("briefing.update_new_version", { version: version ?? "" })}</span>
          <button type="button" className="btn btn--sm btn-primary" data-testid="brf-update-install" disabled={phase === "installing"} onClick={() => void install()}>
            {t(phase === "installing" ? "briefing.update_installing" : "briefing.update_install")}
          </button>
        </div>
      )}
      {showNotes && pending && (
        <section className="brf-update-notes" data-testid="brf-update-notes">
          <div className="brf-agenda-sub">
            <span>{t("briefing.update_notes_title")}</span>
            <button type="button" className="brf-link-btn" data-testid="brf-update-ack" onClick={() => void setPending("")}>
              {t("briefing.update_notes_ok")}
            </button>
          </div>
          <div className="brf-update-body">{pending.notes}</div>
        </section>
      )}
    </CardShell>
  );
}
