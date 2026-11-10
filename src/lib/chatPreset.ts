import type { AiActionPreset } from "../stores/aiPrompts";
import { SIDEBAR_SAVE_MEMO_ID } from "../stores/aiPresets";

/**
 * 사이드바 챗 프리셋(오너 지시 2026-10-30) — 고르면 입력창에 문장을 넣지 않고 **칩**으로 등록된다.
 * 칩 = "이 지시가 적용됐으니 내용을 입력하라"는 뜻. 보낼 때 `composeChatPreset` 이 지시 + 사용자 입력을 합친다.
 * 지시문은 "지시 + (있을 수도 없을 수도 있는) 덧붙인 내용" 구조로 읽히도록 이 파일이 대상 문구를 보탠다.
 */

/** 대상을 "덧붙인 내용 → 없으면 지금 노트 → 없으면 직전 대화" 순으로 읽는 변환형 프리셋. */
const TARGETED = new Set(["list", "organize", "summarize", "proofread", "diagram"]);

/** 입력 없이는 의미가 없는 프리셋 — 칩만으로는 보낼 수 없다(내용저장은 입력이 곧 메모). */
export function chatPresetNeedsInput(p: Pick<AiActionPreset, "id">): boolean {
  return p.id === SIDEBAR_SAVE_MEMO_ID;
}

export function composeChatPreset(p: Pick<AiActionPreset, "id" | "prompt">, input: string): string {
  const base = p.prompt.trim();
  const text = input.trim();
  const targeted = TARGETED.has(p.id);
  if (text) return `${base}\n\n${targeted ? "대상(덧붙인 내용):" : "덧붙인 내용(요청에 맞게 반영):"}\n${text}`;
  return targeted ? `${base}\n\n대상: 지금 보고 있는 노트. 노트가 없으면 직전 대화.` : base;
}

/** 말풍선에 접혀 보이는 이름표 — 입력이 있으면 `이름: 입력`. 펼치면 실제 전달 본문. */
export function chatPresetLabel(name: string, input: string): string {
  const text = input.trim().replace(/\s+/g, " ");
  return text ? `${name}: ${[...text].slice(0, 40).join("")}${[...text].length > 40 ? "…" : ""}` : name;
}

/** 칩 라벨 — `이름: 대상`(대상 = 열린 노트 제목, 12자에서 말줄임). 대상이 없으면 이름만. */
export function chatPresetChipLabel(name: string, targetTitle?: string): string {
  const title = targetTitle?.trim();
  if (!title) return name;
  const chars = [...title];
  return `${name}: ${chars.slice(0, 12).join("")}${chars.length > 12 ? "…" : ""}`;
}

/** 툴팁 길이 상한 — 12줄·600자. */
export function clampTooltip(full: string): string {
  const lines = full.split("\n");
  const cut = lines.slice(0, 12).join("\n");
  return cut.length > 600 || lines.length > 12 ? `${cut.slice(0, 600)}…` : cut;
}

/** 칩 툴팁 — 실제로 갈 프롬프트 전문(입력은 아직 없으니 빈 입력 기준). */
export function chatPresetTooltip(p: Pick<AiActionPreset, "id" | "prompt">): string {
  if (p.id === SIDEBAR_SAVE_MEMO_ID) return "";
  return clampTooltip(composeChatPreset(p, ""));
}

/** 메뉴 행의 아이콘 이름(askAiPresets.tileIcon 어휘). */
export function chatPresetIcon(id: string): string | undefined {
  return (
    {
      save_memo: "feather",
      list: "list",
      organize: "align-left",
      summarize: "file-text",
      proofread: "spell-check",
      diagram: "network",
      ask_note: "message-circle",
      find_related: "network",
      fill_note: "plus",
      rename_plan: "tag",
      prune_plan: "scissors",
    } as Record<string, string>
  )[id];
}
