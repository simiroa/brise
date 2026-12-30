import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { listenMany } from "../../lib/tauriListen";
import { call, callSilent } from "../../lib/invoke";
import { useSettingsStore } from "../../stores/settings";
import { t } from "../../i18n/t";
import { Badge } from "./Badge";
import { Banner } from "./Banner";
import { Toggle } from "./Toggle";
import { SettingsCard } from "./SettingsCard";
import { AiServiceProfileRow } from "./AiServiceProfileRow";
import { PetSprite } from "../../plugins/pet/PetSprite";
import type { PetPackage, PetPackagesListOutput } from "../../lib/commands.gen";
import { PetReactionSection } from "./pet/PetReactionSection";
import { PetPackageGallery } from "./pet/PetPackageGallery";
import { PetPositionPicker, type PetPos } from "./pet/PetPositionPicker";
import { popoverRoot, useFloatingPopover } from "../../lib/ui";

export interface PetSectionProps {
  onNavigate?: (page: string) => void;
}

function readPos(settings: Record<string, unknown>): PetPos | null {
  if (settings.pet_pos_x == null || settings.pet_pos_y == null) return null;
  const x = Number(settings.pet_pos_x);
  const y = Number(settings.pet_pos_y);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

/**
 * 설정 > 펫 (Milestone 3, Wave 6+W7: 펫 설정 재구성 및 페르소나 단일화).
 *
 * 서브탭을 해체하고 단일 페이지로 재구성:
 * 1. "캐릭터" SettingsCard: 켜기 스위치(actions) · 첫 행 96px 미리보기 · 캐릭터 이름 · [변경] 버튼(팝오버 갤러리)
 * 2. 화면 위치(PetPositionPicker): 9개 구역 드롭다운 + 기본 위치로 버튼
 * 3. 동작(PetReactionSection): 더블클릭 동작 드롭다운 + AI 채팅 페르소나 링크 행
 * 페르소나는 AI > 채팅에서 단일 관리한다.
 */
export function PetSection({ onNavigate }: PetSectionProps = {}) {
  const closeToTray = useSettingsStore((s) => s.closeToTray);
  const setCloseToTray = useSettingsStore((s) => s.setCloseToTray);
  const [enabled, setEnabled] = useState(false);
  const [pos, setPos] = useState<PetPos | null>(null);
  const [packages, setPackages] = useState<PetPackage[]>([]);
  const [galleryOpen, setGalleryOpen] = useState(false);

  const galleryPop = useFloatingPopover<HTMLButtonElement>(galleryOpen, () => setGalleryOpen(false));

  const loadSettings = useCallback(() => {
    void callSilent<{ settings: Record<string, unknown> }>("settings_get_all")
      .then((r) => {
        setEnabled(r.settings.pet_enabled === "1");
        setPos(readPos(r.settings));
      })
      .catch(() => {});
  }, []);

  const loadPackages = useCallback(() => {
    void callSilent<PetPackagesListOutput>("pet_packages_list", {})
      .then((r) => setPackages(r.items ?? []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadSettings();
    loadPackages();
    window.addEventListener("focus", loadSettings);
    return () => window.removeEventListener("focus", loadSettings);
  }, [loadSettings, loadPackages]);

  useEffect(
    () =>
      listenMany([
        ["pet-packages-changed", loadPackages],
        ["pet-enabled-changed", (e: { payload: { enabled: boolean } }) => setEnabled(e.payload.enabled)],
      ]),
    [loadPackages],
  );

  const selectPackage = async (id: string) => {
    const previous = packages;
    const isDefault = id === "default" || id === "";
    setPackages((items) => items.map((item) => ({ ...item, selected: !isDefault && item.id === id })));
    try {
      await call("pet_package_select", { id: isDefault ? "default" : id });
      loadPackages();
    } catch {
      setPackages(previous);
    }
  };

  const toggle = async () => {
    const next = !enabled;
    setEnabled(next);
    try {
      await call("pet_set_enabled", { enabled: next });
    } catch {
      setEnabled(!next);
    }
  };

  const selectedPkg = packages.find((p) => p.selected);
  const characterName = selectedPkg?.display_name || t("settings.pet_package_default");

  return (
    <>
      {/* 1. "캐릭터" 카드: 마스터 스위치는 제목 줄 actions, 첫 행 = 미리보기 96px · 이름 · [변경] 버튼(팝오버) */}
      <SettingsCard
        title={t("settings.pet_character_section")}
        anchor="pet_enable"
        testId="settings-pet-master-card"
        actions={
          <span data-testid="settings-pet-toggle">
            <Toggle
              checked={enabled}
              onChange={() => void toggle()}
              aria-label={t("settings.pet_enable")}
              data-testid="settings-pet-enabled-switch"
            />
          </span>
        }
      >
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-5)" }}>
          <div
            data-testid="pet-preview-96"
            style={{
              width: 96,
              height: 96,
              border: "1px solid var(--divider)",
              borderRadius: "var(--radius-md)",
              display: "grid",
              placeItems: "center",
              userSelect: "none",
              overflow: "hidden",
              flexShrink: 0,
              background: "var(--surface-sunken)",
            }}
          >
            <div
              data-testid="settings-pet-preview-frame"
              style={{ width: "100%", height: "100%", display: "grid", placeItems: "center" }}
            >
              <PetSprite snapshot={{ activity: "resting", animation: "idle" }} />
            </div>
          </div>
          <div style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
            <span style={{ fontSize: "var(--text-lg)", fontWeight: 600 }}>{characterName}</span>
            <Badge>{t("settings.sync_beta_badge")}</Badge>
          </div>
          <button
            ref={galleryPop.anchorRef}
            type="button"
            className="btn btn--sm"
            data-testid="settings-pet-gallery-btn"
            onClick={() => setGalleryOpen((prev) => !prev)}
            aria-haspopup="dialog"
            aria-expanded={galleryOpen}
          >
            {t("settings.pet_package_change")}
          </button>
        </div>
        <AiServiceProfileRow settingKey="pet_ai_profile" />
      </SettingsCard>

      {/* 캐릭터 갤러리 팝오버 그리드 */}
      {galleryOpen &&
        createPortal(
          <div
            ref={galleryPop.popRef}
            className="overlay"
            role="dialog"
            aria-label={t("settings.pet_character_section")}
            data-testid="settings-pet-gallery-popover"
            style={{
              position: "fixed",
              left: galleryPop.x,
              top: galleryPop.y,
              zIndex: "var(--z-dropdown)",
              width: 360,
              maxHeight: 460,
              overflowY: "auto",
              border: "1px solid var(--divider)",
              borderRadius: "var(--radius-md)",
              boxShadow: "var(--shadow-lg)",
              padding: "var(--space-4)",
              boxSizing: "border-box",
            }}
          >
            <PetPackageGallery
              packages={packages}
              onSelect={(id) => {
                void selectPackage(id);
                setGalleryOpen(false);
              }}
              onChanged={loadPackages}
              onClose={() => setGalleryOpen(false)}
            />
          </div>,
          popoverRoot(galleryPop.anchorRef.current),
        )}

      {!enabled ? (
        <p
          data-testid="settings-pet-off-hint"
          style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--muted)" }}
        >
          {t("settings.pet_off_hint")}
        </p>
      ) : (
        <>
          {!closeToTray && (
            <Banner
              tone="danger"
              testId="settings-pet-needs-tray"
              actions={
                <button
                  type="button"
                  className="btn"
                  data-testid="settings-pet-needs-tray-enable"
                  onClick={() => void setCloseToTray(true)}
                >
                  {t("settings.pet_enable_close_to_tray")}
                </button>
              }
            >
              {t("settings.pet_needs_tray")}
            </Banner>
          )}

          {/* 2. 화면 위치: 9개 구역 드롭다운 + 기본 위치로 버튼 */}
          <PetPositionPicker current={pos} onCurrentChange={setPos} />

          {/* 3. 더블클릭 동작 & 4. AI 채팅 페르소나 링크 행 */}
          <div data-testid="settings-pet-dblclick-select">
            <PetReactionSection onNavigate={onNavigate} />
          </div>
        </>
      )}
    </>
  );
}
