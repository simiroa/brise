import { call, callSilent, emitNotice } from "./invoke";
import { isBrowser } from "./env";
import { t } from "../i18n/t";
import { reportFallback, safeErrorDetail } from "./diag";
import { useSettingsStore } from "../stores/settings";
import { aiProfileArgs } from "../stores/ai";
import type { AiGenerateFromPromptOutput, NotebookContext } from "./commands.gen";

/**
 * 챗 기억 → 노트북 맥락(PLAN-2026-11-02-brain-longevity L4, GRILL R2 "제안만, 저장은 클릭").
 *
 * - 턴마다 추출(`extractChatMemoryCandidates`): `ai_chat_memory` 를 켠 사람만, 1인칭 휴리스틱을 지난 턴만 모델 1회 —
 *   **저장하지 않고** 후보 문장만 돌려준다. 호출자(chatPipeline)가 그 턴 말풍선에 "맥락에 추가" 칩으로 붙인다.
 * - "이 대화 정리"(`proposeChatTidy`) — 기억/결정 후보, 저장은 사용자가 고른 뒤.
 * - 저장(`saveChatMemories`)은 노트북 맥락의 한 섹션 끝에 한 줄씩(`notebook_context_append`) — 쓰기는 사람 클릭뿐.
 * 실패는 조용히 진단에만(메모리는 부가 기능 — 채팅 자체를 방해하지 않음).
 */

/** 기억 한 문장의 글자 상한 — 옛 chat_memory 와 같은 200자. */
const MEMORY_MAX_CHARS = 200;

const EXTRACT_PROMPT = `Analyze the following conversation turn between User and Assistant.
If the User explicitly mentions a permanent personal fact, background, preference, habit, or interest (e.g. "I am a designer", "I live in Paris", "I like cats", "My dog's name is Choco"), extract it as a short, standalone factual sentence in the same language as the user (e.g. "사용자는 디자이너로 일하고 있다", "User lives in Paris").
Do NOT extract temporary requests, questions, emotional states, task instructions, or assistant statements.
If no permanent personal fact is mentioned by the user, return an empty JSON array: []

Respond ONLY with a JSON array of strings, for example:
["Fact 1", "Fact 2"] or []`;

/** 모델 답에서 JSON 문자열 배열을 뽑는다 — 앞뒤 설명이 붙어도 첫 `[` 부터 마지막 `]` 만 본다. */
function parseMemoryItems(text: string): string[] {
  const t0 = text.trim();
  const jsonStart = t0.indexOf("[");
  const jsonEnd = t0.lastIndexOf("]");
  if (jsonStart < 0 || jsonEnd <= jsonStart) return [];
  const parsed = JSON.parse(t0.slice(jsonStart, jsonEnd + 1));
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

const MANUAL_CONTEXT_CHARS = 6000;

/** "이 대화 정리"(PLAN-2026-10-30 W5, GRILL Q6) — 기억(나에 대한 것)과 결정(일·세상에 대한 것)을 한 번에 뽑는다. */
const TIDY_PROMPT = `Read the following conversation between User and Assistant and list what is worth keeping, in the user's language.
Two kinds:
- "memory": a permanent personal fact about the user (background, preference, habit). Short standalone sentence.
- "decision": something the user decided or concluded about their work or the world (a choice, a plan, a conclusion), with enough context to stand alone later (1-3 sentences).
Do NOT include questions, temporary requests, or things merely discussed without a conclusion.
Respond ONLY with a JSON array like [{"kind":"memory","text":"..."},{"kind":"decision","text":"..."}] or [].`;

export interface TidyCandidate {
  kind: "memory" | "decision";
  text: string;
}

/** 노트북 맥락 섹션 키 — Rust repo/notebook_context.rs SECTIONS 와 같다. */
export type ContextSectionKey = "me" | "standards" | "ongoing";

function parseTidyItems(text: string): TidyCandidate[] {
  const t0 = text.trim();
  const jsonStart = t0.indexOf("[");
  const jsonEnd = t0.lastIndexOf("]");
  if (jsonStart < 0 || jsonEnd <= jsonStart) return [];
  const parsed = JSON.parse(t0.slice(jsonStart, jsonEnd + 1));
  if (!Array.isArray(parsed)) return [];
  const out: TidyCandidate[] = [];
  for (const item of parsed) {
    if (typeof item === "string" && item.trim()) out.push({ kind: "memory", text: item });
    else if (item && typeof item === "object" && typeof item.text === "string" && item.text.trim()) {
      out.push({ kind: item.kind === "decision" ? "decision" : "memory", text: item.text });
    }
  }
  return out;
}

/** 지금 맥락에 이미 있는 줄(앞의 "- " 를 뗀 것) — 같은 문장을 다시 제안하지 않으려고. 읽기 실패는 빈 집합(제안이 조금 겹칠 뿐). */
async function existingContextLines(): Promise<Set<string>> {
  try {
    const ctx = await callSilent<NotebookContext>("notebook_context_get", {});
    return new Set(
      (ctx?.sections ?? []).flatMap((s) => s.body.split("\n").map((l) => l.trim().replace(/^- /, "").trim())).filter(Boolean),
    );
  } catch {
    // silent-ok: callSilent 가 진단을 남겼다 — 중복 거르기만 빠진다.
    return new Set();
  }
}

/**
 * 사용자가 "이 대화에서 기억 추출" 을 눌렀을 때 — 대화 **전체**에서 기억할 만한 사실 후보를 뽑아 돌려준다(저장하지 않는다).
 * 이미 맥락에 있는 문장은 걸러낸다. 실패와 "기억할 게 없음"을 구분한다: 후보가 없으면 `[]`, 모델 호출이 실패하면 `null`
 * (call() 이 토스트를 띄운 뒤라 호출자는 모달을 열지 않으면 된다). 답이 JSON 배열이 아니면 진단에 남기고 `[]`.
 */
export async function proposeChatMemories(
  turns: { role: "user" | "assistant"; text: string }[],
): Promise<string[] | null> {
  const out = await proposeChatTidy(turns, { decisions: false });
  return out && out.map((c) => c.text);
}

/**
 * "이 대화 정리" — 후보마다 기억/결정 배지. `decisions:false`(세컨드 브레인 꺼짐)면 기억만 묻는 옛 프롬프트를 쓴다.
 * 실패/없음 구분은 위 설명과 같다(`null` = 호출 실패, `[]` = 후보 없음).
 */
export async function proposeChatTidy(
  turns: { role: "user" | "assistant"; text: string }[],
  opts: { decisions: boolean },
): Promise<TidyCandidate[] | null> {
  if (!useSettingsStore.getState().aiEnabled) return [];
  const transcript = turns
    .filter((m) => m.text.trim())
    .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.text.trim()}`)
    .join("\n")
    .slice(-MANUAL_CONTEXT_CHARS);
  if (transcript.length < 4) return [];
  let res: AiGenerateFromPromptOutput | undefined;
  try {
    // call() = 토스트 + rethrow(함정 8). 키 없음·네트워크·403 이 빈 결과처럼 보이면 안 된다. aiProfileArgs() 도 call() 이다.
    res = await call<AiGenerateFromPromptOutput>("ai_generate_from_prompt", {
      prompt: opts.decisions
        ? TIDY_PROMPT
        : EXTRACT_PROMPT.replace("the following conversation turn", "the following conversation"),
      context_text: transcript,
      // 'extract' = 노트북 맥락을 싣지 않는 구조화 추출(서버, PLAN-2026-11-14 W5).
      purpose: "extract",
      ...(await aiProfileArgs({ service: "chat_ai_profile" })),
    });
  } catch {
    return null; // 실패 기록·토스트는 call() 이 이미 남겼다.
  }
  if (!res?.generated) return [];
  try {
    const existing = await existingContextLines();
    const seen = new Set<string>();
    const out: TidyCandidate[] = [];
    for (const item of parseTidyItems(res.generated)) {
      // 결정은 본문이 길 수 있다 — 기억 상한은 기억에만.
      const clean = item.kind === "memory" ? item.text.trim().slice(0, MEMORY_MAX_CHARS) : item.text.trim();
      if (clean && !existing.has(clean) && !seen.has(clean)) {
        seen.add(clean);
        out.push({ kind: opts.decisions ? item.kind : "memory", text: clean });
      }
    }
    return out;
  } catch (e) {
    reportFallback("chat", "memory_propose_failed", safeErrorDetail(e));
    return [];
  }
}

/**
 * 사용자가 고른 문장을 노트북 맥락의 한 섹션(기본 "나와 내 일") 끝에 한 줄씩 붙인다. 이미 있는 줄은 그대로(Rust 가 멱등).
 * 돌려주는 것: 실제로 늘어난 줄 수 + 붙이기 전 본문(되돌리기 토스트용). 실패는 call() 이 토스트 후 throw.
 */
export async function saveChatMemories(texts: string[], section: ContextSectionKey = "me"): Promise<{ added: number; before: string }> {
  // 노트북 맥락 쓰기는 http:false(매 턴 시스템 프롬프트라 원격이 쓰면 영구 인젝션) — 브라우저(태블릿)에선 미리 알리고 throw.
  if (isBrowser()) {
    emitNotice(t("common.desktop_only"));
    throw new Error("notebook context is desktop-only");
  }
  const bodyOf = (c: NotebookContext | undefined) => c?.sections.find((s) => s.section === section)?.body ?? "";
  const lines = (b: string) => b.split("\n").filter((l) => l.trim()).length;
  const before = bodyOf(await call<NotebookContext>("notebook_context_get", {}));
  let after = before;
  for (const raw of texts) {
    const text = raw.trim().slice(0, MEMORY_MAX_CHARS);
    if (!text) continue;
    after = bodyOf(await call<NotebookContext>("notebook_context_append", { section, text }));
  }
  return { added: lines(after) - lines(before), before };
}

/** 되돌리기 — 붙이기 전 본문으로 섹션을 되돌린다. */
export async function restoreContextSection(section: ContextSectionKey, body: string): Promise<void> {
  await call<NotebookContext>("notebook_context_set", { section, body });
}

/**
 * 턴마다 기억 후보(저장 없음, R2) — 켠 사람만(`ai_chat_memory`), 1인칭으로 말한 턴만, 이미 맥락에 있는 문장은 뺀다.
 * 실패·없음은 `[]`.
 */
export async function extractChatMemoryCandidates({
  userText,
  assistantText,
}: {
  userText: string;
  assistantText: string;
}): Promise<string[]> {
  try {
    // 펫 말풍선 창은 풀 앱 부팅을 안 거쳐 aiEnabled 가 늘 초기값 false 다 — 그 창에선 여기서 끝난다(D1/AUDIT-2026-09-26).
    if (!useSettingsStore.getState().aiEnabled) return [];
    // 킬 스위치(기본 ON) — 턴마다 모델 1회가 드는 일이라 사용자가 끌 수 있다(GRILL-2026-11-03 오너 결정 (a): 토글 유지).
    if (!useSettingsStore.getState().aiChatMemory) return [];
    // 원격(브라우저)은 맥락을 쓸 수 없다 — 칩을 만들어 봐야 누를 수 없다.
    if (isBrowser()) return [];

    const trimmedUser = userText.trim();
    if (trimmedUser.length < 4) return [];

    // W18 C1: ponytail: 정규식 휴리스틱. 놓치는 사실보다 아끼는 호출이 크다 — 정밀도가 문제되면 N턴 배치로
    const FIRST_PERSON_PATTERN = /(?:나는|내가|제가|내 |나의|나 |\bI am\b|\bI live\b|\bI work\b|\bmy \b|\bI'm\b|\bI have\b|\bI like\b)/i;
    if (!FIRST_PERSON_PATTERN.test(trimmedUser)) return [];

    const context = `User: ${trimmedUser}\nAssistant: ${assistantText.trim().slice(0, 500)}`;
    const res = await callSilent<AiGenerateFromPromptOutput>("ai_generate_from_prompt", {
      prompt: EXTRACT_PROMPT,
      context_text: context,
      // 'extract' = 노트북 맥락을 싣지 않는 구조화 추출(서버, PLAN-2026-11-14 W5).
      purpose: "extract",
      ...(await aiProfileArgs({ service: "chat_ai_profile" })),
    });
    if (!res?.generated) return [];
    const existing = await existingContextLines();
    const out: string[] = [];
    for (const item of parseMemoryItems(res.generated)) {
      const clean = item.trim().slice(0, MEMORY_MAX_CHARS);
      if (clean && !existing.has(clean) && !out.includes(clean)) out.push(clean);
    }
    return out.slice(0, 3);
  } catch (e) {
    reportFallback("chat", "memory_extraction_failed", safeErrorDetail(e));
    return [];
  }
}
