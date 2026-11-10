// 노드 색 고르기 — 점 다섯. 마인드맵의 가지별 자동 색은 수동 색(default 아님)이 있으면 그쪽이 이긴다(O6).
import { TONES, type Tone } from "./model";
import { t } from "../../i18n/t";

// 점 색은 diagram.css 의 `.map-node[data-tone]` 와 같은 토큰.
const DOT: Record<Tone, string> = {
  default: "transparent",
  accent: "var(--accent)",
  warn: "var(--warn)",
  done: "var(--ok)",
  muted: "var(--muted)",
};

export function ToneDots({ current, onPick }: { current?: Tone; onPick: (tone: Tone) => void }) {
  return (
    <span className="map-tone-dots" role="group" aria-label={t("editor.diagram_tone")} data-testid="map-tone-dots">
      {TONES.map((tone) => (
        <button
          key={tone}
          type="button"
          className="map-tone-dot"
          data-tone={tone}
          data-selected={(current ?? "default") === tone ? "true" : undefined}
          title={t(`editor.diagram_tone_${tone}`)}
          aria-label={t(`editor.diagram_tone_${tone}`)}
          aria-pressed={(current ?? "default") === tone}
          style={{ background: DOT[tone] }}
          onClick={() => onPick(tone)}
        />
      ))}
    </span>
  );
}
