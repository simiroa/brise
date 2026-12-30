/**
 * 히어로 큰 날씨 아이콘의 움직이는 판 — lucide 와 같은 선 스타일(viewBox 24, 둥근 끝)의 손으로 그린 인라인 SVG.
 * 움직임은 전부 CSS(@keyframes, briefing.css 의 `.wxg-*`) — 2~4px 안쪽, 느리게, 반복. 작은 달력·축 아이콘은 정적 lucide 그대로.
 */
import type { WeatherKind } from "./weatherIcons";
import type { Scene } from "./weatherScene";

const CLOUD = "M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242";
const RAYS = ["M12 2v2", "M12 20v2", "m4.93 4.93 1.41 1.41", "m17.66 17.66 1.41 1.41", "M2 12h2", "M20 12h2", "m6.34 17.66-1.41 1.41", "m19.07 4.93-1.41 1.41"];
const MOON = "M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z";

const Sun = () => (
  <>
    <g className="wxg-rays">{RAYS.map((d) => <path key={d} d={d} />)}</g>
    <circle className="wxg-core" cx="12" cy="12" r="4" />
  </>
);
/** 달 위상 0~7 — 둥근 테두리 + 밝은 면(채움). 밝은 면 = 반원 + 경계선 타원호(초승·그믐은 밝은 쪽으로, 차오른 쪽은 반대로 볼록). 5~7 은 왼쪽이 밝다.
 *  transform 속성은 쓰지 않는다 — `.wxg *` 의 CSS transform-box 가 SVG transform 을 제 중심 기준으로 바꿔 모양이 밀린다. */
function MoonPhase({ phase }: { phase: number }) {
  const waning = phase > 4;
  const p = waning ? 8 - phase : phase;
  const crescent = p === 1;
  const lit = p === 4 ? "M12 4a8 8 0 1 1 0 16a8 8 0 1 1 0-16Z" : p === 2 ? (waning ? "M12 4a8 8 0 0 0 0 16Z" : "M12 4a8 8 0 0 1 0 16Z") : p === 0 ? "" : waning ? `M12 4a8 8 0 0 0 0 16A4.2 8 0 0 ${crescent ? 1 : 0} 12 4Z` : `M12 4a8 8 0 0 1 0 16A4.2 8 0 0 ${crescent ? 0 : 1} 12 4Z`;
  return (
    <>
      <circle cx="12" cy="12" r="8" strokeOpacity={p === 0 ? 0.5 : 1} />
      {lit && <path d={lit} className="wxg-moonlit" fill="currentColor" stroke="none" fillOpacity={0.85} />}
    </>
  );
}

const Stars = () => (
  <>
    <path className="wxg-star" d="M19 3v3M17.5 4.5h3" />
    <path className="wxg-star wxg-star-b" d="M5 16v2.5M3.75 17.25h2.5" />
  </>
);
const Drops = ({ n }: { n: 3 | 4 }) => (
  <g className="wxg-drops">
    {[8, 12, 16, 10].slice(0, n).map((x, i) => <path key={x} d={`M${x} 15v3`} style={{ animationDelay: `${i * -0.45}s` }} />)}
  </g>
);

function Body({ kind, night, moon }: { kind: WeatherKind; night: boolean; moon: number | null }) {
  switch (kind) {
    case "clear":
      return night ? (
        <>
          {moon === null ? <path d={MOON} /> : <MoonPhase phase={moon} />}
          <Stars />
        </>
      ) : (
        <Sun />
      );
    case "partly":
      return (
        <>
          {night ? <path d="M10 2a5 5 0 0 0 7 7 5 5 0 1 1-7-7Z" transform="translate(-2 1)" /> : (
            <>
              <path d="M12 2v2M4.93 4.93l1.41 1.41M20 12h2M19.07 4.93l-1.41 1.41" />
              <path className="wxg-core" d="M15.947 12.65a4 4 0 0 0-5.925-4.128" />
            </>
          )}
          <path className="wxg-cloud" d="M13 22H7a5 5 0 1 1 4.9-6H13a3 3 0 0 1 0 6Z" />
        </>
      );
    case "rain":
    case "heavy":
      return (
        <>
          <path className="wxg-cloud" d={CLOUD} />
          <Drops n={kind === "heavy" ? 4 : 3} />
        </>
      );
    case "snow":
      return (
        <>
          <path className="wxg-cloud" d={CLOUD} />
          <g className="wxg-flakes">
            {[8, 12, 16].map((x, i) => <circle key={x} cx={x} cy={16} r={0.9} style={{ animationDelay: `${i * -1.1}s` }} />)}
          </g>
        </>
      );
    case "thunder":
      return (
        <>
          <path className="wxg-cloud" d="M6 16.326A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 .5 8.973" />
          <path className="wxg-bolt" d="m13 12-3 5h4l-3 5" />
          <g className="wxg-drops wxg-drops-side">
            <path d="M17 15v3" style={{ animationDelay: "-.3s" }} />
            <path d="M6 18v2" style={{ animationDelay: "-.9s" }} />
          </g>
        </>
      );
    case "fog":
      return (
        <>
          <path className="wxg-slide" d="M5 8h12" style={{ animationDelay: "0s" }} />
          <path className="wxg-slide" d="M8 13h13" style={{ animationDelay: "-2.5s" }} />
          <path className="wxg-slide" d="M3 18h12" style={{ animationDelay: "-5s" }} />
        </>
      );
    default: // overcast · unknown — 구름 두 장이 서로 엇박자로
      return (
        <>
          <g transform="translate(11 0) scale(.5)">
            <path className="wxg-cloud wxg-cloud-b" strokeWidth={3.2} d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
          </g>
          <g transform="translate(0 3)">
            <path className="wxg-cloud" d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
          </g>
        </>
      );
  }
}

/** Scene 을 읽는다 — 카드 전체 하늘(WeatherSky)과 같은 판정. */
export function WeatherGlyph({ scene, size = 34, className }: { scene: Scene; size?: number; className?: string }) {
  const { kind, night } = scene;
  return (
    <svg
      key={`${kind}-${night}`}
      className={`wxg ${className ?? ""}`}
      data-kind={kind}
      data-night={night ? "1" : undefined}
      data-testid="brf-hero-glyph"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <Body kind={kind} night={night} moon={scene.moon} />
    </svg>
  );
}
