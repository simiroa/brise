/**
 * 히어로 카드 전체 날씨 하늘 — `.brf-hero` 첫 자식, 글자 아래(PLAN-2026-11-21-weather-scene).
 * 하늘색 바탕(정지 화면만으로 날씨가 읽힘, 동작 줄이기에서도 남는다) + 구름(겹친 둥근 덩어리, 깊이 3겹) + 입자(CSS 키프레임).
 * 장면이 바뀌면 이전 층을 몇 초 동안 남겨 천천히 교차 페이드한다(하늘색 2.5s · 구름은 옆에서 흘러 들어오고 · 강수는 서서히 시작/멎음).
 * 입자 수 예산: 동시 입자 레이어 최대 2(강수 | 별·반딧불 | 계절 장식), 강수가 이기면 장식은 없다.
 * ponytail: 입자가 한 장면 40개를 넘겨야 하면 캔버스 하나로 바꾼다(지금은 DOM 40 이하, top/transform 키프레임).
 */
import { useEffect, useState, type CSSProperties } from "react";
import { isOpenNight, sceneKey, type Scene } from "./weatherScene";
import { MOON_LIT } from "./moonPhase";
import { Clouds } from "./skyClouds";
import { ShootingStars } from "./ShootingStars";
import { NO_TAP, type SkyTap } from "./skyBursts";
import { SkyTapFx } from "./SkyTapFx";

const FADE_MS = 3200; // 이전 층이 사라지는 데 걸리는 시간(CSS brf-sky-out 3s 와 맞춘다)
/** 입자 수 예산 — 약/보통/강 = 12/24/40 (강한 비는 빗줄기 32 + 물 튐 8 = 40). */
const BUDGET = { light: 12, moderate: 24, heavy: 40 } as const;
const SPLASH = 8;

/** 눈의 모양 — 강하고 바람 약하면 함박눈(큰 송이, 앞 흐림·뒤 또렷), 강하고 강풍이면 눈보라(거의 옆으로). */
type SnowStyle = "dots" | "sway" | "big" | "blizzard";
function snowStyleOf(s: Scene): SnowStyle {
  if (s.intensity === "heavy") return s.wind === "strong" ? "blizzard" : "big";
  return s.intensity === "light" ? "dots" : "sway";
}

function particleCount(s: Scene, snow: SnowStyle): number {
  if (s.precip === "none" || s.intensity === "none") return 0;
  if (s.precip === "snow") {
    const n = snow === "big" ? 14 : snow === "blizzard" ? BUDGET.heavy : snow === "dots" ? BUDGET.light : BUDGET.moderate;
    return s.firstSnow ? Math.min(BUDGET.heavy, n + 8) : n; // 첫눈: 조금 더 많이
  }
  if (s.precip === "hail") return BUDGET.moderate;
  return s.intensity === "heavy" ? BUDGET.heavy - SPLASH : BUDGET[s.intensity];
}

const pStyle = (k: number) =>
  ({ "--l": `${(k * 37 + 11) % 97}%`, "--d": `${-((k * 0.53) % 2.4)}s`, "--s": 0.8 + ((k * 7) % 5) / 10, "--y": `${(k * 23) % 88}%` }) as CSSProperties;

/** 0..1 을 고르게 채우되 순서가 없어 보이는 값(황금비) — 별 자리·밝기를 번호만으로 정해 다시 그려도 같은 하늘이다. */
const scatter = (k: number, salt: number) => (k * 0.618034 + salt * 0.7548777) % 1;

/** 별 하나 — 밝기는 세제곱으로 눌러 어두운 별이 많고 밝은 별이 드물다. 자리는 위쪽 2/3. */
function starStyle(k: number): CSSProperties {
  const bright = scatter(k * 7 + 3, 1) ** 3;
  return {
    "--l": `${(scatter(k, 0) * 98 + 1).toFixed(1)}%`,
    "--y": `${(scatter(k * 5 + 1, 2) * 62 + 2).toFixed(1)}%`,
    "--m": (0.5 + 0.75 * bright).toFixed(2),
    "--o": (0.5 + 0.5 * Math.sqrt(bright)).toFixed(2),
    "--s": (0.7 + scatter(k, 3) * 0.7).toFixed(2),
    "--d": `${-(scatter(k, 4) * 6).toFixed(2)}s`,
  } as CSSProperties;
}
const starHue = (k: number) => (k % 6 === 1 ? "cool" : k % 9 === 4 ? "warm" : undefined);

/** 계절 장식 — 몇 장만(≤6). 봄 꽃잎 / 가을 낙엽. */
function SeasonBits({ season }: { season: NonNullable<Scene["season"]> }) {
  return (
    <div className="brf-season" data-season={season}>
      {Array.from({ length: 6 }, (_, k) => <i key={k} className="brf-leaf" style={pStyle(k * 3 + 1)} />)}
    </div>
  );
}

/**
 * 맑은 낮의 해 — 사진 속 해처럼: 하얗게 날아간 중심(clip) · 멀어질수록 급히 옅어지는 번짐 · 시야를 뿌옇게 하는 베일 · 가는 회절 줄기 · 아주 옅은 육각 고스트.
 * 해는 카드 오른쪽 위에 고정(--sx·--sy)이라 고스트는 그 점에서 카드 가운데를 지나는 직선 위에만 놓인다(실제 렌즈 고스트도 광축 위에만 생긴다).
 * 자외선 강한 날(data-glare)은 같은 모양을 크게. 움직임은 번짐의 느린 숨쉬기뿐 — 중심은 늘 같은 밝기다.
 */
const GHOSTS = [
  [0.42, 16, "--sky-warm"],
  [0.86, 48, "--sky-thunder"],
  [1.22, 22, "--sky-rain"],
  [1.7, 64, "--sky-snow"],
  [2.15, 30, "--sky-warm"],
] as const;
function SunSource() {
  return (
    <>
      <i className="brf-sky-sun" />
      <i className="brf-sky-spikes" />
      {GHOSTS.map(([t, d, c]) => <i key={t} className="brf-sky-ghost" style={{ "--t": t, "--d": `${d}px`, "--c": `var(${c})` } as CSSProperties} />)}
      <i className="brf-sky-sun-core" />
    </>
  );
}

function SkyLayer({ scene, leaving, instant, cloudVariant, tap }: { scene: Scene; leaving: boolean; instant: boolean; cloudVariant: number; tap: SkyTap }) {
  const snow = snowStyleOf(scene);
  const n = particleCount(scene, snow);
  const dry = scene.precip === "none"; // 강수 장면은 기온 특수의 입자를 그리지 않는다 — 공기색(틴트)만 얹는다
  const crisp = dry && scene.special === "crispNight";
  const tropical = dry && scene.special === "tropicalNight";
  const openNight = isOpenNight(scene); // 구름이 하늘을 덮으면 별도 별똥별도 없다
  const stars = !openNight ? 0 : crisp ? 24 : scene.cloud === 2 ? 10 : 18;
  const moonGlow = dry && scene.night && scene.moon !== null && scene.cloud <= 2 ? MOON_LIT[scene.moon] : 0;
  const fogBands = scene.denseFog ? 5 : scene.kind === "fog" ? 3 : 0;
  return (
    <div
      className="brf-sky-layer"
      data-kind={scene.kind}
      data-tod={scene.timeOfDay}
      data-precip={scene.precip}
      data-intensity={scene.intensity}
      data-wind={scene.wind}
      data-special={scene.special}
      data-snow={scene.precip === "snow" ? snow : undefined}
      data-showers={scene.showers ? "1" : undefined}
      data-fog={scene.denseFog ? "dense" : undefined}
      data-glare={scene.glare ? "1" : undefined}
      data-first={scene.firstSnow ? "1" : undefined}
      data-leaving={leaving ? "1" : undefined}
      data-instant={instant ? "1" : undefined}
      data-testid="brf-sky-layer"
    >
      <div className="brf-sky-tint" />
      {/* 별은 글자 보호 마스크(.brf-sky-fx) 밖, 구름보다 뒤 — 마스크 안에 있으면 왼쪽·아래 별이 회색 먼지로 흐려진다. */}
      {openNight && (
        <div className="brf-sky-stars">
          {Array.from({ length: stars }, (_, k) => <i key={k} className="brf-sky-star" data-hue={starHue(k)} style={starStyle(k)} />)}
          {!leaving && <ShootingStars tap={tap} />}
        </div>
      )}
      <div className="brf-sky-fx">
        {scene.kind === "clear" && !scene.night && <SunSource />}
        {moonGlow > 0 && <i className="brf-sky-moon" style={{ "--lit": moonGlow } as CSSProperties} />}
        {scene.sunset && <i className="brf-sky-sunset" />}
        {scene.rainbow && <i className="brf-sky-rainbow" />}
        {scene.firstSnow && <i className="brf-sky-snowglow" />}
        {tropical && Array.from({ length: 4 }, (_, k) => <i key={`f${k}`} className="brf-sky-fly" style={pStyle(k + 3)} />)}
        {crisp && <i className="brf-sky-meteor" />}
        {dry && scene.special === "heatwave" && <i className="brf-sky-shimmer" />}
        {dry && scene.special === "coldwave" && ["tl", "tr", "bl", "br"].map((c) => <i key={c} className="brf-sky-frost" data-c={c} />)}
        {scene.kind !== "fog" && <Clouds scene={scene} variant={cloudVariant} leaving={leaving} />}
        {Array.from({ length: fogBands }, (_, k) => <i key={`b${k}`} className="brf-sky-blob" style={{ "--k": k } as CSSProperties} />)}
        {scene.season && <SeasonBits season={scene.season} />}
        <div className="brf-sky-ramp">
          <div className="brf-sky-fall">
            {Array.from({ length: n }, (_, k) => <i key={`p${k}`} className="brf-sky-p" data-b={k % 2 ? "1" : undefined} style={pStyle(k)} />)}
          </div>
          {scene.precip === "rain" && scene.intensity === "heavy" && Array.from({ length: SPLASH }, (_, k) => <i key={`w${k}`} className="brf-sky-splash" style={pStyle(k + 5)} />)}
        </div>
        {scene.thunder && <i className="brf-sky-flash" />}
      </div>
      {!leaving && <SkyTapFx scene={scene} tap={tap} />}
    </div>
  );
}

export function WeatherSky({ scene, cloudVariant = 0, tap = NO_TAP }: { scene: Scene; cloudVariant?: number; tap?: SkyTap }) {
  const key = sceneKey(scene);
  // instant = 맨 처음 그리는 층 — 날씨가 바뀐 게 아니므로 페이드·슬라이드 없이 바로 보인다(느린 전환은 sceneKey 가 바뀔 때만).
  const [layers, setLayers] = useState<{ key: string; scene: Scene; instant: boolean }[]>([{ key, scene, instant: true }]);
  useEffect(() => {
    setLayers((ls) => (ls[ls.length - 1].key === key ? ls : [ls[ls.length - 1], { key, scene, instant: false }]));
    const id = setTimeout(() => setLayers((ls) => (ls.length > 1 ? ls.slice(-1) : ls)), FADE_MS);
    return () => clearTimeout(id);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- scene 은 key 가 대표한다
  return (
    <div className="brf-sky" aria-hidden data-testid="brf-sky">
      {layers.map((l, i) => <SkyLayer key={l.key} scene={l.scene} leaving={i < layers.length - 1} instant={l.instant} cloudVariant={cloudVariant} tap={tap} />)}
    </div>
  );
}
