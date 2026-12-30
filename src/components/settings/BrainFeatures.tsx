/**
 * 세컨드 브레인을 "기능"으로 보는 화면(PLAN-2026-12-14 W5) — 방법론·액션 편집 없이 고른다.
 * - 시작 창(좌우 2단)은 `BrainStart.tsx`(PLAN-2026-12-19 G1). 여기엔 켠 뒤의 두 조각만 남는다.
 * - `BrainFeatureList` = 켠 뒤 첫 화면의 "하는 일" 줄. 내장 정돈·보고서 = 간단한 스위치, 그 밖의 액션 = 「사용자 지정」 + 원래 편집기(고급)로.
 *   읽기만 한다 — 열고 닫는 것으로 저장하지 않는다(스위치·버튼을 누를 때만).
 * - `BrainReadFeatures` = 정돈이 아닌 읽기 기능(관련 기록 · 이어서 보기) — 예전 시작 창의 체크 둘이 옮겨 온 자리.
 */
import { useState } from "react";
import { t } from "../../i18n/t";
import { readResumeFolder, writeResumeFolder } from "../../lib/resumeFolder";
import type { AutomationGroup, Folder } from "../../lib/commands.gen";
import { triggerText } from "../brain/actionModel";
import { Toggle } from "./Toggle";
import type { BrainSettings } from "./useBrain";

const sub = { margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)", lineHeight: "var(--lh-ui)" } as const;

/** 보고서 액션 = 머리 단계가 내장 보고서, 정돈 = 내장 분류. 그 밖은 사용자 지정. */
const featureOf = (g: AutomationGroup): "tidy" | "report" | null => {
  const key = g.step_rows[0]?.builtin_key;
  return key === "tidy" || key === "report" ? key : null;
};

/**
 * 읽기 기능 둘 — 예전 시작 창의 "작성 중 관련 기록" · "최근 작업 이어서 보기"가 정돈이 아니라서 시작 창에서 빠지고 여기로 왔다(PLAN-2026-12-19 G1).
 * 관련 기록은 따로 고르는 값이 없어 설명만, 이어서 보기는 브리핑이 읽는 폴더를 고른다(`resumeFolder`, 설정 키 아님).
 */
export function BrainReadFeatures({ workspaceId, folders }: { workspaceId: string; folders: Folder[] }) {
  const [resumeFolder, setResumeFolder] = useState(() => readResumeFolder(workspaceId));
  const userFolders = folders.filter((f) => f.name.trim() && !f.auto_role);
  return (
    <div data-testid="brain-read-features" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
      <div>
        <div style={{ fontWeight: 600 }}>{t("brain.st_related")}</div>
        <p style={sub}>{t("brain.st_related_where")}</p>
        <p style={sub}>{t("brain.st_related_more")}</p>
      </div>
      <div>
        <div style={{ fontWeight: 600 }}>{t("brain.st_resume")}</div>
        <p style={sub}>{t("brain.st_resume_where")}</p>
        <label style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap", marginTop: "var(--space-2)" }}>
          <span style={sub}>{t("brain.st_resume_folder")}</span>
          <select
            className="field"
            data-testid="brain-resume-folder"
            value={resumeFolder}
            onChange={(e) => {
              setResumeFolder(e.target.value);
              writeResumeFolder(workspaceId, e.target.value);
            }}
          >
            <option value="">{t("brain.st_resume_later")}</option>
            {userFolders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}

/**
 * 첫 화면 "하는 일" — 액션(저장 그룹)마다 한 줄. 내장 정돈·보고서 = 스위치 + 다음 실행, 정돈이 '직접'이면 [자동 정돈 켜기].
 * 그 밖 = 「사용자 지정」 + [편집](고급 설정의 액션 카드). 검사 필요면 그 줄에 표시.
 */
export function BrainFeatureList({
  groups,
  folders,
  settings,
  busy,
  onToggle,
  onAutoTidy,
  onEdit,
}: {
  groups: AutomationGroup[] | null;
  folders: Folder[];
  settings: BrainSettings;
  busy: boolean;
  onToggle: (g: AutomationGroup, on: boolean) => void;
  onAutoTidy: () => void;
  onEdit: () => void;
}) {
  if (!groups) return null;
  const ctx = { folders, groups, settings, presetName: () => undefined };
  const row = { display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" as const, padding: "var(--space-2) 0" };
  return (
    <div data-testid="brain-features" style={{ display: "flex", flexDirection: "column" }}>
      {groups.length === 0 && <p style={sub}>{t("brain.ft_none")}</p>}
      {groups.map((g) => {
        const f = featureOf(g);
        const name = f === "tidy" ? t("brain.st_tidy") : f === "report" ? t("brain.st_report") : g.name;
        const held = f === "tidy" && g.enabled && g.trigger_kind === "manual";
        const state = !g.enabled ? t("brain.ft_off") : held ? t("brain.ft_tidy_held") : triggerText(g, ctx);
        return (
          <div key={g.id} style={row} data-testid="brain-feature" data-feature={f ?? "custom"}>
            <span style={{ fontWeight: 600 }}>{name}</span>
            {!f && <span className="chip chip--solid chip--strong" data-testid="brain-feature-custom">{t("brain.ft_custom")}</span>}
            <span style={{ ...sub, flex: 1, minWidth: 0 }}>
              {state}
              {g.passed === false && <span style={{ color: "var(--warn)" }}> · {t("brain.ft_needs_check")}</span>}
            </span>
            {held && (
              <button type="button" className="btn btn--sm" data-testid="brain-feature-auto-on" disabled={busy} onClick={onAutoTidy}>
                {t("tidyPreview.auto_on")}
              </button>
            )}
            {f ? (
              <Toggle checked={g.enabled} busy={busy} onChange={(on) => onToggle(g, on)} aria-label={name} data-testid={`brain-feature-toggle-${f}`} />
            ) : (
              <button type="button" className="btn btn--sm" data-testid="brain-feature-edit" onClick={onEdit}>
                {t("brain.ft_edit")}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
