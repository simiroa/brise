import { useState } from "react";
import { useSettingsStore } from "../stores/settings";
import { folderColorCss } from "../lib/ui";
import { FolderColorPresets } from "./leftpanel/FolderColorPresets";
import { t } from "../i18n/t";
import { ModalShell } from "./ModalShell";

// Wave R3: lifted out of ContextMenu.tsx — TagColorDialog still uses this modal.
// 폴더 색은 여기가 아니라 폴더 설정(FolderOrganizeModal) 소관이다.

/** Wave 11: folder icon color picker — free hue slider + reset, keyboard-operable
 * (<input type="range"> is natively focusable/arrow-key adjustable). Kept as a small
 * standalone ModalShell dialog rather than extending PromptDialog's fixed modes, since none
 * of "input"/"choice"/"confirm" fit a live-preview slider. */
export function TagColorDialog({
  initialHue,
  onCancel,
  onSubmit,
}: {
  initialHue: number | null;
  onCancel: () => void;
  onSubmit: (hue: number | null) => void;
}) {
  return (
    <FolderColorDialog
      title={t("ctx.tag_color_title")}
      initialHue={initialHue}
      onCancel={onCancel}
      onSubmit={onSubmit}
    />
  );
}

export function FolderColorDialog({
  title = t("ctx.folder_color_title"),
  initialHue,
  onCancel,
  onSubmit,
}: {
  title?: string;
  initialHue: number | null;
  onCancel: () => void;
  onSubmit: (hue: number | null) => void;
}) {
  const [hue, setHue] = useState<number>(initialHue ?? 0);
  const [hasColor, setHasColor] = useState<boolean>(initialHue !== null);
  const recentColorHues = useSettingsStore((s) => s.recentColorHues);
  const addRecentColorHue = useSettingsStore((s) => s.addRecentColorHue);

  const preview = hasColor ? folderColorCss(hue) : "var(--faint)";

  const handleApply = () => {
    if (hasColor) {
      void addRecentColorHue(hue);
      onSubmit(hue);
    } else {
      onSubmit(null);
    }
  };

  return (
    <ModalShell title={title} onClose={onCancel} width={420}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {/* Live preview + Hue slider */}
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span
            aria-hidden="true"
            style={{
              flex: "none",
              width: 32,
              height: 32,
              borderRadius: "50%",
              border: "1px solid var(--divider)",
              background: preview,
              boxShadow: "0 1px 3px rgba(0,0,0,0.12)",
            }}
          />
          <label style={{ flex: 1, display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={{ fontSize: "var(--text-sm)", color: "var(--muted)", fontWeight: 600 }}>
              {t("ctx.folder_color_hue")} ({hasColor ? `${hue}°` : "—"})
            </span>
            <input
              type="range"
              min={0}
              max={359}
              step={1}
              value={hue}
              onChange={(e) => {
                setHasColor(true);
                setHue(parseInt(e.target.value, 10));
              }}
              style={{
                width: "100%",
                height: 6,
                borderRadius: 3,
                cursor: "pointer",
                accentColor: hasColor ? folderColorCss(hue) : "var(--accent)",
                background: "var(--line)",
              }}
            />
          </label>
        </div>

        {/* Preset Swatches */}
        <div>
          <div style={{ fontSize: "var(--text-sm)", color: "var(--muted)", marginBottom: 6, fontWeight: 600 }}>
            {t("ctx.color_presets")}
          </div>
          <FolderColorPresets
            value={hasColor ? hue : null}
            withReset={false}
            onPick={(h) => {
              if (h == null) return;
              setHasColor(true);
              setHue(h);
            }}
          />
        </div>

        {/* Recently Used Swatches */}
        {recentColorHues.length > 0 && (
          <div>
            <div style={{ fontSize: "var(--text-sm)", color: "var(--muted)", marginBottom: 6, fontWeight: 600 }}>
              {t("ctx.color_recents")}
            </div>
            <FolderColorPresets
              value={hasColor ? hue : null}
              hues={recentColorHues.slice(0, 6)}
              withReset={false}
              ariaLabel={t("ctx.color_recents")}
              onPick={(h) => {
                if (h == null) return;
                setHasColor(true);
                setHue(h);
              }}
            />
          </div>
        )}

        {/* Buttons footer */}
        <div style={{ display: "flex", gap: 10, justifyContent: "space-between", marginTop: 6 }}>
          <button
            type="button"
            onClick={() => setHasColor(false)}
            className="btn"
            disabled={!hasColor}
          >
            {t("ctx.folder_color_reset")}
          </button>
          <div style={{ display: "flex", gap: 10 }}>
            <button type="button" onClick={onCancel} className="btn">
              {t("common.cancel")}
            </button>
            <button
              type="button"
              onClick={handleApply}
              className="btn btn-primary"
            >
              {t("common.apply")}
            </button>
          </div>
        </div>
      </div>
    </ModalShell>
  );
}
