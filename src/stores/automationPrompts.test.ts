import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { BUILTIN_DEFS, ENGINE_INSTRUCTION_DEFS } from "./aiPrompts";
import { AUTOMATION_INSTRUCTION_DEFS, EDITABLE_INSTRUCTION_DEFS, loadAutomationPrompt } from "./automationPrompts";
import { getEngineInstruction } from "./aiInstructions";

const file = (n: string) => readFileSync(`specs/ai/prompts/automation/${n}`, "utf8");

describe("정돈 프롬프트 편집 항목 (WB1)", () => {
  it("로더는 Rust automation::load_prompt 와 같다 — CRLF 정규화·맨 앞 주석 제거·앞뒤 공백 정리", () => {
    expect(loadAutomationPrompt("<!--\n메모\n-->\r\n본문 {{X}}\r\n끝\r\n")).toBe("본문 {{X}}\n끝");
    expect(loadAutomationPrompt("주석 없음")).toBe("주석 없음");
  });

  it("분류·주제 노트 지침의 기본값은 번들 파일에서 주석만 뺀 문장이다(자리표시자 유지)", () => {
    const classify = AUTOMATION_INSTRUCTION_DEFS.find((d) => d.id === "automation_classify")!.prompt;
    const knowledge = AUTOMATION_INSTRUCTION_DEFS.find((d) => d.id === "automation_knowledge")!.prompt;
    expect(classify).toBe(loadAutomationPrompt(file("classify.md")));
    expect(classify).toContain("{{FOLDERS}}");
    expect(classify).toContain("{{EXISTING_TOPICS}}");
    expect(classify.startsWith("<!--")).toBe(false);
    expect(knowledge).toBe(loadAutomationPrompt(file("knowledge.md")));
  });

  it("편집 가능 목록에는 있지만 실행 가능한 액션(BUILTIN_DEFS)으로는 새지 않는다", () => {
    const ids = AUTOMATION_INSTRUCTION_DEFS.map((d) => d.id);
    expect(EDITABLE_INSTRUCTION_DEFS.map((d) => d.id)).toEqual(expect.arrayContaining(ids));
    expect(BUILTIN_DEFS.some((d) => ids.includes(d.id))).toBe(false);
    expect(ENGINE_INSTRUCTION_DEFS.some((d) => ids.includes(d.id))).toBe(false);
  });

  it("지침 저장소의 기본값 조회가 정돈 지침도 안다", () => {
    expect(getEngineInstruction("automation_classify")).toContain("{{FOLDERS}}");
  });
});
