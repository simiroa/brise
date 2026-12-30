/**
 * 브리프 블록 목록 한 벌(PLAN-2026-11-27-brief-blocks-table) — 설정 표와 브리프가 같은 목록·같은 판정을 쓴다.
 * 켜짐 저장: `briefing_hidden_blocks` 하나(숨긴 id 배열, Rust BRIEF_BLOCK_IDS 와 같은 목록).
 * 머리 날짜·인사는 잠금이라 목록에 없다(Q4).
 */
import { useSettingsStore } from "../stores/settings";
import type { SettingsTarget } from "../lib/openSettings";

export type BriefBlockId =
  | "hero_weather"
  | "hero_phrase"
  | "axis"
  | "habits"
  | "notices"
  | "overdue"
  | "upcoming"
  | "collect_review"
  | "proposals"
  | "quick_note"
  | "recent_notes";

export interface BriefBlock {
  id: BriefBlockId;
  side: "head" | "left" | "right";
  /** 줄 이름·설명 — 키를 글자 그대로 두어 i18n 검사가 쓰임을 본다. */
  label: string;
  hint: string;
  /** 옛 딥링크·검색 앵커를 그대로 받는 줄(openSettings agenda · 설정 검색 색인). 생략 = brief_block_<id>. */
  anchor?: string;
  /** 펼치면 이 표 안에 옵션 칸이 있는 줄(칸 그리기는 BriefBlocksSection). */
  panel?: true;
  /** 옵션이 다른 설정 칸에 사는 줄 — 펼치면 그리로 가는 링크(복제하지 않는다, Q2). */
  link?: { to: SettingsTarget; label: string };
  /** 펼친 칸 안의 앵커 — 딥링크가 오면 이 줄을 펼친다(W3). */
  innerAnchors?: readonly string[];
}

/** 블록 메타의 SSOT — 새 블록은 여기 한 줄(+ Rust BRIEF_BLOCK_IDS, 옵션 칸이 있으면 BriefBlocksSection 의 detail). */
export const BRIEF_BLOCKS: readonly BriefBlock[] = [
  { id: "hero_weather", side: "head", label: "settings.brief_block_hero_weather", hint: "settings.brief_block_hero_weather_hint", link: { to: "weather", label: "settings.brief_block_go_weather" } },
  { id: "hero_phrase", side: "head", label: "settings.brief_block_hero_phrase", hint: "settings.brief_block_hero_phrase_hint", anchor: "phrase_packs", panel: true, innerAnchors: ["phrase_sources"] },
  { id: "axis", side: "left", label: "settings.brief_block_axis", hint: "settings.brief_block_axis_hint", link: { to: "calendar_work_hours", label: "settings.brief_block_go_work_hours" } },
  { id: "habits", side: "left", label: "settings.brief_block_habits", hint: "settings.brief_block_habits_hint", link: { to: "habits", label: "settings.brief_block_go_habits" } },
  { id: "notices", side: "right", label: "settings.brief_block_notices", hint: "settings.brief_block_notices_hint" },
  { id: "overdue", side: "right", label: "settings.brief_block_overdue", hint: "settings.brief_block_overdue_hint" },
  { id: "upcoming", side: "right", label: "settings.briefing_show_upcoming", hint: "settings.briefing_show_upcoming_hint", anchor: "briefing_show_upcoming", panel: true, innerAnchors: ["briefing_upcoming_hours"] },
  { id: "collect_review", side: "right", label: "settings.briefing_show_collect_review", hint: "settings.briefing_show_collect_review_hint", anchor: "briefing_show_collect_review" },
  { id: "proposals", side: "right", label: "settings.brief_block_proposals", hint: "settings.brief_block_proposals_hint" },
  { id: "quick_note", side: "right", label: "settings.brief_block_quick_note", hint: "settings.brief_block_quick_note_hint", panel: true, innerAnchors: ["quick_note_folder"] },
  { id: "recent_notes", side: "right", label: "settings.brief_block_recent_notes", hint: "settings.brief_block_recent_notes_hint" },
];

export const briefBlockAnchor = (b: BriefBlock): string => b.anchor ?? `brief_block_${b.id}`;
export const briefBlockExpandable = (b: BriefBlock): boolean => !!(b.panel || b.link);

/** 딥링크 앵커 → 펼칠 줄(W3) — 줄 자체 앵커와 펼친 칸 안의 앵커 모두. */
export function blockForAnchor(name: string): BriefBlockId | null {
  const b = BRIEF_BLOCKS.find((x) => briefBlockAnchor(x) === name || x.innerAnchors?.includes(name));
  return b && briefBlockExpandable(b) ? b.id : null;
}

type S = ReturnType<typeof useSettingsStore.getState>;

/** 스토어 상태에서 블록 켜짐 판정 — 훅·설정 표·테스트가 같은 함수. */
export function briefBlockOn(s: Pick<S, "briefingHiddenBlocks">, id: BriefBlockId): boolean {
  return !s.briefingHiddenBlocks.includes(id);
}

export function useBriefBlockOn(id: BriefBlockId): boolean {
  return useSettingsStore((s) => briefBlockOn(s, id));
}

export async function setBriefBlockOn(id: BriefBlockId, on: boolean): Promise<void> {
  const s = useSettingsStore.getState();
  // 목록 밖 id(옛 "update" 등)는 이참에 걷는다 — Rust 가 모르는 id 를 거부한다.
  const rest = s.briefingHiddenBlocks.filter((x) => x !== id && BRIEF_BLOCKS.some((b) => b.id === x));
  await s.setBriefingHiddenBlocks(on ? rest : [...rest, id]);
}

/** "기본값으로"(Q6) — 켜기만 전부 복원, 옵션은 그대로. 되돌리기용으로 이전 값을 돌려준다. */
export async function resetBriefBlocks(): Promise<() => Promise<void>> {
  const prev = useSettingsStore.getState().briefingHiddenBlocks;
  await useSettingsStore.getState().setBriefingHiddenBlocks([]);
  return () => useSettingsStore.getState().setBriefingHiddenBlocks(prev);
}
