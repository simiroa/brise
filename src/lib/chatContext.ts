import { t } from "../i18n/t";
import type { ChatRef } from "./chatInbox";

/**
 * 챗 턴에 붙었던 컨텍스트 칩(PLAN-2026-10-30 칩 유지) — 라벨만 남긴다(본문 없음). 보낼 때 `pet_chat.context` 로 가서
 * 유저 행 `meta.context` 에 저장되고, 다시 열어도 같은 칩이 말풍선 위에 읽기 전용으로 선다.
 * `state:"dropped"` = 이 턴에는 모델이 읽지 못해 **빼고 보낸** 칩(이미지: 모델이 못 읽음, 노트: 파일 읽기 권한 꺼짐).
 */
export interface ContextChip {
  /** data = 앱의 것을 가리키는 칩(W8) — `ref` 를 보낼 때 서버가 지금 값으로 푼다. */
  kind: "preset" | "note" | "file" | "image" | "data";
  label: string;
  state?: "dropped";
  ref?: ChatRef;
}

export function parseContextChips(raw: unknown): ContextChip[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ContextChip[] = [];
  for (const it of raw) {
    if (!it || typeof it !== "object") continue;
    const r = it as Record<string, unknown>;
    if (typeof r.label !== "string" || !["preset", "note", "file", "image", "data"].includes(r.kind as string)) continue;
    out.push({ kind: r.kind as ContextChip["kind"], label: r.label, ...(r.state === "dropped" ? { state: "dropped" as const } : {}), ...(r.kind === "data" && r.ref && typeof r.ref === "object" ? { ref: r.ref as ChatRef } : {}) });
  }
  return out.length ? out : undefined;
}

/** 빼고 보낸 칩이 있을 때 대화 줄에 붙는 한 줄. 없으면 빈 문자열. */
export function droppedNotice(chips: ContextChip[] | undefined): string {
  if (!chips) return "";
  const images = chips.filter((c) => c.state === "dropped" && c.kind === "image").length;
  const notes = chips.filter((c) => c.state === "dropped" && (c.kind === "note" || c.kind === "data")).length;
  return [
    images ? t("search.chat_ctx_dropped_image", { n: images }) : "",
    notes ? t("search.chat_ctx_dropped_note", { n: notes }) : "",
  ]
    .filter(Boolean)
    .join(" ");
}

// ── 모델이 이미지를 읽는지 ──────────────────────────────────────────────────────────────
// 앱에는 "이 모델이 이미지를 읽는가"를 미리 아는 함수가 없다 — 비전은 시도해 보고 거절당하면 텍스트로 강등한다
// (Rust send_pet_prompt, `vision_status`). 그래서 **마지막 이미지 턴의 결과**를 프로바이더/모델 키로 기억해 다음 칩에
// 경고를 미리 단다. 모델을 바꾸면 키가 달라 경고가 사라지고 다시 시도한다(추측 목록을 두지 않는다).
let visionNoKey: string | null = null;

export function noteVisionResult(modelKey: string, status: "used" | "fallback_text" | undefined): void {
  if (status === "fallback_text") visionNoKey = modelKey;
  else if (status === "used" && visionNoKey === modelKey) visionNoKey = null;
}

export function isVisionKnownNo(modelKey: string): boolean {
  return visionNoKey !== null && visionNoKey === modelKey;
}

/** 설정에서 읽은 프로바이더/모델을 한 키로. */
export function modelKeyOf(settings: Record<string, unknown> | undefined): string {
  return `${String(settings?.ai_provider || "ollama").toLowerCase()}/${String(settings?.ai_model || "")}`;
}

export function resetVisionMemory(): void {
  visionNoKey = null;
}
