/**
 * §9 사용성 정책(`specs/brain/usability.yaml`) 로더 — UI가 숫자·스위치를 코드에 흩어 두지 않고 한 곳에서 읽는다.
 */
import rawUsabilityYaml from "../../../specs/brain/usability.yaml?raw";
import { reportFallback } from "../../lib/diag";

export interface BrainUsabilityPolicy {
  version: number;
  undo_toast_ms: number;
  skip_ai_on_matching_signature: boolean;
  assumed_time_step_min: number;
  max_questions_per_check: number;
  side_hint_single_mistake_only: boolean;
  enter_once: "reparse";
  enter_twice: "new_line";
  enter_double_window_ms: number;
  parse_debounce_ms: number;
}

export const USABILITY_DEFAULTS: BrainUsabilityPolicy = {
  version: 1,
  undo_toast_ms: 8000,
  skip_ai_on_matching_signature: true,
  assumed_time_step_min: 30,
  max_questions_per_check: 3,
  side_hint_single_mistake_only: true,
  enter_once: "reparse",
  enter_twice: "new_line",
  enter_double_window_ms: 1200,
  parse_debounce_ms: 450,
};

function stripHashComments(raw: string): string {
  return raw
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n")
    .trim();
}

function parseSimpleYamlScalar(val: string): string | number | boolean {
  const s = val.trim();
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s.replace(/^["']|["']$/g, "");
}

export function parseUsabilitySpec(raw: string): BrainUsabilityPolicy {
  const cleaned = stripHashComments(raw);
  let parsed: Record<string, unknown> | null = null;
  if (cleaned.startsWith("{")) {
    try {
      const obj = JSON.parse(cleaned);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        parsed = obj as Record<string, unknown>;
      }
    } catch (err) {
      reportFallback("brain", "usability_yaml_json_parse_failed", err instanceof Error ? err.message : String(err));
    }
  }
  if (!parsed) {
    const obj: Record<string, unknown> = {};
    for (const line of cleaned.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed === "{" || trimmed === "}") continue;
      const idx = trimmed.indexOf(":");
      if (idx <= 0) continue;
      const key = trimmed.slice(0, idx).trim().replace(/^["']|["']$/g, "");
      const val = trimmed.slice(idx + 1).replace(/,\s*$/, "").trim();
      if (key) obj[key] = parseSimpleYamlScalar(val);
    }
    parsed = obj;
  }
  const num = (k: keyof BrainUsabilityPolicy, min: number): number => {
    const v = parsed?.[k];
    return typeof v === "number" && Number.isFinite(v) && v >= min ? v : (USABILITY_DEFAULTS[k] as number);
  };
  const bool = (k: keyof BrainUsabilityPolicy): boolean => {
    const v = parsed?.[k];
    return typeof v === "boolean" ? v : (USABILITY_DEFAULTS[k] as boolean);
  };
  return {
    version: num("version", 1),
    undo_toast_ms: num("undo_toast_ms", 1000),
    skip_ai_on_matching_signature: bool("skip_ai_on_matching_signature"),
    assumed_time_step_min: num("assumed_time_step_min", 1),
    max_questions_per_check: num("max_questions_per_check", 1),
    side_hint_single_mistake_only: bool("side_hint_single_mistake_only"),
    enter_once: parsed?.enter_once === "reparse" ? "reparse" : USABILITY_DEFAULTS.enter_once,
    enter_twice: parsed?.enter_twice === "new_line" ? "new_line" : USABILITY_DEFAULTS.enter_twice,
    enter_double_window_ms: num("enter_double_window_ms", 200),
    parse_debounce_ms: num("parse_debounce_ms", 50),
  };
}

export const USABILITY: BrainUsabilityPolicy = parseUsabilitySpec(rawUsabilityYaml);
