import type { SettingsTarget } from "./openSettings";
import type { DataArrow } from "./dataMap";

/**
 * 작동 안내 레지스트리 (= 옛 "기능 브리핑". DESIGN.md §안내, PLAN-2026-11-20-guide-structure).
 * 내부 식별자 `featureBrief*` 는 개명하지 않았다 — 화면 이름은 "작동 안내".
 *
 * 안내 = 개념 도해 하나(figure) + 이 기능 칸 강조(highlight) + 한 줄 요약 + 관련 개념 칩 + [설정 열기].
 * 개념 6개 자체도 안내 항목이다(관련 개념 칩이 그 id 로 연다). 본문 문단은 없다 — 더 말할 게 있으면
 * 도해의 칸이 부족한 것이다.
 *
 * i18n 키는 리터럴로 쓴다(check-i18n 의 미사용 키 검사는 소스에 리터럴로 나온 문자열만 인정한다).
 */
export type ConceptId = "data_map" | "auto_change" | "notebook" | "connect" | "collect" | "automation";

export interface FeatureBrief {
  id: string;
  titleKey: string;
  summaryKey: string;
  figure: ConceptId;
  highlight?: string;
  /** 관련 개념 — 다른 안내 id. 0~3개. */
  related?: string[];
  settingsTarget?: SettingsTarget;
}

export const FEATURE_BRIEFS: FeatureBrief[] = [
  // ── 개념 6개 ──
  { id: "data_map", titleKey: "guide.concept_data_map", summaryKey: "guide.sum_data_map", figure: "data_map", related: ["connect", "collect"] },
  { id: "auto_change", titleKey: "guide.concept_auto_change", summaryKey: "guide.sum_auto_change", figure: "auto_change", related: ["data_map"] },
  { id: "notebook", titleKey: "guide.concept_notebook", summaryKey: "guide.sum_notebook", figure: "notebook" },
  { id: "connect", titleKey: "guide.concept_connect", summaryKey: "guide.sum_connect", figure: "connect", related: ["data_map"], settingsTarget: "sync_enable" },
  { id: "collect", titleKey: "guide.concept_collect", summaryKey: "guide.sum_collect", figure: "collect", related: ["data_map", "auto_change"], settingsTarget: "sources" },
  { id: "automation", titleKey: "guide.concept_automation", summaryKey: "guide.sum_automation", figure: "automation", related: ["auto_change"], settingsTarget: "brain_enabled" },

  // ── 기능 → 개념 칸 ──
  { id: "ai", titleKey: "guide.f_ai", summaryKey: "guide.sum_ai", figure: "data_map", highlight: "ai", related: ["auto_change"], settingsTarget: "ai_master" },
  { id: "ai_chat", titleKey: "guide.f_ai_chat", summaryKey: "guide.sum_ai_chat", figure: "data_map", highlight: "web", related: ["auto_change"], settingsTarget: { page: "ai_chat" } },
  { id: "ai_features", titleKey: "guide.f_ai_features", summaryKey: "guide.sum_ai_features", figure: "auto_change", highlight: "refine", related: ["data_map"], settingsTarget: { page: "ai_features" } },
  { id: "ai_permissions", titleKey: "guide.f_ai_permissions", summaryKey: "guide.sum_ai_permissions", figure: "auto_change", highlight: "organize", related: ["data_map"], settingsTarget: { page: "ai_permissions" } },
  { id: "web_search", titleKey: "guide.f_web_search", summaryKey: "guide.sum_web_search", figure: "data_map", highlight: "web", related: ["auto_change"], settingsTarget: { page: "ai_chat" } },
  { id: "region", titleKey: "guide.f_region", summaryKey: "guide.sum_region", figure: "data_map", highlight: "location", settingsTarget: "region_enabled" },
  { id: "data", titleKey: "guide.f_data", summaryKey: "guide.sum_data", figure: "data_map", highlight: "backup", related: ["notebook"], settingsTarget: "backup_auto" },
  { id: "sync", titleKey: "guide.f_sync", summaryKey: "guide.sum_sync", figure: "connect", highlight: "phone", related: ["data_map"], settingsTarget: "sync_enable" },
  { id: "nudges", titleKey: "guide.f_nudges", summaryKey: "guide.sum_nudges", figure: "auto_change", highlight: "nudge", settingsTarget: "date_nudge_mode" },
  { id: "nudge_date", titleKey: "guide.f_nudge_date", summaryKey: "guide.sum_nudge_date", figure: "auto_change", highlight: "nudge", settingsTarget: "date_nudge_mode" },
  { id: "nudge_region", titleKey: "guide.f_nudge_region", summaryKey: "guide.sum_nudge_region", figure: "auto_change", highlight: "nudge", related: ["data_map"], settingsTarget: "region_nudge_mode" },
  { id: "nudge_link", titleKey: "guide.f_nudge_link", summaryKey: "guide.sum_nudge_link", figure: "auto_change", highlight: "link", related: ["data_map"], settingsTarget: "paste_link_nudge" },
  { id: "tier_refine", titleKey: "aiCapabilities.tier_refine_title", summaryKey: "aiCapabilities.tier_refine_hint", figure: "auto_change", highlight: "refine", related: ["data_map"] },
  { id: "tier_organize", titleKey: "aiCapabilities.tier_organize_title", summaryKey: "aiCapabilities.tier_organize_hint", figure: "auto_change", highlight: "organize", related: ["data_map"] },
  { id: "tier_gather", titleKey: "aiCapabilities.tier_gather_title", summaryKey: "aiCapabilities.tier_gather_hint", figure: "auto_change", highlight: "collect", related: ["data_map", "collect"] },
];

export function getFeatureBrief(id: string): FeatureBrief | undefined {
  return FEATURE_BRIEFS.find((b) => b.id === id);
}

/** 데이터 지도에 새 화살표가 생기면 여는 안내(GRILL Q5). */
export const ARROW_GUIDE: Record<DataArrow, string> = {
  ai: "ai",
  web: "web_search",
  location: "region",
  collect: "collect",
  devices: "sync",
};

/** seenFeatureBriefs 의 시딩 표식. v1 = 옛 기능 단위, v2 = 화살표 단위(2026-11-20). */
export const FEATURE_BRIEF_SEED_SENTINEL = "__seeded_v1__";
export const FEATURE_BRIEF_SEED_SENTINEL_V2 = "__seeded_v2__";
