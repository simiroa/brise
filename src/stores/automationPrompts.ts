// 세컨드 브레인 정돈 프롬프트(WB1) — 엔진 지침 목록(ENGINE_INSTRUCTION_DEFS)과 **일부러 따로** 둔다: 그 목록은 BUILTIN_DEFS 로
// 흘러 모바일 시트·챗 프리셋에 "실행 가능한 액션"으로 뜨는데, 이 둘은 밤 정돈이 읽는 시스템 프롬프트라 실행 표면이 없다.
// 또 **부팅 번들 밖**이다(문장이 약 6KB — 설정 창 부팅 래칫이 잡았다): 이 모듈은 편집기(AiSettings)와 세컨드 브레인 카드만 import 하고,
// 불리는 순간 지침 저장소에 자기 기본값을 등록한다(registerInstructionDefaults) — 그전엔 저장소가 이 id 의 기본값을 모른다(편집기 밖에선 필요 없다).
import AUTOMATION_CLASSIFY_FILE from "../../specs/ai/prompts/automation/classify.md?raw";
import AUTOMATION_KNOWLEDGE_FILE from "../../specs/ai/prompts/automation/knowledge.md?raw";
import { ENGINE_INSTRUCTION_DEFS, type EngineInstructionDef } from "./aiPrompts";
import { registerInstructionDefaults } from "./aiInstructions";

/** Rust `automation::load_prompt` 와 같은 규칙 — CRLF 정규화, 맨 앞 HTML 주석 제거, 앞뒤 공백 정리. */
export function loadAutomationPrompt(raw: string): string {
  let s = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (s.trimStart().startsWith("<!--")) {
    const end = s.indexOf("-->");
    if (end >= 0) s = s.slice(end + 3).replace(/^[ \t]*\n?/, "");
  }
  return s.trim();
}

export const AUTOMATION_CLASSIFY_ID = "automation_classify";
export const AUTOMATION_KNOWLEDGE_ID = "automation_knowledge";

export const AUTOMATION_INSTRUCTION_DEFS: EngineInstructionDef[] = [
  { id: AUTOMATION_CLASSIFY_ID, nameKey: "ai.action_default_name_automation_classify", prompt: loadAutomationPrompt(AUTOMATION_CLASSIFY_FILE), kind: "text" },
  { id: AUTOMATION_KNOWLEDGE_ID, nameKey: "ai.action_default_name_automation_knowledge", prompt: loadAutomationPrompt(AUTOMATION_KNOWLEDGE_FILE), kind: "text" },
];

/** 편집기가 보는 목록 = 엔진 지침 + 정돈 프롬프트. */
export const EDITABLE_INSTRUCTION_DEFS: EngineInstructionDef[] = [...ENGINE_INSTRUCTION_DEFS, ...AUTOMATION_INSTRUCTION_DEFS];

registerInstructionDefaults(AUTOMATION_INSTRUCTION_DEFS);
