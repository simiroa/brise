import { call, callSilent } from "./invoke";
import {
  SETTINGS_SEARCH_INDEX,
  type SettingsAnchorName,
  type SettingsPageId,
} from "../components/settings/settingsSearchIndex";

/**
 * 설정 열기 관문 (PLAN-2026-11-09 S5) — 앱 어디서든 설정 창을 여는 길은 이 함수 하나다.
 * 호출처는 **앵커 이름만** 안다: 앵커 → 페이지는 설정 검색 색인(앵커 SSOT)에서 찾으므로, 페이지 id 를 옮겨도(W5 처럼)
 * 색인 한 줄만 고치면 모든 딥링크가 따라간다. 앵커 이름은 색인 타입으로 좁혀져 오타가 컴파일에서 걸린다.
 *
 *   openSettings()                       // 설정 창만
 *   openSettings({ page: "ai" })         // 페이지만(앵커 없는 목적지)
 *   openSettings("calendar_axis_tail_hours")  // 앵커(= 페이지는 색인에서)
 *
 * `silent`: 실패를 토스트로 알리지 않고 진단 로그에만 남긴다(부수적 진입점 — 푸터 링크 등). 기본은 `call()` 토스트.
 * 어느 쪽이든 던지지 않는다.
 */
export type SettingsTarget = SettingsAnchorName | { page: SettingsPageId };

/** 목적지 → settings_window_open 인자. 색인에 없는 앵커는 없다(타입이 막는다). */
export function resolveSettingsTarget(target?: SettingsTarget): { page?: string; anchor?: string } {
  if (!target) return {};
  if (typeof target === "object") return { page: target.page };
  const entry = SETTINGS_SEARCH_INDEX.find((e) => "anchor" in e && e.anchor === target);
  return entry ? { page: entry.page, anchor: target } : {};
}

export async function openSettings(target?: SettingsTarget, opts: { silent?: boolean } = {}): Promise<void> {
  const args = resolveSettingsTarget(target);
  try {
    if (opts.silent) await callSilent("settings_window_open", args);
    else await call("settings_window_open", args);
  } catch {
    // call()/callSilent() 가 이미 토스트 또는 진단 로그로 남겼다.
  }
}
