import type { ContextChip } from "./chatContext";
import { callSilent } from "./invoke";
import { classifyAiError } from "./aiErrorKind";
import { uniqueId } from "./ids";
import { extractChatMemoryCandidates } from "./chatMemoryExtractor";
import { reportFallback } from "./diag";
import type {
  PetChatOutput,
  PetChatHistoryOutput,
  CollectSourceAddNlOutput,
  CollectSourceRunNowOutput,
} from "./commands.gen";
import { isPetChatPlanKind } from "../plugins/pet/bridge/petChatPlan";
import { rememberChatExtras, type ChatHistoryItem as ChatItem } from "../plugins/pet/bridge/petChatHistory";
import { useSettingsStore } from "../stores/settings";
import { t } from "../i18n/t";

// (사용자가 쓴 글 — shown — 에만 건다: composed 에는 첨부 발췌가 섞여 "뭐"·"왜" 한 글자에도 켜진다.)
// 근거 카드를 보일 질문인지 — 예전 프런트 사전 검색을 켜던 그 트리거를 그대로 쓴다(카드가 뜨던
// 턴이 바뀌지 않게). 검색 자체는 이제 Rust 가 매 턴 한 번 한다(질문 검색 RAG, chat_read_files 를
// 따른다). 이 패턴은 그 근거를 카드로 **보여 줄지**만 정한다 — 2026-10-09 Wave S.
const SEARCH_KEYWORD_PATTERN =
  /(?:찾아|검색|찾아줘|찾아줄|있는지|있나|뭐|무엇|언제|어디|누구|얼마|왜|어떻게|\bfind\b|\bsearch\b|\blook(?:ing)? for\b)/i;

// Local-import kinds (PLAN-2026-09-04-local-import) register with interval_minutes=0 and no
// network — run them immediately after chat registration instead of waiting for next app open.
const LOCAL_RUN_NOW_KINDS = new Set(["claude_prompts", "codex_prompts", "browser_history"]);

export interface ChatPipelineParams {
  composed: string;
  allowWrite: boolean;
  shown?: string;
  /** 사용자가 직접 친 글(첨부 발췌 없음) — 수집 등록 칩이 이것만 collect_source_add_nl 에 보낸다. */
  typed?: string;
  ctx?: any;
  firstImage?: { base64: string; mime: string; previewUrl?: string };
  userItem: ChatItem;
  activeNoteId?: string;
  activeNoteTitle?: string;
  failText: string;
  savedText: string;
  isAborted: () => boolean;
  onNotice: (msg: string) => void;
  /**
   * 근거 카드 허용(기본 true). 실제 `show_evidence` 는 이 값 AND 질문 패턴. 추가 IPC 는 없다 —
   * pet_chat 이 이미 찾은 근거를 같이 돌려줄 뿐이라 펫 말풍선(search_notes 금지 창)에서도 켜 둔다.
   */
  showEvidence?: boolean;
  /** 턴 id — Rust 가 `chat-step` 이벤트에 싣고, [중단]은 `ai_cancel_call{request_id}`(PLAN-2026-10-30 W3). */
  requestId?: string;
  /** 이 턴에 붙은 칩(라벨만) — 유저 행 meta.context 로 저장돼 다시 열어도 남는다. */
  context?: ContextChip[];
  /** [일단 응답하기] — 신선도 질문도 학습 지식으로 답하게 한다(기능 안내 칩). 켜진 턴만 `allow_model_knowledge` 를 보낸다. */
  allowModelKnowledge?: boolean;
  /** [웹에서 찾기] — 이 턴에 웹 검색·읽기 도구를 허용한다(PLAN-2026-11-02 W7). 켜진 턴만 `allow_web` 를 보낸다. */
  allowWeb?: boolean;
  /** 이 턴 한 번만 다른 프로필로(하루 한도 실패 줄의 [다른 프로필로 다시]) — 저장된 chat_ai_profile 은 안 바뀐다. 없으면 설정을 따른다. */
  profileId?: string;
  /** 턴이 끝난 뒤 배경 추출이 낸 기억 후보(저장 없음, L4·R2) — 호출자가 그 턴 말풍선에 "맥락에 추가" 칩으로 붙인다. */
  onMemoryCandidates?: (assistant: ChatItem, texts: string[]) => void;
}

export type ChatPipelineResult =
  | { type: "aborted" }
  | { type: "success"; stampedUser: ChatItem; assistantItem: ChatItem }
  | { type: "recovered"; messages: any[]; errorMessage?: string }
  | { type: "failed"; failedItem: ChatItem; errorMessage?: string };

export async function runChatPipeline(params: ChatPipelineParams): Promise<ChatPipelineResult> {
  const {
    composed,
    allowWrite,
    shown,
    ctx,
    firstImage,
    userItem,
    failText,
    isAborted,
    onNotice,
    typed,
    showEvidence = true,
    requestId,
    context,
    allowModelKnowledge,
    allowWeb,
    profileId,
  } = params;

  try {
    // 한 턴 = pet_chat IPC 한 번. 노트 검색은 Rust 가 한 번(질문 검색 RAG) — 근거 카드는 그 결과가
    // res.hits 로 돌아온 것이라 "모델이 실제로 본 근거"이고, 어시스턴트 행 meta 로 저장돼 다시 열어도 남는다.
    // callSilent — [중단]도 rejection 이라 call() 이면 멈출 때마다 에러 토스트가 떴다. 진짜 실패는 아래
    // recovered/failed 갈래에서 한 번 알린다.
    const res = await callSilent<PetChatOutput>("pet_chat", {
      message: composed,
      allow_write: allowWrite,
      show_evidence: showEvidence && SEARCH_KEYWORD_PATTERN.test(shown ?? composed),
      // 실패하면 Rust 가 이 문구로 실패 행을 턴의 시작 세션에 남긴다(사용자 행은 턴 시작 때 이미 저장).
      fail_text: failText,
      ...(requestId ? { request_id: requestId } : {}),
      ...(allowModelKnowledge ? { allow_model_knowledge: true } : {}),
      ...(allowWeb ? { allow_web: true } : {}),
      ...(profileId ? { profile_id: profileId } : {}),
      ...(shown ? { display_text: shown } : {}),
      ...(context?.length ? { context: JSON.stringify(context) } : {}),
      ...(ctx ?? {}),
      ...(firstImage?.base64
        ? { image_base64: firstImage.base64, image_mime: firstImage.mime }
        : {}),
    });

    if (isAborted()) return { type: "aborted" };

    const stampedUser: ChatItem = {
      ...userItem,
      createdAt: res.user_created_at || userItem.createdAt,
      persisted: true,
    };

    const assistantItem: ChatItem = {
      role: "assistant",
      text: res.reply,
      action: res.action,
      createdAt: res.assistant_created_at || new Date().toISOString(),
      persisted: true,
      noteId: res.note_id,
      noteTitle: res.note_title,
      hits: res.hits?.length ? res.hits : undefined,
      planKind: isPetChatPlanKind(res.plan_kind) ? res.plan_kind : undefined,
      planId: res.plan_id,
      visionStatus: res.vision_status,
      sectionTitle: res.section_title,
      sectionBody: res.section_body,
      capability: res.capability,
      staleKnowledge: res.stale_knowledge ? true : undefined,
      next: res.next || undefined,
      views: res.views?.length ? res.views : undefined,
      webSources: res.web_sources?.length ? res.web_sources : undefined,
      // 쓰기 제안(W9) — 여기서 쓰지 않는다. 칩/묶음 모달이 사용자 승인 뒤 chat_plan_apply 로.
      plannedWrites: res.planned_writes?.length ? res.planned_writes : undefined,
      fromWeb: res.from_web ? true : undefined,
    };

    // create_section: 여기서 쓰지 않는다(GRILL 원칙 1 — 쓰기는 사용자가 칩을 눌러야). sectionBody 만 실어 두면 "섹션 넣기" 칩이 뜬다.
    // `allowWrite`(편집 허용)는 Rust 가 모델에게 이 액션을 허용할지로만 의미가 남는다.

    // add_collect_source: 여기서 등록하지 않는다(GRILL 원칙 1 — 쓰기는 사용자가 칩을 눌러야, create_section 과 같은 모양).
    // collectInput 만 실어 두면 "수집 소스로 등록" 칩이 뜨고, 누르면 registerCollectFromChat 이 두 게이트를 다시 본다.
    // 입력은 사용자가 친 글만 — composed 에는 첨부 발췌가 섞인다.
    // ponytail: `res.action` is typed from specs/commands/pet.yaml's narrower enum; cast instead of widening the spec.
    if ((res.action as string) === "add_collect_source") {
      if (!allowWrite || !useSettingsStore.getState().collectChatRegister) {
        assistantItem.text = t("search.chat_collect_register_disabled");
      } else {
        assistantItem.collectInput = (typed ?? shown ?? composed).trim();
      }
    }

    // 일정 제안: 모델과 무관하게 사용자가 친 글에서만(첨부 발췌 제외) 결정적으로 — 칩을 누를 때만 쓴다(GRILL 원칙 1).
    // need_capability 안내가 떠도 붙는다. 글이 비면 만들지 않는다.
    // 동적 import — 파서(chrono-node)를 부팅 번들 밖에 둔다(chatScheduleProposal.ts 머리말).
    if (typed?.trim()) {
      try {
        // 반복 실행 요청("매일 8시에 보고서 …")이면 [예약 만들기](W8)가 일정 칩보다 먼저 — 규칙은 proposeChatChip 하나.
        const { proposeChatChip, uiLangToNlDateLocale } = await import("./chatScheduleProposal");
        const chip = proposeChatChip(typed, uiLangToNlDateLocale(useSettingsStore.getState().uiLang));
        if (chip && "run" in chip) assistantItem.runDraft = chip.run;
        else if (chip) assistantItem.scheduleDraft = chip.schedule;
      } catch (e) {
        reportFallback("chat", "schedule_proposal_unavailable", String((e as { message?: string })?.message ?? e).slice(0, 80));
      }
    }

    rememberChatExtras(stampedUser);
    rememberChatExtras(assistantItem);
    // 사용자가 친 글만 — composed 의 첨부 발췌가 "나는 …/항상 …" 문장을 담으면 맥락(매 턴 시스템 프롬프트) 후보가 된다.
    // 저장하지 않는다 — 칩을 누를 때만 맥락에 들어간다(R2).
    void extractChatMemoryCandidates({ userText: typed ?? composed, assistantText: res.reply }).then((texts) => {
      if (texts.length) params.onMemoryCandidates?.(assistantItem, texts);
    });

    return { type: "success", stampedUser, assistantItem };
  } catch (e) {
    const errorMessage = String((e as { message?: string })?.message ?? e ?? "");
    // 실패 행은 pet_chat 이 이미 남겼다(fail_text) — 여기선 서버 기록을 다시 읽기만 한다.
    // 취소(다른 창의 [중단] 포함)는 실패가 아니다 — Rust 도 실패 행을 남기지 않는다.
    if (isAborted() || classifyAiError(errorMessage) === "cancelled") return { type: "aborted" };
    onNotice(failText);

    try {
      // callSilent — 위에서 이미 한 번 알렸다(실패 하나에 알림 하나).
      const hist = await callSilent<PetChatHistoryOutput>("pet_chat_history", {});
      if (isAborted()) return { type: "aborted" };
      return { type: "recovered", messages: hist.messages, errorMessage };
    } catch {
      if (isAborted()) return { type: "aborted" };
      return { type: "failed", failedItem: { localId: uniqueId("msg"), role: "assistant", text: failText, failed: true }, errorMessage };
    }
  }
}

/**
 * "수집 소스로 등록" 칩을 눌렀을 때의 단 하나의 관문 — 누른 순간의 두 게이트(편집 허용 + collect_chat_register)를
 * 다시 본다. 반환 = 칩 자리에 남길 결과 문구.
 */
export async function registerCollectFromChat(input: string): Promise<string> {
  const st = useSettingsStore.getState();
  if (!st.chatWriteEnabled || !st.collectChatRegister) return t("search.chat_collect_register_disabled");
  let registerError = "";
  const source = await callSilent<CollectSourceAddNlOutput>("collect_source_add_nl", { input }).catch((e) => {
    registerError = String((e as { message?: string })?.message ?? e ?? "");
    return null;
  });
  // Local kinds (no network) register with interval_minutes=0 ("on open") — run them now
  // (PLAN-2026-09-04-local-import §2.5). A run-now failure is not fatal to the registration.
  let ranNow: number | null = null;
  if (source && LOCAL_RUN_NOW_KINDS.has(source.kind)) {
    const runResult = await callSilent<CollectSourceRunNowOutput>("collect_source_run_now", { id: source.id }).catch(() => null);
    if (runResult?.ok) ranNow = runResult.added;
  }
  return source
    ? ranNow !== null
      ? t("search.chat_collect_registered_and_ran", { name: source.name, n: ranNow })
      : t("search.chat_collect_registered", { name: source.name })
    : t("search.chat_collect_register_failed", { error: registerError });
}
