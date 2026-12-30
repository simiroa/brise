import type { PetChatView, PetSearchHit, PlannedWrite } from "../../../lib/commands.gen";
import type { ChatHistoryItem } from "../../../plugins/pet/bridge/petChatHistory";
import type { ContextChip } from "../../../lib/chatContext";
import type { ChatAttachPreview } from "../../../plugins/pet/bridge/petChatContext";
import type { RunDraft, ScheduleDraft, ScheduleDone } from "../../../lib/chatSchedule";
import type { ChatWritesApplied } from "../../../lib/chatWrites";
import { turnNotes } from "./formats/turnContext";
import { t } from "../../../i18n/t";

/**
 * 메시지 = 파트 목록(GRILL-2026-10-30 §4-3). 새 기능은 파트 하나를 더한다 — 렌더러(`ChatMessage`)가
 * kind 로 갈라 그린다.
 *
 * 영속은 그대로 `pet_messages.meta`(옛 snake_case 키, `parsePetMessageMeta`)와 `ChatHistoryItem` 의
 * 개별 필드다 — 펫 창(`PetChat`/`ChatBubble`)이 같은 필드를 읽고, 옛 행도 그대로 그려야 해서다.
 * 파트는 그 필드에서 **파생**한다(`chatParts`). 옛 필드가 없는 새 파트(단계·보고서 등)는 항목의
 * `parts` 에 직접 싣는다.
 */
/** Rust `chat-step` 한 개(PLAN-2026-10-30 W3). */
export interface ChatStep {
  step: string;
  n?: number;
  failed_step?: string;
  /** "read" 단계의 실제 한 일 — 도구 이름·검색어·읽은 노트(id·제목). 노트 본문은 없다. */
  detail?: { tool?: string; query?: string; notes?: { id: string; title: string }[]; ok?: boolean };
}

export type ChatPart =
  /** 이 턴에 붙었던 칩 — 말풍선 위 읽기 전용 줄. 툴팁 = 그 턴에 실제로 전달된 프롬프트(`prompt`). */
  | { kind: "context"; chips: ContextChip[]; prompt: string }
  /** 매일 보고서 배달 카드 — 날짜·숫자·"확인 필요 N". 누르면 모달(W6). */
  | { kind: "report"; report: NonNullable<ChatHistoryItem["report"]> }
  /** 이 턴의 단계 — 끝나면 접힌 한 줄 "근거 n · k단계 · t초", 펼치면 목록. 세션 한정(영속 안 함). */
  | { kind: "step"; steps: ChatStep[]; seconds: number }
  | { kind: "attachment"; attaches?: ChatAttachPreview[]; imagePreview?: string }
  | { kind: "text"; text: string }
  /** folded = 주 결과 카드(비교·노트·보기·쓰기·만들기…)가 있는 답 — 근거는 맨 아래 한 줄로 접힌다. */
  | { kind: "evidence"; hits: PetSearchHit[]; variant: "search" | "evidence"; folded?: boolean }
  | {
      kind: "plan";
      noteId?: string;
      noteTitle?: string;
      /** lost = 본문이 저장되지 않은 만들기 제안(옛 답·8KB 초과) — 제목 줄만 보이고 넣을 수 없다. */
      section?: "insert" | "done" | "lost";
      /** section="done" 일 때 만들어진 곳. */
      done?: { noteId: string; sectionId: string };
      planKind?: ChatHistoryItem["planKind"];
      planId?: string;
      /** C3 — 바깥 글을 읽은 턴의 노트·섹션 칩. */
      fromWeb?: boolean;
    }
  /** "수집 소스로 등록" 칩(add_collect_source) — 누르기 전엔 대상(친 글의 URL), 누른 뒤엔 결과 문구. */
  | { kind: "collect"; target?: string; result?: string }
  /** AI 가 사용자에게 되묻는 칩 — 지금은 "결정으로 남길까요?"(W5) 하나. 누르면 `onAsk`. */
  | { kind: "question"; ask: "decision" }
  /** 기능 안내(need_capability) 대안 칩 — [일단 응답하기]·[뉴스 소스 등록]. 안내 문구는 text 파트가 현지화해 그린다. */
  | { kind: "capability"; capability: string }
  /** 학습 지식으로 답한 턴의 "최신 아님" 배지. */
  | { kind: "stale" }
  /** 보기 칩 — 도구가 돌려준 값을 펼쳐 보인다(W4). 펫 창은 칩을 그리지 않는다. */
  | { kind: "view"; views: PetChatView[] }
  /** 일정 제안 칩(사용자 글에서 결정적으로 뽑음) — 누르기 전엔 초안, 누른 뒤엔 `done`. */
  | { kind: "schedule"; draft: ScheduleDraft; done?: ScheduleDone }
  /** [예약 만들기] 칩(W8) — 반복 실행 요청에서 뽑은 AI 프리셋 + 예약 초안. 만들기·되돌리기는 칩이 스스로(프리셋 스토어). */
  | { kind: "run"; draft: RunDraft }
  /** 배경 추출이 낸 기억 후보 — 문장마다 [맥락에 추가](한 번 클릭 + 되돌리기, 장기 유지 L4). */
  | { kind: "memory"; texts: string[] }
  /** 질문 답변(역할) 배달 카드(W8 · 역할 W5) — 결과 노트 열기 · 이어 묻기 / 실패 이유. */
  | { kind: "scheduled"; scheduled: NonNullable<ChatHistoryItem["scheduled"]> }
  /** 모델이 쌓은 쓰기 제안(W9) — 1건 = [적용] 칩, 2건 이상 = [쓰기 N건 검토] → 묶음 모달. stale = 저장 상한으로 args 가 잘려 적용 불가. */
  | { kind: "writes"; writes: PlannedWrite[]; stale: boolean; applied?: ChatWritesApplied };

/** 일정 칩 동작 — SidebarChat.scheduleAt 이 받는다. */
export type ScheduleAction = "create" | "as_event" | "undo";

export type ChatItemWithParts = ChatHistoryItem & { parts?: ChatPart[] };

export function chatParts(item: ChatItemWithParts, text: string): ChatPart[] {
  const out: ChatPart[] = [];
  if (item.role === "user" && item.context?.length) out.push({ kind: "context", chips: item.context, prompt: item.text });
  if (item.attaches?.length || item.imagePreview) {
    out.push({ kind: "attachment", attaches: item.attaches, imagePreview: item.imagePreview });
  }
  const extra = item.parts ?? [];
  out.push(...extra.filter((p) => p.kind === "step"));
  if (item.report) out.push({ kind: "report", report: item.report });
  else out.push({ kind: "text", text: item.capability ? capabilityText(item.capability, text) : text });
  if (item.capability) out.push({ kind: "capability", capability: item.capability });
  if (item.staleKnowledge) out.push({ kind: "stale" });
  out.push(...extra.filter((p) => p.kind !== "step"));
  // 보기에 이미 있는 노트는 근거에서 뺀다 — 같은 노트가 두 번 나오지 않게(W7).
  const inViews = new Set(turnNotes(undefined, item.views).map((n) => n.id));
  const hits = item.hits?.filter((h) => !inViews.has(h.note_id)) ?? [];
  const section = item.sectionDone
    ? "done"
    : item.sectionBody && !item.sectionInserted
      ? "insert"
      : !item.sectionBody && !item.sectionInserted && item.action === "create_section" && item.sectionTitle
        ? "lost"
        : undefined;
  const writes = item.plannedWrites ?? item.plannedStubs;
  const search = item.action === "search";
  const folded = !search && (!!section || !!item.views?.length || !!writes?.length || FORMAT_FENCE.test(item.text));
  const evidence: ChatPart[] = hits.length ? [{ kind: "evidence", hits, variant: search ? "search" : "evidence", folded }] : [];
  if (!folded) out.push(...evidence);
  if (item.views?.length) out.push({ kind: "view", views: item.views });
  const plan = !item.sectionBody && (item.planKind || item.planId);
  if (item.noteId || section || plan) {
    out.push({
      kind: "plan",
      noteId: item.noteId,
      noteTitle: item.noteTitle,
      section,
      done: item.sectionDone,
      planKind: plan ? item.planKind : undefined,
      planId: plan ? item.planId : undefined,
      fromWeb: item.fromWeb,
    });
  }
  if (item.scheduled) out.push({ kind: "scheduled", scheduled: item.scheduled });
  if (item.scheduleDraft) out.push({ kind: "schedule", draft: item.scheduleDraft, done: item.scheduleDone });
  if (item.runDraft) out.push({ kind: "run", draft: item.runDraft });
  if (item.memoryDraft?.length) out.push({ kind: "memory", texts: item.memoryDraft });
  if (writes?.length) out.push({ kind: "writes", writes, stale: !item.plannedWrites, applied: item.writesApplied });
  if (item.collectResult) out.push({ kind: "collect", result: item.collectResult });
  else if (item.collectInput) out.push({ kind: "collect", target: collectChipTarget(item.collectInput) });
  if (folded) out.push(...evidence);
  return out;
}

/** 답 본문에서 카드가 되는 것 — 양식 울타리(formats/parse.ts 의 이름들)·체크리스트·표. */
const FORMAT_FENCE = /^```(?:compare|notes|diagram|places|dates)\b|^\s*[-*] \[[ xX]\] |^\|.*\|\s*$/m;

/** 안내 문구는 코드 템플릿(Rust)이 아니라 현지화 사전에서 — 모르는 종류(키 없음)면 저장된 문구 그대로. */
function capabilityText(kind: string, fallback: string): string {
  const key = `search.chat_cap_${kind}`;
  const localized = t(key);
  return localized === key ? fallback : localized;
}

const URL_IN_TEXT = /https?:\/\/[^\s<>"')]+/i;

/** 등록 칩에 미리 보일 대상 — 친 글의 첫 URL(종류는 누른 뒤 AI 가 정한다). */
export function collectChipTarget(input: string): string | undefined {
  return URL_IN_TEXT.exec(input)?.[0];
}
