import { beforeEach, describe, expect, it } from "vitest";
import { applyHistory, parsePetMessageMeta } from "../plugins/pet/bridge/petChatHistory";
import { droppedNotice, isVisionKnownNo, modelKeyOf, noteVisionResult, parseContextChips, resetVisionMemory } from "./chatContext";

describe("chatContext", () => {
  beforeEach(() => resetVisionMemory());

  it("parses meta.context into chips, dropping malformed entries; survives a history reload", () => {
    const raw = JSON.stringify({ context: [{ kind: "preset", label: "요약하기" }, { kind: "image", label: "a.png", state: "dropped" }, { kind: "x", label: "?" }, { label: "no kind" }] });
    const parsed = parsePetMessageMeta(raw);
    expect(parsed.context).toEqual([{ kind: "preset", label: "요약하기" }, { kind: "image", label: "a.png", state: "dropped" }]);
    const [item] = applyHistory([{ id: "1", role: "user", text: "hi", created_at: "t1", meta: raw } as never]);
    expect(item.context).toHaveLength(2);
    expect(parseContextChips("nope")).toBeUndefined();
  });

  it("notice names only chips that were dropped, by reason", () => {
    expect(droppedNotice(undefined)).toBe("");
    expect(droppedNotice([{ kind: "file", label: "a.txt" }])).toBe("");
    const both = droppedNotice([
      { kind: "image", label: "a.png", state: "dropped" },
      { kind: "note", label: "n", state: "dropped" },
    ]);
    expect(both).toContain("1");
    expect(both.length).toBeGreaterThan(10);
  });

  it("remembers a failed image turn per provider/model, clears on success, and does not leak across models", () => {
    const a = modelKeyOf({ ai_provider: "Ollama", ai_model: "llama3" });
    const b = modelKeyOf({ ai_provider: "ollama", ai_model: "llava" });
    expect(isVisionKnownNo(a)).toBe(false);
    noteVisionResult(a, "fallback_text");
    expect(isVisionKnownNo(a)).toBe(true);
    expect(isVisionKnownNo(b)).toBe(false);
    noteVisionResult(a, "used");
    expect(isVisionKnownNo(a)).toBe(false);
  });
});
