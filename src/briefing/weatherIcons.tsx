import type { ComponentType } from "react";
import type { IconProps } from "../components/icons";
import { weatherCodeToVisual, weatherLabelKey } from "../lib/weather";
import Sun from "lucide-react/dist/esm/icons/sun.mjs";
import Moon from "lucide-react/dist/esm/icons/moon.mjs";
import Cloud from "lucide-react/dist/esm/icons/cloud.mjs";
import CloudSun from "lucide-react/dist/esm/icons/cloud-sun.mjs";
import CloudMoon from "lucide-react/dist/esm/icons/cloud-moon.mjs";
import CloudRain from "lucide-react/dist/esm/icons/cloud-rain.mjs";
import CloudDrizzle from "lucide-react/dist/esm/icons/cloud-drizzle.mjs";
import CloudRainWind from "lucide-react/dist/esm/icons/cloud-rain-wind.mjs";
import CloudSunRain from "lucide-react/dist/esm/icons/cloud-sun-rain.mjs";
import CloudMoonRain from "lucide-react/dist/esm/icons/cloud-moon-rain.mjs";
import CloudSnow from "lucide-react/dist/esm/icons/cloud-snow.mjs";
import CloudHail from "lucide-react/dist/esm/icons/cloud-hail.mjs";
import CloudLightning from "lucide-react/dist/esm/icons/cloud-lightning.mjs";
import CloudFog from "lucide-react/dist/esm/icons/cloud-fog.mjs";
import Snowflake from "lucide-react/dist/esm/icons/snowflake.mjs";

export const WX_ICONS = {
  Sun, Moon, Cloud, CloudSun, CloudMoon, CloudRain, CloudDrizzle, CloudRainWind,
  CloudSunRain, CloudMoonRain, CloudSnow, CloudHail, CloudLightning, CloudFog, Snowflake,
} as const;

export interface WeatherVisual {
  Icon: ComponentType<IconProps>;
  colorVar: string;
  labelKey: string;
  kind: WeatherKind;
}

export type WeatherKind = "clear" | "partly" | "overcast" | "rain" | "heavy" | "snow" | "thunder" | "fog" | "unknown";

/** WMO 코드 → 큰 분류 한 곳 — 정적 아이콘(iconFor)·히어로 애니메이션 글리프·분위기 레이어가 함께 쓴다. heavy = 65·80~82(굵은 비·소나기). */
export function weatherKind(code: number): WeatherKind {
  if (code === 0) return "clear";
  if (code === 1 || code === 2) return "partly";
  if (code === 3) return "overcast";
  if (code === 45 || code === 48) return "fog";
  if (code === 65 || (code >= 80 && code <= 82)) return "heavy";
  if ((code >= 51 && code <= 57) || (code >= 61 && code <= 64) || code === 66 || code === 67) return "rain";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if (code >= 95 && code <= 99) return "thunder";
  return "unknown";
}

function iconFor(code: number, night: boolean): ComponentType<IconProps> {
  switch (weatherKind(code)) {
    case "clear": return night ? Moon : Sun;
    case "partly": return night ? CloudMoon : CloudSun;
    case "fog": return CloudFog;
    case "heavy": return code === 65 ? CloudRainWind : night ? CloudMoonRain : CloudSunRain;
    case "rain": return code >= 51 && code <= 57 ? CloudDrizzle : code >= 61 && code <= 64 ? CloudRain : CloudHail;
    case "snow": return code === 73 || code === 75 || code === 77 ? Snowflake : CloudSnow;
    case "thunder": return CloudLightning;
    default: return Cloud; // 3(흐림)·미지 코드
  }
}

/** WMO 코드 × 낮/밤 → 아이콘·색(기존 weatherCodeToVisual 규칙 재사용)·라벨 키. */
export function weatherVisual(code: number, isNight = false, tempMaxC?: number): WeatherVisual {
  return { Icon: iconFor(code, isNight), colorVar: weatherCodeToVisual(code, tempMaxC).colorVar, labelKey: weatherLabelKey(code), kind: weatherKind(code) };
}

/** 분(0..1439) 기준 밤 여부. 일출/일몰(분)이 없으면 6~18시를 낮으로 가정.
 *  일출·일몰은 기기 시계의 분이라, 기기 시간대와 장소가 멀면 일출이 일몰보다 뒤가 된다(낮이 자정을 넘는다) — 그땐 그 사이만 밤이다. */
export function isNightAt(minute: number, sunriseMin?: number | null, sunsetMin?: number | null): boolean {
  const rise = sunriseMin ?? 360;
  const set = sunsetMin ?? 1080;
  return rise <= set ? minute < rise || minute >= set : minute >= set && minute < rise;
}
