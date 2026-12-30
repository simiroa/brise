import type { CSSProperties } from "react";
import { css, type SkyStyle } from "../lib/skyGradient";

/** 하늘 그라데이션 위에서는 글자색을 하늘 톤(--on-sky*)으로 — 박스 안에서만 토큰을 다시 묶는다(헤더 날씨 박스가 쓰던 방식 그대로).
 * 브리프 히어로와 하루 날씨 칩(DayWeatherChip)이 같은 변수 묶음을 쓴다. */
export function heroSkyStyle(sky: SkyStyle | null): CSSProperties | undefined {
  return sky
    ? ({
        // 배경은 색 변수 3개 + 스크림 — 장면이 바뀌면 @property 등록 색이 서서히 섞인다(briefing.css). 값의 출처는 skyStyle 하나.
        background: "linear-gradient(var(--sky-scrim), var(--sky-scrim)), linear-gradient(180deg, var(--sky-c0) 0%, var(--sky-c1) 58%, var(--sky-c2) 100%)",
        "--sky-c0": css(sky.palette[0]),
        "--sky-c1": css(sky.palette[1]),
        "--sky-c2": css(sky.palette[2]),
        border: "1px solid var(--on-sky-line)",
        color: "var(--on-sky)",
        ...sky.vars,
        "--text": "var(--on-sky)",
        "--muted": "var(--on-sky-muted)",
        "--faint": "var(--on-sky-faint)",
        "--text-muted": "var(--on-sky-muted)",
        "--text-tertiary": "var(--on-sky-faint)",
        "--accent-text": "var(--on-sky)",
      } as CSSProperties)
    : undefined;
}
