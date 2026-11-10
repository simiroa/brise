import { describe, it, expect } from "vitest";
import {
  BUILTIN_DEFS,
  DIAGRAM_EDIT_ID,
  DIAGRAM_EXPAND_BRANCH_ID,
  DIAGRAM_TIDY_ID,
  DIAGRAM_PROMPT,
  DIAGRAM_EDIT_PROMPT,
  DIAGRAM_EXPAND_BRANCH_PROMPT,
  DIAGRAM_TIDY_PROMPT,
  DIAGRAM_LEGACY_MARKERS,
  buildDiagramEditPrompt,
  buildDiagramExpandBranchPrompt,
  cleanDiagramText,
  healEngineInstruction,
  stripTextFence,
} from "./aiPrompts";
import { parseText } from "../components/diagram/text";
import { CHART_TYPES } from "../lib/sheet/chartTypes";

const promptOf = (id: string) => BUILTIN_DEFS.find((d) => d.id === id)!.prompt;

const TEXT_SOURCE = "세종 ^n1\n  장영실 ^n2\n    -> 측우기: 발명\n  측우기 ^n3";

/** 프롬프트 안 예시 블록(머리줄 다음 줄부터 빈 줄 전까지) — 예시가 실제 문법을 지키는지 파서로 확인한다. */
const exampleOf = (prompt: string, head: string) => prompt.split(head)[1].split("\n\n")[0].replace(/^\n/, "");

describe("aiPrompts — 관계도 프롬프트 조립", () => {
  it("buildDiagramEditPrompt keeps the source verbatim before the request", () => {
    const built = buildDiagramEditPrompt("RULES", TEXT_SOURCE, "정인지 추가");
    expect(built.startsWith("RULES")).toBe(true);
    expect(built).toContain(TEXT_SOURCE);
    expect(built.indexOf(TEXT_SOURCE)).toBeLessThan(built.lastIndexOf("정인지 추가"));
  });

  it("buildDiagramExpandBranchPrompt names the node by label and its ^id tail (what the model sees)", () => {
    const built = buildDiagramExpandBranchPrompt("RULES", TEXT_SOURCE, "n2", "장영실");
    expect(built).toContain(TEXT_SOURCE);
    expect(built).toContain('"장영실" (^n2)');
    expect(buildDiagramExpandBranchPrompt("RULES", TEXT_SOURCE, "n2")).toContain("^n2");
  });
});

describe("관계도 AI 프롬프트 — 텍스트 문법(PLAN-2026-10-30 R5)", () => {
  it("DIAGRAM_PROMPT 는 문법·예시·금지 사항을 가르치고, 예시는 파서를 그대로 통과한다(id 꼬리 없음)", () => {
    expect(promptOf("diagram")).toBe(DIAGRAM_PROMPT);
    expect(DIAGRAM_PROMPT).toContain("-> 대상 노드 라벨");
    expect(DIAGRAM_PROMPT).toContain("코드 펜스");
    const example = exampleOf(DIAGRAM_PROMPT, "예시:");
    expect(example).not.toMatch(/\^n\d/);
    const r = parseText(example);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.diagram.nodes.length).toBeGreaterThanOrEqual(5);
      expect(r.diagram.edges).toHaveLength(1);
    }
  });

  it("고치기 3종은 ^id 보존 규칙을 싣고, 수정 예시는 남긴 노드의 꼬리를 그대로 둔다", () => {
    for (const p of [DIAGRAM_EDIT_PROMPT, DIAGRAM_EXPAND_BRANCH_PROMPT, DIAGRAM_TIDY_PROMPT]) {
      expect(p).toContain("꼬리를 글자 그대로");
      expect(p).toContain("새로 더하는 노드에는 꼬리를 붙이지 마세요");
    }
    const r = parseText(exampleOf(DIAGRAM_EDIT_PROMPT, "고객 아래에 신규 고객 추가:"));
    expect(r.ok && r.diagram.nodes.map((n) => n.id)).toEqual(["n1", "n2", "n4", "n3"]);
  });

  it("BUILTIN_DEFS: 전체 정리가 있고 진행 상황 갱신은 없다", () => {
    const tidy = BUILTIN_DEFS.find((d) => d.id === DIAGRAM_TIDY_ID);
    expect(tidy).toMatchObject({ kind: "diagram", nameKey: "ai.action_default_name_diagram_tidy", prompt: DIAGRAM_TIDY_PROMPT });
    expect(BUILTIN_DEFS.some((d) => d.id === "diagram_progress")).toBe(false);
  });
});

describe("healEngineInstruction — 옛 관계도 지침은 현재 기본값으로", () => {
  const ids = ["diagram", DIAGRAM_EDIT_ID, DIAGRAM_EXPAND_BRANCH_ID, DIAGRAM_TIDY_ID];

  it("현재 기본값은 멱등이다(새 문장에 옛 표식이 섞이면 사용자가 고친 지침까지 날아간다)", () => {
    for (const id of ids) expect(healEngineInstruction(id, promptOf(id))).toBe(promptOf(id));
    for (const id of ids) for (const m of DIAGRAM_LEGACY_MARKERS) expect(promptOf(id)).not.toContain(m);
  });

  it("JSON IR · mermaid · 배치/상태 어휘가 든 저장분은 통째로 현재 기본값이 된다", () => {
    expect(healEngineInstruction("diagram", "관계도 JSON IR v1을 작성하는 도우미입니다.")).toBe(DIAGRAM_PROMPT);
    expect(healEngineInstruction("diagram", "flowchart TD 로 그리세요")).toBe(DIAGRAM_PROMPT);
    expect(healEngineInstruction(DIAGRAM_EDIT_ID, "`%% brise:` 줄을 보존하세요")).toBe(DIAGRAM_EDIT_PROMPT);
    expect(healEngineInstruction(DIAGRAM_EXPAND_BRANCH_ID, '최상위 "layout" 을 쓰세요')).toBe(DIAGRAM_EXPAND_BRANCH_PROMPT);
    expect(healEngineInstruction(DIAGRAM_TIDY_ID, '"states" 배열을 유지하세요')).toBe(DIAGRAM_TIDY_PROMPT);
  });

  it("사용자가 새 형식으로 고친 지침과 관계도 밖의 지침은 건드리지 않는다", () => {
    const custom = "나만의 관계도 규칙\n- keep the layout compact, label states in English";
    expect(healEngineInstruction("diagram", custom)).toBe(custom);
    expect(healEngineInstruction("sheet", "스프레드시트 JSON IR")).toBe("스프레드시트 JSON IR");
  });
});

describe("cleanDiagramText — 작은 모델이 덧붙이는 것만 걷는다", () => {
  it("언어 꼬리와 무관하게 감싼 코드 펜스를 걷는다", () => {
    expect(cleanDiagramText("```text\n세종\n  장영실\n```")).toBe("세종\n  장영실");
    expect(cleanDiagramText("```\n세종\n```")).toBe("세종");
  });

  it("줄 앞 글머리 기호는 걷되 들여쓰기와 -> 연결 줄은 그대로", () => {
    expect(cleanDiagramText("- 세종\n  - 장영실\n    -> 세종: 섬김\n  1. 측우기")).toBe("세종\n  장영실\n    -> 세종: 섬김\n  측우기");
  });
});

describe("시트 AI 프롬프트 — sheet / sheet_edit", () => {
  it("defines sheet create and edit prompts with JSON schemas", () => {
    const create = promptOf("sheet");
    expect(create).toContain("스프레드시트 JSON");
    expect(create).toContain('"v": 1');
    expect(create).toContain('"cells"');

    const edit = promptOf("sheet_edit");
    expect(edit).toContain("기존 스프레드시트의 내용을 사용자의 요청에 맞게 수정");
  });

  it("W5: enforces formulajs dialect, forbids thousand separators, and establishes row 1 header convention", () => {
    const create = promptOf("sheet");
    expect(create).toContain("1행은");
    expect(create).toContain("헤더");
    expect(create).toContain("천 단위 쉼표");
    expect(create).toContain("@formulajs/formulajs");

    const edit = promptOf("sheet_edit");
    expect(edit).toContain("1행은");
    expect(edit).toContain("헤더");
    expect(edit).toContain("천 단위 쉼표");
    expect(edit).toContain("@formulajs/formulajs");
  });

  it("W6: lists all 9 registry chart type ids in both the create and edit prompts", () => {
    for (const id of CHART_TYPES.map((c) => c.id)) {
      expect(promptOf("sheet")).toContain(id);
      expect(promptOf("sheet_edit")).toContain(id);
    }
  });
});


describe("stripTextFence", () => {
  it("removes ```html ... ``` fences", () => {
    const raw = "```html\n<p>Hello world</p>\n```";
    expect(stripTextFence(raw)).toBe("<p>Hello world</p>");
  });

  it("removes ```markdown ... ``` and ```md ... ``` fences", () => {
    const rawMd = "```markdown\n# Header\n- item\n```";
    expect(stripTextFence(rawMd)).toBe("# Header\n- item");

    const rawShort = "```md\n# Header\n- item\n```";
    expect(stripTextFence(rawShort)).toBe("# Header\n- item");
  });

  it("removes bare ``` ... ``` fences", () => {
    const raw = "```\nJust text\n```";
    expect(stripTextFence(raw)).toBe("Just text");
  });

  it("preserves text that has no surrounding fence", () => {
    const raw = "<p>Plain paragraph</p>\n- item";
    expect(stripTextFence(raw)).toBe(raw);
  });
});
