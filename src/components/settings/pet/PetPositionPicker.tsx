import { useCallback, useEffect, useState } from "react";
import { call } from "../../../lib/invoke";
import { reportFallback } from "../../../lib/diag";
import { t } from "../../../i18n/t";
import { IconMapPin } from "../../icons";
import type { PetPositionResetOutput } from "../../../lib/commands.gen";
import { SettingsCard } from "../SettingsCard";
import { SettingsRow } from "../SettingsRow";
import { Select, type SelectOption } from "../../Select";

/** src-tauri/src/pet_window.rs window size and margin. */
export const PET_W = 160;
export const PET_H = 180;
export const EDGE_MARGIN = 16;
export const ANCHOR_SNAP = 24;

export interface MonitorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type PetPos = { x: number; y: number };

export type PetZone =
  | "top_left"
  | "top_center"
  | "top_right"
  | "middle_left"
  | "middle_center"
  | "middle_right"
  | "bottom_left"
  | "bottom_center"
  | "bottom_right";

export const PET_ZONE_CONFIGS: Record<PetZone, { col: number; row: number; i18nKey: string }> = {
  top_left: { col: 0, row: 0, i18nKey: "settings.pet_position_nw" },
  top_center: { col: 1, row: 0, i18nKey: "settings.pet_position_n" },
  top_right: { col: 2, row: 0, i18nKey: "settings.pet_position_ne" },
  middle_left: { col: 0, row: 1, i18nKey: "settings.pet_position_w" },
  middle_center: { col: 1, row: 1, i18nKey: "settings.pet_position_c" },
  middle_right: { col: 2, row: 1, i18nKey: "settings.pet_position_e" },
  bottom_left: { col: 0, row: 2, i18nKey: "settings.pet_position_sw" },
  bottom_center: { col: 1, row: 2, i18nKey: "settings.pet_position_s" },
  bottom_right: { col: 2, row: 2, i18nKey: "settings.pet_position_se" },
};

function normalizeZone(zone: string): PetZone | null {
  const normalized = zone.replace("-", "_") as PetZone;
  return normalized in PET_ZONE_CONFIGS ? normalized : null;
}

/**
 * Calculates top-left (x, y) coordinates of the pet window for a given screen zone
 * within a monitor's logical work area.
 */
export function calculateZonePosition(
  workArea: MonitorRect,
  zone: PetZone | string,
  options?: { petWidth?: number; petHeight?: number; margin?: number },
): PetPos {
  const w = options?.petWidth ?? PET_W;
  const h = options?.petHeight ?? PET_H;
  const m = options?.margin ?? EDGE_MARGIN;

  const normalized = normalizeZone(zone) ?? "bottom_right";
  const { col, row } = PET_ZONE_CONFIGS[normalized];

  let x: number;
  if (col === 0) {
    x = workArea.x + m;
  } else if (col === 1) {
    x = workArea.x + workArea.width / 2 - w / 2;
  } else {
    x = workArea.x + workArea.width - w - m;
  }

  let y: number;
  if (row === 0) {
    y = workArea.y + m;
  } else if (row === 1) {
    y = workArea.y + workArea.height / 2 - h / 2;
  } else {
    y = workArea.y + workArea.height - h - m;
  }

  return { x: Math.round(x), y: Math.round(y) };
}

/**
 * Determines which of the 9 zones the given position belongs to within snap tolerance.
 * Returns 'custom' if outside tolerance of all 9 zones.
 * If position is null (unset), returns 'bottom_right' (Rust default_position).
 */
export function resolveZoneFromPosition(
  workArea: MonitorRect,
  pos: PetPos | null,
  tolerance: number = ANCHOR_SNAP,
): PetZone | "custom" {
  if (!pos) return "bottom_right";

  const zones: PetZone[] = [
    "top_left",
    "top_center",
    "top_right",
    "middle_left",
    "middle_center",
    "middle_right",
    "bottom_left",
    "bottom_center",
    "bottom_right",
  ];

  for (const z of zones) {
    const coords = calculateZonePosition(workArea, z);
    if (Math.abs(coords.x - pos.x) <= tolerance && Math.abs(coords.y - pos.y) <= tolerance) {
      return z;
    }
  }

  return "custom";
}

/** Normalizes physical px + scaleFactor into logical px. */
export function toLogicalRect(m: {
  position: { x: number; y: number };
  size: { width: number; height: number };
  workArea?: { position: { x: number; y: number }; size: { width: number; height: number } };
  scaleFactor?: number;
}): MonitorRect {
  const s = m.scaleFactor || 1;
  const position = m.workArea?.position ?? m.position;
  const size = m.workArea?.size ?? m.size;
  return {
    x: position.x / s,
    y: position.y / s,
    width: size.width / s,
    height: size.height / s,
  };
}

const contains = (r: MonitorRect, p: PetPos) =>
  p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

export function PetPositionPicker({
  current,
  onCurrentChange,
}: {
  current: PetPos | null;
  onCurrentChange: (pos: PetPos | null) => void;
}) {
  const [monitors, setMonitors] = useState<MonitorRect[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { availableMonitors } = await import("@tauri-apps/api/window");
        const list = await availableMonitors();
        if (!cancelled) {
          setMonitors(list.map((m) => toLogicalRect(m)));
        }
      } catch (e) {
        reportFallback("pet", "monitors_unavailable", e instanceof Error ? e.message : String(e));
        if (!cancelled) setMonitors([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const activeMonitor: MonitorRect =
    (monitors && current && monitors.find((m) => contains(m, current))) ||
    (monitors &&
      monitors.find(
        (m) =>
          contains(m, { x: 0, y: 0 }) ||
          (m.x <= 0 && m.y <= 0 && m.x + m.width > 0 && m.y + m.height > 0),
      )) ||
    (monitors && monitors[0]) ||
    { x: 0, y: 0, width: 1920, height: 1080 };

  const resolvedZone = resolveZoneFromPosition(activeMonitor, current);

  const zones: PetZone[] = [
    "top_left",
    "top_center",
    "top_right",
    "middle_left",
    "middle_center",
    "middle_right",
    "bottom_left",
    "bottom_center",
    "bottom_right",
  ];

  const options: SelectOption[] = [
    ...(resolvedZone === "custom"
      ? [
          {
            value: "custom",
            label: t("settings.pet_position_custom"),
            disabled: true,
          },
        ]
      : []),
    ...zones.map((z) => ({
      value: z,
      label: t(PET_ZONE_CONFIGS[z].i18nKey),
    })),
  ];

  const handleSelectZone = async (nextZone: string) => {
    if (nextZone === "custom") return;
    const target = calculateZonePosition(activeMonitor, nextZone as PetZone);
    const previous = current;
    onCurrentChange(target);
    try {
      await call("pet_set_position", { x: target.x, y: target.y });
    } catch {
      onCurrentChange(previous);
    }
  };

  const reset = useCallback(async () => {
    try {
      const r = await call<PetPositionResetOutput>("pet_position_reset", {});
      onCurrentChange({ x: r.x, y: r.y });
    } catch {
      /* call() throws and logs */
    }
  }, [onCurrentChange]);

  return (
    <SettingsCard
      title={t("settings.pet_position_section")}
      icon={<IconMapPin size={14} strokeWidth={2} />}
      actions={
        <button
          type="button"
          className="btn btn--sm"
          data-testid="settings-pet-position-reset"
          onClick={() => void reset()}
        >
          {t("settings.pet_position_reset")}
        </button>
      }
      testId="settings-pet-position"
    >
      <SettingsRow
        label={t("settings.pet_position_zone")}
        control={
          <Select
            value={resolvedZone}
            onChange={(v) => void handleSelectZone(v)}
            options={options}
            ariaLabel={t("settings.pet_position_section")}
            testid="settings-pet-position-select"
            style={{ minWidth: 160 }}
          />
        }
      />
    </SettingsCard>
  );
}
