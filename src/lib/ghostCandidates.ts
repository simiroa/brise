import type { PetChatView } from "./commands.gen";
import type { ChatHistoryItem } from "../plugins/pet/bridge/petChatHistory";
import { ghostLine } from "./ghostMatch";
import { statusLabel } from "./status";
import { readCompareBlock } from "../components/leftpanel/chat/formats/parse";
import { t } from "../i18n/t";
import "../i18n/lazyNamespaces";

/**
 * 입력창 문장 제안의 출처(chat-answer-ui W11) — **앱이 아는 문장**만, 따로 모델을 부르지 않는다. 순서: 이어 물을 말 → 내 지난 질문 → 내장 예시.
 * 이어 물을 말의 맨 앞은 모델이 답과 함께 낸 다음 질문 한 줄(W13, `item.next`)이다 — 같은 답 호출에 실려 와 추가 호출이 없다.
 * 프리셋은 넣지 않는다: 챗 프리셋은 "다음 글을 …" 같은 지시문이라 칩으로 고르는 것이고, 문장으로 치는 말이 아니다.
 */
type Statuses = Parameters<typeof statusLabel>[1];
type Folders = readonly { id: string; name: string }[];

const rows = (v: PetChatView, key: string): Record<string, unknown>[] => {
  const a = (v.data as Record<string, unknown> | null)?.[key];
  return Array.isArray(a) ? a.filter((r): r is Record<string, unknown> => !!r && typeof r === "object") : [];
};
const str = (x: unknown) => (typeof x === "string" ? x.replace(/\s+/g, " ").trim() : "");
/** 문장에 넣을 이름 — 길면 넣지 않는다(80자 문장이 이름으로 찬다). */
const name = (x: unknown) => (str(x).length <= 30 ? str(x) : "");

function fromView(v: PetChatView, folders: Folders, statuses: Statuses): (string | false)[] {
  switch (v.tool) {
    case "note_query": {
      const q = ((v.data as { query?: Record<string, unknown> } | null)?.query ?? {}) as Record<string, unknown>;
      const tag = name(Array.isArray(q.tags) ? q.tags[0] : "");
      const folder = name(folders.find((f) => Array.isArray(q.folder_ids) && f.id === q.folder_ids[0])?.name);
      const first = name(rows(v, "notes")[0]?.title);
      return [
        !!tag && !q.status && t("ghost.notes_tag", { tag, status: statusLabel("done", statuses) }),
        !!folder && t("ghost.notes_folder", { folder }),
        !!first && t("ghost.note_summary", { title: first }),
      ];
    }
    case "note_related":
    case "collected_recent": {
      const first = name(rows(v, "notes")[0]?.title);
      return [!!first && t("ghost.note_summary", { title: first })];
    }
    case "dashboard_calendar":
      return [t("ghost.schedule_next"), t("ghost.schedule_today")];
    case "dashboard_board": {
      const label = name(rows(v, "columns").find((c) => c.status)?.label);
      return [!!label && t("ghost.board_column", { status: label }), t("ghost.schedule_today")];
    }
    case "tag_counts": {
      const tag = name(rows(v, "tags")[0]?.tag);
      return [!!tag && t("ghost.tag_notes", { tag })];
    }
    case "folder_list_meta": {
      const folder = name(rows(v, "folders")[0]?.name);
      return [!!folder && t("ghost.notes_folder", { folder })];
    }
    case "habit_today":
      return [t("ghost.habit_left")];
    case "routine_today":
      return [t("ghost.routine_left")];
    default:
      return [];
  }
}

function fromText(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/^```(compare|dates|places|diagram)[^\n]*\n([\s\S]*?)^```/gm)) {
    if (m[1] === "compare") {
      const items = readCompareBlock(m[2])?.items ?? [];
      const [a, b] = [name(items[0]?.name), name(items[1]?.name)];
      out.push(a && b ? t("ghost.compare_names", { a, b }) : t("ghost.compare"));
    } else if (m[1] === "dates") out.push(t("ghost.dates"));
    else if (m[1] === "places") out.push(t("ghost.places"));
  }
  return out;
}

/** 이 답에서 이어 물을 말 — 카드마다 한두 문장. 실패·안내 답에는 없다. 앱의 도구나 답 글만으로 할 수 있는 말뿐이다. */
export function followUps(item: ChatHistoryItem | undefined, folders: Folders, statuses: Statuses): string[] {
  if (!item || item.role !== "assistant" || item.failed || item.capability || item.report || item.scheduled) return [];
  const raw: (string | false | undefined)[] = [item.next];
  if (item.plannedWrites?.length && !item.writesApplied) raw.push(t("ghost.write_shorter"), t("ghost.write_reason"));
  if (item.sectionBody && !item.sectionDone) raw.push(t("ghost.create_table"), t("ghost.create_shorter"));
  for (const v of item.views ?? []) raw.push(...fromView(v, folders, statuses));
  raw.push(...fromText(item.text));
  return clean(raw);
}

/** 앱 기능을 쓰는 짧은 예시 — 처음 쓰는 사람용이라 마지막. */
export const exampleLines = (): string[] =>
  clean([t("ghost.ex1"), t("ghost.ex2"), t("ghost.ex3"), t("ghost.ex4"), t("ghost.ex5"), t("ghost.ex6"), t("ghost.ex7"), t("ghost.ex8"), t("ghost.ex9"), t("ghost.ex10")]);

function clean(list: (string | false | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const s of list) {
    const one = s ? ghostLine(s) : null;
    if (one && !out.includes(one)) out.push(one);
  }
  return out;
}

export const cleanLines = clean;
