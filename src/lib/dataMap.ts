/**
 * 데이터 지도(C1) — "내 데이터가 PC 밖으로 나가는 경로" 판정 SSOT (PLAN-2026-11-20-guide-structure W0·W1).
 *
 * 화살표 = **내 데이터가 나가는 것만**(W0 판정 기준). 이모지·글꼴·펫 패키지·업데이터·지도 타일처럼
 * 내려받기만 하는 요청은 화살표가 아니다. 송신 코드 근거:
 *   ai       repo/ai/transport.rs   — 노트 본문 일부 (Ollama 가 이 PC 면 화살표 없음)
 *   web      repo/web_search.rs · repo/web_reader.rs — 챗 검색어 · 붙여넣은 링크 요청
 *   location repo/geocode.rs · repo/weather.rs — 지역명 · 좌표
 *   collect  collect/*               — 등록한 사이트로 요청
 *   devices  sync_server/*           — 내 다른 기기·자동화 앱이 이 PC 의 노트를 읽고 씀
 * 내보낸 파일은 사용자가 직접 할 때만 생기는 경로라 늘 "점선"으로 그리고 자동 판정에 넣지 않는다.
 *
 * 자동 표시 규칙(GRILL Q5): 이 함수가 돌려주는 집합에 **새로 생긴** 화살표가 있을 때만 작동 안내를 띄운다.
 */
import { profilesFromSettings } from "./aiProfiles";

export type DataArrow = "ai" | "web" | "location" | "collect" | "devices";

export const DATA_ARROWS: DataArrow[] = ["ai", "web", "location", "collect", "devices"];

/** settings_get_all 원시값은 bool·"1"·"true" 가 섞여 있다. */
export function truthy(v: unknown): boolean {
  return v === true || v === "1" || v === "true";
}

/** Ollama 엔드포인트가 이 PC(루프백)면 AI 는 밖으로 나가지 않는다. 빈 값 = 기본 localhost. */
export function isLocalEndpoint(endpoint: unknown): boolean {
  const s = typeof endpoint === "string" ? endpoint.trim() : "";
  if (!s) return true;
  try {
    const host = new URL(s.includes("://") ? s : `http://${s}`).hostname.replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".localhost");
  } catch {
    return false; // 못 읽는 주소는 밖으로 나간다고 본다 — 안전한 쪽
  }
}

export function aiLeavesPc(provider: unknown, endpoint: unknown): boolean {
  const p = typeof provider === "string" ? provider.toLowerCase() : "ollama";
  return !(p === "ollama" && isLocalEndpoint(endpoint));
}

/** 자동 수집은 `collect_paused_until` 이 미래면 멈춰 있다(기본값 2099 = 꺼짐). 빈 값 = 돌고 있음. */
export function collectPaused(until: unknown, now: number = Date.now()): boolean {
  if (typeof until !== "string" || !until) return false;
  const ts = Date.parse(until);
  return Number.isFinite(ts) && ts > now;
}

export interface DataMapInput {
  /** settings_get_all 의 원시 맵. */
  settings: Record<string, unknown>;
  /** 등록된 수집 소스 수(모르면 0). */
  collectSources: number;
}

export function outwardArrows({ settings: s, collectSources }: DataMapInput): Set<DataArrow> {
  const out = new Set<DataArrow>();
  const aiOn = s.ai_enabled === undefined ? false : truthy(s.ai_enabled);
  // [기본] 은 아무 프로필로 옮길 수 있다 — 메인 키(ai_provider…)가 아니라 기본 프로필을 풀어 판정한다.
  const { profiles, defaultId } = profilesFromSettings(s, "main");
  const def = profiles.find((p) => p.id === defaultId) ?? profiles[0];
  if (aiOn && aiLeavesPc(def.provider, def.endpoint)) out.add("ai");
  // 웹 검색은 챗(=AI)이 부를 때만 나간다. 링크 가져오기도 AI 링크 제안 경로.
  if (aiOn && s.web_search_provider !== "off") out.add("web");
  if (s.region_enabled === undefined || truthy(s.region_enabled)) out.add("location");
  if (collectSources > 0 && !collectPaused(s.collect_paused_until)) out.add("collect");
  if (
    truthy(s.sync_enabled) ||
    truthy(s.capture_clip_enabled) ||
    truthy(s.capture_visits_enabled) ||
    truthy(s.capture_ledger_enabled)
  ) {
    out.add("devices");
  }
  return out;
}

/** "본 것" 기록(seenFeatureBriefs)에 쓰는 화살표 단위 id. */
export function arrowSeenId(a: DataArrow): string {
  return `arrow:${a}`;
}
