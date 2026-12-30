import { t } from "../i18n/t";
import type { CtxKind } from "../components/ai/composer/types";
import { CHART_TYPE_IDS } from "../lib/sheet/types";

/**
 * 통합 프리셋 모델의 kind (docs/PLAN-2026-08-08-presets-schedule.md Q5~Q7):
 *   - text / diagram — LLM 변환 액션. AI 액션 메뉴에 뜨고 runAiAction 이 실행한다.
 *   - metadata — 출력 스키마가 앱 고정이라 **빌트인 전용**(커스텀 생성 불가, CUSTOM_KINDS 참고).
 *   - template — LLM 을 아예 부르지 않는 순수 노트 스캐폴드. `prompt` 필드가 곧 노트 본문이고
 *     실행 경로가 다르다(변환이 아니라 새 노트 생성) — menuActionPresets/runAiAction 의 kind
 *     가드로 AI 액션 경로에서 배제되고, 표출은 노트 템플릿 피커(components/PresetList.tsx)가 맡는다
 *     — 그쪽이 이미 note_presets(빈 노트/할 일/오늘 기록/여행 기록/회고 + 커스텀)를 그리는 자리라,
 *     두 저장소를 한 목록에서 보여주는 "통합 UI, 저장은 유지"(Q6)가 거기서 성립한다.
 * kind 를 늘릴 때는 함정 3: src-tauri/src/repo/settings_schema.rs::validate_setting 의
 * "ai_action_presets" arm 도 같이 늘리고 Rust 왕복 테스트로 확인할 것.
 */
export type AiActionKind = "text" | "metadata" | "diagram" | "template" | "sheet" | "tool";

/** 사용자가 직접 만들 수 있는 kind — metadata 는 빠진다(출력 스키마가 앱 고정). */
export const CUSTOM_KINDS = ["text", "diagram", "template", "sheet"] as const;
export type CustomAiActionKind = (typeof CUSTOM_KINDS)[number];


/** AI에게 묻기 모달이 프리셋을 여는 대상 종류(PLAN-2026-09-15-askai-composer §2.1). */
export type AskAiKind = "note" | "section" | "selection" | "diagram" | "sheet";
/** 결과가 가는 곳. `proposal` 은 문장이 아니라 검토 모달로 라우팅된다(§3). */
export type AskAiWhere = "section" | "note" | "replace" | "proposal";
export type AskAiProposal = "metadata" | "tags" | "split";

export interface AiActionPreset {
  id: string;
  name: string;
  /**
   * 프롬프트이자 **스탬프 템플릿**. 슬롯 `{{lang}}` · `{{n=5}}` · `{{tone}}` · `{{text:질문}}`.
   * 컨텍스트는 문장에 들어가지 않는다(6안 D17) — 옛 `{{ctx}}` 는 파싱 때 버려지고, 필요한 참조는
   * `needs` 가 선언한다. 슬롯이 없는 옛 프롬프트는 그대로 스탬프.
   */
  prompt: string;
  kind: AiActionKind;
  isBuiltin: boolean;
  hidden: boolean;
  // ── 타일 필드(2026-09-15). 전부 optional — 저장 스키마(settings_schema.rs)와 옛 클라이언트 호환.
  /** 타일 라벨(짧게). 없으면 name 전체 — 타일이 두 줄까지 감싸고 넘치면 말줄임한다. */
  label?: string;
  /** 노트 아이콘 id(noteIconComp). 없으면 kind 기본. */
  icon?: string;
  /** 이 프리셋이 뜨는 대상. 없으면 kind 기본(askAiPresets.ts). */
  targets?: AskAiKind[];
  /** 기본 저장 위치. 없으면 "section". */
  where?: AskAiWhere;
  /** where === "proposal" 일 때 라우팅 키. */
  proposal?: AskAiProposal;
  /**
   * 이 프리셋이 필요로 하는 컨텍스트(6안 D17). 스탬프할 때 컨텍스트 줄에 없으면 활성으로 더한다.
   * `"body"` 는 **대상의 본문**이라는 뜻이라 선택 영역·섹션 대상에서는 모달이 그 대상의 참조로
   * 바꿔 넣는다. 필요 없는 프리셋(질문·제안형·제자리 교체)은 선언하지 않는다.
   */
  needs?: CtxKind[];
  /** 빈 노트/빈 시트에서만 뜨는 시작 프리셋(PLAN-2026-09-27 §7-5). */
  blank?: boolean;
  /** 단일 정렬 순서(Q7). */
  order?: number;
  /** 이 프리셋을 실행할 AI 프로필 id(PLAN-2026-11-11 W2). 없음·"" = 기본 프로필. 질문 답변 역할은 역할 profile > 이 값 > 기본. */
  profile_id?: string;
  // 프리셋은 예약을 갖지 않는다 — 반복은 브레인 화면의 질문 답변 역할(`answer`)이 프리셋 id 를 참조해 갖는다(PLAN-2026-11-10 W5).
}

// ── Built-in prompts ─────────────────────────────────────────────────────────────────────────
// Fed to ai_generate_from_prompt as the "User request" half of the user_text (see
// repo/ai.rs::generate_from_prompt_inner) — the backend wraps it with a fixed, generic system
// prompt ("write new content based on the user's request... respond with ONLY the generated
// content") and appends the active section's body as "Existing note context" below it. So each
// prompt here only needs to say what THIS action wants — not re-litigate "no commentary" etc.,
// though it's restated anyway since duplicated instructions are cheap insurance against a model
// that only reads its own turn closely.
//
// Output format is clean Markdown: EditorPanel and section insertion natively parse Markdown
// (including `- [ ]` task lists, lists, headings, tables, bold/italic, etc.). Prompts instruct
// the model to produce clean markdown directly, without surrounding HTML tags or markdown fences.
//
// Not i18n'd (unlike UI chrome strings): these are instructions TO the model, not text shown to
// the user, and the app's notes are Korean-primary (see CLAUDE.md) — translating carefully-tuned
// prompt-engineering text into en/fr without re-tuning it would be worse than not having it.
export const LIST_PROMPT =
  "당신은 노트 정리를 돕는 도우미입니다. 아래 노트 내용을 항목별 리스트로 재구성하세요.\n\n" +
  "목표: 문단으로 흩어진 정보를 한눈에 훑어볼 수 있는 리스트 구조로 바꿉니다.\n\n" +
  "지켜야 할 것:\n" +
  "- 날짜·이름·수치·고유명사 등 원문의 모든 사실과 세부사항을 빠짐없이 보존하세요. 원문에 없는 내용을 지어내지 마세요.\n" +
  "- 복문/장문은 뜻이 하나인 단위로 쪼개, 각 항목이 한 가지 사실 또는 할 일만 담게 하세요. 원문 표현이 이미 자연스러우면 그대로 쓰고, 불필요하게 다시 쓰지 마세요.\n" +
  "- 항목이 해야 할 일/행동(예: 준비할 것, TODO, 다음에 할 일)이면 체크리스트(- [ ] ...)로 만들고, 단순 정보 나열이면 글머리 기호 리스트(- ...)로 만드세요. 판단이 애매하면 체크리스트를 기본으로 쓰세요.\n" +
  "- 노트 원문과 동일한 언어로 답하세요(번역 금지).\n\n" +
  "하지 말아야 할 것: 설명·서론·맺음말을 붙이지 마세요. 코드 펜스(```)를 쓰지 마세요.\n\n" +
  "출력 형식 (깔끔한 마크다운 리스트만 출력):\n" +
  "- 체크리스트: - [ ] 항목\n" +
  "- 글머리 기호 리스트: - 항목";

export const ORGANIZE_PROMPT =
  "당신은 노트 정리를 돕는 도우미입니다. 아래 노트 내용을 더 읽기 쉽게 다듬어 재구성하세요. 요약이 아니라 정리이므로 분량을 임의로 크게 줄이지 마세요.\n\n" +
  "지켜야 할 것:\n" +
  "- 날짜·이름·수치·인용 등 모든 사실관계를 그대로 보존하세요. 원문에 없는 내용을 지어내지 마세요.\n" +
  "- 맞춤법·비문·중복된 표현을 정리하고, 관련 있는 문장끼리 문단으로 묶으세요. 원문에 이미 있던 구조(리스트, 단락 구분, 순서)는 최대한 존중하세요.\n" +
  "- 원문의 말투와 표현이 이미 자연스러운 부분은 그대로 유지하세요.\n" +
  "- 노트 원문과 동일한 언어로 답하세요(번역 금지).\n\n" +
  '하지 말아야 할 것: 설명·서론·맺음말("정리한 내용입니다" 등)을 붙이지 마세요. 코드 펜스를 쓰지 마세요.\n\n' +
  "출력 형식 (깔끔한 마크다운만 출력): 문단 구분과 빈 줄, 나열이 자연스러운 부분은 리스트(-), 강조가 꼭 필요할 때만 **굵게**를 사용하세요.";

// 맞춤법 교정 — ORGANIZE_PROMPT 와 다르다: 저쪽은 "재구성"(문단 묶기·순서 정리)까지 하고,
// 이쪽은 **표기만** 고친다. 노트 도우미(PresetList assist)와 AI 액션 메뉴가 같은 프리셋을 쓴다.
export const PROOFREAD_PROMPT =
  "당신은 맞춤법 교정을 돕는 도우미입니다. 아래 글의 맞춤법·띄어쓰기·오타·명백한 비문만 고쳐 그대로 다시 출력하세요.\n\n" +
  "지켜야 할 것:\n" +
  "- 내용·순서·구조·말투를 바꾸지 마세요. 문장을 합치거나 나누지 말고, 요약하거나 덧붙이지 마세요.\n" +
  "- 고칠 곳이 없는 문장은 원문 그대로 두세요.\n" +
  "- 원문과 동일한 언어로 답하세요(번역 금지).\n\n" +
  "하지 말아야 할 것: 무엇을 고쳤는지 설명하지 마세요. 서론·맺음말을 붙이지 마세요. 코드 펜스를 쓰지 마세요.\n\n" +
  "출력 형식 (마크다운 출력): 원문의 줄바꿈·단락·리스트 등 문서 구조를 그대로 유지한 마크다운 텍스트만 출력하세요.";

export const SUMMARIZE_PROMPT =
  "당신은 노트 요약을 돕는 도우미입니다. 아래 노트 내용을 핵심만 남겨 요약하세요.\n\n" +
  "목표: 원문을 읽지 않아도 무슨 내용인지 파악할 수 있는 간결한 요약을 만듭니다.\n\n" +
  "지켜야 할 것:\n" +
  "- 날짜·이름·수치·고유명사 등 핵심 사실은 반드시 보존하세요. 원문에 없는 내용을 추측하거나 지어내지 마세요.\n" +
  "- 부차적인 세부사항과 반복, 군더더기는 과감히 생략하되 문맥 이해에 필요한 정보는 남기세요.\n" +
  "- 원문이 여러 주제를 다루면 주제별로 문단이나 항목을 나누세요.\n" +
  "- 노트 원문과 동일한 언어로 답하세요(번역 금지).\n\n" +
  '하지 말아야 할 것: "요약하면", "다음은 요약입니다" 같은 서론/맺음말을 붙이지 마세요. 코드 펜스를 쓰지 마세요.\n\n' +
  "출력 형식 (깔끔한 마크다운만 출력): 짧으면 한두 문단으로, 핵심 포인트가 여러 개면 글머리 기호 리스트(-)로 정리하세요.";

// Wave(EDITABLE METADATA PROMPT): 이제 실제로 모델에 보내진다 — repo/ai.rs::compose_organize_system_prompt
// 가 "backend 고정 OUTPUT CONTRACT(JSON 필드 이름/형식) + 이 텍스트(guidance)"로 합성해
// ai_organize_note의 custom_prompt 인자로 전달된다(runAiAction 참고). 즉 이 텍스트로 바꿀 수
// 있는 건 "무엇을 우선할지/어떤 관점으로 판단할지"뿐이고, JSON 스키마 자체(필드 이름 등)는
// 앱이 고정해 항상 그대로 전송된다 — AiActionsSection의 안내 문구(ai.action_metadata_guidance_hint)도
// 같은 구분을 설명한다. 월/일 단위의 정확한 날짜 추론은 여전히 지원되지 않으며(연도만), 폴더는
// 아래에서 지원된다(Wave FOLDER INFERENCE) — 기존 노트북(= workspace) 폴더 중에서만 고르고, 새 이름을
// 지어내지 않는다(그 강제는 backend 계약에 있다 — 이 프롬프트가 바꿀 수 없는 부분).
export const METADATA_PROMPT =
  "노트 본문을 분석해 제목·태그·연도·지역·폴더를 제안할 때 다음을 우선하세요(지역이 확인되면 위도·경도도 함께 조회됩니다).\n\n" +
  "판단 기준:\n" +
  "- 노트 본문에 없는 사실을 지어내지 마세요. 확신이 서지 않는 항목은 비워두는 편이 낫습니다 — 특히 폴더는 이 노트북에 실제로 존재하는 이름 중에서만 고르고, 뚜렷하게 맞는 폴더가 없으면 아무것도 제안하지 마세요(제안 없음도 정상적인 결과입니다).\n" +
  "- 제목은 80자 이내로 간결하게, 연도는 노트의 핵심 주제와 가장 관련 깊은 시점으로 추정하세요.\n" +
  "- 태그는 노트를 나중에 다시 찾을 때 실제로 검색할 법한 핵심어 위주로 고르세요.\n" +
  "- 지역은 노트와 직접 관련된 역사적·지리적 지명만 제안하세요.";

// Wave (EDITABLE METADATA PROMPT) self-heal: the metadata preset's prompt used to be
// documentation-only (backend ignored it — see the removed "not editable" comment this replaced).
// Any install where the user has EVER edited/reordered/deleted ANY AI action already has the
// WHOLE list persisted verbatim (stores/aiPresets.ts's header: "the moment the user edits
// anything, the WHOLE current list is snapshotted — including untouched built-ins"), so an
// untouched metadata preset there still carries this exact old text. Now that the prompt is
// actually sent to the model as guidance, that old text would say "폴더 지정은 지원되지 않습니다" —
// actively telling the model not to do the thing this Wave adds. aiPresets.ts's parseStored()
// swaps it for the current default, once, the same way it already self-heals a list missing a
// newer built-in.
export const METADATA_PROMPT_LEGACY_V1 =
  "이 항목은 노트 본문을 분석해 제목·태그·연도·지역 메타데이터를 제안합니다(지역이 확인되면 위도·경도도 함께 조회됩니다). " +
  "실제 분석 기준은 앱에 고정되어 있어 이 텍스트를 수정해도 결과에는 반영되지 않습니다 — 이 텍스트는 참고용 설명입니다. " +
  "폴더 지정이나 월/일 단위의 정확한 날짜 추론은 현재 지원되지 않으며, 연도만 제안됩니다.";

// ── 관계도 (kind "diagram") — 출력 계약: 관계도 텍스트 문법 ─────────────────────
// PLAN-2026-10-30 R5: AI 도 사람이 텍스트 패널에서 쓰는 것과 **같은 문법**을 쓴다(작은 로컬 모델이 JSON 보다
// 잘 쓴다). 파서는 `components/diagram/text.ts::parseText` 하나 — 검증·수리 루프는 runAiAction 이 한다.
// 위치·색·보기·접힘은 텍스트에 없다. 고칠 때는 줄 끝 `^id` 꼬리로 노드가 이어진다.
//
// 이 파일의 관계도 문장에는 옛 마커(`DIAGRAM_LEGACY_MARKERS`)를 쓰지 마라 — 쓰면 self-heal 이 사용자가 고친
// 새 형식 지침까지 기본값으로 되돌린다(aiPrompts.test 가 기본값 멱등을 못박는다).

export const DIAGRAM_EDIT_ID = "diagram_edit";

const DIAGRAM_SYNTAX =
  "출력 문법 (이 문법만 쓰세요):\n" +
  "- 한 줄에 노드 하나. 공백 2칸 들여쓰기 = 바로 위 노드의 하위.\n" +
  "- 들여쓰기 없는 줄이 맨 위 노드입니다. 여럿이어도 됩니다.\n" +
  "- 트리 밖 연결은 노드 줄 바로 아래에 한 단계 더 들여 `-> 대상 노드 라벨: 연결 설명` 으로 씁니다(`: 연결 설명` 은 생략 가능). 대상은 관계도에 있는 라벨과 글자까지 똑같이 쓰세요.\n" +
  "- (선택) 노드 라벨 뒤 `{store}`·`{decision}`·`{round}`·`{external}` 로 모양, `->` 대상 뒤 `{dash}`·`{thick}`·`{both}` 로 선 스타일을 붙일 수 있습니다. 이미 붙어 있는 `{...}` 꼬리표는 그대로 두세요.\n";

const DIAGRAM_FORBID = "하지 마세요: 설명·서론·맺음말, 코드 펜스(```), JSON, 글머리 기호(-, *, 1.).";

/** 고치기 3종(수정·가지 넓히기·전체 정리)이 공유하는 id 보존 규칙. */
const DIAGRAM_KEEP_IDS =
  "- 줄 끝의 `^n3` 같은 꼬리는 노드의 숨은 id 입니다. 남기는 노드는 꼬리를 글자 그대로 두세요 — 라벨을 고치거나 다른 부모 아래로 옮겨도 꼬리는 그대로입니다(위치·색·노트 링크가 여기에 붙어 있습니다).\n" +
  "- 새로 더하는 노드에는 꼬리를 붙이지 마세요.\n" +
  "- `[[제목]]` 줄은 노트 링크입니다. 지우라는 요청이 없으면 그대로 두세요.\n" +
  "- 기존 관계도와 같은 언어로 쓰세요.\n";

export const DIAGRAM_PROMPT =
  "당신은 노트 내용을 개념 관계도로 정리하는 도우미입니다.\n\n" +
  DIAGRAM_SYNTAX +
  "\n예시:\n" +
  "사업 개념\n" +
  "  고객\n" +
  "    -> 가격 정책: 결정함\n" +
  "  가격 정책\n" +
  "  수익 구조\n" +
  "    구독료\n" +
  "    광고\n\n" +
  "지켜야 할 것:\n" +
  "- 노트 원문과 같은 언어로 쓰세요. 노트에 있는 내용만 쓰고 지어내지 마세요.\n" +
  "- 노드 라벨은 짧게(2~6단어) 쓰세요.\n" +
  "- 깊이는 3~4단까지, 노드는 25개 안팎을 넘기지 마세요. 많으면 중심 줄기만 남기세요.\n" +
  "- `->` 연결은 트리로 드러나지 않는 중요한 관계에만 쓰세요.\n" +
  "- 줄 끝에 `^` 로 시작하는 꼬리를 쓰지 마세요.\n\n" +
  DIAGRAM_FORBID;

export const DIAGRAM_EDIT_PROMPT =
  "당신은 이미 있는 관계도를 요청대로 고치는 도우미입니다. [현재 관계도]를 이어받아 [요청]에 해당하는 부분만 바꾸고, 고친 전체 관계도를 같은 문법으로 다시 출력합니다.\n\n" +
  DIAGRAM_SYNTAX +
  "\n지켜야 할 것:\n" +
  DIAGRAM_KEEP_IDS +
  "- 요청과 무관한 줄은 지우지도 옮기지도 마세요.\n" +
  "- 요청을 적용할 수 없으면 현재 관계도를 그대로 출력하세요.\n\n" +
  "예시 — [요청] 고객 아래에 신규 고객 추가:\n" +
  "사업 개념 ^n1\n" +
  "  고객 ^n2\n" +
  "    신규 고객\n" +
  "  가격 정책 ^n3\n\n" +
  DIAGRAM_FORBID;

// ── 관계도 → 할 일 추출 (kind "text", id "diagram_to_tasks") ──────────────────
// 입력은 formatDiagramAsContext 가 만든 들여쓰기 요약(들여쓰기 = 하위, -> = 교차 연결).
export const DIAGRAM_TO_TASKS_ID = "diagram_to_tasks";
export const DIAGRAM_TO_TASKS_PROMPT =
  "당신은 관계도를 읽고 실행 가능한 체크리스트를 도출하는 도우미입니다. 관계도는 들여쓰기 목록입니다(들여쓰기 = 하위 항목, `->` = 트리 밖 연결과 그 설명).\n\n" +
  "지켜야 할 것:\n" +
  "- 상위 노드와 그 하위 항목, `->` 연결이 뜻하는 선후·의존 관계를 따라 순서에 맞게 할 일을 쓰세요.\n" +
  "- 관계도에 나온 고유명사와 맥락을 그대로 살리고, 실행 가능한 동사형(예: ~조사하기, ~구축하기)으로 쓰세요.\n" +
  "- 관계도와 같은 언어로 쓰세요.\n" +
  "- 설명·서론·맺음말을 붙이지 마세요. 코드 펜스를 쓰지 마세요.\n\n" +
  "출력 형식 (마크다운 체크리스트만 출력):\n" +
  "- [ ] 할 일 항목";

// ── 관계도 → 구조적 문서 작성 (kind "text", id "diagram_to_article") ─────────────
export const DIAGRAM_TO_ARTICLE_ID = "diagram_to_article";
export const DIAGRAM_TO_ARTICLE_PROMPT =
  "당신은 관계도의 구조를 명쾌한 설명문으로 풀어 쓰는 도우미입니다. 관계도는 들여쓰기 목록입니다(들여쓰기 = 하위 항목, `->` = 트리 밖 연결과 그 설명).\n\n" +
  "지켜야 할 것:\n" +
  "- 맨 위 노드를 주제로, 그 하위 가지를 본론의 단락으로 삼아 서론-본론-결론으로 체계화하세요.\n" +
  "- `->` 연결과 그 설명이 뜻하는 인과·의존 관계를 분명히 해설하세요.\n" +
  "- 관계도에 없는 사실을 지어내지 마세요.\n" +
  "- 관계도와 같은 언어로 쓰세요.\n" +
  "- 설명·서론 안내(\"작성된 글입니다\" 등)나 코드 펜스를 쓰지 마세요.\n\n" +
  "출력 형식 (깔끔한 마크다운 문서만 출력): 제목/소제목은 ##, ###, 문단 구분은 빈 줄, 주요 항목 나열은 리스트(-)를 쓰세요.";

// ── 선택 노드 가지 넓히기 (kind "diagram", id "diagram_expand_branch") — O3 ② ──
export const DIAGRAM_EXPAND_BRANCH_ID = "diagram_expand_branch";
export const DIAGRAM_EXPAND_BRANCH_PROMPT =
  "당신은 관계도에서 [넓힐 노드] 하나의 가지를 넓히는 도우미입니다. 그 노드 바로 아래에 하위 노드 2~5개를 더한 전체 관계도를 같은 문법으로 출력합니다.\n\n" +
  DIAGRAM_SYNTAX +
  "\n지켜야 할 것:\n" +
  DIAGRAM_KEEP_IDS +
  "- 새 하위 노드는 [넓힐 노드] 줄 아래에 한 단계 더 들여 쓰세요. 이미 있는 하위와 겹치지 않게 하세요.\n" +
  "- 다른 줄은 바꾸지도 지우지도 마세요.\n\n" +
  DIAGRAM_FORBID;

// ── 전체 정리·재구성 (kind "diagram", id "diagram_tidy") — O3 ③ ─────────────────
// 요청 입력이 없는 프리셋이다 — runAiAction 이 고정 지시문(ai.diagram_tidy_instruction)으로 수정 경로를 탄다.
export const DIAGRAM_TIDY_ID = "diagram_tidy";
export const DIAGRAM_TIDY_PROMPT =
  "당신은 관계도 전체를 읽기 쉽게 다시 정리하는 도우미입니다. 정리한 전체 관계도를 같은 문법으로 출력합니다.\n\n" +
  DIAGRAM_SYNTAX +
  "\n정리할 것:\n" +
  "- 중복되거나 뜻이 모호한 라벨은 하나로 합치거나 분명하게 고치세요.\n" +
  "- 같은 성격의 노드는 한 부모 아래로 묶으세요. 필요하면 묶음 노드를 새로 만드세요.\n" +
  "- 깊이를 3~4단으로 고르게 정돈하세요.\n" +
  "- 트리로 드러나지 않는 중요한 관계가 있으면 `->` 연결을 더하세요.\n\n" +
  "지켜야 할 것:\n" +
  DIAGRAM_KEEP_IDS +
  "- 합쳐서 없앤 노드의 줄은 지우세요. 내용을 지어내지 마세요.\n\n" +
  DIAGRAM_FORBID;

/**
 * 옛 관계도 지침(JSON IR v1 · mermaid · 배치/상태 어휘)의 표식. 저장된 지침(엔진 지침 재정의, 옛 프리셋 목록)에
 * 하나라도 있으면 새 문법을 모르는 문장이라 통째로 현재 기본값으로 바꾼다 — 그대로 보내면 모델이 JSON 을 쓰고
 * 파서가 매번 거절한다. 표식이 없는 문장(사용자가 새 형식으로 고친 것)은 건드리지 않는다.
 */
// 배치·상태 어휘는 JSON 키 모양(따옴표째)만 본다 — 맨 단어 "layout" 은 사용자가 새 형식으로 쓴 영어 지침에도 나온다.
export const DIAGRAM_LEGACY_MARKERS = ["JSON IR", "mermaid", "flowchart", "%% brise:", '"layout"', '"states"'] as const;

const DIAGRAM_DEFAULT_PROMPTS: Record<string, string> = {
  diagram: DIAGRAM_PROMPT,
  [DIAGRAM_EDIT_ID]: DIAGRAM_EDIT_PROMPT,
  [DIAGRAM_EXPAND_BRANCH_ID]: DIAGRAM_EXPAND_BRANCH_PROMPT,
  [DIAGRAM_TIDY_ID]: DIAGRAM_TIDY_PROMPT,
};

/** 저장된 엔진 지침 치유 — 관계도 지침만 대상. 모든 읽기 경로(getEngineInstruction·옛 목록 이관)가 이것을 지난다. */
export function healEngineInstruction(id: string, prompt: string): string {
  const def = DIAGRAM_DEFAULT_PROMPTS[id];
  return def !== undefined && DIAGRAM_LEGACY_MARKERS.some((m) => prompt.includes(m)) ? def : prompt;
}

export function buildDiagramEditPrompt(rules: string, source: string, instruction: string): string {
  return `${rules}\n\n[현재 관계도]\n${source}\n\n[요청]\n${instruction}`;
}

export function buildDiagramExpandBranchPrompt(rules: string, source: string, targetNodeId: string, targetNodeLabel?: string): string {
  const node = targetNodeLabel ? `"${targetNodeLabel}" (^${targetNodeId})` : `^${targetNodeId}`;
  return `${rules}\n\n[현재 관계도]\n${source}\n\n[넓힐 노드]\n${node}`;
}

/**
 * AI 출력 → 파서 입력. 작은 모델이 자주 덧붙이는 것만 걷는다: 감싼 코드 펜스(언어 꼬리 무관)와 줄 앞 글머리
 * 기호(`- `·`* `·`1. `). `->` 는 `-` 뒤가 공백이 아니라 건드리지 않는다.
 */
export function cleanDiagramText(text: string): string {
  const m = text.trim().match(/^```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/);
  return (m ? m[1] : text)
    .split(/\r?\n/)
    .map((l) => l.replace(/^(\s*)(?:[-*+•]|\d+[.)])\s+/, "$1"))
    .join("\n")
    .trim();
}

export const PROOFREAD_ID = "proofread";

export function isDiagramEditPreset(p: AiActionPreset): boolean {
  return p.kind === "diagram" && p.id === DIAGRAM_EDIT_ID;
}

export function isDiagramExpandBranchPreset(p: AiActionPreset): boolean {
  return p.kind === "diagram" && p.id === DIAGRAM_EXPAND_BRANCH_ID;
}

export function isDiagramTidyPreset(p: AiActionPreset): boolean {
  return p.kind === "diagram" && p.id === DIAGRAM_TIDY_ID;
}


// ── 시트 (Sheet) 빌트인 프롬프트 ──────────────────────────────────────────
// 종류 목록은 차트 종류 id 목록(lib/sheet/types.ts CHART_TYPE_IDS — 레지스트리와 테스트로 묶임)으로 조립한다 —
// 타입을 지우면 이 목록에서도 자동으로 사라진다(W6). 레지스트리
// (lib/sheet/chartTypes.ts)를 직접 import 하지 않는다 — 렌더러(recharts)가 부팅 번들에 딸려 온다.
// ponytail: 시트 프리셋에는 관계도의 healEngineInstruction 같은 self-heal 이 없다 — 저장된 커스텀 시트
// 프롬프트는 새 종류 목록을 자동으로 받지 못한다(사용자가 프리셋을 "기본값으로 되돌리기" 하거나 직접
// 고쳐야 한다). 필요해지면 healEngineInstruction 에 시트 id 를 더한다.
export const SHEET_CHART_TYPE_LIST = CHART_TYPE_IDS.join(", ");
export const SHEET_CREATE_ID = "sheet";
export const SHEET_CREATE_PROMPT =
  "제공된 배경 내용을 바탕으로 스프레드시트 JSON을 작성하세요.\n\n" +
  "규칙:\n" +
  "- 유효한 JSON 객체 하나만 출력하세요. 설명, 인사말, 코드 펜스(```)를 절대 붙이지 마세요.\n" +
  "- 1행은 각 열의 제목을 나타내는 헤더 행으로 구성하세요 (예: A1, B1).\n" +
  '- 셀에 숫자를 입력할 때는 천 단위 쉼표(,)를 절대 포함하지 마세요 (예: "15000" (O), "15,000" (X)). 순수 숫자 형식만 허용됩니다.\n' +
  "- 수식은 Excel 호환 및 @formulajs/formulajs 지원 표준 함수 방언을 따르며 대문자(=SUM, =AVERAGE, =COUNT, =MAX, =MIN, =IF 등)로 작성하세요.\n" +
  "- raw 값에 계산 결과를 미리 적지 말고, 수식(=...) 또는 리터럴 값을 적으세요.\n" +
  `- charts[].type 은 다음 중 하나만 쓰세요: ${SHEET_CHART_TYPE_LIST}. (scatter 는 series 2개 = x,y. kpi/total 은 x 불필요)\n` +
  "- 스키마:\n" +
  '  {\n' +
  '    "v": 1,\n' +
  '    "rows": 100,\n' +
  '    "cols": [{ "fmt": "text" }, { "fmt": "currency", "cur": "KRW" }],\n' +
  '    "cells": {\n' +
  '      "A1": { "raw": "항목" },\n' +
  '      "B1": { "raw": "금액" },\n' +
  '      "A2": { "raw": "식비" },\n' +
  '      "B2": { "raw": "15000" },\n' +
  '      "A3": { "raw": "총합" },\n' +
  '      "B3": { "raw": "=SUM(B2:B2)" }\n' +
  '    },\n' +
  '    "charts": [\n' +
  '      { "id": "c1", "type": "total", "title": "총 지출", "series": ["B2:B2"] }\n' +
  '    ]\n' +
  '  }';

export const SHEET_EDIT_ID = "sheet_edit";
export const SHEET_EDIT_RULES =
  "기존 스프레드시트의 내용을 사용자의 요청에 맞게 수정하세요.\n\n" +
  "규칙:\n" +
  "- 전체 시트 JSON 하나를 온전하게 출력하세요. 코드 펜스(```)나 설명 없이 순수 JSON만 반환하세요.\n" +
  "- 1행은 각 열의 헤더(제목)로 유지하세요.\n" +
  '- 셀에 숫자를 입력할 때는 천 단위 쉼표(,)를 절대 포함하지 마세요 (예: "15000" (O), "15,000" (X)). 순수 숫자 형식만 허용됩니다.\n' +
  "- 수식은 Excel 호환 및 @formulajs/formulajs 지원 표준 함수 방언을 따르며 대문자(=SUM, =AVERAGE, =IF 등)를 사용하세요.\n" +
  "- 기존의 행·열 구조와 서식을 최대한 유지하면서 요청된 셀 값, 수식, 차트 항목을 변경/추가/삭제하세요.\n" +
  `- charts[].type 은 다음 중 하나만 쓰세요: ${SHEET_CHART_TYPE_LIST}.`;

export function isSheetEditPreset(p: AiActionPreset): boolean {
  return p.kind === "sheet" && p.id === SHEET_EDIT_ID;
}

export function buildSheetEditPrompt(currentJson: string, instruction: string): string {
  return `${SHEET_EDIT_RULES}\n\n[기존 시트 JSON]\n${currentJson}\n\n[사용자 요청]\n${instruction}`;
}

// ── HTML 계열 섹션(페이지·슬라이드·문서) 생성·수정 규칙 ────────────────────────────────
// 사용자 편집 가능한 프리셋이 아니라 앱 고정 계약이다 — 렌더 격리(스크립트 금지·외부 주소 차단·att: 이미지)가 이 규칙과
// 짝이라, 사용자가 지우면 결과가 조용히 깨진다(sanitizer 가 어차피 걷어내지만 AI 가 쓰지 않는 쪽이 낫다).
// 색·글꼴은 자유다(앱 테마에 맞추라고 지시하지 않는다 — 오너 결정 2026-12-04).
// K6 데이터 블록 — 노트 안 시트·글 섹션의 값을 쓰는 유일한 길. 부모 앱이 열 때마다 읽어 채우므로 숫자를 본문에 베끼면 낡는다.
// 조건 글은 글 섹션의 brise-view 와 같은 `칸: 값` 줄이다(파서 하나). [참조할 수 있는 데이터]에 없는 id 는 쓰지 마세요.
export const PAGE_BLOCK_RULES =
  "- 시트·글 섹션의 값은 숫자를 직접 쓰지 말고 데이터 블록으로 참조하세요. 블록은 <div data-b=\"view\"> 요소(값 하나는 <span data-b=\"view\">)이고, 안에 아래 줄만 적습니다(다른 글 금지).\n" +
  "  · 값: view: sheet / sheet: 시트이름 (섹션id) / show: value / range: B3\n" +
  "  · 표: view: sheet / sheet: 시트이름 (섹션id) / range: A1:C5 (첫 줄이 머리글)\n" +
  "  · 지표: view: sheet / sheet: 시트이름 (섹션id) / show: kpi / range: C5 / delta: C4(비교 칸, 선택) / title: 라벨\n" +
  "  · 차트: view: sheet / sheet: 시트이름 (섹션id) / show: chart / chart: 차트id — 차트 블록은 style 로 너비·높이를 명시하세요.\n" +
  "  · 글 섹션: view: section / section: 섹션이름 (섹션id)\n" +
  "  · 포인트(값 하나, 끊어지면 마지막 값을 알아서 표시): view: point / point: 라벨 (포인트id) — 목록의 '포인트' 줄 id 만\n" +
  "- 블록 하나에 참조 하나. 이 노트 안의 시트·섹션·차트만 참조하고, [이 노트에서 참조할 수 있는 데이터]에 적힌 id 만 쓰세요. 블록 밖의 모양은 자유입니다.\n";

export const PAGE_AI_RULES =
  "- HTML 조각 하나만 출력하세요. 설명, 인사말, 코드 펜스(```)를 절대 붙이지 마세요.\n" +
  "- <html>/<head>/<body> 는 쓰지 말고, 스타일은 <style> 요소 하나에 담으세요.\n" +
  "- 스크립트(<script>, onclick 같은 이벤트 속성)와 외부 리소스(http(s) 주소의 이미지·글꼴·스타일시트·링크)는 쓰지 마세요. 링크(<a href>)도 쓰지 마세요.\n" +
  "- 이미지는 노트 첨부만 쓸 수 있고 src=\"att:<첨부 id>\" 로 적습니다. 첨부 id 를 모르면 이미지를 넣지 마세요.\n" +
  "- 고정 폭(px 단위 가로 크기)을 가정하지 마세요. 폭은 %·rem·max-width 로, 창 크기에 따라 줄어들게 만드세요.\n" +
  "- 배경색을 지정하면 글자색도 함께 지정하세요. 색·글꼴·배치는 자유롭게 정해도 됩니다.\n" +
  "- [이 노트에서 참조할 수 있는 데이터]에 '출처:' 표시가 있으면 보고서에 그 출처와 시점을 작게 밝히고(캡션 한 줄), 미확인 외부 수치를 확정된 사실처럼 쓰지 마세요.\n" +
  PAGE_BLOCK_RULES;

export const PAGE_CREATE_RULES = "요청에 맞는 HTML 페이지를 만드세요.\n\n규칙:\n" + PAGE_AI_RULES;

export const PAGE_EDIT_RULES =
  "기존 HTML 페이지를 사용자의 요청에 맞게 수정하세요. 요청과 무관한 부분은 그대로 두세요.\n\n규칙:\n" +
  "- 수정한 페이지 전체를 온전하게 출력하세요(일부만 출력하지 마세요).\n" +
  PAGE_AI_RULES;

/** 페이지 생성(현재 본문이 비었을 때) 또는 수정 프롬프트. `extra` 는 참조 블록들(노트·파일 등)이다. */
export function buildPageAiPrompt(currentHtml: string, instruction: string, extra: string[] = []): string {
  const edit = currentHtml.trim().length > 0;
  const parts = [edit ? PAGE_EDIT_RULES : PAGE_CREATE_RULES];
  if (edit) parts.push(`[기존 페이지 HTML]\n${currentHtml}`);
  parts.push(...extra);
  parts.push(`[사용자 요청]\n${instruction}`);
  return parts.join("\n\n");
}

export function stripJsonFence(text: string): string {
  const m = text.trim().match(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/);
  return (m ? m[1] : text).trim();
}

export function stripTextFence(text: string): string {
  const m = text.trim().match(/^```(?:html|markdown|md|text)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/i);
  return (m ? m[1] : text).trim();
}


// ── Agent plan guidance (editable half) ──────────────────────────────────────
// Used by stores/aiAgentActions.ts for split / folder / workspace plan generation.
// Same pattern as METADATA_PROMPT: this text is guidance only; the JSON schema
// contract (empty skeleton) is owned by the app and appended at call time —
// models must not be given filled "Topic 1 Title" placeholders (they copy them).
//
// These are built-ins so Settings > AI actions can edit them, but they are NOT
// run via runAiAction (different output contract: AiPlan JSON, not HTML/mermaid).
// Menus use menuActionPresets() which excludes them; isAgentPlanPreset guards
// accidental dispatch.
export type AgentPlanPresetId = "agent_split" | "agent_folder" | "agent_workspace" | "agent_merge";

export const AGENT_PLAN_IDS: readonly AgentPlanPresetId[] = [
  "agent_split",
  "agent_folder",
  "agent_workspace",
  "agent_merge",
] as const;

export function isAgentPlanPreset(p: { id: string }): boolean {
  return (AGENT_PLAN_IDS as readonly string[]).includes(p.id);
}

/** 사이드바 챗 전용 빌트인 — 설정 AI 작업과 같은 생명주기, 변환 메뉴에는 안 뜬다. */
export type ChatBuiltinPresetId =
  | "ask_note"
  | "find_related"
  | "fill_note"
  | "rename_plan"
  | "prune_plan";

export const CHAT_BUILTIN_IDS: readonly ChatBuiltinPresetId[] = [
  "ask_note",
  "find_related",
  "fill_note",
  "rename_plan",
  "prune_plan",
] as const;

export function isChatBuiltinPreset(p: { id: string }): boolean {
  return (CHAT_BUILTIN_IDS as readonly string[]).includes(p.id);
}

/** 에이전트 계획형 챗 프리셋 — 채팅 문구로 계획만 요청하고 삭제를 실행하지 않는다. */
export function isChatPlanPreset(p: { id: string }): boolean {
  return isAgentPlanPreset(p) || p.id === "fill_note" || p.id === "rename_plan" || p.id === "prune_plan";
}

// 에이전트 계획 기본 지침 4종의 원문은 `specs/ai/prompts/agent/*.md` 가 SSOT 다(PLAN-2026-10-08 §7 W0).
// Vite `?raw` 로 바이트 그대로 읽는다 — 파일은 끝 개행이 없고 LF 다(.gitattributes). 고치면 저장된 사용자
// 재정의와의 정확 일치 비교가 달라지므로, 문구 변경은 별도 결정이다. 동일성 고정: aiPromptFiles.test.ts.
// agent_workspace id는 내부 식별자 유지(= 노트북 재편). 사용자/모델 문구만 노트북 용어.
// agent_merge: P2 2단계 후행 제안(docs/PLAN-2026-08-07-second-brain.md Q5) — 펫이 겹침을 이미 감지해 넘긴
// "정확히 이 두 노트" 쌍을 평가한다. agent_folder 와 달리 후보를 고르는 게 아니라 이미 정해진
// 한 쌍의 병합 여부만 판단한다.
import AGENT_SPLIT_PROMPT from "../../specs/ai/prompts/agent/split.md?raw";
import AGENT_FOLDER_PROMPT from "../../specs/ai/prompts/agent/folder.md?raw";
import AGENT_WORKSPACE_PROMPT from "../../specs/ai/prompts/agent/workspace.md?raw";
import AGENT_MERGE_PROMPT from "../../specs/ai/prompts/agent/merge.md?raw";

// 사이드바 챗 빌트인 — 클릭 즉시 pet_chat 사용자 메시지로 보낸다. fill/rename/prune 은
// 계획만 요청하고 삭제·본문 덮어쓰기를 실행하지 않는다(툴 칩 실행은 T4).
const ASK_NOTE_PROMPT =
  "지금 보고 있는 노트를 읽고 무엇을 다루는지 설명해 주세요.\n\n" +
  "지켜야 할 것:\n" +
  "- 핵심 주장·사실·열린 질문만 짧게 정리하세요. 원문에 없는 내용을 지어내지 마세요.\n" +
  "- 노트와 같은 언어로 답하세요.\n" +
  "- 아래에 덧붙인 내용이 질문이면 그 질문에 먼저 답하고, 없으면 노트 전체를 설명하세요.\n" +
  "- 노트를 만들거나 수정·삭제하지 마세요. 설명만 하세요.";

const FIND_RELATED_PROMPT =
  "지금 보고 있는 노트와 관련된 다른 노트를 찾아 주세요.\n\n" +
  "지켜야 할 것:\n" +
  "- 제목·태그·내용이 겹치는 것을 우선하세요. 검색으로 근거를 찾고 연결 이유를 한 줄씩 달아 주세요.\n" +
  "- 아래에 덧붙인 내용이 있으면 그 주제·키워드를 우선해 찾으세요.\n" +
  "- 원문에 없는 노트를 지어내지 마세요. 없으면 없다고 말하세요.\n" +
  "- 노트를 만들거나 수정·삭제하지 마세요.";

const FILL_NOTE_PROMPT =
  "지금 보고 있는 노트에 반영할 수정 계획을 세워 주세요. 본문을 직접 덮어쓰지 마세요.\n\n" +
  "지켜야 할 것:\n" +
  "- 아래에 덧붙인 내용이 있으면 그 요청을 반영해 계획을 세우세요.\n" +
  "- 추가·수정·삭제할 문장을 항목으로 제안만 하세요. 실행은 사용자가 확인한 뒤에만 합니다.\n" +
  "- 원문에 없는 사실을 지어내지 마세요. 확신이 약한 항목은 빼세요.\n" +
  "- 삭제·개명·본문 덮어쓰기를 지금 실행하지 마세요. JSON 도구 호출을 가장한 삭제도 하지 마세요.";

const RENAME_PLAN_PROMPT =
  "이 노트북의 노트 제목을 더 찾기 쉽게 다듬는 이름 정리 계획을 세워 주세요. 실제 개명은 하지 마세요.\n\n" +
  "지켜야 할 것:\n" +
  "- 아래에 덧붙인 내용이 있으면 그 기준(말투·규칙)을 따르세요.\n" +
  "- 각 항목에 현재 제목, 제안 제목, 짧은 이유를 적으세요.\n" +
  "- 확신이 약한 항목은 빼세요. 목록에 없는 노트를 만들어내지 마세요.\n" +
  "- 지금 제목을 바꾸거나 노트를 삭제하지 마세요. 계획만 제시하세요.";

const PRUNE_PLAN_PROMPT =
  "이 노트북에서 비었거나 중복이거나 쓸모없는 노트를 정리·제거하는 계획을 세워 주세요. 실제 삭제나 휴지통 이동은 하지 마세요.\n\n" +
  "지켜야 할 것:\n" +
  "- 아래에 덧붙인 내용이 있으면 그 기준으로 대상을 좁히세요.\n" +
  "- 각 항목에 대상 제목과 이유만 적으세요.\n" +
  "- 기본으로 선택된 항목은 두지 마세요 — 전부 미선택 제안입니다.\n" +
  "- 지금 노트를 지우거나 옮기지 마세요. 계획만 제시하세요.";


export interface EngineInstructionDef {
  id: string;
  nameKey: string;
  prompt: string;
  kind: AiActionKind;
}

export type BuiltinDef = EngineInstructionDef;

/**
 * PLAN-2026-09-27 §7.1 & Q5(b) 앱 내부 지침(엔진 지침 16개).
 * 관계도/시트 JSON 규칙, 에이전트 계획, 메타데이터 기준 등 앱 내부에서 사용하는 장문 시스템 프롬프트.
 * AI 프리셋 목록(요청 문장 템플릿)에서 완전히 분리되어 설정 > AI > 고급 섹션에서 관리된다.
 */
export const ENGINE_INSTRUCTION_DEFS: EngineInstructionDef[] = [
  { id: "metadata", nameKey: "ai.action_default_name_metadata", prompt: METADATA_PROMPT, kind: "metadata" },
  { id: "diagram", nameKey: "ai.action_default_name_diagram", prompt: DIAGRAM_PROMPT, kind: "diagram" },
  { id: DIAGRAM_EDIT_ID, nameKey: "ai.action_default_name_diagram_edit", prompt: DIAGRAM_EDIT_PROMPT, kind: "diagram" },
  { id: DIAGRAM_EXPAND_BRANCH_ID, nameKey: "ai.action_default_name_diagram_expand_branch", prompt: DIAGRAM_EXPAND_BRANCH_PROMPT, kind: "diagram" },
  { id: DIAGRAM_TIDY_ID, nameKey: "ai.action_default_name_diagram_tidy", prompt: DIAGRAM_TIDY_PROMPT, kind: "diagram" },
  { id: SHEET_CREATE_ID, nameKey: "ai.action_default_name_sheet", prompt: SHEET_CREATE_PROMPT, kind: "sheet" },
  { id: SHEET_EDIT_ID, nameKey: "ai.action_default_name_sheet_edit", prompt: SHEET_EDIT_RULES, kind: "sheet" },

  // Agent plan guidance — kind "text" satisfies Rust allowlist; not run via runAiAction.
  { id: "agent_split", nameKey: "ai.action_default_name_agent_split", prompt: AGENT_SPLIT_PROMPT, kind: "text" },
  { id: "agent_folder", nameKey: "ai.action_default_name_agent_folder", prompt: AGENT_FOLDER_PROMPT, kind: "text" },
  { id: "agent_workspace", nameKey: "ai.action_default_name_agent_workspace", prompt: AGENT_WORKSPACE_PROMPT, kind: "text" },
  { id: "agent_merge", nameKey: "ai.action_default_name_agent_merge", prompt: AGENT_MERGE_PROMPT, kind: "text" },
  { id: "ask_note", nameKey: "ai.action_default_name_ask_note", prompt: ASK_NOTE_PROMPT, kind: "text" },
  { id: "find_related", nameKey: "ai.action_default_name_find_related", prompt: FIND_RELATED_PROMPT, kind: "text" },
  { id: "fill_note", nameKey: "ai.action_default_name_fill_note", prompt: FILL_NOTE_PROMPT, kind: "text" },
  { id: "rename_plan", nameKey: "ai.action_default_name_rename_plan", prompt: RENAME_PLAN_PROMPT, kind: "text" },
  { id: "prune_plan", nameKey: "ai.action_default_name_prune_plan", prompt: PRUNE_PLAN_PROMPT, kind: "text" },
];

/**
 * 텍스트 변환 장문 4종 — AI 프리셋(타일 문장)으로는 은퇴했지만, 입력창 없이 바로 실행하는 표면(모바일 AI 시트,
 * 사이드바 챗 프리셋)과 AI 기능 카탈로그(`lib/aiCapabilities.ts`)가 여전히 이 실행 목록을 쓴다.
 */
export const LEGACY_TEXT_DEFS: BuiltinDef[] = [
  { id: "list", nameKey: "ai.action_default_name_list", prompt: LIST_PROMPT, kind: "text" },
  { id: "organize", nameKey: "ai.action_default_name_organize", prompt: ORGANIZE_PROMPT, kind: "text" },
  { id: "summarize", nameKey: "ai.action_default_name_summarize", prompt: SUMMARIZE_PROMPT, kind: "text" },
  { id: PROOFREAD_ID, nameKey: "ai.action_default_name_proofread", prompt: PROOFREAD_PROMPT, kind: "text" },
];

/**
 * 바로 실행하는 빌트인 액션 전부(텍스트 변환 4 + 엔진 지침 16) — 2026-09-27 이전의 BUILTIN_DEFS 와 같은 모양.
 * AI 프리셋 목록(요청 문장 타일, `components/ai/askAiPresets.ts`)과는 다른 목록이다. 엔진 지침의 **실제 문장**은
 * 사용자 재정의를 반영하는 `stores/aiInstructions.getEngineInstruction` 이 소유한다 — 여기 prompt 는 기본값.
 */
export const BUILTIN_DEFS: BuiltinDef[] = [...LEGACY_TEXT_DEFS, ...ENGINE_INSTRUCTION_DEFS];

/**
 * 2026-09-22 감사 후속(W2) 이전에 저장된 텍스트 프리셋 원문 — **정확 일치 치유의 needle 로만** 쓴다.
 *
 * 왜 필요한가: `aiPresets.ts` 헤더가 적어 둔 대로, 사용자가 AI 액션을 **하나라도** 편집하면 그 순간
 * 빌트인까지 포함한 목록 전체가 통째로 저장된다. 그래서 손대지 않은 `list`/`organize`/`summarize`/
 * `proofread` 도 저 옛 문구("순수 HTML 조각만 출력")를 그대로 들고 있고, 치유가 없으면 마크다운
 * 전환이 그런 설치에는 **영원히 내려가지 않는다** — 저장된 "마크다운 문법을 쓰지 마세요"와 새
 * 시스템 프롬프트("markdown allowed")가 서로 모순된 채 모델에 실린다.
 *
 * `METADATA_PROMPT_LEGACY_V1` 과 같은 자세로 **정확히 일치할 때만** 현재 기본값으로 바꾼다.
 * `"순수 HTML"` 같은 부분 문자열 검사로 넓히지 않는 이유: 그 문구 주변을 손본 사용자의 진짜
 * 커스터마이즈까지 날아간다(`parseStored` 의 "surgical rather than a whole-prompt reset" 주석).
 */
export const TEXT_PROMPT_LEGACY_HTML_V1: Record<string, string> = {
  list: "당신은 노트 정리를 돕는 도우미입니다. 아래 노트 내용을 항목별 리스트로 재구성하세요.\n\n목표: 문단으로 흩어진 정보를 한눈에 훑어볼 수 있는 리스트 구조로 바꿉니다.\n\n지켜야 할 것:\n- 날짜·이름·수치·고유명사 등 원문의 모든 사실과 세부사항을 빠짐없이 보존하세요. 원문에 없는 내용을 지어내지 마세요.\n- 복문/장문은 뜻이 하나인 단위로 쪼개, 각 항목이 한 가지 사실 또는 할 일만 담게 하세요. 원문 표현이 이미 자연스러우면 그대로 쓰고, 불필요하게 다시 쓰지 마세요.\n- 항목이 해야 할 일/행동(예: 준비할 것, TODO, 다음에 할 일)이면 체크리스트로 만들고, 단순 정보 나열이면 글머리 기호 리스트로 만드세요. 판단이 애매하면 체크리스트를 기본으로 쓰세요.\n- 노트 원문과 동일한 언어로 답하세요(번역 금지).\n\n하지 말아야 할 것: 설명·서론·맺음말을 붙이지 마세요. 마크다운 문법(-, *, 1. 등)을 쓰지 마세요. 코드 펜스(```)를 쓰지 마세요.\n\n출력 형식(순수 HTML 조각만 출력, 이 형식 외에는 아무것도 출력하지 마세요):\n- 글머리 기호 리스트: <ul><li>항목</li>...</ul>\n- 체크리스트: <ul data-type=\"taskList\"><li data-type=\"taskItem\" data-checked=\"false\"><label><input type=\"checkbox\"></label><div><p>항목</p></div></li>...</ul>\n- 두 형식이 함께 필요하면 각각 별도의 <ul> 블록으로 나누세요.",
  organize: "당신은 노트 정리를 돕는 도우미입니다. 아래 노트 내용을 더 읽기 쉽게 다듬어 재구성하세요. 요약이 아니라 정리이므로 분량을 임의로 크게 줄이지 마세요.\n\n지켜야 할 것:\n- 날짜·이름·수치·인용 등 모든 사실관계를 그대로 보존하세요. 원문에 없는 내용을 지어내지 마세요.\n- 맞춤법·비문·중복된 표현을 정리하고, 관련 있는 문장끼리 문단으로 묶으세요. 원문에 이미 있던 구조(리스트, 단락 구분, 순서)는 최대한 존중하세요.\n- 원문의 말투와 표현이 이미 자연스러운 부분은 그대로 유지하세요.\n- 노트 원문과 동일한 언어로 답하세요(번역 금지).\n\n하지 말아야 할 것: 설명·서론·맺음말(\"정리한 내용입니다\" 등)을 붙이지 마세요. 마크다운 문법을 쓰지 마세요. 코드 펜스를 쓰지 마세요.\n\n출력 형식(순수 HTML 조각만 출력): 문단은 <p>...</p>, 나열이 자연스러운 부분만 <ul><li>...</li></ul>를 쓰세요. 강조가 꼭 필요할 때만 <strong>을 쓰세요.",
  summarize: "당신은 노트 요약을 돕는 도우미입니다. 아래 노트 내용을 핵심만 남겨 요약하세요.\n\n목표: 원문을 읽지 않아도 무슨 내용인지 파악할 수 있는 간결한 요약을 만듭니다.\n\n지켜야 할 것:\n- 날짜·이름·수치·고유명사 등 핵심 사실은 반드시 보존하세요. 원문에 없는 내용을 추측하거나 지어내지 마세요.\n- 부차적인 세부사항과 반복, 군더더기는 과감히 생략하되 문맥 이해에 필요한 정보는 남기세요.\n- 원문이 여러 주제를 다루면 주제별로 문단이나 항목을 나누세요.\n- 노트 원문과 동일한 언어로 답하세요(번역 금지).\n\n하지 말아야 할 것: \"요약하면\", \"다음은 요약입니다\" 같은 서론/맺음말을 붙이지 마세요. 마크다운 문법을 쓰지 마세요. 코드 펜스를 쓰지 마세요.\n\n출력 형식(순수 HTML 조각만 출력): 짧으면 <p>...</p> 한두 문단으로, 핵심 포인트가 여러 개면 <ul><li>...</li></ul> 리스트로 정리하세요.",
  proofread: "당신은 맞춤법 교정을 돕는 도우미입니다. 아래 글의 맞춤법·띄어쓰기·오타·명백한 비문만 고쳐 그대로 다시 출력하세요.\n\n지켜야 할 것:\n- 내용·순서·구조·말투를 바꾸지 마세요. 문장을 합치거나 나누지 말고, 요약하거나 덧붙이지 마세요.\n- 고칠 곳이 없는 문장은 원문 그대로 두세요.\n- 원문과 동일한 언어로 답하세요(번역 금지).\n\n하지 말아야 할 것: 무엇을 고쳤는지 설명하지 마세요. 서론·맺음말을 붙이지 마세요. 마크다운 문법·코드 펜스를 쓰지 마세요.\n\n출력 형식(순수 HTML 조각만 출력): 문단은 <p>...</p>, 원문이 리스트면 <ul><li>...</li></ul> 로 원문의 구조를 그대로 유지하세요.",
};

/** 저장된 텍스트 프리셋이 옛 HTML 판과 정확히 같으면 현재 마크다운 기본값으로 바꾼다. */
export function healTextPrompt(id: string, prompt: string): string {
  const legacy = TEXT_PROMPT_LEGACY_HTML_V1[id];
  if (legacy === undefined || prompt !== legacy) return prompt;
  return BUILTIN_DEFS.find((d) => d.id === id)?.prompt ?? prompt;
}

export function builtinDefault(id: string): AiActionPreset | null {
  const def = BUILTIN_DEFS.find((d) => d.id === id);
  if (!def) return null;
  return { id: def.id, name: t(def.nameKey), prompt: def.prompt, kind: def.kind, isBuiltin: true, hidden: false };
}

export function builtinDefaults(): AiActionPreset[] {
  return BUILTIN_DEFS.map((d) => builtinDefault(d.id)!);
}

/** Fields ai_organize_note actually supports (commands/ai.rs::ai_organize_note_inner) — see
 *  METADATA_PROMPT's comment for what's deliberately still NOT here (month/day precision). */
export const AI_METADATA_FIELDS = ["title", "tags", "year", "region", "folder"] as const;
