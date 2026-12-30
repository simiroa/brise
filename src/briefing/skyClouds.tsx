/**
 * 하늘의 구름. 데스크톱은 프로시저럴(ProceduralClouds — 2026-11-25 오너), WebGL 을 못 쓰면 아래의 노이즈 판(feTurbulence 한 장, 2026-11-21).
 * 밀도 = 투명도가 아니라 **덮는 면적**: 노이즈 알파에 임계값(feComponentTransfer 선형 slope/intercept)을 걸어, 구름량이 낮을수록 임계를 높여
 * 1~2단계는 뚝뚝 떨어진 뭉치(윤곽이 읽히는 조각), 3~4단계는 하늘을 거의 덮는 층이 된다.
 * 조명: 마스크 하나에서 위로 밀어 낸 복사본을 빼 "아래쪽 테두리 = 그늘", 아래로 밀어 낸 복사본을 빼 "위쪽 테두리 = 밝은 끝"을 만든다(몸통은 중간색).
 * 움직임은 SVG 요소 전체의 CSS transform(translate)뿐 — 필터는 한 번만 계산되고 baseFrequency·seed 는 절대 움직이지 않는다(매 프레임 재계산 금지).
 * 필터 영역 = viewBox 전체(1200×240), 레이어당 필터 요소 1개. 히어로 크기에는 **비율을 지킨 채** 덮는다(slice) — 예전의 none 은 좁은 카드에서
 * 가로만 1/3 로 눌러 구름이 세로 기둥처럼 보였다(2026-11-25 오너 "구름 모양이 안 예쁘다").
 * 모양 바꾸기(cloudVariant): seed 가 다른 판을 하나 더 그려 겹쳐 페이드한다 — 필터 값을 움직이지 않으므로 여전히 판마다 한 번만 계산된다.
 * 색은 briefing.css 의 --cl-body/--cl-lit/--cl-shade (시간대·날씨별 흰~회백, 비·4단계는 어두운 청회 — 계절 색 없음).
 */
import { useEffect, useId, useState } from "react";
import type { Scene } from "./weatherScene";
import { canUseProceduralClouds, ProceduralClouds } from "./ProceduralClouds";

/** 구름량 → 노이즈 임계(클수록 적게 덮는다). fractalNoise R 은 평균 0.5·표준편차 ≈ 0.12. */
const THRESHOLD: Record<number, number> = { 1: 0.65, 2: 0.585, 3: 0.46, 4: 0.3 };
/** 가장자리 부드러움 — 알파가 1/slope 폭의 노이즈 구간에서 0→1. 3~4단계는 낮게(덩어리가 서로 이어지게), 큰 스케일(저주파) 노이즈로 덩어리를 키운다. */
const SLOPE = (cloud: number) => (cloud >= 3 ? 4.5 : 9);
const FREQ = (cloud: number) => (cloud >= 3 ? "0.0028 0.011" : "0.0045 0.016");
const W = 1200;
const H = 240;

/** 모양이 바뀔 때 두 판이 겹치는 시간 — briefing.css brf-cloud-swap-* 와 같은 값. */
const SWAP_MS = 4000;

/** WebGL 을 한 번이라도 못 썼으면 이 창에서는 더 묻지 않는다(장면이 바뀔 때마다 실패·기록이 되풀이되지 않게). */
let proceduralOff = false;

export function Clouds({ scene, variant = 0, leaving = false }: { scene: Scene; variant?: number; leaving?: boolean }) {
  const [procedural, setProcedural] = useState(() => !proceduralOff && canUseProceduralClouds());
  if (scene.cloud === 0) return null;
  if (procedural) {
    return (
      <div className="brf-clouds" data-cloud={scene.cloud} data-variant={variant} data-mode="procedural">
        <ProceduralClouds
          cloud={scene.cloud}
          wind={scene.wind}
          variant={variant}
          frozen={leaving}
          toneKey={`${scene.kind}|${scene.timeOfDay}`}
          onFail={() => {
            proceduralOff = true;
            setProcedural(false);
          }}
        />
      </div>
    );
  }
  return <CloudPlates scene={scene} variant={variant} />;
}

function CloudPlates({ scene, variant }: { scene: Scene; variant: number }) {
  // 지금 판 + (바뀌는 동안) 다음 판. 바뀌는 중에 또 누르면 끝난 뒤 마지막 것으로 한 번 더 넘어간다.
  const [plates, setPlates] = useState<number[]>([variant]);
  useEffect(() => {
    if (plates.length === 1) {
      if (plates[0] !== variant) setPlates([plates[0], variant]);
      return;
    }
    const id = setTimeout(() => setPlates((p) => p.slice(-1)), SWAP_MS);
    return () => clearTimeout(id);
  }, [variant, plates]);
  return (
    <>
      {plates.map((v, i) => (
        <CloudPlate key={v} scene={scene} variant={v} swap={plates.length === 1 ? undefined : i === 0 ? "out" : "in"} />
      ))}
    </>
  );
}

function CloudPlate({ scene, variant, swap }: { scene: Scene; variant: number; swap?: "in" | "out" }) {
  const fid = `f${useId().replace(/:/g, "")}`;
  const t = THRESHOLD[scene.cloud];
  return (
    <div className="brf-clouds" data-cloud={scene.cloud} data-swap={swap} data-variant={variant}>
      <svg className="brf-turb-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" aria-hidden>
        <defs>
          <filter id={fid} x="0" y="0" width={W} height={H} filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
            <feTurbulence type="fractalNoise" baseFrequency={FREQ(scene.cloud)} numOctaves="4" seed={scene.cloud + 3 + variant * 7} result="n" />
            {/* 노이즈 R → 알파 */}
            <feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1 0 0 0 0" result="na" />
            {/* 임계: 알파 = clamp(SLOPE × (R − t)) — 면적으로 밀도를 정한다 */}
            <feComponentTransfer in="na" result="m">
              <feFuncA type="linear" slope={SLOPE(scene.cloud)} intercept={-SLOPE(scene.cloud) * t} />
            </feComponentTransfer>
            {/* 아래 테두리(그늘)·위 테두리(밝은 끝) */}
            <feOffset in="m" dy={-16} result="mUp" />
            <feComposite in="m" in2="mUp" operator="out" result="under" />
            <feOffset in="m" dy={9} result="mDown" />
            <feComposite in="m" in2="mDown" operator="out" result="rim" />
            <feFlood style={{ floodColor: "var(--cl-body)" }} result="fBody" />
            <feComposite in="fBody" in2="m" operator="in" result="body" />
            <feFlood style={{ floodColor: "var(--cl-shade)" }} result="fShade" />
            <feComposite in="fShade" in2="under" operator="in" result="shade" />
            <feFlood style={{ floodColor: "var(--cl-lit)" }} result="fLit" />
            <feComposite in="fLit" in2="rim" operator="in" result="lit" />
            <feMerge>
              <feMergeNode in="body" />
              <feMergeNode in="shade" />
              <feMergeNode in="lit" />
            </feMerge>
          </filter>
        </defs>
        <rect width={W} height={H} filter={`url(#${fid})`} />
      </svg>
    </div>
  );
}
