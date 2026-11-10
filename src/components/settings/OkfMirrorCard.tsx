import { useEffect, useState } from "react";
import { call, callSilent, emitNotice } from "../../lib/invoke";
import { reportFallback } from "../../lib/diag";
import { t } from "../../i18n/t";
import { IconFolderOpen } from "../icons";
import { SettingsCard } from "./SettingsCard";
import { SettingsRow } from "./SettingsRow";
import { Toggle } from "./Toggle";
import { linkBtn } from "./shared";

type SettingsAll = { settings: Record<string, unknown> };
type WorkspaceList = { workspaces: { id: string; name: string }[]; active_id: string };

/** 기본 위치의 폴더 이름 — 파일 시스템 금지 문자를 빼고 id 앞 8자를 붙인다(이름이 같은 노트북이 서로의 파일을 지우지 않게). */
export function mirrorFolderName(name: string, id: string): string {
  const safe = name.replace(/[\\/:*?"<>|]/g, "_").replace(/[. ]+$/, "").trim();
  const short = id.slice(0, 8);
  return safe ? `${safe}-${short}` : short;
}

/**
 * 파일로도 보관(OKF 미러, 지식 봉투 K5) — 이 노트북을 폴더에 마크다운으로 계속 복사한다(앱 → 디스크 한 방향, 3초 모아 쓰기).
 * 켜면 `문서/Brise/<노트북>` 에 바로 쓴다. 노트북 키 `okf_mirror_path`(빈 문자열 = 끔).
 * 미러 안 `_inbox/` 의 .md 만 받은편지함 노트로 들어온다(knowledge_drop 과 같은 관문). 그 밖의 바깥 편집은 다음 쓰기에서 덮인다.
 */
export function OkfMirrorCard() {
  const [path, setPath] = useState("");

  useEffect(() => {
    let alive = true;
    void callSilent<SettingsAll>("settings_get_all", {})
      .then((r) => {
        if (!alive || !r) return;
        setPath(typeof r.settings.okf_mirror_path === "string" ? r.settings.okf_mirror_path : "");
      })
      .catch(() => {
        // silent-ok: callSilent 가 진단을 남겼다 — 꺼진 것으로 보인다.
      });
    return () => {
      alive = false;
    };
  }, []);

  const savePath = async (next: string) => {
    try {
      await call("settings_set", { entries: { okf_mirror_path: next } });
      setPath(next);
    } catch {
      // call() 이 토스트를 띄웠다 — 화면 값은 바꾸지 않는다.
    }
  };

  const pick = async () => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const dest = await open({ directory: true, multiple: false });
      if (dest && !Array.isArray(dest)) await savePath(dest);
    } catch {
      // silent-ok: 다이얼로그는 Tauri 밖에서 없다.
    }
  };

  const enable = async () => {
    let dest: string;
    try {
      const { workspaces, active_id } = await callSilent<WorkspaceList>("workspace_list");
      const name = workspaces.find((w) => w.id === active_id)?.name ?? "";
      const { documentDir, join } = await import("@tauri-apps/api/path");
      dest = await join(await documentDir(), "Brise", mirrorFolderName(name, active_id));
    } catch (e) {
      // 문서 폴더를 못 찾으면 직접 고르게 한다.
      reportFallback("mirror", "default_dir_unavailable", String(e));
      await pick();
      return;
    }
    await savePath(dest);
  };

  const reveal = async () => {
    try {
      const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
      await revealItemInDir(path);
    } catch (e) {
      // 첫 쓰기(3초 뒤) 전이거나 폴더가 지워졌다.
      reportFallback("mirror", "reveal_failed", String(e));
      emitNotice(t("settings.okf_mirror_not_ready"));
    }
  };

  return (
    <SettingsCard title={t("settings.okf_mirror_title")} icon={<IconFolderOpen size={14} strokeWidth={2} />} testId="settings-okf-mirror">
      <SettingsRow
        anchor="okf_mirror_path"
        label={t("settings.okf_mirror_toggle")}
        hint={t("settings.okf_mirror_hint")}
        control={
          <Toggle
            checked={!!path}
            onChange={(next) => void (next ? enable() : savePath(""))}
            aria-label={t("settings.okf_mirror_toggle")}
            data-testid="okf-mirror-toggle"
          />
        }
      />
      {path ? (
        <>
          <p style={{ margin: "var(--space-2) 0 0", fontSize: "var(--text-sm)", color: "var(--muted)", overflowWrap: "anywhere" }} data-testid="okf-mirror-path">
            {path}
          </p>
          <p style={{ margin: "var(--space-1) 0 0", fontSize: "var(--text-sm)", color: "var(--muted)" }}>{t("settings.okf_mirror_oneway")}</p>
          <div style={{ display: "flex", gap: "var(--space-3)", marginTop: "var(--space-2)" }}>
            <button type="button" style={linkBtn} onClick={() => void reveal()} data-testid="okf-mirror-open">
              {t("settings.okf_mirror_open")}
            </button>
            <button type="button" style={linkBtn} onClick={() => void pick()} data-testid="okf-mirror-pick">
              {t("settings.okf_mirror_pick")}
            </button>
          </div>
        </>
      ) : null}
    </SettingsCard>
  );
}
