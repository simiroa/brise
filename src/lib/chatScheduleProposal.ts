/**
 * 챗 일정 제안 — 사용자가 친 글에서 결정적으로 초안을 뽑는다(PLAN-2026-11-02 W2). 쓰기·요약은 `chatSchedule.ts`.
 *
 * 따로 떼어 **동적 import** 하는 이유: `nlDate/index` 가 en·fr 파서(chrono-node)를 정적으로 끌고 와, 부팅 경로인
 * `chatPipeline` 이 정적으로 부르면 모바일·본 부팅 번들에 수십 KB 가 들어간다(2026-11-02 래칫 실측 +72KB).
 */
import { parseNlDate, type NlDateLocale } from "./nlDate";
import { canBeBand, type RunDraft, type ScheduleDraft } from "./chatSchedule";
import { t } from "../i18n/t";
import { isoLocal } from "./dateUtils";

export { uiLangToNlDateLocale } from "./nlDate";

// ── 사용자 글 → 초안(모델 무관) ───────────────────────────────────────

// ponytail: 의도 판정은 단순 어휘 사전 — "일정 만들어 줘" 류의 *요청*만 잡고 조회("일정 알려줘")·검색·과거형은 NEG 로 막는다.
// 천장: 어순이 특이한 요청은 놓친다(칩이 안 뜰 뿐 모델 답은 그대로). 오탐이 늘면 NEG 를 늘린다 — 놓침이 오탐보다 싸다.
const INTENT: Record<NlDateLocale, RegExp> = {
  ko: /(등록|추가|잡아|만들|예약|넣어|저장|기록|알림|리마인드|잊지\s*않|에\s*알려|라고\s*알려)/,
  en: /\b(schedule|remind me|book|set (?:up )?(?:an? )?(?:reminder|meeting|event)|add (?:an? )?(?:event|reminder|meeting)|create (?:an? )?(?:event|reminder|meeting))\b/i,
  fr: /(planifie|programme|ajoute|rappelle|r[ée]serve|cr[ée]e (?:un |une )?(?:[ée]v[ée]nement|rappel|r[ée]union))/i,
};
const NEG: Record<NlDateLocale, RegExp> = {
  ko: /(찾아|검색|보여|뭐|무엇|언제|어디|요약|몇|[었였했]|있나|있어\?)/,
  en: /\b(find|search|show|what|when|where|did|was|were|summari[sz]e)\b/i,
  fr: /(cherche|trouve|montre|quand|quel|[ée]tait|r[ée]sume)/i,
};

// 제목에서 지울 명령어구 — 긴 것부터. "예약해줘" 는 명사 "예약" 은 남긴다("치과 예약").
const KO_FILLER = /(반복\s*일정(?:으로|을|에)?|일정(?:으로|을|에|도)?|만들어\s*줘|만들어|만들|등록해\s*줘|등록해|등록|잡아\s*줘|잡아|추가해\s*줘|추가해|추가|넣어\s*줘|넣어|알려\s*줘|알림\s*설정|부탁해?|해\s*줘|주세요)/g;
const EN_FILLER = /\b(please|schedule|add|create|book|set up|remind me to|remind me|an? event|reminder|recurring|for me)\b/gi;
const FR_FILLER = /\b(s'il (?:te|vous) pla[iî]t|planifie|programme|ajoute|rappelle-moi de|rappelle-moi|cr[ée]e|r[ée]serve|un rappel|un [ée]v[ée]nement)\b/gi;
const TRAILING_PARTICLE = /\s*(?:을|를|에|으로|로|좀)$/;

export function cleanScheduleTitle(raw: string | null | undefined, locale: NlDateLocale): string {
  let s = (raw ?? "").replace(/예약해\s*줘?/g, "예약");
  s = s.replace(locale === "ko" ? KO_FILLER : locale === "fr" ? FR_FILLER : EN_FILLER, " ");
  s = s.replace(/\s+/g, " ").trim().replace(TRAILING_PARTICLE, "").trim();
  return s || t("search.chat_sched_default_title");
}

/**
 * 친 글에서 일정 제안을 만든다 — 의도(요청 어휘, 조회·검색·과거형 아님) ∧ 날짜가 잡힐 때만. 지난 날짜의 단발 일정도 제안하지 않는다.
 * "반복 일정" 이라 했고 띠로 만들 수 있으면 kind "band"(한국어 전용 — 영어/프랑스어는 rrule 을 못 뽑는다).
 */
/**
 * 오전/오후 없는 "N시[ M분|반]" — 파서(`ko.ts`)는 일부러 짐작하지 않는다(넛지는 사용자가 요청하지 않은 제안이라).
 * 챗은 사용자가 일정을 만들어 달라고 했고 누르기 전에 요약을 보므로, 업무 시간 휴리스틱으로 채우고 "(추정)"을 붙인다:
 * 7~11 → 오전, 12 → 정오, 1~6 → 오후. 0·13~23 은 이미 모호하지 않아 파서 몫.
 * ponytail: 저녁 약속(7~11시 밤)은 틀린다 — 요약의 "(추정)"이 그 비용을 사용자에게 보인다.
 */
const KO_BARE_HOUR = /(?<![\d:])(1[0-2]|[1-9])\s*시(?!간)(?:\s*(\d{1,2})\s*분|\s*(반))?/;
const KO_DAY_PART = /오전|오후|아침|점심|저녁|밤|새벽|낮/;
export function guessKoBareHour(text: string): { time: string; token: string } | null {
  if (KO_DAY_PART.test(text)) return null;
  const m = KO_BARE_HOUR.exec(text);
  if (!m) return null;
  const h = Number(m[1]);
  const min = m[3] ? 30 : Number(m[2] ?? 0);
  if (min > 59) return null;
  const hour = h >= 7 && h <= 11 ? h : h === 12 ? 12 : h + 12;
  return { time: `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`, token: m[0] };
}

/** 파서(`ko.ts`)가 일부러 안 뽑는 반복 — 챗 일정 칩·예약 제안이 같이 쓴다(에디터 넛지 동작은 그대로). 파서의 "매주 X요일" 은 파서가 뽑는다. */
const KO_LOCAL_RRULE: [RegExp, string][] = [
  [/(?:매일|날마다)\s*/, "FREQ=DAILY"],
  [/평일(?:마다)?\s*/, "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"],
];

export function proposeScheduleFromText(typed: string | undefined, locale: NlDateLocale, now: Date = new Date()): ScheduleDraft | null {
  const text = (typed ?? "").trim();
  if (!text || !INTENT[locale].test(text) || NEG[locale].test(text)) return null;
  // "매일 9시 약 알려줘" — 파서가 못 뽑는 반복은 먼저 떼고, 날짜가 없으면 오늘부터(예약 제안과 같은 규칙).
  const local = locale === "ko" ? KO_LOCAL_RRULE.find(([re]) => re.test(text)) : undefined;
  const body = local ? text.replace(local[0], " ").trim() : text;
  const p = parseNlDate(body, locale, now);
  const start = p && p.start.month != null && p.start.day != null ? p.start : local ? { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() } : null;
  if (!start || start.month == null || start.day == null) return null;
  const { year, month, day } = { year: start.year, month: start.month, day: start.day };
  const rrule = local?.[1] ?? p?.rrule ?? null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (!rrule && new Date(year, month - 1, day).getTime() < today) return null;
  const guess = locale === "ko" && !p?.startTime ? guessKoBareHour(body) : null;
  const baseTitle = p ? p.title : body;
  const rawTitle = guess && baseTitle ? baseTitle.replace(guess.token, " ") : baseTitle;
  const draft: ScheduleDraft = {
    title: cleanScheduleTitle(rawTitle, locale),
    year,
    month,
    day,
    ...(p?.startTime ? { startTime: p.startTime } : guess ? { startTime: guess.time, timeGuessed: true } : {}),
    ...(p?.endTime ? { endTime: p.endTime } : {}),
    ...(rrule ? { rrule } : {}),
    remind: true,
    kind: "event",
  };
  if (locale === "ko" && /반복\s*일정/.test(text) && canBeBand(draft)) {
    draft.kind = "band";
    draft.remind = false;
  }
  return draft;
}


// ── 예약 실행 제안(W8) ──────────────────────────────────────────────

/**
 * 반복되는 **실행** 요청 — 보고서·정리·요약·뉴스 류(만들어 낼 내용이 있는 말) + 반복(매일·매주…). 일정 칩(W2)과 갈리는 규칙:
 * 반복이 있고 이 어휘가 있으면 [예약 만들기]가 이기고 일정 칩은 붙지 않는다("매일 8시에 보고서 만들어줘").
 * 어휘가 없으면 일정("매주 월 10시 팀 회의 등록해줘"). 한국어만 — 영어·프랑스어 파서는 rrule 을 못 뽑는다.
 * "알려줘" 만으로는 실행이 아니다 — "매일 9시에 약 먹으라고 알려줘"는 알림 일정이다(오케스트레이터 검수 2026-11-02).
 * 내용어가 함께 있으면("매일 아침 뉴스 알려줘") 실행.
 * ponytail: 어휘 사전 — 새 내용어는 여기 더한다.
 */
const RUN_INTENT = /(보고서|리포트|브리핑|다이제스트|정리해|요약해|요약\s*해|정리\s*해|뉴스|소식|이슈|동향|시세)/;
const RUN_FILLER = /(만들어\s*줘|만들어|작성해\s*줘|작성해|써\s*줘|해\s*줘|주세요|부탁해?)/g;
const RUN_DEFAULT_TIME = "09:00";

const isoDay = isoLocal;


export function proposeRunFromText(typed: string | undefined, locale: NlDateLocale, now: Date = new Date()): RunDraft | null {
  const text = (typed ?? "").trim();
  if (locale !== "ko" || !text || !RUN_INTENT.test(text)) return null;
  const local = KO_LOCAL_RRULE.find(([re]) => re.test(text));
  const body = local ? text.replace(local[0], " ").trim() : text;
  const p = parseNlDate(body, locale, now);
  const rrule = local?.[1] ?? p?.rrule;
  if (!rrule) return null;
  const startTime = p?.startTime ?? null;
  const guess = !startTime ? guessKoBareHour(body) : null;
  // 프롬프트 = 날짜·시각 구절을 뺀 원문(요청 동사는 남긴다 — 모델이 받는 지시다).
  const left = p ? p.title ?? "" : body;
  const rest = (guess ? left.replace(guess.token, " ") : left)
    .replace(/^\s*(?:에|에는|마다)(?=\s|$)/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!rest) return null;
  const name = rest.replace(RUN_FILLER, " ").replace(/\s+/g, " ").trim().replace(/\s*(?:을|를|좀)$/, "").trim() || rest;
  const startDay = p?.start.year && p.start.month && p.start.day ? new Date(p.start.year, p.start.month - 1, p.start.day) : now;
  return {
    name: name.slice(0, 60),
    prompt: rest,
    rrule,
    time: startTime ?? guess?.time ?? RUN_DEFAULT_TIME,
    start: isoDay(startDay),
    ...(startTime ? {} : { timeGuessed: true }),
  };
}

/** 친 글 하나 → 칩 하나. 예약 실행이 일정보다 먼저(위 규칙). */
export function proposeChatChip(
  typed: string | undefined,
  locale: NlDateLocale,
  now: Date = new Date(),
): { run: RunDraft } | { schedule: ScheduleDraft } | null {
  const run = proposeRunFromText(typed, locale, now);
  if (run) return { run };
  const schedule = proposeScheduleFromText(typed, locale, now);
  return schedule ? { schedule } : null;
}
