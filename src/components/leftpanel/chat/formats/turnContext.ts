import { createContext } from "react";
import type { PetChatView } from "../../../../lib/commands.gen";

/**
 * 답변 양식 블록이 그 턴의 맥락을 읽는 곳(chat-answer-ui W2) — 노트 참조 블록은 이번 턴 근거(`notes`) 안에서만 풀리고,
 * 카드를 누르면 `onOpenNote`. 마크다운 매핑은 모듈 상수라 props 로 못 내려서 context 로 둔다. 기본값 = 근거 없음.
 */
export const ChatTurnContext = createContext<{
  notes: TurnNote[];
  /** 이 답의 created_at — 카드 줄을 얹을 때 어느 답에서 왔는지 싣는다(W9). */
  createdAt?: string;
  /** 이 턴의 보기 — 노트 블록이 같은 노트들의 보기면 그 바닥 동작을 자기 카드에 붙인다(W8). */
  views?: PetChatView[];
  onOpenNote?: (id: string) => void;
  /** 카드로 보인 노트 — 같은 노트를 근거 카드가 또 보이지 않게(W5). 반환 = 되돌림(블록이 사라질 때). */
  onNotesShown?: (ids: string[], /** 이 카드가 같은 노트들의 보기까지 대신하나(노트 블록). 비교 머리는 아니다. */ replacesView?: boolean) => () => void;
}>({ notes: [] });

export interface TurnNote {
  id: string;
  title: string;
}

/**
 * 이번 턴이 실제로 본 노트 — 근거(hits) + 보기(views) 데이터 안의 모든 `note_id`. 노트 참조 블록은 이 집합 안에서만 풀린다
 * (모델이 기억으로 쓴 id·제목으로 아무 노트나 카드로 만들지 못하게).
 */
export function turnNotes(hits: { note_id: string; title: string }[] | undefined, views: { data: unknown }[] | undefined): TurnNote[] {
  const out = new Map<string, string>();
  for (const h of hits ?? []) if (h.note_id && !out.has(h.note_id)) out.set(h.note_id, h.title ?? "");
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if (typeof o.note_id === "string" && o.note_id && !out.has(o.note_id)) out.set(o.note_id, typeof o.title === "string" ? o.title : "");
      Object.values(o).forEach(walk);
    }
  };
  for (const view of views ?? []) walk(view.data);
  return [...out].map(([id, title]) => ({ id, title }));
}

/** 노트 목록 보기의 노트 id — 목록이 아닌 보기(달력·칸반·통계)는 빈 배열(노트 카드가 대신할 수 없다). */
export function viewNoteIds(v: PetChatView): string[] {
  if (v.tool !== "note_query" && v.tool !== "note_related" && v.tool !== "collected_recent") return [];
  const rows = (v.data as { notes?: { note_id?: unknown }[] } | null)?.notes;
  return Array.isArray(rows) ? rows.flatMap((r) => (typeof r?.note_id === "string" ? [r.note_id] : [])) : [];
}

export const sameNotes = (a: string[], b: string[]): boolean => a.length > 0 && new Set(a).size === new Set(b).size && a.every((x) => b.includes(x));
