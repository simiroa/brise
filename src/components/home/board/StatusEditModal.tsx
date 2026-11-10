/**
 * 칸반 열 편집 모달 — 열 이름을 눌러 연다. 이름·색·종류를 고친다.
 * 종류(GRILL-2026-11-10 Q4): 진행·대기·완료류·참고. 완료류 열은 핀(빨간 점)·알림이 면제된다 — 내장 기본은
 * 작성중=진행, 내보냄·완료=완료류, 커스텀=진행. 저장은 기본과 다를 때만 `status_style[key].kind`.
 * 저장소: 내장 3종은 이름·색 모두 노트북별 설정 `status_style`, 커스텀 상태는 이름이 workspace_statuses
 * (renameStatus)이고 색만 `status_style`. 컨텍스트(AI 위임 지침)는 용처가 정해질 때까지 넣지 않았다 — 같은
 * 두 저장소에 필드 하나씩만 더하면 된다.
 */
import { useState } from "react";
import { ModalShell } from "../../ModalShell";
import { SegmentedControl } from "../../common/SegmentedControl";
import { t } from "../../../i18n/t";
import { useSettingsStore } from "../../../stores/settings";
import { useTaxonomyStore } from "../../../stores/taxonomy";
import {
  BUILT_IN_STATUSES,
  STATUS_COLORS,
  STATUS_COLOR_VARS,
  STATUS_KINDS,
  STATUS_NAME_MAX,
  builtInStatusLabel,
  isBuiltInStatus,
  statusKind,
  useStatusStyle,
  type StatusColor,
  type StatusKind,
  type StatusStyleEntry,
} from "../../../lib/status";

const BUILT_IN_DEFAULT_COLOR: Record<string, StatusColor> = {
  in_progress: "warn",
  exported: "info",
  done: "ok",
};

export function StatusEditModal({ statusKey, onClose }: { statusKey: string; onClose: () => void }) {
  const style = useStatusStyle();
  const custom = useTaxonomyStore((s) => s.statuses.find((x) => x.id === statusKey));
  const renameStatus = useTaxonomyStore((s) => s.renameStatus);
  const setStatusStyle = useSettingsStore((s) => s.setStatusStyle);

  const builtIn = isBuiltInStatus(statusKey);
  const defaultColor: StatusColor = BUILT_IN_DEFAULT_COLOR[statusKey] ?? "accent";
  const initialName = builtIn ? builtInStatusLabel(statusKey) : (custom?.name ?? "");
  const [name, setName] = useState(initialName);
  const [color, setColor] = useState<StatusColor>(style[statusKey]?.color ?? defaultColor);
  const defaultKind = statusKind(statusKey, {});
  const [kind, setKind] = useState<StatusKind>(statusKind(statusKey, style));

  const defaultName = builtIn ? t(BUILT_IN_STATUSES.find((d) => d.key === statusKey)!.labelKey) : "";

  const save = async () => {
    const trimmed = name.trim().slice(0, STATUS_NAME_MAX);
    // 기존 항목을 펼쳐 시작 — 이 모달이 모르는 필드(새 버전이 더한 것)를 이름·색 저장이 지우지 않게.
    const { name: _n, color: _c, kind: _k, ...rest } = style[statusKey] ?? {};
    const entry: StatusStyleEntry = { ...rest };
    if (color !== defaultColor) entry.color = color;
    if (kind !== defaultKind) entry.kind = kind;
    if (builtIn && trimmed && trimmed !== defaultName) entry.name = trimmed;
    const next = { ...style };
    if (Object.keys(entry).length) next[statusKey] = entry;
    else delete next[statusKey];
    onClose();
    if (!builtIn && trimmed && trimmed !== custom?.name) await renameStatus(statusKey, trimmed);
    if (JSON.stringify(next) !== JSON.stringify(style)) await setStatusStyle(next);
  };

  const reset = () => {
    setColor(defaultColor);
    setKind(defaultKind);
    if (builtIn) setName(defaultName);
  };

  return (
    <ModalShell title={t("home.board.edit_title")} onClose={onClose} width={380}>
      <form
        data-testid="status-edit-modal"
        style={{ display: "flex", flexDirection: "column", gap: 14 }}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)" }}>{t("home.board.edit_hint")}</p>
        <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={{ fontSize: "var(--text-sm)", color: "var(--muted)", fontWeight: 600 }}>{t("home.board.edit_name")}</span>
          <input
            className="field"
            autoFocus
            value={name}
            maxLength={STATUS_NAME_MAX}
            onChange={(e) => setName(e.target.value)}
            data-testid="status-edit-name"
          />
        </label>
        <div role="radiogroup" aria-label={t("home.board.edit_color")} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={{ fontSize: "var(--text-sm)", color: "var(--muted)", fontWeight: 600 }}>{t("home.board.edit_color")}</span>
          <div style={{ display: "flex", gap: 10 }}>
            {STATUS_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={color === c}
                aria-label={t(`home.board.color_${c}`)}
                title={t(`home.board.color_${c}`)}
                data-testid={`status-edit-color-${c}`}
                onClick={() => setColor(c)}
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: "50%",
                  background: STATUS_COLOR_VARS[c],
                  border: "none",
                  cursor: "pointer",
                  outline: color === c ? "2px solid var(--text)" : "none",
                  outlineOffset: 2,
                }}
              />
            ))}
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={{ fontSize: "var(--text-sm)", color: "var(--muted)", fontWeight: 600 }}>{t("home.board.edit_kind")}</span>
          <SegmentedControl
            compact
            fill
            ariaLabel={t("home.board.edit_kind")}
            value={kind}
            onChange={setKind}
            testId="status-edit-kind"
            options={STATUS_KINDS.map((k) => ({ value: k, label: t(`home.board.kind_${k}`), testId: `status-edit-kind-${k}` }))}
          />
          <span style={{ fontSize: "var(--text-sm)", color: "var(--muted)" }}>{t(`home.board.kind_${kind}_hint`)}</span>
        </div>
        <div style={{ display: "flex", gap: 10, justifyContent: "space-between", marginTop: 6 }}>
          <button type="button" className="btn" onClick={reset}>
            {t("home.board.edit_reset")}
          </button>
          <div style={{ display: "flex", gap: 10 }}>
            <button type="button" className="btn" onClick={onClose}>
              {t("common.cancel")}
            </button>
            <button type="submit" className="btn btn-primary" disabled={!name.trim()}>
              {t("common.save")}
            </button>
          </div>
        </div>
      </form>
    </ModalShell>
  );
}
