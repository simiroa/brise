import { folderColorCss, FOLDER_PRESET_HUES } from "../../lib/ui";
import { t } from "../../i18n/t";

/**
 * 색 견본 한 줄 — 앱의 **유일한** 폴더 색 견본 UI(감사 2026-11-09 D6: 폴더 생성·폴더 색 대화상자·폴더 설정 모달·습관 폼이 같은 8색을
 * 원 26px / 사각 28px / 별도 클래스로 따로 그리던 것). 라디오 의미(radiogroup/radio + aria-checked). 칸은 `.icon-swatch`.
 *
 * value = 현재 hue(null = 색 없음/자동). 첫 칸은 "없음(리셋)" — `autoHue` 를 주면 그 hue 로 칠한 "자동" 칸(습관: id 해시로 고른 색 미리보기),
 * `withReset={false}` 면 첫 칸 없음(최근 색 줄). `hues` 기본 = FOLDER_PRESET_HUES, 최근 색 줄은 자기 목록을 넘긴다.
 * 툴팁·라벨은 "30°" 하나(예전 "Hue 30°" 영어 하드코딩 제거). `testIdPrefix` 가 있으면 `${prefix}-auto` · `${prefix}-${hue}`.
 */
export function FolderColorPresets({
  value,
  onPick,
  hues = FOLDER_PRESET_HUES,
  withReset = true,
  resetLabel,
  autoHue,
  ariaLabel,
  testIdPrefix,
}: {
  value: number | null;
  onPick: (hue: number | null) => void;
  hues?: readonly number[];
  withReset?: boolean;
  resetLabel?: string;
  autoHue?: number | null;
  ariaLabel?: string;
  testIdPrefix?: string;
}) {
  const reset = resetLabel ?? t("ctx.folder_color_reset");
  const swatch = (key: string, checked: boolean, label: string, testId: string | undefined, dot: React.CSSProperties, onClick: () => void) => (
    <button
      key={key}
      type="button"
      role="radio"
      aria-checked={checked}
      className="icon-swatch"
      data-active={checked}
      data-testid={testId}
      title={label}
      aria-label={label}
      style={{ minHeight: 26, width: 26, flex: "none" }}
      onClick={onClick}
    >
      <span aria-hidden style={{ width: 12, height: 12, borderRadius: "50%", boxSizing: "border-box", ...dot }} />
    </button>
  );
  return (
    <div role="radiogroup" aria-label={ariaLabel ?? t("ctx.color_presets")} style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}>
      {withReset &&
        swatch(
          "reset",
          value == null,
          reset,
          testIdPrefix && `${testIdPrefix}-auto`,
          { border: "1.5px solid var(--faint)", background: autoHue == null ? undefined : folderColorCss(autoHue) },
          () => onPick(null),
        )}
      {hues.map((hue) => swatch(String(hue), value === hue, `${hue}°`, testIdPrefix && `${testIdPrefix}-${hue}`, { background: folderColorCss(hue) }, () => onPick(hue)))}
    </div>
  );
}
