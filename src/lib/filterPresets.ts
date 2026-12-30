/**
 * 저장된 필터 조건(`filter_presets`, PLAN-2026-11-23-filter-axes W5)의 읽기 정규화 — 순수 함수, 런타임 import 없음.
 * 쓰기 관문은 Rust `settings_schema::valid_filter_presets`(모양·개수·이름 길이). 읽기는 관대하다: 모양이 틀린 항목만
 * 버리고 나머지는 살린다. axes 안의 낡은 값(지워진 태그·폴더)은 그대로 둔다 — 아무것도 못 맞출 뿐이다.
 */
import type { FilterPreset } from "../stores/search";

export function normalizeFilterPresets(raw: unknown): FilterPreset[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((p): FilterPreset[] => {
    if (!p || typeof p !== "object") return [];
    const { id, name, axes } = p as Record<string, unknown>;
    if (typeof id !== "string" || !id || typeof name !== "string" || !name.trim()) return [];
    if (!axes || typeof axes !== "object" || Array.isArray(axes)) return [];
    return [{ id, name, axes: axes as FilterPreset["axes"] }];
  });
}
