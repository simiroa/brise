/**
 * AI 프로필(PLAN-2026-11-11 W1) — 프런트 쪽 모양과 순수 도우미.
 * id "main" 은 ai_provider/ai_endpoint/ai_api_key/ai_model 단일 키 자체이고, 추가 프로필만 `ai_profiles` 에 산다.
 * 해석(어느 프로필이 쓰이나)의 SSOT 는 Rust `repo::ai::resolve_ai_creds` 한 곳이다. W4(PLAN-2026-11-14) 이후 AI 호출 IPC 는 `profile_id` 만 보내고
 * 서버가 푼다. 여기 `resolveAiCreds` 는 **연결 시험 probe**(`stores/ai.ts` 의 `ai_test_connection` — §3.3 예외, 초안 자격을 싣는다)만 쓰는 같은 규칙의 거울 —
 * Rust 해석기를 바꾸면 여기도 맞춘다(`aiProfiles.test.ts` 가 같은 사례를 지킨다).
 */
import { isLoopbackEndpoint } from "./aiLoopback";
import { callSilent } from "./invoke";
import type { AutomationProfileUsageOutput } from "./commands.gen";

export const MAIN_AI_PROFILE = "main";

export interface AiProfile {
  id: string;
  name: string;
  /** 소문자 프로바이더(ai_provider 와 같은 표기). */
  provider: string;
  endpoint: string;
  api_key: string;
  model: string;
  /** 이 프로필만의 대체 모델(없음 = ""). 메인은 ai_model_fallback 이라 여기 없다. */
  model_fallback?: string;
  /** 하루 호출 한도(0·없음 = 무제한). 메인은 ai_main_daily_call_cap. */
  daily_call_cap?: number;
}

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** ai_profiles 설정값 → 목록. 모양이 틀린 항목은 버린다(저장 검증은 Rust validate_setting). */
export function parseExtraProfiles(raw: unknown): AiProfile[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((p): p is Record<string, unknown> => !!p && typeof p === "object" && typeof (p as { id?: unknown }).id === "string")
    .map((p) => ({
      id: text(p.id),
      name: text(p.name),
      provider: text(p.provider) || "ollama",
      endpoint: text(p.endpoint),
      api_key: text(p.api_key),
      model: text(p.model),
      ...(typeof p.model_fallback === "string" ? { model_fallback: p.model_fallback } : {}),
      ...(typeof p.daily_call_cap === "number" ? { daily_call_cap: p.daily_call_cap } : {}),
    }));
}

/** 설정 맵 → 메인 프로필 + 추가 프로필(메인이 항상 맨 앞). */
export function profilesFromSettings(s: Record<string, unknown>, mainName: string): { profiles: AiProfile[]; defaultId: string } {
  const main: AiProfile = {
    id: MAIN_AI_PROFILE,
    // 이름은 ai_main_profile_name(빈 값 = 호출자가 준 기본 이름).
    name: text(s.ai_main_profile_name).trim() || mainName,
    provider: text(s.ai_provider) || "ollama",
    endpoint: text(s.ai_endpoint),
    api_key: text(s.ai_api_key),
    model: text(s.ai_model),
  };
  const profiles = [main, ...parseExtraProfiles(s.ai_profiles)];
  const wanted = text(s.ai_default_profile) || MAIN_AI_PROFILE;
  // 기본 지정이 없는 프로필을 가리키면 Rust 해석기와 같이 메인으로 본다.
  const defaultId = profiles.some((p) => p.id === wanted) ? wanted : MAIN_AI_PROFILE;
  return { profiles, defaultId };
}

/** UTF-8 바이트 수 — 프로필 이름 검증(Rust validate_setting)이 글자가 아니라 바이트로 ≤64 를 본다. */
export const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

/** 바이트 한도 안으로 자른다(글자 경계 유지). */
export function clampUtf8(s: string, max: number): string {
  let out = "";
  for (const ch of s) {
    if (utf8Bytes(out + ch) > max) break;
    out += ch;
  }
  return out;
}

export const PROFILE_NAME_MAX_BYTES = 64;

/** 새 프로필 id — validate_setting 의 id 규칙(소문자·숫자·`-`/`_`, 32자 이하). */
export function newProfileId(existing: readonly string[]): string {
  for (;;) {
    const id = `p-${Math.random().toString(36).slice(2, 8)}`;
    if (!existing.includes(id)) return id;
  }
}

/** 이 프로필을 쓰는 곳의 수(서비스 설정 키 + 프리셋 + 모든 노트북의 역할) — 삭제 확인에 보인다. 센 곳은 Rust `automation_profile_usage` 한 곳. 선택적 조회라 `callSilent`(토스트 없음, 실패는 진단에만). */
export async function profileUsageCount(id: string): Promise<number> {
  return (await profileUsage(id)).count;
}

/** `automation_profile_usage` 응답 — count 는 명시적 참조 수(삭제 확인), 나머지는 암묵적 기본 사용 포함(줄의 "쓰는 곳" 칩). */
export interface AiProfileUsage {
  count: number;
  services: string[];
  presets: number;
  roles: number;
}

export async function profileUsage(id: string): Promise<AiProfileUsage> {
  const r = await callSilent<AutomationProfileUsageOutput>("automation_profile_usage", { profile_id: id });
  return { count: r?.count ?? 0, services: r?.services ?? [], presets: r?.presets ?? 0, roles: r?.roles ?? 0 };
}

/** 서비스별 프로필 선택 설정 키 — Rust `read_ai_creds_for` 와 같은 이름. */
export type AiServiceProfileKey = "chat_ai_profile" | "pet_ai_profile" | "collect_ai_profile" | "link_ai_profile";

/** 프로필이 이 PC 안에서만 도는가(Ollama + 루프백) — Rust `privacy_gate_ok` 의 로컬 판정과 같다. 외부 전송 금지 노트북에서 고를 수 있는 프로필. */
export function isLocalProfile(p: Pick<AiProfile, "provider" | "endpoint">): boolean {
  if (p.provider.toLowerCase() !== "ollama") return false;
  const ep = p.endpoint.trim();
  return !ep || isLoopbackEndpoint(ep); // 빈 엔드포인트 = Ollama 기본 localhost:11434
}

/** 호출 인자용 자격(provider/endpoint/api_key/model) — Rust `resolve_ai_creds` 의 프런트 거울(프런트가 자격을 실어 보내는 호출 전용). */
export interface AiCredArgs {
  provider: string;
  endpoint: string | undefined;
  api_key: string | undefined;
  model: string | undefined;
}

/**
 * 프로필 id → 호출 자격. id 없음·모르는 id = 기본 프로필(Rust 와 같은 폴백). 해석 규칙의 SSOT 는 Rust 쪽이고 이 함수는 같은 규칙을 따라간다
 * (`resolve_ai_creds` 를 바꾸면 여기도).
 */
export function resolveAiCreds(s: Record<string, unknown>, profileId?: string | null): AiCredArgs {
  const { profiles, defaultId } = profilesFromSettings(s, "main");
  const want = profileId && profiles.some((p) => p.id === profileId) ? profileId : defaultId;
  const p = profiles.find((x) => x.id === want) ?? profiles[0];
  return {
    provider: (p.provider || "ollama").toLowerCase(),
    endpoint: p.endpoint || undefined,
    api_key: p.api_key || undefined,
    model: p.model || undefined,
  };
}

/** 프리셋 정의에 박힌 프로필 id(없으면 ""). `ai_action_presets` 값에서 id 로 찾는다. */
export function presetProfileId(s: Record<string, unknown>, presetId?: string | null): string {
  if (!presetId || !Array.isArray(s.ai_action_presets)) return "";
  const p = (s.ai_action_presets as Array<Record<string, unknown>>).find((x) => x?.id === presetId);
  return typeof p?.profile_id === "string" ? p.profile_id : "";
}
