// nl_parser — 세컨드 브레인 "자연어 액션" 줄 파서 단일 원천 (PLAN-2026-11-13 §1.1~§1.7, W1).
//
// 원칙:
// 1. 파서는 Rust 한 곳에만 둔다(§1.6). 화면 색칠(`brain_line_parse` IPC)과 시스템 검사가 같은 함수를 쓴다.
// 2. 단어집은 `specs/brain/lexicon/<locale>.yaml` 에서 `include_str!` 로 읽는다(§1.7).
// 3. 형태소 분석기 없이 동사별 어간·활용 어미·유사어·모호어 사전과 슬롯 문법으로 구조(`LineParseResult`)를 뽑는다.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::OnceLock;

const LEXICON_KO_RAW: &str = include_str!("../../../specs/brain/lexicon/ko.yaml");
const LEXICON_EN_RAW: &str = include_str!("../../../specs/brain/lexicon/en.yaml");
const LEXICON_FR_RAW: &str = include_str!("../../../specs/brain/lexicon/fr.yaml");

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Lexicon {
    pub locale: String,
    pub conjugation_roots: BTreeMap<String, serde_json::Value>,
    pub endings: LexiconEndings,
    pub verbs: BTreeMap<String, LexiconVerb>,
    pub ambiguous_verbs: Vec<String>,
    pub particles: LexiconParticles,
    pub conds: LexiconConds,
    pub scope: LexiconScope,
    pub vague_words: Vec<String>,
    pub when: LexiconWhen,
    pub notify: LexiconNotify,
    pub assumed: LexiconAssumed,
    pub question_presets: LexiconQuestionPresets,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct LexiconEndings {
    pub terminal: Vec<String>,
    pub connective: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct LexiconVerb {
    pub kind: String,
    pub wiki_mode: Option<String>,
    pub canonical: String,
    pub stems: Vec<String>,
    pub synonyms: Vec<String>,
    pub ambiguous_synonyms: Vec<AmbiguousSynonym>,
    #[serde(default)]
    pub contextual_synonyms: Vec<String>,
    pub split_prefixes: Vec<String>,
    pub split_heads: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AmbiguousSynonym {
    pub form: String,
    pub notice: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct LexiconParticles {
    pub object: Vec<String>,
    pub subject: Vec<String>,
    pub topic: Vec<String>,
    pub direction: Vec<String>,
    pub conjunction: Vec<String>,
    pub locative: Vec<String>,
    pub genitive: Vec<String>,
    pub guide_suffixes: Vec<String>,
    pub dest_suffixes: Vec<String>,
}

/// 대상 조건 문구(`scope.conds`, `condModel.ts` 의 `Cond`) — 각 목록의 **첫 항목 = 화면 문장**(i18n `roles.cs_*`·`cf_*`·`cs_from_*`·`cs_unit_*`·`ct_*`,
/// `scripts/check-lexicon.mjs` 가 같은지 본다), 뒤 항목은 받는 유사형. 자리표 `{{field}}`·`{{ref}}`·`{{amount}}`·`{{n}}`·`{{value}}`·`{{status}}`·`{{what}}`.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct LexiconConds {
    /// 조건 사이 잇는 말(공백만으로도 잇는다).
    pub separators: Vec<String>,
    pub fields: BTreeMap<String, Vec<String>>,
    pub refs: BTreeMap<String, Vec<String>>,
    /// 키 `day`·`day_1`… — `_1` 은 단수형(값은 같은 단위).
    pub units: BTreeMap<String, Vec<String>>,
    pub types: BTreeMap<String, Vec<String>>,
    /// 키 = i18n `roles.cs_<key>` — `date_<op>[_from]` · `tag_has` · `link_none` · `fav_is` · `len_lt` …
    pub patterns: BTreeMap<String, Vec<String>>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct LexiconScope {
    pub prev_tokens: Vec<String>,
    pub same_place_tokens: Vec<String>,
    pub folder_word: String,
    pub note_word: String,
    pub new_phrases: Vec<String>,
    pub changed_phrases: Vec<String>,
    /// 대상 폴더 뒤 "노트 전체를" 같은 목적어 낱말 — 범위 전부(대상의 일부로 먹는다, 지시 내용이 아니다).
    #[serde(default)]
    pub all_phrases: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct LexiconWhen {
    pub frequencies: BTreeMap<String, Vec<String>>,
    pub weekdays: BTreeMap<String, Vec<String>>,
    pub month_end: Vec<String>,
    pub arrive_phrases: Vec<String>,
    pub after_suffixes: Vec<String>,
    pub manual_phrases: Vec<String>,
    /// 시각 뒤 꼬리("에"·"되면") — 시각만 말한 줄의 끝말.
    #[serde(default)]
    pub time_tails: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct LexiconNotify {
    pub channels: BTreeMap<String, Vec<String>>,
    pub unsupported_hints: BTreeMap<String, String>,
    pub mixed_notify_triggers: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct LexiconAssumed {
    pub times: BTreeMap<String, String>,
    pub schedules: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct LexiconQuestionPresets {
    pub max_questions_per_check: usize,
    pub always_show_same_folder_in_dest: bool,
    pub items: BTreeMap<String, QuestionPresetItem>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct QuestionPresetItem {
    pub ask_template: String,
    pub default_options: Vec<String>,
    pub escape_option: String,
    pub same_folder_option: Option<String>,
    pub loop_warning: Option<String>,
}

// ─── 파서 출력 타입 (`brain_line_parse` 계약) ─────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LineSegment {
    /// 'txt' | 'folder' | 'note' | 'verb' | 'prev' | 'hole' | 'instr' | 'when' | 'free' | 'assumed' | 'cond'
    pub kind: String,
    pub text: String,
    pub from: usize,
    pub to: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StepSubject {
    /// 'folder' | 'note' | 'prev' | 'hole'
    pub kind: String,
    pub name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StepDest {
    /// 'folder' | 'same_place' | 'hole'
    pub kind: String,
    pub name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VerbMatch {
    /// 카탈로그 동사 ID ('summarize'|'rewrite'|'tidy'|'move'|'meta'|'wiki_add'|'wiki_update'|'wiki_rewrite'|'lint'|'report')
    pub id: String,
    /// 엔진 단계 kind ('summarize'|'rewrite'|'tidy'|'move'|'meta'|'wiki'|'lint'|'report')
    pub kind: String,
    /// kind == 'wiki' 일 때 'add'|'update'|'rewrite'
    pub wiki_mode: Option<String>,
    /// 정규 종결형 ("요약한다", "주제 노트를 업데이트한다" 등)
    pub canonical: String,
    /// 원문에서 매칭된 동사구 낱말 ("요약해", "위키에 정리해줘" 등)
    pub word: String,
    /// 'terminal' | 'connective'
    pub ending: String,
    /// 정규형이 아닌 유사어인지 여부
    pub is_synonym: bool,
    /// 두 갈래로 읽히는 모호 유사어 여부 (§1.2a — ○ 안내 대상)
    pub ambiguous_synonym: bool,
    /// 모호 유사어일 때 띄울 안내 문구
    pub notice: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StepParse {
    pub subject: Option<StepSubject>,
    /// 'new' | 'changed' | 'all'
    pub scope_mode: Option<String>,
    /// 대상 조건(`scope.conds` 모양, 배열 = 그리고) — `cond::parse` 를 지난 것만. 상태(`status`) 값은 화면 이름 그대로(키 해석은 화면이).
    pub conds: Vec<serde_json::Value>,
    pub guide: Option<String>,
    pub guide_is_folder: bool,
    pub instruction: Option<String>,
    pub verb: Option<VerbMatch>,
    pub extra_verbs: Vec<VerbMatch>,
    pub has_connective: bool,
    pub ambiguous_verb: Option<String>,
    pub dest: Option<StepDest>,
    pub holes: Vec<String>,
    pub unknown: Vec<String>,
    pub vague_words: Vec<String>,
    pub mixed_when: Option<String>,
    pub mixed_notify: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssumedValue {
    pub word: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WhenParse {
    /// 'repeat' | 'arrive' | 'after' | 'manual'
    pub trigger_kind: Option<String>,
    /// 'daily' | 'weekday' | 'weekend' | 'weekly' | 'monthly'
    pub freq: Option<String>,
    pub days: Vec<String>,
    pub month_day: Option<u32>,
    pub month_end: bool,
    pub time: Option<String>,
    pub delay_min: Option<u32>,
    pub after_action: Option<String>,
    pub assumed: Vec<AssumedValue>,
    pub unknown: Vec<String>,
    /// 시각 여럿(첫 값 = `time`).
    #[serde(default)]
    pub times: Vec<String>,
    /// N시간마다 · 조용한 시간 쉼.
    #[serde(default)]
    pub interval_hours: Option<u32>,
    #[serde(default)]
    pub quiet: Option<bool>,
    /// 도착 이벤트 'new'|'edit'|'tag'|'status'|'moved' · N개 쌓이면 · 지켜볼 폴더 이름.
    #[serde(default)]
    pub event: Option<String>,
    #[serde(default)]
    pub count: Option<u32>,
    #[serde(default)]
    pub folder: Option<String>,
    /// 앞 액션이 'done'|'ok'|'fail' 하면.
    #[serde(default)]
    pub after_on: Option<String>,
}

impl WhenParse {
    pub fn empty() -> Self {
        WhenParse { trigger_kind: None, freq: None, days: vec![], month_day: None, month_end: false, time: None, delay_min: None, after_action: None, assumed: vec![], unknown: vec![], times: vec![], interval_hours: None, quiet: None, event: None, count: None, folder: None, after_on: None }
    }

    /// 화면 문장 틀(`ui_templates`)에서 읽은 칸.
    fn from_tpl(mut w: super::ui_templates::WhenTpl) -> Self {
        // 빈칸(`‹…›`)은 이름이 아니다 — 칸을 비워 둔다(변환은 그 칸을 쓰지 않는다, 색은 빈칸).
        w.folder = w.folder.filter(|f| !f.starts_with('‹'));
        w.after = w.after.filter(|a| !a.starts_with('‹'));
        const DAY_IDS: [&str; 7] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
        let mut out = WhenParse::empty();
        match w.kind.as_str() {
            "time" => {
                out.trigger_kind = Some("repeat".into());
                out.freq = Some(
                    match w.days.as_slice() {
                        [0, 1, 2, 3, 4, 5, 6] => "daily",
                        [0, 1, 2, 3, 4] => "weekday",
                        [5, 6] => "weekend",
                        _ => "weekly",
                    }
                    .into(),
                );
                if out.freq.as_deref() == Some("weekly") {
                    out.days = w.days.iter().map(|d| DAY_IDS[*d].to_string()).collect();
                }
                out.time = w.times.first().cloned();
                out.times = w.times;
            }
            "interval" => {
                out.trigger_kind = Some("repeat".into());
                out.freq = Some("daily".into());
                out.interval_hours = w.every;
                out.quiet = w.quiet;
            }
            "count" => {
                out.trigger_kind = Some("arrive".into());
                out.event = Some("new".into());
                out.count = w.count;
                out.folder = w.folder;
            }
            "new" | "edit" | "tag" | "status" | "moved" => {
                out.trigger_kind = Some("arrive".into());
                out.event = Some(w.kind.clone());
                out.delay_min = w.delay;
                out.folder = w.folder;
            }
            "done" | "ok" | "fail" => {
                out.trigger_kind = Some("after".into());
                out.after_action = w.after;
                out.after_on = Some(w.kind.clone());
            }
            _ => out.trigger_kind = Some("manual".into()),
        }
        out
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotifyParse {
    /// 'chat' | 'report' | 'toast' | 'silent'
    pub channel: Option<String>,
    pub hint: Option<String>,
    pub unknown: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LineParseResult {
    /// 'when' | 'step' | 'notify'
    pub role: String,
    pub raw: String,
    pub segments: Vec<LineSegment>,
    pub step: Option<StepParse>,
    pub when: Option<WhenParse>,
    pub notify: Option<NotifyParse>,
}

// ─── 단어집 로더 ─────────────────────────────────────────────────────────────

fn parse_yaml_subset(raw: &str) -> Lexicon {
    let filtered: String = raw
        .lines()
        .filter(|line| !line.trim_start().starts_with('#'))
        .collect::<Vec<_>>()
        .join("\n");
    serde_json::from_str(&filtered).expect("valid lexicon YAML/JSON subset")
}

pub fn lexicon(locale: &str) -> &'static Lexicon {
    static KO: OnceLock<Lexicon> = OnceLock::new();
    static EN: OnceLock<Lexicon> = OnceLock::new();
    static FR: OnceLock<Lexicon> = OnceLock::new();

    match locale {
        "ko" | "" => KO.get_or_init(|| parse_yaml_subset(LEXICON_KO_RAW)),
        "en" => EN.get_or_init(|| parse_yaml_subset(LEXICON_EN_RAW)),
        "fr" => FR.get_or_init(|| parse_yaml_subset(LEXICON_FR_RAW)),
        other => {
            crate::diag::warn(
                "brain",
                "nl_parser.locale_fallback",
                format!("unsupported locale '{other}', falling back to 'ko'"),
            );
            KO.get_or_init(|| parse_yaml_subset(LEXICON_KO_RAW))
        }
    }
}

// ─── 한글 받침·조사 도우미 (§1.1) ────────────────────────────────────────────

/// 마지막 한글 음절에 받침(종성)이 있는지 판정한다.
pub fn has_batchim(word: &str) -> bool {
    for ch in word.chars().rev() {
        let code = ch as u32;
        if (0xAC00..=0xD7A3).contains(&code) {
            return (code - 0xAC00) % 28 != 0;
        }
    }
    false
}

/// 마지막 한글 음절의 받침이 'ㄹ'(종성 인덱스 8)인지 판정한다 (`으로/로` 선택용).
pub fn has_rieul_batchim(word: &str) -> bool {
    for ch in word.chars().rev() {
        let code = ch as u32;
        if (0xAC00..=0xD7A3).contains(&code) {
            return (code - 0xAC00) % 28 == 8;
        }
    }
    false
}

/// 단어 받침에 맞춰 조사를 골라 붙인다 (`"을/를"`, `"이/가"`, `"은/는"`, `"와/과"`, `"으로/로"`).
pub fn attach_josa(word: &str, pair: &str) -> String {
    let bat = has_batchim(word);
    let suffix = match pair {
        "을/를" | "를/을" => {
            if bat {
                "을"
            } else {
                "를"
            }
        }
        "이/가" | "가/이" => {
            if bat {
                "이"
            } else {
                "가"
            }
        }
        "은/는" | "는/은" => {
            if bat {
                "은"
            } else {
                "는"
            }
        }
        "와/과" | "과/와" => {
            if bat {
                "과"
            } else {
                "와"
            }
        }
        "으로/로" | "로/으로" => {
            if bat && !has_rieul_batchim(word) {
                "으로"
            } else {
                "로"
            }
        }
        other => other,
    };
    format!("{word}{suffix}")
}

// ─── 동사 활용형 확장기 (§1.2, §1.2a, §1.2b) ─────────────────────────────────

#[derive(Debug, Clone)]
struct ExpandedVerbForm {
    surface: String,
    verb_id: String,
    kind: String,
    wiki_mode: Option<String>,
    canonical: String,
    ending: &'static str, // "terminal" | "connective"
    is_synonym: bool,
    ambiguous_synonym: bool,
    notice: Option<String>,
}

/// 한국어 기본형 동사구(`-한다`, `-는다`, `-ㄴ다`, `-다`)에서 종결·연결 활용형 쌍 `(surface, ending_kind)`을 생성한다.
fn expand_ko_phrase(phrase: &str) -> Vec<(String, &'static str)> {
    let mut out = Vec::new();
    let mut push = |s: String, ending: &'static str| {
        if !out.iter().any(|(existing, _)| existing == &s) {
            out.push((s, ending));
        }
    };

    push(phrase.to_string(), "terminal");

    // (stem, ae_form, past_adnominal)
    let parts: Option<(String, String, String)> = if let Some(root) = phrase.strip_suffix("한다")
    {
        Some((
            format!("{root}하"),
            format!("{root}해"),
            format!("{root}한"),
        ))
    } else if let Some(prefix) = phrase.strip_suffix("쓴다") {
        Some((
            format!("{prefix}쓰"),
            format!("{prefix}써"),
            format!("{prefix}쓴"),
        ))
    } else if let Some(prefix) = phrase.strip_suffix("단다") {
        Some((
            format!("{prefix}달"),
            format!("{prefix}달아"),
            format!("{prefix}단"),
        ))
    } else if let Some(prefix) = phrase.strip_suffix("만든다") {
        Some((
            format!("{prefix}만들"),
            format!("{prefix}만들어"),
            format!("{prefix}만든"),
        ))
    } else if let Some(prefix) = phrase.strip_suffix("본다") {
        Some((
            format!("{prefix}보"),
            format!("{prefix}봐"),
            format!("{prefix}본"),
        ))
    } else if let Some(prefix) = phrase.strip_suffix("모은다") {
        Some((
            format!("{prefix}모으"),
            format!("{prefix}모아"),
            format!("{prefix}모은"),
        ))
    } else if let Some(prefix) = phrase.strip_suffix("보낸다") {
        Some((
            format!("{prefix}보내"),
            format!("{prefix}보내"),
            format!("{prefix}보낸"),
        ))
    } else if let Some(prefix) = phrase.strip_suffix("인다") {
        Some((
            format!("{prefix}이"),
            format!("{prefix}여"),
            format!("{prefix}인"),
        ))
    } else if let Some(prefix) = phrase.strip_suffix("린다") {
        Some((
            format!("{prefix}리"),
            format!("{prefix}려"),
            format!("{prefix}린"),
        ))
    } else if let Some(prefix) = phrase.strip_suffix("긴다") {
        Some((
            format!("{prefix}기"),
            format!("{prefix}겨"),
            format!("{prefix}긴"),
        ))
    } else if let Some(prefix) = phrase.strip_suffix("핀다") {
        Some((
            format!("{prefix}피"),
            format!("{prefix}펴"),
            format!("{prefix}핀"),
        ))
    } else if let Some(prefix) = phrase.strip_suffix("친다") {
        Some((
            format!("{prefix}치"),
            format!("{prefix}쳐"),
            format!("{prefix}친"),
        ))
    } else if let Some(prefix) = phrase.strip_suffix("눈다") {
        Some((
            format!("{prefix}누"),
            format!("{prefix}눠"),
            format!("{prefix}눈"),
        ))
    } else if let Some(prefix) = phrase.strip_suffix("둔다") {
        Some((
            format!("{prefix}두"),
            format!("{prefix}둬"),
            format!("{prefix}둔"),
        ))
    } else if let Some(prefix) = phrase.strip_suffix("꾼다") {
        Some((
            format!("{prefix}꾸"),
            format!("{prefix}꿔"),
            format!("{prefix}꾼"),
        ))
    } else if let Some(prefix) = phrase.strip_suffix("춘다") {
        Some((
            format!("{prefix}추"),
            format!("{prefix}춰"),
            format!("{prefix}춘"),
        ))
    } else if let Some(stem) = phrase.strip_suffix("는다") {
        let ae = if stem.ends_with('뽑')
            || stem.ends_with('쌓')
            || stem.ends_with('찾')
            || stem.ends_with('잡')
        {
            format!("{stem}아")
        } else {
            format!("{stem}어")
        };
        Some((stem.to_string(), ae, format!("{stem}은")))
    } else {
        None
    };

    if let Some((stem, ae, past)) = parts {
        // 종결 어미
        push(ae.clone(), "terminal");
        push(format!("{ae}요"), "terminal");
        push(format!("{ae}줘"), "terminal");
        push(format!("{ae} 줘"), "terminal");
        push(format!("{ae}주세요"), "terminal");
        push(format!("{ae} 주세요"), "terminal");
        push(format!("{stem}기"), "terminal");

        // 연결 어미
        push(format!("{stem}고 나서"), "connective");
        push(format!("{stem}고나서"), "connective");
        push(format!("{stem}고"), "connective");
        push(format!("{ae}서"), "connective");
        push(format!("{ae} 가지고"), "connective");
        push(format!("{ae}가지고"), "connective");
        push(format!("{past} 뒤에"), "connective");
        push(format!("{past} 뒤"), "connective");
        push(format!("{past} 다음에"), "connective");
        push(format!("{past} 다음"), "connective");
    }

    out
}

/// 카탈로그 동사 순서를 고정해 결정론적으로 매칭한다.
const VERB_ORDER: &[&str] = &[
    "summarize",
    "rewrite",
    "tidy",
    "move",
    "meta",
    "wiki_add",
    "wiki_update",
    "wiki_rewrite",
    "lint",
    "report",
];

/// 활용형 표는 단어집에서만 나온다 — 고정 단어집(`lexicon()`)이면 언어마다 한 번만 만든다(2026-11-14 실측: 줄마다 다시 만들어
/// 파서 한 번에 수십 ms, 편집기는 타건마다 부른다). 시험이 만든 단어집은 그때그때 만든다.
fn expanded_verb_forms(lex: &Lexicon) -> std::borrow::Cow<'static, [ExpandedVerbForm]> {
    static KO: OnceLock<Vec<ExpandedVerbForm>> = OnceLock::new();
    static EN: OnceLock<Vec<ExpandedVerbForm>> = OnceLock::new();
    static FR: OnceLock<Vec<ExpandedVerbForm>> = OnceLock::new();
    let cell = match lex.locale.as_str() {
        "ko" => &KO,
        "en" => &EN,
        "fr" => &FR,
        _ => return std::borrow::Cow::Owned(build_expanded_verb_forms(lex)),
    };
    if std::ptr::eq(lex, lexicon(&lex.locale)) {
        std::borrow::Cow::Borrowed(cell.get_or_init(|| build_expanded_verb_forms(lex)).as_slice())
    } else {
        std::borrow::Cow::Owned(build_expanded_verb_forms(lex))
    }
}

fn build_expanded_verb_forms(lex: &Lexicon) -> Vec<ExpandedVerbForm> {
    let mut forms = Vec::new();
    let is_ko = lex.locale == "ko";

    for &verb_id in VERB_ORDER {
        let Some(v) = lex.verbs.get(verb_id) else {
            continue;
        };

        // 1. 정규형
        let canonical_expanded = if is_ko {
            expand_ko_phrase(&v.canonical)
        } else {
            vec![(v.canonical.clone(), "terminal")]
        };
        for (surf, ending) in &canonical_expanded {
            forms.push(ExpandedVerbForm {
                surface: surf.clone(),
                verb_id: verb_id.to_string(),
                kind: v.kind.clone(),
                wiki_mode: v.wiki_mode.clone(),
                canonical: v.canonical.clone(),
                ending,
                is_synonym: false,
                ambiguous_synonym: false,
                notice: None,
            });
        }

        // 2. 일반 유사어
        for syn in &v.synonyms {
            let expanded = if is_ko {
                expand_ko_phrase(syn)
            } else {
                vec![(syn.clone(), "terminal")]
            };
            for (surf, ending) in expanded {
                let is_canonical_surf = canonical_expanded.iter().any(|(cs, _)| cs == &surf);
                forms.push(ExpandedVerbForm {
                    surface: surf,
                    verb_id: verb_id.to_string(),
                    kind: v.kind.clone(),
                    wiki_mode: v.wiki_mode.clone(),
                    canonical: v.canonical.clone(),
                    ending,
                    is_synonym: !is_canonical_surf,
                    ambiguous_synonym: false,
                    notice: None,
                });
            }
        }

        // 3. 두 갈래 모호 유사어 (§1.2a)
        for amb in &v.ambiguous_synonyms {
            let expanded = if is_ko {
                expand_ko_phrase(&amb.form)
            } else {
                vec![(amb.form.clone(), "terminal")]
            };
            for (surf, ending) in expanded {
                forms.push(ExpandedVerbForm {
                    surface: surf,
                    verb_id: verb_id.to_string(),
                    kind: v.kind.clone(),
                    wiki_mode: v.wiki_mode.clone(),
                    canonical: v.canonical.clone(),
                    ending,
                    is_synonym: true,
                    ambiguous_synonym: true,
                    notice: Some(amb.notice.clone()),
                });
            }
        }
    }

    // 긴 표현이 먼저 매칭되도록 글자 길이 내림차순 정렬
    forms.sort_by(|a, b| b.surface.len().cmp(&a.surface.len()));
    forms
}

fn build_expanded_ambiguous_verbs(lex: &Lexicon) -> Vec<String> {
    let mut out = Vec::new();
    let is_ko = lex.locale == "ko";
    for base in &lex.ambiguous_verbs {
        if is_ko {
            for (surf, _) in expand_ko_phrase(base) {
                if !out.contains(&surf) {
                    out.push(surf);
                }
            }
        } else if !out.contains(base) {
            out.push(base.clone());
        }
    }
    out.sort_by(|a, b| b.len().cmp(&a.len()));
    out
}

// ─── 줄 파서 진입점 ──────────────────────────────────────────────────────────

pub fn parse_line(
    role: &str,
    text: &str,
    folders: &[String],
    notes: &[String],
    locale: &str,
) -> LineParseResult {
    let lex = lexicon(locale);
    match role {
        "when" | "t" => match super::ui_templates::match_when(text, locale) {
            // 메뉴가 쓴 문장 — 화면 틀을 거꾸로 읽는다(어느 언어든 메뉴 글은 메뉴 뜻으로).
            Some(w) => LineParseResult { role: "when".into(), raw: text.to_string(), segments: when_tpl_segments(text, &w.spans), step: None, when: Some(WhenParse::from_tpl(w)), notify: None },
            None => parse_when_line(text, lex),
        },
        "notify" | "n" => parse_notify_line(text, lex),
        _ => step_from_tpl(text, folders, lex).unwrap_or_else(|| parse_step_line(text, folders, notes, lex)),
    }
}

/// en·fr 메뉴 문장(`ui_templates::match_step`) → 단계 파싱 결과. 꼬리 " · 지시" 는 문법과 같은 규칙으로 뗀다.
fn step_from_tpl(text: &str, folders: &[String], lex: &Lexicon) -> Option<LineParseResult> {
    let (head, tail) = match text.rfind(" · ") {
        Some(i) if !text[i + " · ".len()..].trim().is_empty() => (&text[..i], Some((text[i + " · ".len()..].trim().to_string(), i + " · ".len()))),
        _ => (text, None),
    };
    let cond_ok = |s: &str| match_cond_run(s, lex).is_some_and(|(_, len)| len == s.len());
    // 조건 목록도 " · " 로 잇는다 — 꼬리를 떼고 안 맞으면 통째로 맞춰 본다.
    let (st, tail) = match super::ui_templates::match_step(head.trim_end(), &lex.locale, folders, &cond_ok) {
        Some(st) => (st, tail),
        None => (super::ui_templates::match_step(text.trim_end(), &lex.locale, folders, &cond_ok)?, None),
    };
    let mut segments: Vec<LineSegment> = vec![];
    let mut holes: Vec<String> = vec![];
    let mut seg = |kind: &str, a: usize, b: usize| segments.push(LineSegment { kind: kind.into(), text: text[a..b].to_string(), from: a, to: b, hint: None });
    let kind_of = |name: &str| if name.starts_with('‹') { "hole" } else { "folder" };
    let subject = if st.prev {
        if let Some((a, b)) = st.input {
            seg("prev", a, b);
        }
        Some(StepSubject { kind: "prev".into(), name: None })
    } else {
        st.folder.as_ref().map(|(n, a, b)| {
            seg(kind_of(n), *a, *b);
            StepSubject { kind: kind_of(n).into(), name: Some(n.clone()) }
        })
    };
    let dest = st.dest.as_ref().map(|(n, a, b)| {
        seg(kind_of(n), *a, *b);
        StepDest { kind: kind_of(n).into(), name: Some(n.clone()) }
    });
    let mut conds = vec![];
    if let Some((c, a, b)) = &st.cond {
        if let Some((found, _)) = match_cond_run(c, lex) {
            conds = found.into_iter().map(|(v, _, _)| v).collect();
        }
        seg("cond", *a, *b);
    }
    seg("verb", st.verb.1, st.verb.2);
    if let Some((_, at)) = &tail {
        seg("instr", *at, text.len());
    }
    for n in [subject.as_ref().and_then(|s| s.name.clone()), dest.as_ref().and_then(|d| d.name.clone())].into_iter().flatten() {
        if n.starts_with('‹') {
            holes.push(n);
        }
    }
    segments.sort_by_key(|s| s.from);
    let id = if st.kind == "wiki" { "wiki_update".to_string() } else { st.kind.clone() };
    let canonical = lex.verbs.get(&id).map(|v| v.canonical.clone()).unwrap_or_default();
    let verb = VerbMatch { id, kind: st.kind.clone(), wiki_mode: (st.kind == "wiki").then(|| "update".to_string()), canonical, word: st.verb.0.clone(), ending: "terminal".into(), is_synonym: false, ambiguous_synonym: false, notice: None };
    let scoped = matches!(subject.as_ref().map(|s| s.kind.as_str()), Some("folder" | "hole"));
    Some(LineParseResult {
        role: "step".into(),
        raw: text.to_string(),
        segments,
        step: Some(StepParse {
            subject,
            scope_mode: scoped.then(|| "all".to_string()),
            conds,
            guide: None,
            guide_is_folder: false,
            instruction: tail.map(|(t, _)| t),
            verb: Some(verb),
            extra_verbs: vec![],
            has_connective: false,
            ambiguous_verb: None,
            dest,
            holes,
            unknown: vec![],
            vague_words: vec![],
            mixed_when: None,
            mixed_notify: None,
        }),
        when: None,
        notify: None,
    })
}

/// 메뉴 문장 줄의 색 — 칸·종류 낱말마다 한 조각(누르면 그 칸의 메뉴), 빈칸(`‹…›`)은 빈칸. 범위를 모르면(빈칸이 정규형이 아닌 글) 줄 전체 한 조각.
fn when_tpl_segments(text: &str, spans: &[(usize, usize)]) -> Vec<LineSegment> {
    let mk = |a: usize, b: usize| LineSegment { kind: if text[a..b].starts_with('‹') { "hole" } else { "when" }.into(), text: text[a..b].to_string(), from: a, to: b, hint: None };
    if spans.is_empty() {
        return vec![mk(0, text.len())];
    }
    spans.iter().filter(|(a, b)| a < b && *b <= text.len()).map(|&(a, b)| mk(a, b)).collect()
}

// ─── 1. 언제(`when`) 줄 파서 (§1.4) ──────────────────────────────────────────

fn parse_when_line(text: &str, lex: &Lexicon) -> LineParseResult {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return LineParseResult {
            role: "when".to_string(),
            raw: text.to_string(),
            segments: Vec::new(),
            step: None,
            when: Some(WhenParse {
                trigger_kind: None,
                freq: None,
                days: Vec::new(),
                month_day: None,
                month_end: false,
                time: None,
                delay_min: None,
                after_action: None,
                assumed: Vec::new(),
                unknown: Vec::new(),
                ..WhenParse::empty()
            }),
            notify: None,
        };
    }

    let mut trigger_kind: Option<String> = None;
    let mut freq: Option<String> = None;
    let mut days: Vec<String> = Vec::new();
    let mut month_day: Option<u32> = None;
    let mut month_end = false;
    let mut time: Option<String> = None;
    let mut delay_min: Option<u32> = None;
    let mut after_action: Option<String> = None;
    let mut assumed: Vec<AssumedValue> = Vec::new();
    let mut unknown: Vec<String> = Vec::new();
    let mut segments: Vec<LineSegment> = Vec::new();

    // 1a. 「액션」이 끝나면 (`after`)
    if let Some(open_idx) = trimmed.find('「') {
        if let Some(close_rel) = trimmed[open_idx + '「'.len_utf8()..].find('」') {
            let close_idx = open_idx + '「'.len_utf8() + close_rel;
            let action_name = &trimmed[open_idx + '「'.len_utf8()..close_idx];
            let after_close = &trimmed[close_idx + '」'.len_utf8()..];
            if lex
                .when
                .after_suffixes
                .iter()
                .any(|suf| after_close.trim() == suf.trim())
            {
                trigger_kind = Some("after".to_string());
                after_action = Some(action_name.to_string());
                let after_on = Some("done".to_string());
                segments.push(LineSegment {
                    kind: "when".to_string(),
                    text: text.to_string(),
                    from: 0,
                    to: text.len(),
                    hint: None,
                });
                return LineParseResult {
                    role: "when".to_string(),
                    raw: text.to_string(),
                    segments,
                    step: None,
                    when: Some(WhenParse {
                        trigger_kind,
                        freq,
                        days,
                        month_day,
                        month_end,
                        time,
                        delay_min,
                        after_action,
                        assumed,
                        unknown,
                        after_on,
                        ..WhenParse::empty()
                    }),
                    notify: None,
                };
            }
        }
    }

    // 1b. 직접 실행할 때만 (`manual`)
    if lex
        .when
        .manual_phrases
        .iter()
        .any(|p| p.eq_ignore_ascii_case(trimmed))
    {
        trigger_kind = Some("manual".to_string());
        segments.push(LineSegment {
            kind: "when".to_string(),
            text: text.to_string(),
            from: 0,
            to: text.len(),
            hint: None,
        });
        return LineParseResult {
            role: "when".to_string(),
            raw: text.to_string(),
            segments,
            step: None,
            when: Some(WhenParse {
                trigger_kind,
                freq,
                days,
                month_day,
                month_end,
                time,
                delay_min,
                after_action,
                assumed,
                unknown,
                ..WhenParse::empty()
            }),
            notify: None,
        };
    }

    // 1c. 새 노트가 오면 [N분 뒤] (`arrive`)
    for phrase in &lex.when.arrive_phrases {
        if let Some(rest) = trimmed.strip_prefix(phrase.as_str()) {
            trigger_kind = Some("arrive".to_string());
            let rest_trimmed = rest.trim();
            if !rest_trimmed.is_empty() {
                if let Some(min) = parse_delay_minutes(rest_trimmed) {
                    delay_min = Some(min);
                } else {
                    unknown.push(rest_trimmed.to_string());
                }
            }
            segments.push(LineSegment {
                kind: "when".to_string(),
                text: text.to_string(),
                from: 0,
                to: text.len(),
                hint: None,
            });
            return LineParseResult {
                role: "when".to_string(),
                raw: text.to_string(),
                segments,
                step: None,
                when: Some(WhenParse {
                    trigger_kind,
                    freq,
                    days,
                    month_day,
                    month_end,
                    time,
                    delay_min,
                    after_action,
                    assumed,
                    unknown,
                    ..WhenParse::empty()
                }),
                notify: None,
            };
        }
    }

    // 1d. 반복 예약 (`repeat`) 및 넘겨짚는 값 (`assumed`)
    let mut rem = trimmed.to_string();

    // 넘겨짚는 주기 ("주 1회" -> "매주 월", "한 달에 한 번" -> "매월 1일")
    let mut sched_keys: Vec<(&String, &String)> = lex.assumed.schedules.iter().collect();
    sched_keys.sort_by(|a, b| b.0.len().cmp(&a.0.len()));
    for (word, mapped) in sched_keys {
        if let Some(after) = rem.strip_prefix(word.as_str()) {
            assumed.push(AssumedValue {
                word: word.clone(),
                value: mapped.clone(),
            });
            rem = format!("{mapped}{after}");
            break;
        }
    }

    // 주기 매칭 (daily, weekday, weekend, weekly, monthly)
    let mut freq_candidates: Vec<(&str, &str)> = Vec::new();
    for (freq_id, words) in &lex.when.frequencies {
        for w in words {
            freq_candidates.push((freq_id.as_str(), w.as_str()));
        }
    }
    freq_candidates.sort_by(|a, b| b.1.len().cmp(&a.1.len()));

    for (freq_id, word) in freq_candidates {
        if let Some(after) = rem.strip_prefix(word) {
            if after.is_empty() || after.starts_with(' ') || after.starts_with("마다") {
                freq = Some(freq_id.to_string());
                trigger_kind = Some("repeat".to_string());
                let after_clean = after.strip_prefix("마다").unwrap_or(after).trim_start();
                rem = after_clean.to_string();
                break;
            }
        }
    }

    // 요일 매칭 (mon..sun) 또는 말일/N일 매칭
    let mut day_candidates: Vec<(&str, &str)> = Vec::new();
    for (day_id, words) in &lex.when.weekdays {
        for w in words {
            day_candidates.push((day_id.as_str(), w.as_str()));
        }
    }
    day_candidates.sort_by(|a, b| b.1.len().cmp(&a.1.len()));

    loop {
        let rem_trim = rem.trim_start().to_string();
        if rem_trim.is_empty() {
            break;
        }
        // 말일 체크
        let mut matched_token = false;
        for me in &lex.when.month_end {
            if let Some(after) = rem_trim.strip_prefix(me.as_str()) {
                if after.is_empty() || after.starts_with(' ') {
                    month_end = true;
                    if freq.is_none() {
                        freq = Some("monthly".to_string());
                    }
                    trigger_kind = Some("repeat".to_string());
                    rem = after.trim_start().to_string();
                    matched_token = true;
                    break;
                }
            }
        }
        if matched_token {
            continue;
        }

        // N일 체크 ("1일" .. "31일")
        if let Some((day_num, after)) = parse_month_day_prefix(&rem_trim) {
            month_day = Some(day_num);
            if freq.is_none() {
                freq = Some("monthly".to_string());
            }
            trigger_kind = Some("repeat".to_string());
            rem = after.trim_start().to_string();
            continue;
        }

        // 요일 체크
        for &(day_id, word) in &day_candidates {
            if let Some(after) = rem_trim.strip_prefix(word) {
                if after.is_empty()
                    || after.starts_with(' ')
                    || after.starts_with('·')
                    || after.starts_with(',')
                {
                    if !days.iter().any(|d| d == day_id) {
                        days.push(day_id.to_string());
                    }
                    if freq.is_none() {
                        freq = Some("weekly".to_string());
                    }
                    trigger_kind = Some("repeat".to_string());
                    let after_clean = after
                        .trim_start_matches(|c: char| c == ' ' || c == '·' || c == ',');
                    rem = after_clean.to_string();
                    matched_token = true;
                    break;
                }
            }
        }
        if !matched_token {
            break;
        }
    }

    // 시각 매칭: 명시적 시각 ("09:00", "새벽 3시", "오전 9시", "오후 6시 30분") 또는 넘겨짚는 시각 ("아침", "저녁" 등)
    let rem_trim = rem.trim();
    if !rem_trim.is_empty() {
        if let Some((parsed_time, leftover)) = parse_time_expression(rem_trim) {
            time = Some(parsed_time);
            if trigger_kind.is_none() {
                trigger_kind = Some("repeat".to_string());
            }
            let left = leftover.trim();
            if !left.is_empty() && !lex.when.time_tails.iter().any(|t| left == t.as_str()) {
                unknown.push(left.to_string());
            }
        } else {
            // 넘겨짚는 시각 체크 (`lex.assumed.times`)
            let mut matched_assumed = false;
            let mut time_keys: Vec<(&String, &String)> = lex.assumed.times.iter().collect();
            time_keys.sort_by(|a, b| b.0.len().cmp(&a.0.len()));
            for (word, val) in time_keys {
                if let Some(after) = rem_trim.strip_prefix(word.as_str()) {
                    let after_clean = after.strip_prefix("마다").unwrap_or(after).trim();
                    if after_clean.is_empty() || lex.when.time_tails.iter().any(|t| after_clean == t.as_str()) {
                        time = Some(val.clone());
                        assumed.push(AssumedValue {
                            word: word.clone(),
                            value: val.clone(),
                        });
                        if trigger_kind.is_none() {
                            trigger_kind = Some("repeat".to_string());
                        }
                        matched_assumed = true;
                        break;
                    }
                }
            }
            if !matched_assumed {
                unknown.push(rem_trim.to_string());
            }
        }
    }

    if unknown.is_empty() {
        let seg_kind = if !assumed.is_empty() {
            "assumed"
        } else {
            "when"
        };
        let hint = assumed.first().map(|a| a.value.clone());
        segments.push(LineSegment {
            kind: seg_kind.to_string(),
            text: text.to_string(),
            from: 0,
            to: text.len(),
            hint,
        });
    } else {
        segments.push(LineSegment {
            kind: "free".to_string(),
            text: text.to_string(),
            from: 0,
            to: text.len(),
            hint: None,
        });
    }

    LineParseResult {
        role: "when".to_string(),
        raw: text.to_string(),
        segments,
        step: None,
        when: Some(WhenParse {
            trigger_kind,
            freq,
            days,
            month_day,
            month_end,
            time,
            delay_min,
            after_action,
            assumed,
            unknown,
            ..WhenParse::empty()
        }),
        notify: None,
    }
}

fn parse_delay_minutes(s: &str) -> Option<u32> {
    let s = s.trim();
    if let Some(num_part) = s.strip_suffix("분 뒤").or_else(|| s.strip_suffix("분 후")) {
        return num_part.trim().parse::<u32>().ok();
    }
    None
}

fn parse_month_day_prefix(s: &str) -> Option<(u32, &str)> {
    let digits_len = s.bytes().take_while(|b| b.is_ascii_digit()).count();
    if digits_len == 0 {
        return None;
    }
    let num = s[..digits_len].parse::<u32>().ok()?;
    if !(1..=31).contains(&num) {
        return None;
    }
    let rest = s[digits_len..].strip_prefix("일")?;
    if rest.is_empty() || rest.starts_with(' ') {
        Some((num, rest))
    } else {
        None
    }
}

fn parse_time_expression(s: &str) -> Option<(String, &str)> {
    let s = s.trim_start();
    // 1. HH:MM 꼴 (예: "09:00", "18:00")
    if s.len() >= 5
        && s.as_bytes()[0].is_ascii_digit()
        && s.as_bytes()[1].is_ascii_digit()
        && s.as_bytes()[2] == b':'
        && s.as_bytes()[3].is_ascii_digit()
        && s.as_bytes()[4].is_ascii_digit()
    {
        let hh: u32 = s[0..2].parse().ok()?;
        let mm: u32 = s[3..5].parse().ok()?;
        if hh < 24 && mm < 60 {
            return Some((format!("{hh:02}:{mm:02}"), &s[5..]));
        }
    }

    // 2. [새벽|아침|오전|오후|저녁|밤] N시 [M분]
    let (is_pm, is_am_or_dawn, rest_after_period) = if let Some(r) = s.strip_prefix("오후") {
        (true, false, r.trim_start())
    } else if let Some(r) = s.strip_prefix("저녁") {
        (true, false, r.trim_start())
    } else if let Some(r) = s.strip_prefix("밤") {
        (true, false, r.trim_start())
    } else if let Some(r) = s.strip_prefix("오전") {
        (false, true, r.trim_start())
    } else if let Some(r) = s.strip_prefix("새벽") {
        (false, true, r.trim_start())
    } else if let Some(r) = s.strip_prefix("아침") {
        (false, true, r.trim_start())
    } else {
        (false, false, s)
    };

    let digits_len = rest_after_period
        .bytes()
        .take_while(|b| b.is_ascii_digit())
        .count();
    if digits_len > 0 {
        let mut hour: u32 = rest_after_period[..digits_len].parse().ok()?;
        let after_digits = &rest_after_period[digits_len..];
        if let Some(after_si) = after_digits.strip_prefix('시') {
            if is_pm && hour < 12 {
                hour += 12;
            } else if is_am_or_dawn && hour == 12 {
                hour = 0;
            }
            let after_si_trim = after_si.trim_start();
            let min_digits = after_si_trim
                .bytes()
                .take_while(|b| b.is_ascii_digit())
                .count();
            if min_digits > 0 {
                if let Some(after_bun) = after_si_trim[min_digits..].strip_prefix('분') {
                    let minute: u32 = after_si_trim[..min_digits].parse().ok()?;
                    if hour < 24 && minute < 60 {
                        return Some((format!("{hour:02}:{minute:02}"), after_bun));
                    }
                }
            }
            if hour < 24 {
                return Some((format!("{hour:02}:00"), after_si));
            }
        }
    }

    None
}

// ─── 2. 알림(`notify`) 줄 파서 (§1.4) ────────────────────────────────────────

fn parse_notify_line(text: &str, lex: &Lexicon) -> LineParseResult {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return LineParseResult {
            role: "notify".to_string(),
            raw: text.to_string(),
            segments: Vec::new(),
            step: None,
            when: None,
            notify: Some(NotifyParse {
                channel: None,
                hint: None,
                unknown: Vec::new(),
            }),
        };
    }

    // 채널 말이 **줄 안에** 있으면 그 채널(가장 긴 말이 이긴다) — "챗에 알린다"·"보고서에 한 줄 남긴다" 처럼 동사까지 쓴 문장도.
    // 예전엔 줄 전체가 "챗에" 와 똑같아야만 알아들어, 화면이 고른 알림 문구조차 늘 모르는 말(밑줄)이었다(2026-11-17 실기 QA).
    let lower = text.to_lowercase();
    let mut best: Option<(&String, usize, usize)> = None; // (채널, 바이트 시작, 길이)
    for (channel_id, phrases) in &lex.notify.channels {
        for p in phrases {
            let pl = p.to_lowercase();
            if let Some(at) = lower.find(&pl) {
                if best.is_none_or(|(_, _, len)| pl.len() > len) {
                    best = Some((channel_id, at, pl.len()));
                }
            }
        }
    }
    if let Some((channel_id, at, len)) = best {
        // to_lowercase 가 바이트 길이를 바꾸지 않는 글(한글·ASCII)에서만 원문 위치를 그대로 쓴다 — 아니면 줄 전체를 칠한다.
        let (from, to) = if lower.len() == text.len() { (at, at + len) } else { (0, text.len()) };
        return LineParseResult {
            role: "notify".to_string(),
            raw: text.to_string(),
            // 채널 말 = 동사 색(화면 즉시 색칠 `synthesizeParseFromLine` 과 같은 종류) — `when` 이면 알림 줄이 언제처럼 칠해졌다(2026-11-17 감사).
            segments: vec![LineSegment { kind: "verb".to_string(), text: text[from..to].to_string(), from, to, hint: None }],
            step: None,
            when: None,
            notify: Some(NotifyParse { channel: Some(channel_id.clone()), hint: None, unknown: Vec::new() }),
        };
    }

    let hint = lex.notify.unsupported_hints.iter().filter(|(k, _)| lower.contains(&k.to_lowercase())).max_by_key(|(k, _)| k.len()).map(|(_, v)| v.clone());
    LineParseResult {
        role: "notify".to_string(),
        raw: text.to_string(),
        segments: vec![LineSegment {
            kind: "free".to_string(),
            text: text.to_string(),
            from: 0,
            to: text.len(),
            hint: hint.clone(),
        }],
        step: None,
        when: None,
        notify: Some(NotifyParse {
            channel: None,
            hint,
            unknown: vec![trimmed.to_string()],
        }),
    }
}

// ─── 3. 단계(`step`) 줄 파서 (§1.1~§1.3) ─────────────────────────────────────

fn parse_step_line(
    text: &str,
    folders: &[String],
    notes: &[String],
    lex: &Lexicon,
) -> LineParseResult {
    let mut subject: Option<StepSubject> = None;
    let mut scope_mode: Option<String> = None;
    let mut conds: Vec<serde_json::Value> = Vec::new();
    let mut guide: Option<String> = None;
    let mut guide_is_folder = false;
    let mut instruction: Option<String> = None;
    let mut verb: Option<VerbMatch> = None;
    let mut extra_verbs: Vec<VerbMatch> = Vec::new();
    let mut has_connective = false;
    let mut ambiguous_verb: Option<String> = None;
    let mut dest: Option<StepDest> = None;
    let mut holes: Vec<String> = Vec::new();
    let mut unknown: Vec<String> = Vec::new();
    let mut vague_words: Vec<String> = Vec::new();
    let mut mixed_when: Option<String> = None;
    let mut mixed_notify: Option<String> = Vec::<String>::new().pop();
    let mut segments: Vec<LineSegment> = Vec::new();

    let trimmed = text.trim();
    if trimmed.is_empty() {
        return LineParseResult {
            role: "step".to_string(),
            raw: text.to_string(),
            segments,
            step: Some(StepParse {
                subject,
                scope_mode,
                conds,
                guide,
                guide_is_folder,
                instruction,
                verb,
                extra_verbs,
                has_connective,
                ambiguous_verb,
                dest,
                holes,
                unknown,
                vague_words,
                mixed_when,
                mixed_notify,
            }),
            when: None,
            notify: None,
        };
    }

    // 불명확/끝이 안 보이는 말(`vague_words`) 스캔
    for vw in &lex.vague_words {
        if trimmed.contains(vw.as_str()) {
            vague_words.push(vw.clone());
        }
    }

    let mut cur_start = text.len() - text.trim_start().len();
    let mut cur_end = text.trim_end().len();

    // 3a. 앞머리에 섞인 `언제` 어구 분리 (예: "평일 아침마다 ")
    if let Some((when_str, next_idx)) = extract_leading_mixed_when(&text[cur_start..cur_end], lex) {
        segments.push(LineSegment {
            kind: "when".to_string(),
            text: when_str.clone(),
            from: cur_start,
            to: cur_start + when_str.len(),
            hint: None,
        });
        mixed_when = Some(when_str);
        cur_start += next_idx;
    }

    // 3a'. 꼬리 " · 지시" — 화면이 지시 글을 문장 뒤에 붙여 쓰는 꼴(`actionModel.linePlainText`). 가운뎃점 앞뒤 빈칸이 있을 때만(폴더 목록 "자료·기록" 과 구별).
    //      조건 목록도 " · " 로 잇는다 — 꼬리는 동사 **뒤**에만 온다: 꼬리에 동사가 없고 앞에 있을 때만 뗀다.
    let mut tail_instr: Option<LineSegment> = None;
    if let Some(i) = text[cur_start..cur_end].rfind(" · ") {
        let from = cur_start + i + " · ".len();
        let t = text[from..cur_end].trim();
        let forms = expanded_verb_forms(lex);
        if !t.is_empty() && scan_verbs_in_clause(t, lex, &forms).is_empty() && !scan_verbs_in_clause(text[cur_start..cur_start + i].trim(), lex, &forms).is_empty() {
            tail_instr = Some(LineSegment { kind: "instr".into(), text: t.to_string(), from, to: cur_end, hint: None });
            cur_end = cur_start + i;
        }
    }

    // 3b. 꼬리에 섞인 `알림` 어구 분리 (예: ", 카톡으로 알려줘")
    let mut trailing_notify_seg: Option<LineSegment> = None;
    if let Some((notify_str, trim_byte_idx)) =
        extract_trailing_mixed_notify(&text[cur_start..cur_end], lex)
    {
        let abs_idx = cur_start + trim_byte_idx;
        trailing_notify_seg = Some(LineSegment {
            kind: "free".to_string(),
            text: text[abs_idx..cur_end].trim_start_matches([',', ' ']).to_string(),
            from: abs_idx,
            to: cur_end,
            hint: None,
        });
        mixed_notify = Some(notify_str);
        cur_end = abs_idx;
    }

    // 3c. 대상(`subject`) + 대상 범위(`scope_mode`) 추출
    if cur_start < cur_end {
        let slice = &text[cur_start..cur_end];
        if let Some(sub_match) = match_step_subject(slice, folders, notes, lex) {
            match sub_match.outcome {
                SubjectOutcome::Known {
                    subj,
                    scope,
                    seg_kind,
                } => {
                    if subj.kind == "hole" {
                        if let Some(ref h) = subj.name {
                            holes.push(h.clone());
                        }
                    }
                    segments.push(LineSegment {
                        kind: seg_kind,
                        text: slice[..sub_match.target_byte_len].to_string(),
                        from: cur_start,
                        to: cur_start + sub_match.target_byte_len,
                        hint: None,
                    });
                    if sub_match.total_byte_len > sub_match.target_byte_len {
                        segments.push(LineSegment {
                            kind: "txt".to_string(),
                            text: slice[sub_match.target_byte_len..sub_match.total_byte_len]
                                .to_string(),
                            from: cur_start + sub_match.target_byte_len,
                            to: cur_start + sub_match.total_byte_len,
                            hint: None,
                        });
                    }
                    subject = Some(subj);
                    scope_mode = scope;
                }
                SubjectOutcome::UnknownFolder(unk) => {
                    unknown.push(unk.clone());
                    segments.push(LineSegment {
                        kind: "free".to_string(),
                        text: unk,
                        from: cur_start,
                        to: cur_start + sub_match.total_byte_len,
                        hint: None,
                    });
                }
            }
            cur_start += sub_match.total_byte_len;
            // 뒤따르는 공백 정리
            let ws_len = text[cur_start..cur_end].len() - text[cur_start..cur_end].trim_start().len();
            cur_start += ws_len;
        }
    }

    // 3c'. 대상 조건(`scope.conds`) — 대상 뒤·명사 앞의 관형 조건 문구("「급함」 태그가 있는", "만든 날 7일 넘게 지난" …, 여럿 = 그리고).
    //      범위 낱말은 조건 앞이든 뒤든 받는다("새로 온 「급함」 태그가 있는 노트" · "「급함」 태그가 있는 새로 온 노트").
    if cur_start < cur_end {
        if let Some((found, len)) = match_cond_run(&text[cur_start..cur_end], lex) {
            for (c, from, to) in found {
                segments.push(LineSegment {
                    kind: "cond".to_string(),
                    text: text[cur_start + from..cur_start + to].to_string(),
                    from: cur_start + from,
                    to: cur_start + to,
                    hint: None,
                });
                conds.push(c);
            }
            cur_start += len;
            let scoped = matches!(subject.as_ref().map(|s| s.kind.as_str()), Some("folder" | "hole"));
            if scoped && matches!(scope_mode.as_deref(), None | Some("all")) {
                if let Some((sc, sc_len)) = match_scope_after_folder(&text[cur_start..cur_end], lex) {
                    scope_mode = Some(sc.to_string());
                    cur_start += sc_len;
                    cur_start += text[cur_start..cur_end].len() - text[cur_start..cur_end].trim_start().len();
                }
            }
            // "…인 노트 전체를" — 조건 뒤 목적어 낱말도 대상의 일부.
            cur_start += match_all_object(&text[cur_start..cur_end], lex);
            cur_start += text[cur_start..cur_end].len() - text[cur_start..cur_end].trim_start().len();
        }
    }

    // 3d. 나머지 본문에서 지침(`「…」대로`), 동사(`verb` / `extra_verbs`), 결과 위치(`dest`), 지시 내용(`instruction`) 분석
    let rem = text[cur_start..cur_end].trim();
    if !rem.is_empty() {
        parse_predicate_and_slots(
            rem,
            cur_start,
            folders,
            notes,
            lex,
            &mut subject,
            &mut guide,
            &mut guide_is_folder,
            &mut instruction,
            &mut verb,
            &mut extra_verbs,
            &mut has_connective,
            &mut ambiguous_verb,
            &mut dest,
            &mut holes,
            &mut unknown,
            &mut segments,
        );
    }

    if let Some(seg) = trailing_notify_seg {
        segments.push(seg);
    }
    if let Some(seg) = tail_instr {
        instruction = Some(match instruction.take() {
            Some(i) => format!("{i} {}", seg.text),
            None => seg.text.clone(),
        });
        segments.push(seg);
    }

    LineParseResult {
        role: "step".to_string(),
        raw: text.to_string(),
        segments,
        step: Some(StepParse {
            subject,
            scope_mode,
            conds,
            guide,
            guide_is_folder,
            instruction,
            verb,
            extra_verbs,
            has_connective,
            ambiguous_verb,
            dest,
            holes,
            unknown,
            vague_words,
            mixed_when,
            mixed_notify,
        }),
        when: None,
        notify: None,
    }
}

fn extract_leading_mixed_when(slice: &str, lex: &Lexicon) -> Option<(String, usize)> {
    // 주기 낱말로 시작하고 뒤에 시각/넘겨짚는 시각 + "마다 " 등이 붙는 경우
    let mut freq_words: Vec<&str> = lex
        .when
        .frequencies
        .values()
        .flatten()
        .map(|s| s.as_str())
        .collect();
    freq_words.sort_by(|a, b| b.len().cmp(&a.len()));

    for fw in freq_words {
        if let Some(after_fw) = slice.strip_prefix(fw) {
            let after_fw_trim = after_fw.trim_start();
            for time_word in lex.assumed.times.keys() {
                if let Some(after_tw) = after_fw_trim.strip_prefix(time_word.as_str()) {
                    let after_mada = after_tw.strip_prefix("마다").unwrap_or(after_tw);
                    if after_mada.starts_with(' ') {
                        let consumed_without_ws = slice.len() - after_mada.len();
                        let consumed_with_ws = slice.len() - after_mada.trim_start().len();
                        return Some((
                            slice[..consumed_without_ws].to_string(),
                            consumed_with_ws,
                        ));
                    }
                }
            }
        }
    }
    None
}

fn extract_trailing_mixed_notify(slice: &str, lex: &Lexicon) -> Option<(String, usize)> {
    for trig in &lex.notify.mixed_notify_triggers {
        if let Some(before_trig) = slice.trim_end().strip_suffix(trig.as_str()) {
            // 앞쪽에 ", " 가 있거나 채널/힌트 단어가 있는 경우
            if let Some(comma_idx) = before_trig.rfind(',') {
                let notify_part = slice[comma_idx + 1..].trim().to_string();
                return Some((notify_part, comma_idx));
            }
        }
    }
    None
}

enum SubjectOutcome {
    Known {
        subj: StepSubject,
        scope: Option<String>,
        seg_kind: String,
    },
    UnknownFolder(String),
}

struct SubjectMatch {
    outcome: SubjectOutcome,
    target_byte_len: usize,
    total_byte_len: usize,
}

const SUBJECT_PARTICLES: &[&str] = &[
    "에서", "으로", "로", "에게", "에", "의", "을", "를", "은", "는", "이", "가",
];

fn strip_leading_particle(s: &str) -> Option<(&str, &str)> {
    for &p in SUBJECT_PARTICLES {
        if let Some(rest) = s.strip_prefix(p) {
            if rest.is_empty() || rest.starts_with(' ') {
                return Some((p, rest));
            }
        }
    }
    None
}

fn match_scope_after_folder<'a>(s: &'a str, lex: &Lexicon) -> Option<(&'static str, usize)> {
    let s_trim = s.trim_start();
    let ws = s.len() - s_trim.len();
    // 조건 문구가 먼저다 — "고친 날 7일 넘게 지난" 의 "고친" 을 범위 낱말(바뀐)로 먹지 않게.
    if match_one_cond(s_trim, lex).is_some() {
        return None;
    }

    let mut new_sorted: Vec<&str> = lex.scope.new_phrases.iter().map(|x| x.as_str()).collect();
    new_sorted.sort_by(|a, b| b.len().cmp(&a.len()));
    for phrase in new_sorted {
        if let Some(after_p) = s_trim.strip_prefix(phrase) {
            if let Some((part, _)) = strip_leading_particle(after_p) {
                return Some(("new", ws + phrase.len() + part.len()));
            }
            if after_p.is_empty() || after_p.starts_with(' ') {
                return Some(("new", ws + phrase.len()));
            }
        }
    }

    let mut chg_sorted: Vec<&str> = lex
        .scope
        .changed_phrases
        .iter()
        .map(|x| x.as_str())
        .collect();
    chg_sorted.sort_by(|a, b| b.len().cmp(&a.len()));
    for phrase in chg_sorted {
        if let Some(after_p) = s_trim.strip_prefix(phrase) {
            if let Some((part, _)) = strip_leading_particle(after_p) {
                return Some(("changed", ws + phrase.len() + part.len()));
            }
            if after_p.is_empty() || after_p.starts_with(' ') {
                return Some(("changed", ws + phrase.len()));
            }
        }
    }

    None
}

/// "자료·기록 폴더" — 아는 폴더 둘 이상을 가운뎃점으로 이은 목록 + 폴더 낱말(PLAN-2026-11-17 D3). (이름 글, 폴더 낱말까지 길이).
fn match_folder_list(s: &str, sorted: &[&String], folder_suffix: &str) -> Option<(String, usize)> {
    let mut pos = 0;
    let mut names: Vec<&str> = vec![];
    loop {
        let n = sorted.iter().find(|n| s[pos..].starts_with(n.as_str()))?;
        names.push(n.as_str());
        pos += n.len();
        match s[pos..].strip_prefix('·') {
            Some(_) => pos += '·'.len_utf8(),
            None => break,
        }
    }
    (names.len() >= 2 && s[pos..].starts_with(folder_suffix)).then(|| (names.join("·"), pos + folder_suffix.len()))
}

/// 대상 뒤 "노트 전체를"·"노트에" — 범위 전부를 말하는 목적어(지시 내용이 아니다). 먹은 길이(없으면 0).
fn match_all_object(s: &str, lex: &Lexicon) -> usize {
    let t = s.trim_start();
    let ws = s.len() - t.len();
    let mut ph: Vec<&String> = lex.scope.all_phrases.iter().collect();
    ph.sort_by(|a, b| b.len().cmp(&a.len()));
    for p in ph {
        if let Some(rest) = t.strip_prefix(p.as_str()) {
            if let Some((part, _)) = strip_leading_particle(rest) {
                return ws + p.len() + part.len();
            }
        }
    }
    0
}

fn match_step_subject(
    slice: &str,
    folders: &[String],
    notes: &[String],
    lex: &Lexicon,
) -> Option<SubjectMatch> {
    // 1. `이전 결과` / `앞 결과`
    for prev_tok in &lex.scope.prev_tokens {
        if let Some(after_prev) = slice.strip_prefix(prev_tok.as_str()) {
            if let Some((part, _)) = strip_leading_particle(after_prev) {
                return Some(SubjectMatch {
                    outcome: SubjectOutcome::Known {
                        subj: StepSubject {
                            kind: "prev".to_string(),
                            name: None,
                        },
                        scope: None,
                        seg_kind: "prev".to_string(),
                    },
                    target_byte_len: prev_tok.len(),
                    total_byte_len: prev_tok.len() + part.len(),
                });
            }
        }
    }

    // 2. 빈칸 `‹…›`
    if slice.starts_with('‹') {
        if let Some(close_rel) = slice.find('›') {
            let hole_len = close_rel + '›'.len_utf8();
            let hole_str = slice[..hole_len].to_string();
            let fw = format!(" {}", lex.scope.folder_word);
            // "‹폴더 고르기› 폴더의" — 화면이 빈 폴더 칸을 쓰는 꼴(빈칸 + 폴더 낱말).
            let hole_len = if slice[hole_len..].starts_with(fw.as_str()) { hole_len + fw.len() } else { hole_len };
            let after_hole = &slice[hole_len..];
            if let Some((part, _)) = strip_leading_particle(after_hole) {
                let mut total = hole_len + part.len();
                let mut scope = None;
                if let Some((sc, sc_len)) = match_scope_after_folder(&slice[total..], lex) {
                    scope = Some(sc.to_string());
                    total += sc_len;
                }
                total += match_all_object(&slice[total..], lex);
                return Some(SubjectMatch {
                    outcome: SubjectOutcome::Known {
                        subj: StepSubject {
                            kind: "hole".to_string(),
                            name: Some(hole_str),
                        },
                        scope,
                        seg_kind: "hole".to_string(),
                    },
                    target_byte_len: hole_len,
                    total_byte_len: total,
                });
            }
        }
    }

    // 3. 아는 폴더 (`<folder> 폴더[조사]` 또는 `<folder>[조사]`)
    let mut sorted_folders: Vec<&String> = folders.iter().collect();
    sorted_folders.sort_by(|a, b| b.len().cmp(&a.len()));
    let folder_suffix = format!(" {}", lex.scope.folder_word);

    // D3 여러 폴더 — "자료·기록 폴더의"(가운뎃점 목록 + 폴더 낱말). 이름은 "자료·기록" 그대로(변환이 나눠 id 로 푼다).
    let list = match_folder_list(slice, &sorted_folders, &folder_suffix);
    let singles: Vec<(String, usize)> = match &list {
        Some((name, len)) => vec![(name.clone(), *len)],
        None => sorted_folders.iter().filter(|f| slice.starts_with(f.as_str())).map(|f| ((*f).clone(), f.len())).collect(),
    };
    for (f_name, name_len) in singles {
        let f_name = &f_name;
        if let Some(after_name) = Some(&slice[name_len..]) {
            let listed = list.is_some();
            let (target_len, after_folder_word) =
                if listed {
                    (name_len, after_name)
                } else if let Some(rest) = after_name.strip_prefix(folder_suffix.as_str()) {
                    (name_len + folder_suffix.len(), rest)
                } else {
                    (name_len, after_name)
                };
            // 조사가 붙었거나, "이름 폴더" 로 줄이 끝났을 때(@ 로 폴더를 막 고른 자리 — 조사를 치기 전에도 폴더로 칠한다, 2026-11-17 실기 QA).
            let part_len = strip_leading_particle(after_folder_word)
                .map(|(part, _)| part.len())
                .or_else(|| (target_len > f_name.len() && after_folder_word.trim().is_empty()).then_some(0));
            if let Some(part_len) = part_len {
                let mut total = target_len + part_len;
                let mut scope = Some("all".to_string());
                if let Some((sc, sc_len)) = match_scope_after_folder(&slice[total..], lex) {
                    scope = Some(sc.to_string());
                    total += sc_len;
                }
                total += match_all_object(&slice[total..], lex);
                return Some(SubjectMatch {
                    outcome: SubjectOutcome::Known {
                        subj: StepSubject {
                            kind: "folder".to_string(),
                            name: Some(f_name.clone()),
                        },
                        scope,
                        seg_kind: "folder".to_string(),
                    },
                    target_byte_len: target_len,
                    total_byte_len: total,
                });
            }
        }
    }

    // 4. 아는 노트 (`「<note>」[조사]` — 단, 뒤에 지침 접미사 `대로` 등이 오면 지침 슬롯이므로 제외)
    let mut sorted_notes: Vec<&String> = notes.iter().collect();
    sorted_notes.sort_by(|a, b| b.len().cmp(&a.len()));
    for n_name in sorted_notes {
        let bracketed = format!("「{n_name}」");
        if let Some(after_br) = slice.strip_prefix(bracketed.as_str()) {
            let is_guide = lex
                .particles
                .guide_suffixes
                .iter()
                .any(|gs| after_br.starts_with(gs.as_str()));
            if !is_guide {
                if let Some((part, _)) = strip_leading_particle(after_br) {
                    return Some(SubjectMatch {
                        outcome: SubjectOutcome::Known {
                            subj: StepSubject {
                                kind: "note".to_string(),
                                name: Some(n_name.clone()),
                            },
                            scope: None,
                            seg_kind: "note".to_string(),
                        },
                        target_byte_len: bracketed.len(),
                        total_byte_len: bracketed.len() + part.len(),
                    });
                }
            }
        }
    }

    // 5. 모르는 폴더 (`<unknown> 폴더[조사]` — 예: "회의 폴더를 요약해 …")
    if let Some(fw_idx) = slice.find(folder_suffix.as_str()) {
        let candidate_name = &slice[..fw_idx];
        if !candidate_name.is_empty()
            && !candidate_name.contains(' ')
            && !candidate_name.contains('「')
        {
            let after_fw = &slice[fw_idx + folder_suffix.len()..];
            if let Some((part, _)) = strip_leading_particle(after_fw) {
                let total = fw_idx + folder_suffix.len() + part.len();
                return Some(SubjectMatch {
                    outcome: SubjectOutcome::UnknownFolder(slice[..total].to_string()),
                    target_byte_len: total,
                    total_byte_len: total,
                });
            }
        }
    }

    None
}

// ─── 대상 조건 문구(§1.1 대상 조건 · `scope.conds`) ─────────────────────────────
//
// 단어집 `conds.patterns` 의 틀(첫 항목 = 화면 문장 `roles.cs_*`)을 그대로 맞춰 본다 — 화면이 쓰는 문장과 파서가 읽는 문장이 한 데이터다.
// 자리표: `{{field}}`·`{{ref}}`·`{{what}}` = 단어집 낱말 · `{{amount}}` = 단위 틀 · `{{n}}` = 숫자 · `{{value}}`·`{{status}}` = 아무 글(가장 짧게).
// 뽑은 조건은 저장 관문과 같은 `cond::parse` 를 지난 것만 낸다(관문이 거부할 모양을 화면에 "알아들었다"고 칠하지 않게).
// ponytail: 틀마다 되짚기(backtracking) 맞춤 — 틀 수십 개 · 줄 한 개라 충분하다. 틀이 수백 개로 늘면 첫 글자 색인.

#[derive(Clone, Default)]
struct CondCaps {
    field: Option<String>,
    ref_: Option<String>,
    unit: Option<String>,
    what: Option<String>,
    n: Option<i64>,
    value: Option<String>,
}

fn match_cond_template(tpl: &str, s: &str, lex: &Lexicon, caps: CondCaps) -> Option<(CondCaps, usize)> {
    let Some(open) = tpl.find("{{") else {
        return s.starts_with(tpl).then_some((caps, tpl.len()));
    };
    if open > 0 {
        let lit = &tpl[..open];
        let rest = s.strip_prefix(lit)?;
        return match_cond_template(&tpl[open..], rest, lex, caps).map(|(c, l)| (c, l + lit.len()));
    }
    let close = tpl.find("}}")?;
    let (name, after) = (&tpl[2..close], &tpl[close + 2..]);
    match name {
        "n" => {
            let d = s.len() - s.trim_start_matches(|c: char| c.is_ascii_digit()).len();
            let n: i64 = s[..d].parse().ok()?;
            let mut c = caps;
            c.n = Some(n);
            match_cond_template(after, &s[d..], lex, c).map(|(c, l)| (c, l + d))
        }
        "field" | "ref" | "what" => {
            let m = match name {
                "field" => &lex.conds.fields,
                "ref" => &lex.conds.refs,
                _ => &lex.conds.types,
            };
            m.iter().flat_map(|(k, ws)| ws.iter().map(move |w| (k, w))).find_map(|(k, w)| {
                let rest = s.strip_prefix(w.as_str())?;
                let mut c = caps.clone();
                *match name {
                    "field" => &mut c.field,
                    "ref" => &mut c.ref_,
                    _ => &mut c.what,
                } = Some(k.clone());
                match_cond_template(after, rest, lex, c).map(|(c, l)| (c, l + w.len()))
            })
        }
        "amount" => lex.conds.units.iter().flat_map(|(k, ts)| ts.iter().map(move |t| (k, t))).find_map(|(k, ut)| {
            let (mut c, ul) = match_cond_template(ut, s, lex, caps.clone())?;
            c.unit = Some(k.trim_end_matches("_1").to_string());
            match_cond_template(after, &s[ul..], lex, c).map(|(c, l)| (c, l + ul))
        }),
        "value" | "status" => s.char_indices().skip(1).map(|(i, _)| i).chain(std::iter::once(s.len())).take(100).find_map(|end| {
            let v = s[..end].trim();
            if v.is_empty() {
                return None;
            }
            let mut c = caps.clone();
            c.value = Some(v.to_string());
            match_cond_template(after, &s[end..], lex, c).map(|(c, l)| (c, l + end))
        }),
        _ => None,
    }
}

/// 틀 키(`date_before_from` · `tag_has` …) + 잡은 값 → `scope.conds` 한 줄. 관문(`cond::parse`)이 거부하면 None.
fn cond_from_caps(key: &str, c: CondCaps) -> Option<serde_json::Value> {
    use serde_json::json;
    let (head, op) = key.split_once('_')?;
    let v = match head {
        "date" => {
            let (op, from) = match op.strip_suffix("_from") {
                Some(o) => (o, c.ref_?),
                None => (op, "today".to_string()),
            };
            json!({ "field": c.field?, "op": op, "n": c.n?, "unit": c.unit?, "from": from })
        }
        "tag" | "title" | "status" => json!({ "field": head, "op": op, "value": c.value? }),
        "type" => json!({ "field": "type", "op": op, "value": c.what? }),
        "link" if op == "none" => json!({ "field": "link_in", "op": "none" }),
        "link" => json!({ "field": "link_in", "op": op, "n": c.n? }),
        "fav" => json!({ "field": "favorite", "op": op }),
        "len" => json!({ "field": "length", "op": op, "n": c.n? }),
        _ => return None,
    };
    super::cond::parse(&json!({ "conds": [v.clone()] })).ok()?;
    Some(v)
}

/// 낱말 경계 — 조건 문구 뒤는 끝 · 공백 · 잇는 기호여야 한다("즐겨찾기인데" 를 "즐겨찾기인" 으로 자르지 않게).
fn cond_boundary(rest: &str) -> bool {
    rest.is_empty() || rest.starts_with(char::is_whitespace) || rest.starts_with([',', '·'])
}

/// `s` 맨 앞의 조건 문구 하나 — 모든 틀 중 가장 긴 것.
fn match_one_cond(s: &str, lex: &Lexicon) -> Option<(serde_json::Value, usize)> {
    let mut best: Option<(serde_json::Value, usize)> = None;
    for (key, tpls) in &lex.conds.patterns {
        for tpl in tpls {
            let Some((caps, len)) = match_cond_template(tpl, s, lex, CondCaps::default()) else { continue };
            if !cond_boundary(&s[len..]) || best.as_ref().is_some_and(|b| b.1 >= len) {
                continue;
            }
            if let Some(v) = cond_from_caps(key, caps) {
                best = Some((v, len));
            }
        }
    }
    best
}

/// `s` 맨 앞의 조건 문구 줄(공백 · `·` · `,` 로 잇는다) → (조건, 문구 범위들), 뒤 공백까지 먹은 길이.
pub(super) fn match_cond_run(s: &str, lex: &Lexicon) -> Option<(Vec<(serde_json::Value, usize, usize)>, usize)> {
    let ws = |t: &str| t.len() - t.trim_start().len();
    let mut out = vec![];
    let mut at = 0;
    while let Some((c, len)) = match_one_cond(&s[at..], lex) {
        out.push((c, at, at + len));
        let end = at + len;
        let mut next = end + ws(&s[end..]);
        for sep in &lex.conds.separators {
            if let Some(after) = s[next..].strip_prefix(sep.as_str()) {
                if !sep.chars().all(char::is_alphabetic) || after.starts_with(char::is_whitespace) {
                    next = s.len() - after.len();
                    next += ws(&s[next..]);
                    break;
                }
            }
        }
        at = end;
        if next == end || match_one_cond(&s[next..], lex).is_none() {
            break;
        }
        at = next;
    }
    (!out.is_empty()).then(|| (out, at + ws(&s[at..])))
}

#[allow(clippy::too_many_arguments)]
/// 원문 `hay` 의 `from` 바이트 뒤에서 `needle` 을 찾아 [시작, 끝) 바이트. 빈 needle 이나 못 찾으면 None.
fn locate_in(hay: &str, needle: &str, from: usize) -> Option<(usize, usize)> {
    let needle = needle.trim();
    if needle.is_empty() || from > hay.len() || !hay.is_char_boundary(from) {
        return None;
    }
    hay[from..].find(needle).map(|i| (from + i, from + i + needle.len()))
}

fn parse_predicate_and_slots(
    rem: &str,
    base_offset: usize,
    folders: &[String],
    notes: &[String],
    lex: &Lexicon,
    _subject: &mut Option<StepSubject>,
    guide: &mut Option<String>,
    guide_is_folder: &mut bool,
    instruction: &mut Option<String>,
    verb: &mut Option<VerbMatch>,
    extra_verbs: &mut Vec<VerbMatch>,
    has_connective: &mut bool,
    ambiguous_verb: &mut Option<String>,
    dest: &mut Option<StepDest>,
    holes: &mut Vec<String>,
    unknown: &mut Vec<String>,
    segments: &mut Vec<LineSegment>,
) {
    let mut work = rem.to_string();

    // 1. 지침 슬롯 (`「…」대로` / `에 따라` / `를 보고` / `처럼`) 추출
    if let Some(open_idx) = work.find('「') {
        if let Some(close_rel) = work[open_idx + '「'.len_utf8()..].find('」') {
            let close_idx = open_idx + '「'.len_utf8() + close_rel;
            let inner_name = work[open_idx + '「'.len_utf8()..close_idx].to_string();
            let after_close = &work[close_idx + '」'.len_utf8()..];
            let mut matched_gs: Option<&str> = None;
            for gs in &lex.particles.guide_suffixes {
                if after_close.starts_with(gs.as_str()) {
                    matched_gs = Some(gs.as_str());
                    break;
                }
            }
            if let Some(gs) = matched_gs {
                let guide_end = close_idx + '」'.len_utf8() + gs.len();
                let guide_full = work[open_idx..guide_end].to_string();
                *guide = Some(inner_name.clone());
                let seg_kind = if notes.iter().any(|n| n == &inner_name) {
                    "note"
                } else if folders.iter().any(|f| f == &inner_name) {
                    *guide_is_folder = true;
                    "folder"
                } else {
                    unknown.push(format!("「{inner_name}」"));
                    "free"
                };
                segments.push(LineSegment {
                    kind: seg_kind.to_string(),
                    text: guide_full,
                    from: base_offset + open_idx,
                    to: base_offset + guide_end,
                    hint: None,
                });
                let before_g = work[..open_idx].trim_end();
                let after_g = work[guide_end..].trim_start();
                work = if before_g.is_empty() {
                    after_g.to_string()
                } else if after_g.is_empty() {
                    before_g.to_string()
                } else {
                    format!("{before_g} {after_g}")
                };
            }
        }
    }

    let expanded_forms = expanded_verb_forms(lex);

    // 2. 결과 위치(`dest`) 꼬리 또는 중간(`기록에 넣고` 등) 추출
    //    (단, 앞에 다른 동사가 있으면 `옮긴다` 꼬리는 위치 슬롯이고, 앞에 동사가 없으면 `옮긴다` 자체가 주 동사 `move` 다.)
    if let Some(dest_match) = extract_destination_slot(&work, folders, lex, &expanded_forms) {
        if dest_match.dest.kind == "hole" {
            if let Some(ref h) = dest_match.dest.name {
                if !holes.contains(h) {
                    holes.push(h.clone());
                }
            }
        }
        for u in dest_match.extra_unknown {
            unknown.push(u);
        }
        *dest = Some(dest_match.dest.clone());
        let seg_kind = match dest_match.dest.kind.as_str() {
            "folder" => "folder",
            "hole" => "hole",
            _ => "txt",
        };
        let (from, to) = locate_in(rem, &dest_match.matched_text, 0).map(|(a, b)| (base_offset + a, base_offset + b)).unwrap_or((base_offset, base_offset + work.len()));
        segments.push(LineSegment {
            kind: seg_kind.to_string(),
            text: dest_match.matched_text,
            from,
            to,
            hint: None,
        });
        if let Some(mv) = dest_match.standalone_move_verb {
            *verb = Some(mv);
        }
        work = dest_match.remaining_work;
    }

    let work_trimmed = work.trim();
    if work_trimmed.is_empty() {
        return;
    }

    // 3. 카탈로그 동사 스캔 (문장 안의 모든 동사 매칭: 단일 동사 · 다중 동사 · 분리된 동사구 `split_prefixes` + `split_heads`)
    let matched_verbs = scan_verbs_in_clause(work_trimmed, lex, &expanded_forms);

    if !matched_verbs.is_empty() {
        // 위치는 원문(rem)에서 앞에서부터 찾는다 — work 는 지침·둘 곳을 중간에서 잘라 낸 글이라 그 안의 바이트 위치를 그대로 더하면
        // 뒤 동사일수록 어긋난다(2026-11-14 실측: "태그 붙여 줘" 가 "고 주제별로 " 를 가리켰다 — 편집기 색도 같은 값을 쓴다).
        let mut cursor = 0usize;
        for (idx, mv) in matched_verbs.into_iter().enumerate() {
            if mv.verb_match.ending == "connective" {
                *has_connective = true;
            }
            let (from, to) = match locate_in(rem, &mv.verb_match.word, cursor) {
                Some((a, b)) => {
                    cursor = b;
                    (base_offset + a, base_offset + b)
                }
                None => (base_offset + mv.byte_start, base_offset + mv.byte_end),
            };
            segments.push(LineSegment {
                kind: "verb".to_string(),
                text: mv.verb_match.word.clone(),
                from,
                to,
                hint: mv.verb_match.notice.clone(),
            });
            if idx == 0 {
                // 둘 곳이 동사 바로 앞에 붙은 꼴 — "자료·기록 폴더로 분류한다" · "‹옮길 곳› 폴더로 옮긴다"(끝말 없이 동사가 둘 곳을 받는다).
                let mut pre = mv.preceding_instruction.clone();
                if dest.is_none() && matches!(mv.verb_match.kind.as_str(), "move" | "tidy" | "summarize" | "wiki" | "report") {
                    if let Some((d, start)) = pre.as_deref().and_then(|ins| trailing_dest(ins.trim_end(), folders, lex)) {
                        let ins = pre.clone().unwrap_or_default();
                        let ins = ins.trim_end();
                        let txt = &ins[start..];
                        if let Some((a, b)) = locate_in(rem, txt, 0) {
                            segments.push(LineSegment { kind: if d.kind == "hole" { "hole" } else { "folder" }.to_string(), text: txt.to_string(), from: base_offset + a, to: base_offset + b, hint: None });
                        }
                        if d.kind == "hole" {
                            if let Some(h) = &d.name {
                                holes.push(h.clone());
                            }
                        }
                        *dest = Some(d);
                        pre = Some(ins[..start].to_string());
                    }
                }
                if let Some(ins) = pre {
                    let ins_clean = ins.trim();
                    if !ins_clean.is_empty() {
                        *instruction = Some(ins_clean.to_string());
                        let (from, to) = locate_in(rem, ins_clean, 0).map(|(a, b)| (base_offset + a, base_offset + b)).unwrap_or((base_offset, base_offset + ins_clean.len()));
                        segments.push(LineSegment {
                            kind: "instr".to_string(),
                            text: ins_clean.to_string(),
                            from,
                            to,
                            hint: None,
                        });
                    }
                }
                *verb = Some(mv.verb_match);
            } else {
                *has_connective = true;
                extra_verbs.push(mv.verb_match);
            }
        }
        return;
    }

    // 4. 카탈로그 동사가 없을 때: 모호 동사(`ambiguous_verbs` — "정리해줘", "고친다" 등) 확인
    let amb_forms = build_expanded_ambiguous_verbs(lex);
    for af in &amb_forms {
        if work_trimmed == af.as_str() || work_trimmed.ends_with(&format!(" {af}")) {
            let prefix = work_trimmed[..work_trimmed.len() - af.len()].trim();
            if !prefix.is_empty() {
                *instruction = Some(prefix.to_string());
            }
            *ambiguous_verb = Some(af.clone());
            segments.push(LineSegment {
                kind: "free".to_string(),
                text: af.clone(),
                from: base_offset + (work_trimmed.len() - af.len()),
                to: base_offset + work_trimmed.len(),
                hint: None,
            });
            return;
        }
    }

    // 5. 아무 동사도 못 찾은 경우 → 전체가 `unknown` (밑줄 `free`)
    if verb.is_none() {
        unknown.push(work_trimmed.to_string());
        segments.push(LineSegment {
            kind: "free".to_string(),
            text: work_trimmed.to_string(),
            from: base_offset,
            to: base_offset + work_trimmed.len(),
            hint: None,
        });
    }
}

/// 글 끝의 "<둘 곳>로/으로/에" — 둘 곳 = 폴더 목록 · "이름 폴더" · 빈칸(+ 폴더 낱말) · 아는 폴더 이름. (둘 곳, 시작 바이트).
fn trailing_dest(ins: &str, folders: &[String], lex: &Lexicon) -> Option<(StepDest, usize)> {
    let fw = format!(" {}", lex.scope.folder_word);
    for p in ["으로", "로", "에"] {
        let Some(body) = ins.strip_suffix(p) else { continue };
        // 빈칸
        if body.ends_with('›') || body.ends_with(&format!("›{fw}")) {
            let open = body.rfind('‹')?;
            let close = body[open..].find('›')? + open + '›'.len_utf8();
            return Some((StepDest { kind: "hole".into(), name: Some(body[open..close].to_string()) }, open));
        }
        let name_part = body.strip_suffix(fw.as_str()).unwrap_or(body);
        let start = name_part.rfind(' ').map(|i| i + 1).unwrap_or(0);
        let cand = &name_part[start..];
        let names: Vec<&str> = cand.split('·').collect();
        if !cand.is_empty() && names.iter().all(|n| folders.iter().any(|f| f == n)) && (names.len() == 1 || body.ends_with(fw.as_str())) {
            return Some((StepDest { kind: "folder".into(), name: Some(cand.to_string()) }, start));
        }
    }
    None
}

struct DestMatchResult {
    dest: StepDest,
    matched_text: String,
    remaining_work: String,
    extra_unknown: Vec<String>,
    standalone_move_verb: Option<VerbMatch>,
}

const DEST_ACTION_TAILS: &[(&str, bool)] = &[
    ("둔다", false),
    ("둬", false),
    ("두고", true),
    ("넣는다", false),
    ("넣어", false),
    ("넣고", true),
    ("저장한다", false),
    ("저장해", false),
    ("저장하고", true),
    ("옮긴다", false),
    ("옮겨", false),
    ("옮기고", true),
    ("보낸다", false),
    ("보관한다", false),
    // 부탁 꼴·이음 꼴(2026-11-14 실측: "기록에 넣어줘" · "자료로 옮겨줘" 가 둘 곳으로 안 읽혀 사용자가 말한 폴더가 빈칸이 됐다)
    ("둬줘", false),
    ("둬 줘", false),
    ("두세요", false),
    ("넣어줘", false),
    ("넣어 줘", false),
    ("넣어주세요", false),
    ("넣어서", true),
    ("저장해줘", false),
    ("저장해 줘", false),
    ("저장해서", true),
    ("옮겨줘", false),
    ("옮겨 줘", false),
    ("옮겨주세요", false),
    ("옮겨서", true),
    ("보내줘", false),
    ("보관해", false),
    ("보관해줘", false),
];

fn extract_destination_slot(
    work: &str,
    folders: &[String],
    lex: &Lexicon,
    expanded_forms: &[ExpandedVerbForm],
) -> Option<DestMatchResult> {
    let mut sorted_folders: Vec<&String> = folders.iter().collect();
    sorted_folders.sort_by(|a, b| b.len().cmp(&a.len()));
    let folder_suffix = format!(" {}", lex.scope.folder_word);

    // 후보 대상: (표면 문자열, StepDest)
    let mut target_candidates: Vec<(String, StepDest)> = Vec::new();
    for same_tok in &lex.scope.same_place_tokens {
        target_candidates.push((
            same_tok.clone(),
            StepDest {
                kind: "same_place".to_string(),
                name: None,
            },
        ));
    }
    // 빈칸 `‹…›` 검색
    if let Some(open_h) = work.rfind('‹') {
        if let Some(close_rel) = work[open_h..].find('›') {
            let h_str = work[open_h..open_h + close_rel + '›'.len_utf8()].to_string();
            target_candidates.push((
                h_str.clone(),
                StepDest {
                    kind: "hole".to_string(),
                    name: Some(h_str),
                },
            ));
        }
    }
    // 빈칸 + 폴더 낱말("‹옮길 곳› 폴더로 옮긴다") · 폴더 목록("자료·기록 폴더로", D3)
    let extra: Vec<(String, StepDest)> = target_candidates.iter().filter(|(_, d)| d.kind == "hole").map(|(c, d)| (format!("{c}{folder_suffix}"), d.clone())).collect();
    target_candidates.splice(0..0, extra);
    for (i, _) in work.char_indices().filter(|(_, c)| *c == '·') {
        let start = work[..i].rfind(' ').map(|j| j + 1).unwrap_or(0);
        if let Some((name, len)) = match_folder_list(&work[start..], &sorted_folders, &folder_suffix) {
            target_candidates.insert(0, (work[start..start + len].to_string(), StepDest { kind: "folder".into(), name: Some(name) }));
        }
    }
    for f in sorted_folders {
        target_candidates.push((
            format!("{f}{folder_suffix}"),
            StepDest {
                kind: "folder".to_string(),
                name: Some(f.clone()),
            },
        ));
        target_candidates.push((
            f.clone(),
            StepDest {
                kind: "folder".to_string(),
                name: Some(f.clone()),
            },
        ));
    }

    for (cand_str, cand_dest) in &target_candidates {
        for dir_p in ["에", "으로", "로"] {
            let pattern = format!("{cand_str}{dir_p} ");
            if let Some(pos) = work.find(pattern.as_str()) {
                // 단어 경계 확인 (앞이 문자열 시작이거나 공백이어야 함)
                if pos > 0 && !work[..pos].ends_with(' ') {
                    continue;
                }
                let before_dest = work[..pos].trim();
                // 만약 `위키에 넣는다` 처럼 앞에 다른 동사가 없고 `cand_str`이 동사 사전 일부(`위키에 넣는다`)라면 동사 사전에 양보
                let has_verb_before = !scan_verbs_in_clause(before_dest, lex, expanded_forms).is_empty();
                let after_dir = &work[pos + pattern.len()..];

                for &(tail_word, _is_conn) in DEST_ACTION_TAILS {
                    // 1) 바로 뒤에 tail_word 가 오는 경우 (`기록 폴더에 둔다`, `기록에 넣고 주제별로 태그 붙여 줘`)
                    if let Some(after_tail) = after_dir.strip_prefix(tail_word) {
                        if after_tail.is_empty() || after_tail.starts_with(' ') {
                            let is_move_tail = tail_word.starts_with("옮") || tail_word.starts_with("보");
                            if !has_verb_before && !is_move_tail {
                                // 앞에 동사가 없는데 `위키에 넣는다` 같은 표현이면 동사로 처리하도록 건너뜀
                                continue;
                            }
                            let standalone_move_verb = if !has_verb_before && is_move_tail {
                                Some(VerbMatch {
                                    id: "move".to_string(),
                                    kind: "move".to_string(),
                                    wiki_mode: None,
                                    canonical: lex
                                        .verbs
                                        .get("move")
                                        .map(|v| v.canonical.clone())
                                        .unwrap_or_else(|| "옮긴다".to_string()),
                                    word: tail_word.to_string(),
                                    ending: "terminal".to_string(),
                                    is_synonym: tail_word != "옮긴다" && !tail_word.starts_with("옮"),
                                    ambiguous_synonym: false,
                                    notice: None,
                                })
                            } else {
                                None
                            };
                            let matched_len = pattern.len() + tail_word.len();
                            let matched_text = work[pos..pos + matched_len].to_string();
                            let after_clean = after_tail.trim_start();
                            let remaining_work = if before_dest.is_empty() {
                                after_clean.to_string()
                            } else if after_clean.is_empty() {
                                before_dest.to_string()
                            } else {
                                format!("{before_dest} {after_clean}")
                            };
                            return Some(DestMatchResult {
                                dest: cand_dest.clone(),
                                matched_text,
                                remaining_work,
                                extra_unknown: Vec::new(),
                                standalone_move_verb,
                            });
                        }
                    }

                    // 2) 사이에 모르는 말(`날짜순으로` 등)이 끼어 있고 문장 끝이 `tail_word` 인 경우 (`기록 폴더에 날짜순으로 둔다`)
                    if has_verb_before && after_dir.ends_with(tail_word) {
                        let mid = after_dir[..after_dir.len() - tail_word.len()].trim();
                        if !mid.is_empty() {
                            return Some(DestMatchResult {
                                dest: cand_dest.clone(),
                                matched_text: work[pos..].to_string(),
                                remaining_work: before_dest.to_string(),
                                extra_unknown: vec![mid.to_string()],
                                standalone_move_verb: None,
                            });
                        }
                    }
                }
            }
        }
    }

    None
}

struct ScannedVerb {
    verb_match: VerbMatch,
    preceding_instruction: Option<String>,
    byte_start: usize,
    byte_end: usize,
}

fn scan_verbs_in_clause(
    clause: &str,
    lex: &Lexicon,
    expanded_forms: &[ExpandedVerbForm],
) -> Vec<ScannedVerb> {
    if clause.is_empty() {
        return Vec::new();
    }

    // 1. 문장 내 연속/다중 동사 스캔 (왼쪽 → 오른쪽)
    let mut results: Vec<ScannedVerb> = Vec::new();
    let mut scan_pos = 0usize;
    let mut last_verb_end = 0usize;

    while scan_pos < clause.len() {
        // 단어 경계에서만 매칭 시도
        if scan_pos > 0 && !clause[..scan_pos].ends_with(' ') {
            if let Some(next_space) = clause[scan_pos..].find(' ') {
                scan_pos += next_space + 1;
                continue;
            } else {
                break;
            }
        }

        let sub = &clause[scan_pos..];
        let mut matched_here: Option<&ExpandedVerbForm> = None;
        for ef in expanded_forms {
            if let Some(after_ef) = sub.strip_prefix(ef.surface.as_str()) {
                if after_ef.is_empty()
                    || after_ef.starts_with(' ')
                    || after_ef.starts_with(',')
                {
                    matched_here = Some(ef);
                    break;
                }
            }
        }

        if let Some(ef) = matched_here {
            let preceding = clause[last_verb_end..scan_pos].trim();
            let preceding_instruction = if !preceding.is_empty() {
                Some(preceding.to_string())
            } else {
                None
            };
            let byte_end = scan_pos + ef.surface.len();
            results.push(ScannedVerb {
                verb_match: VerbMatch {
                    id: ef.verb_id.clone(),
                    kind: ef.kind.clone(),
                    wiki_mode: ef.wiki_mode.clone(),
                    canonical: ef.canonical.clone(),
                    word: ef.surface.clone(),
                    ending: ef.ending.to_string(),
                    is_synonym: ef.is_synonym,
                    ambiguous_synonym: ef.ambiguous_synonym,
                    notice: ef.notice.clone(),
                },
                preceding_instruction,
                byte_start: scan_pos,
                byte_end,
            });
            scan_pos = byte_end;
            // 쉼표나 공백 건너뛰기
            while scan_pos < clause.len()
                && (clause.as_bytes()[scan_pos] == b' ' || clause.as_bytes()[scan_pos] == b',')
            {
                scan_pos += 1;
            }
            last_verb_end = scan_pos;
        } else if let Some(next_space) = sub.find(' ') {
            scan_pos += next_space + 1;
        } else {
            break;
        }
    }

    // 2. 일반 연속 동사가 잡히지 않았을 때, 부사·지시어로 끊어진 분리 동사구(`split_prefixes` + `…` + `split_heads`) 확인
    //    예: "위키로 완벽하게 가꾼다" -> verb: wiki_update ("위키로 … 가꾼다"), instruction: "완벽하게"
    if results.is_empty() {
        if let Some(split_hit) = try_match_split_verb(clause, lex) {
            return vec![split_hit];
        }
    }

    results
}

fn try_match_split_verb(clause: &str, lex: &Lexicon) -> Option<ScannedVerb> {
    let is_ko = lex.locale == "ko";

    for &verb_id in VERB_ORDER {
        let Some(v) = lex.verbs.get(verb_id) else {
            continue;
        };
        if v.split_prefixes.is_empty() || v.split_heads.is_empty() {
            continue;
        }

        for prefix in &v.split_prefixes {
            let pat = format!("{prefix} ");
            let Some(pos) = clause.find(pat.as_str()) else {
                continue;
            };
            if pos > 0 && !clause[..pos].ends_with(' ') {
                continue;
            }
            let before_prefix = clause[..pos].trim();
            let after_prefix = clause[pos + pat.len()..].trim();

            for head_base in &v.split_heads {
                let expanded_heads = if is_ko {
                    expand_ko_phrase(head_base)
                } else {
                    vec![(head_base.clone(), "terminal")]
                };
                for (head_surf, ending) in expanded_heads {
                    if after_prefix.ends_with(&format!(" {head_surf}")) {
                        let mid = after_prefix[..after_prefix.len() - head_surf.len()].trim();
                        if mid.is_empty() {
                            continue;
                        }
                        let combined_instr = if before_prefix.is_empty() {
                            Some(mid.to_string())
                        } else {
                            Some(format!("{before_prefix} {mid}"))
                        };
                        let full_surface = format!("{prefix} {head_surf}");
                        let is_canonical = full_surface == v.canonical;
                        let amb_notice = v
                            .ambiguous_synonyms
                            .iter()
                            .find(|a| {
                                expand_ko_phrase(&a.form)
                                    .iter()
                                    .any(|(s, _)| s == &full_surface)
                            })
                            .map(|a| a.notice.clone());

                        let word = format!("{prefix} … {head_surf}");

                        return Some(ScannedVerb {
                            verb_match: VerbMatch {
                                id: verb_id.to_string(),
                                kind: v.kind.clone(),
                                wiki_mode: v.wiki_mode.clone(),
                                canonical: v.canonical.clone(),
                                word,
                                ending: ending.to_string(),
                                is_synonym: !is_canonical,
                                ambiguous_synonym: amb_notice.is_some(),
                                notice: amb_notice,
                            },
                            preceding_instruction: combined_instr,
                            byte_start: pos,
                            byte_end: clause.len(),
                        });
                    }
                }
            }
        }
    }
    None
}

// ─── §1.6 글 모양 서명(sig) 및 숫자만 바뀐 수정 보조 ──────────────────────────────

/// §1.6 글 모양 서명(`sig`): 인용(`「...」`) 밖의 숫자 열을 `#` 으로 정규화하고 공백·ASCII 대소문자를 정리한다.
/// 폴더/노트 이름(`「2026 회의」`) 안 숫자는 보존해 다른 대상 이름으로 바뀐 편집은 서명이 달라지게 한다.
pub fn shape_signature(role: &str, text: &str) -> String {
    let mut out = String::with_capacity(role.len() + 1 + text.len());
    out.push_str(role.trim());
    out.push(':');
    let mut in_quote = false;
    let mut in_digits = false;
    let mut pending_space = false;
    let mut started = false;
    for ch in text.trim().chars() {
        if ch == '「' {
            if pending_space && started {
                out.push(' ');
            }
            pending_space = false;
            in_digits = false;
            in_quote = true;
            started = true;
            out.push(ch);
            continue;
        }
        if ch == '」' {
            in_quote = false;
            in_digits = false;
            pending_space = false;
            started = true;
            out.push(ch);
            continue;
        }
        if in_quote {
            if ch.is_whitespace() {
                if !pending_space && started {
                    pending_space = true;
                }
            } else {
                if pending_space && started {
                    out.push(' ');
                }
                pending_space = false;
                started = true;
                out.push(ch);
            }
            continue;
        }
        if ch.is_whitespace() {
            in_digits = false;
            if started {
                pending_space = true;
            }
            continue;
        }
        if ch.is_ascii_digit() {
            if pending_space && started {
                out.push(' ');
            }
            pending_space = false;
            started = true;
            if !in_digits {
                out.push('#');
                in_digits = true;
            }
            continue;
        }
        in_digits = false;
        if pending_space && started {
            out.push(' ');
        }
        pending_space = false;
        started = true;
        out.push(ch.to_ascii_lowercase());
    }
    out
}

#[derive(Debug, Clone)]
struct NumberToken {
    value: u32,
    raw: String,
    before: String,
    after: String,
}

fn extract_outside_quote_numbers(text: &str) -> Vec<NumberToken> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut in_quote = false;
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch == '「' {
            in_quote = true;
            i += 1;
            continue;
        }
        if ch == '」' {
            in_quote = false;
            i += 1;
            continue;
        }
        if !in_quote && ch.is_ascii_digit() {
            let start = i;
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
            let raw: String = chars[start..i].iter().collect();
            if let Ok(value) = raw.parse::<u32>() {
                let b_start = start.saturating_sub(4);
                let a_end = (i + 8).min(chars.len());
                let before: String = chars[b_start..start].iter().collect();
                let after: String = chars[i..a_end].iter().collect();
                out.push(NumberToken { value, raw, before, after });
            }
            continue;
        }
        i += 1;
    }
    out
}

/// §1.6 숫자만 바뀐 수정 — `shape_signature("when", old_text) == shape_signature("when", new_text)` 일 때
/// 재파싱 없이 `trigger` JSON 의 숫자 칸(`time`, `settle_min`, `interval_hours`, `rrule` BYMONTHDAY)과 `trigger_text` 만 갱신한다.
pub fn patch_when_trigger_numbers(
    trigger: &mut serde_json::Value,
    old_text: &str,
    new_text: &str,
) -> Result<(), String> {
    if shape_signature("when", old_text) != shape_signature("when", new_text) {
        return Err("when shape signature changed".into());
    }
    let old_nums = extract_outside_quote_numbers(old_text);
    let new_nums = extract_outside_quote_numbers(new_text);
    if old_nums.len() != new_nums.len() {
        return Err("when number token count mismatch".into());
    }
    let obj = trigger.as_object_mut().ok_or_else(|| "trigger must be an object".to_string())?;
    let mut i = 0;
    while i < new_nums.len() {
        let (o, n) = (&old_nums[i], &new_nums[i]);
        // HH:MM 쌍 확인 (앞쪽 또는 뒤쪽 숫자 중 하나만 바뀌어도 함께 갱신)
        if n.after.starts_with(':')
            && i + 1 < new_nums.len()
            && new_nums[i + 1].before.ends_with(':')
        {
            let h = n.value;
            let m = new_nums[i + 1].value;
            if o.raw != n.raw || old_nums[i + 1].raw != new_nums[i + 1].raw {
                if h > 23 || m > 59 {
                    return Err(format!("invalid HH:MM value {h}:{m}"));
                }
                obj.insert("time".into(), serde_json::json!(format!("{h:02}:{m:02}")));
            }
            i += 2;
            continue;
        }
        if o.raw == n.raw {
            i += 1;
            continue;
        }
        let after_trim = n.after.trim_start();
        let after_low = after_trim.to_ascii_lowercase();
        let is_delay = after_trim.starts_with("분 뒤")
            || after_trim.starts_with("분 후")
            || after_trim.starts_with("분뒤")
            || after_trim.starts_with("분후")
            || (obj.contains_key("settle_min")
                && (after_trim.starts_with('분') || after_low.starts_with("min")));
        if is_delay {
            if n.value > 1440 {
                return Err(format!("settle_min out of range: {}", n.value));
            }
            obj.insert("settle_min".into(), serde_json::json!(n.value));
        } else if after_trim.starts_with("시간") || after_low.starts_with("hour") || after_low.starts_with("hr") {
            if !(1..=23).contains(&n.value) {
                return Err(format!("interval_hours out of range: {}", n.value));
            }
            obj.insert("interval_hours".into(), serde_json::json!(n.value));
        } else if after_trim.starts_with('시') || after_low.starts_with('h') {
            let old_hhmm = obj.get("time").and_then(|v| v.as_str()).unwrap_or("09:00").to_string();
            let (old_h, old_m) = old_hhmm
                .split_once(':')
                .and_then(|(hs, ms)| Some((hs.parse::<u32>().ok()?, ms.parse::<u32>().ok()?)))
                .unwrap_or((9, 0));
            let pm_shifted = old_h >= 12 && o.value < 12 && old_h == o.value + 12;
            let h = if pm_shifted && n.value < 12 { n.value + 12 } else { n.value };
            if h > 23 {
                return Err(format!("invalid hour value {h}"));
            }
            let mut m = old_m;
            if i + 1 < new_nums.len()
                && new_nums[i + 1].after.trim_start().starts_with('분')
                && !new_nums[i + 1].after.trim_start().starts_with("분 뒤")
                && !new_nums[i + 1].after.trim_start().starts_with("분 후")
            {
                if new_nums[i + 1].value > 59 {
                    return Err(format!("invalid minute value {}", new_nums[i + 1].value));
                }
                m = new_nums[i + 1].value;
                i += 1;
            }
            obj.insert("time".into(), serde_json::json!(format!("{h:02}:{m:02}")));
        } else if after_trim.starts_with('분') && obj.contains_key("time") {
            if n.value > 59 {
                return Err(format!("invalid minute value {}", n.value));
            }
            let old_hhmm = obj.get("time").and_then(|v| v.as_str()).unwrap_or("09:00");
            let old_h = old_hhmm.split_once(':').and_then(|(hs, _)| hs.parse::<u32>().ok()).unwrap_or(9);
            obj.insert("time".into(), serde_json::json!(format!("{old_h:02}:{:02}", n.value)));
        } else if after_trim.starts_with('일')
            && obj.get("rrule").and_then(|v| v.as_str()).is_some_and(|r| r.contains("BYMONTHDAY="))
        {
            if !(1..=31).contains(&n.value) {
                return Err(format!("month_day out of range: {}", n.value));
            }
            let rrule = obj.get("rrule").and_then(|v| v.as_str()).unwrap_or_default().to_string();
            let updated: Vec<String> = rrule
                .split(';')
                .map(|part| {
                    if part.starts_with("BYMONTHDAY=") {
                        format!("BYMONTHDAY={}", n.value)
                    } else {
                        part.to_string()
                    }
                })
                .collect();
            obj.insert("rrule".into(), serde_json::json!(updated.join(";")));
        }
        i += 1;
    }
    obj.insert("trigger_text".into(), serde_json::json!(new_text));
    Ok(())
}

/// §1.6 숫자만 바뀐 수정 — 단계 `config.line` 의 바뀐 숫자 토큰을 `instruction` 안 대응 위치(`N줄`, `N일` 등)에도 반영한다.
pub fn patch_step_instruction_numbers(old_line: &str, new_line: &str, instruction: &str) -> String {
    let old_nums = extract_outside_quote_numbers(old_line);
    let new_nums = extract_outside_quote_numbers(new_line);
    if old_nums.len() != new_nums.len() || instruction.is_empty() {
        return instruction.to_string();
    }
    let mut out = instruction.to_string();
    for (o, n) in old_nums.iter().zip(new_nums.iter()) {
        if o.raw == n.raw {
            continue;
        }
        let unit: String = o.after.chars().take_while(|c| !c.is_whitespace()).take(2).collect();
        if !unit.is_empty() {
            let pat = format!("{}{}", o.raw, unit);
            let rep = format!("{}{}", n.raw, unit);
            if out.contains(&pat) {
                out = out.replacen(&pat, &rep, 1);
                continue;
            }
        }
        if let Some(first) = o.after.chars().next().filter(|c| !c.is_whitespace()) {
            let pat = format!("{}{}", o.raw, first);
            let rep = format!("{}{}", n.raw, first);
            if out.contains(&pat) {
                out = out.replacen(&pat, &rep, 1);
                continue;
            }
        }
        if out.contains(&o.raw) {
            out = out.replacen(&o.raw, &n.raw, 1);
        }
    }
    out
}

// ─── 단위 테스트 (PLAN §6 W1 완료 판정) ──────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    const AI_TIDY_CASES_JSON: &str = include_str!("../../../specs/brain/ai-tidy-cases.json");

    fn test_vocab() -> (Vec<String>, Vec<String>) {
        let v: serde_json::Value =
            serde_json::from_str(AI_TIDY_CASES_JSON).expect("parse ai-tidy-cases.json");
        let folders = v["vocab"]["folders"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_str().unwrap().to_string())
            .collect();
        let notes = v["vocab"]["notes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_str().unwrap().to_string())
            .collect();
        (folders, notes)
    }

    #[test]
    fn lexicons_load_for_all_locales() {
        for loc in ["ko", "en", "fr"] {
            let lex = lexicon(loc);
            assert_eq!(lex.locale, loc);
            assert_eq!(lex.verbs.len(), 10, "all 10 catalog verbs must exist in {loc}");
            assert_eq!(lex.question_presets.max_questions_per_check, 3);
            assert!(lex.question_presets.always_show_same_folder_in_dest);
            assert_eq!(lex.question_presets.items.len(), 13);
        }
    }

    #[test]
    fn korean_josa_helpers_respect_batchim_and_rieul() {
        assert!(has_batchim("회의록"));
        assert!(!has_batchim("위키"));
        assert!(has_rieul_batchim("마을"));
        assert!(!has_rieul_batchim("기록"));

        assert_eq!(attach_josa("회의록", "을/를"), "회의록을");
        assert_eq!(attach_josa("위키", "을/를"), "위키를");
        assert_eq!(attach_josa("기록", "으로/로"), "기록으로");
        assert_eq!(attach_josa("위키", "으로/로"), "위키로");
        assert_eq!(attach_josa("파일", "으로/로"), "파일로");
        assert_eq!(attach_josa("정돈", "이/가"), "정돈이");
        assert_eq!(attach_josa("노트", "이/가"), "노트가");
    }

    #[derive(Debug)]
    struct ExpectedStep {
        line: &'static str,
        subject_kind: Option<&'static str>,
        subject_name: Option<&'static str>,
        scope_mode: Option<&'static str>,
        guide: Option<&'static str>,
        instruction: Option<&'static str>,
        verb_id: Option<&'static str>,
        verb_ending: Option<&'static str>,
        ambiguous_synonym: bool,
        extra_verb_ids: &'static [&'static str],
        ambiguous_verb: Option<&'static str>,
        dest_kind: Option<&'static str>,
        dest_name: Option<&'static str>,
        holes: &'static [&'static str],
        unknown: &'static [&'static str],
        vague_words: &'static [&'static str],
        mixed_when: Option<&'static str>,
        mixed_notify: Option<&'static str>,
    }

    #[derive(Debug)]
    struct ExpectedWhen {
        line: &'static str,
        trigger_kind: Option<&'static str>,
        freq: Option<&'static str>,
        days: &'static [&'static str],
        month_day: Option<u32>,
        time: Option<&'static str>,
        delay_min: Option<u32>,
        after_action: Option<&'static str>,
        assumed_words: &'static [&'static str],
        unknown: &'static [&'static str],
    }

    #[derive(Debug)]
    struct ExpectedNotify {
        line: &'static str,
        channel: Option<&'static str>,
        hint: Option<&'static str>,
        unknown: &'static [&'static str],
    }

    /// W1 완료 기준: `specs/brain/ai-tidy-cases.json` 의 모든 사례 입력·출력·보기 줄에 대해
    /// 기대 구조를 명시적으로 대조하고, 파일 내 누락된 줄이 0개임을 검증한다.
    #[test]
    fn ai_tidy_cases_all_lines_match_expected_parse_structures() {
        let (folders, notes) = test_vocab();

        let expected_whens: &[ExpectedWhen] = &[
            ExpectedWhen {
                line: "",
                trigger_kind: None,
                freq: None,
                days: &[],
                month_day: None,
                time: None,
                delay_min: None,
                after_action: None,
                assumed_words: &[],
                unknown: &[],
            },
            ExpectedWhen {
                line: "평일 09:00",
                trigger_kind: Some("repeat"),
                freq: Some("weekday"),
                days: &[],
                month_day: None,
                time: Some("09:00"),
                delay_min: None,
                after_action: None,
                assumed_words: &[],
                unknown: &[],
            },
            ExpectedWhen {
                line: "새 노트가 오면 10분 뒤",
                trigger_kind: Some("arrive"),
                freq: None,
                days: &[],
                month_day: None,
                time: None,
                delay_min: Some(10),
                after_action: None,
                assumed_words: &[],
                unknown: &[],
            },
            ExpectedWhen {
                line: "매일 새벽 3시",
                trigger_kind: Some("repeat"),
                freq: Some("daily"),
                days: &[],
                month_day: None,
                time: Some("03:00"),
                delay_min: None,
                after_action: None,
                assumed_words: &[],
                unknown: &[],
            },
            ExpectedWhen {
                line: "매주 월 새벽 3시",
                trigger_kind: Some("repeat"),
                freq: Some("weekly"),
                days: &["mon"],
                month_day: None,
                time: Some("03:00"),
                delay_min: None,
                after_action: None,
                assumed_words: &[],
                unknown: &[],
            },
            ExpectedWhen {
                line: "매월 1일 09:00",
                trigger_kind: Some("repeat"),
                freq: Some("monthly"),
                days: &[],
                month_day: Some(1),
                time: Some("09:00"),
                delay_min: None,
                after_action: None,
                assumed_words: &[],
                unknown: &[],
            },
            ExpectedWhen {
                line: "「정돈」이 끝나면",
                trigger_kind: Some("after"),
                freq: None,
                days: &[],
                month_day: None,
                time: None,
                delay_min: None,
                after_action: Some("정돈"),
                assumed_words: &[],
                unknown: &[],
            },
            ExpectedWhen {
                line: "매일 09:00",
                trigger_kind: Some("repeat"),
                freq: Some("daily"),
                days: &[],
                month_day: None,
                time: Some("09:00"),
                delay_min: None,
                after_action: None,
                assumed_words: &[],
                unknown: &[],
            },
            ExpectedWhen {
                line: "매주 금 18:00",
                trigger_kind: Some("repeat"),
                freq: Some("weekly"),
                days: &["fri"],
                month_day: None,
                time: Some("18:00"),
                delay_min: None,
                after_action: None,
                assumed_words: &[],
                unknown: &[],
            },
            ExpectedWhen {
                line: "언젠가",
                trigger_kind: None,
                freq: None,
                days: &[],
                month_day: None,
                time: None,
                delay_min: None,
                after_action: None,
                assumed_words: &[],
                unknown: &["언젠가"],
            },
            ExpectedWhen {
                line: "매일 저녁",
                trigger_kind: Some("repeat"),
                freq: Some("daily"),
                days: &[],
                month_day: None,
                time: Some("18:00"),
                delay_min: None,
                after_action: None,
                assumed_words: &["저녁"],
                unknown: &[],
            },
            ExpectedWhen {
                line: "매일 18:00",
                trigger_kind: Some("repeat"),
                freq: Some("daily"),
                days: &[],
                month_day: None,
                time: Some("18:00"),
                delay_min: None,
                after_action: None,
                assumed_words: &[],
                unknown: &[],
            },
            ExpectedWhen {
                line: "새 노트가 오면",
                trigger_kind: Some("arrive"),
                freq: None,
                days: &[],
                month_day: None,
                time: None,
                delay_min: None,
                after_action: None,
                assumed_words: &[],
                unknown: &[],
            },
            ExpectedWhen {
                line: "매월 1일 03:00",
                trigger_kind: Some("repeat"),
                freq: Some("monthly"),
                days: &[],
                month_day: Some(1),
                time: Some("03:00"),
                delay_min: None,
                after_action: None,
                assumed_words: &[],
                unknown: &[],
            },
        ];

        let expected_notifys: &[ExpectedNotify] = &[
            ExpectedNotify {
                line: "",
                channel: None,
                hint: None,
                unknown: &[],
            },
            ExpectedNotify {
                line: "챗에",
                channel: Some("chat"),
                hint: None,
                unknown: &[],
            },
            ExpectedNotify {
                line: "실행이 끝나면 챗에",
                channel: Some("chat"),
                hint: None,
                unknown: &[],
            },
            ExpectedNotify {
                line: "하루 보고서에 모아서",
                channel: Some("report"),
                hint: None,
                unknown: &[],
            },
            ExpectedNotify {
                line: "카톡",
                channel: None,
                hint: Some("챗"),
                unknown: &["카톡"],
            },
            ExpectedNotify {
                line: "알리지 않음",
                channel: Some("silent"),
                hint: None,
                unknown: &[],
            },
        ];

        let expected_steps: &[ExpectedStep] = &[
            // 1. split-one-sentence
            ExpectedStep {
                line: "평일 아침마다 회의록 폴더에 새로 들어온 거 요약하고 프로젝트별로 태그 달아서 위키에 정리해줘, 카톡으로 알려줘",
                subject_kind: Some("folder"),
                subject_name: Some("회의록"),
                scope_mode: Some("new"),
                guide: None,
                instruction: None,
                verb_id: Some("summarize"),
                verb_ending: Some("connective"),
                ambiguous_synonym: false,
                extra_verb_ids: &["meta", "wiki_update"],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: Some("평일 아침마다"),
                mixed_notify: Some("카톡으로 알려줘"),
            },
            ExpectedStep {
                line: "회의록 폴더에 새로 온 노트를 요약해 ‹폴더›에 둔다",
                subject_kind: Some("folder"),
                subject_name: Some("회의록"),
                scope_mode: Some("new"),
                guide: None,
                instruction: None,
                verb_id: Some("summarize"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: Some("hole"),
                dest_name: Some("‹폴더›"),
                holes: &["‹폴더›"],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "이전 결과에 프로젝트 이름으로 태그를 단다",
                subject_kind: Some("prev"),
                subject_name: None,
                scope_mode: None,
                guide: None,
                instruction: Some("프로젝트 이름으로"),
                verb_id: Some("meta"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "이전 결과로 주제 노트를 업데이트한다",
                subject_kind: Some("prev"),
                subject_name: None,
                scope_mode: None,
                guide: None,
                instruction: None,
                verb_id: Some("wiki_update"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "회의록 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다",
                subject_kind: Some("folder"),
                subject_name: Some("회의록"),
                scope_mode: Some("new"),
                guide: None,
                instruction: None,
                verb_id: Some("summarize"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: Some("folder"),
                dest_name: Some("기록"),
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "회의록 폴더에 새로 온 노트를 요약해 자료 폴더에 둔다",
                subject_kind: Some("folder"),
                subject_name: Some("회의록"),
                scope_mode: Some("new"),
                guide: None,
                instruction: None,
                verb_id: Some("summarize"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: Some("folder"),
                dest_name: Some("자료"),
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "회의록 폴더에 새로 온 노트를 요약해 그 자리에 둔다",
                subject_kind: Some("folder"),
                subject_name: Some("회의록"),
                scope_mode: Some("new"),
                guide: None,
                instruction: None,
                verb_id: Some("summarize"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: Some("same_place"),
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "이전 결과로 「위키 쓰는 법」대로 주제 노트를 업데이트한다",
                subject_kind: Some("prev"),
                subject_name: None,
                scope_mode: None,
                guide: Some("위키 쓰는 법"),
                instruction: None,
                verb_id: Some("wiki_update"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            // 2. already-clean
            ExpectedStep {
                line: "회의록 폴더에 새로 온 노트를 「요약 지침」대로 결정사항과 할 일만 요약해 기록 폴더에 둔다",
                subject_kind: Some("folder"),
                subject_name: Some("회의록"),
                scope_mode: Some("new"),
                guide: Some("요약 지침"),
                instruction: Some("결정사항과 할 일만"),
                verb_id: Some("summarize"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: Some("folder"),
                dest_name: Some("기록"),
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            // 3. token-ask-not-fix
            ExpectedStep {
                line: "받은편지 폴더에 새로 온 노트를 분류해 자료 폴더로 옮긴다",
                subject_kind: Some("folder"),
                subject_name: Some("받은편지"),
                scope_mode: Some("new"),
                guide: None,
                instruction: None,
                verb_id: Some("tidy"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: Some("folder"),
                dest_name: Some("자료"),
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "위키 폴더를 점검한다",
                subject_kind: Some("folder"),
                subject_name: Some("위키"),
                scope_mode: Some("all"),
                guide: None,
                instruction: None,
                verb_id: Some("lint"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "위키 폴더에서 바뀐 노트를 점검한다",
                subject_kind: Some("folder"),
                subject_name: Some("위키"),
                scope_mode: Some("changed"),
                guide: None,
                instruction: None,
                verb_id: Some("lint"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            // 4. loop-ask-dest
            ExpectedStep {
                line: "기록 폴더를 보고서로 묶어 기록 폴더에 둔다",
                subject_kind: Some("folder"),
                subject_name: Some("기록"),
                scope_mode: Some("all"),
                guide: None,
                instruction: None,
                verb_id: Some("report"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: Some("folder"),
                dest_name: Some("기록"),
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "기록 폴더를 보고서로 묶어 ‹폴더›에 둔다",
                subject_kind: Some("folder"),
                subject_name: Some("기록"),
                scope_mode: Some("all"),
                guide: None,
                instruction: None,
                verb_id: Some("report"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: Some("hole"),
                dest_name: Some("‹폴더›"),
                holes: &["‹폴더›"],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "기록 폴더를 보고서로 묶어 자료 폴더에 둔다",
                subject_kind: Some("folder"),
                subject_name: Some("기록"),
                scope_mode: Some("all"),
                guide: None,
                instruction: None,
                verb_id: Some("report"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: Some("folder"),
                dest_name: Some("자료"),
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "기록 폴더를 보고서로 묶어 위키 폴더에 둔다",
                subject_kind: Some("folder"),
                subject_name: Some("기록"),
                scope_mode: Some("all"),
                guide: None,
                instruction: None,
                verb_id: Some("report"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: Some("folder"),
                dest_name: Some("위키"),
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            // 5. vague-end
            ExpectedStep {
                line: "기록 폴더에서 바뀐 노트로 「위키 쓰는 법」대로 완벽하게 될 때까지 주제 노트를 업데이트한다",
                subject_kind: Some("folder"),
                subject_name: Some("기록"),
                scope_mode: Some("changed"),
                guide: Some("위키 쓰는 법"),
                instruction: Some("완벽하게 될 때까지"),
                verb_id: Some("wiki_update"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &["완벽하게", "될 때까지"],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "기록 폴더에서 바뀐 노트로 「위키 쓰는 법」대로 주제 노트를 업데이트한다",
                subject_kind: Some("folder"),
                subject_name: Some("기록"),
                scope_mode: Some("changed"),
                guide: Some("위키 쓰는 법"),
                instruction: None,
                verb_id: Some("wiki_update"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            // 6. drop-redundant
            ExpectedStep {
                line: "이전 결과를 기록 폴더로 옮긴다",
                subject_kind: Some("prev"),
                subject_name: None,
                scope_mode: None,
                guide: None,
                instruction: None,
                verb_id: Some("move"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: Some("folder"),
                dest_name: Some("기록"),
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            // 7. unknown-folder-ask
            ExpectedStep {
                line: "회의 폴더를 요약해 기록 폴더에 둔다",
                subject_kind: None,
                subject_name: None,
                scope_mode: None,
                guide: None,
                instruction: None,
                verb_id: Some("summarize"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: Some("folder"),
                dest_name: Some("기록"),
                holes: &[],
                unknown: &["회의 폴더를"],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "‹폴더›를 요약해 기록 폴더에 둔다",
                subject_kind: Some("hole"),
                subject_name: Some("‹폴더›"),
                scope_mode: None,
                guide: None,
                instruction: None,
                verb_id: Some("summarize"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: Some("folder"),
                dest_name: Some("기록"),
                holes: &["‹폴더›"],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "회의록 폴더를 요약해 기록 폴더에 둔다",
                subject_kind: Some("folder"),
                subject_name: Some("회의록"),
                scope_mode: Some("all"),
                guide: None,
                instruction: None,
                verb_id: Some("summarize"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: Some("folder"),
                dest_name: Some("기록"),
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            // 8. cannot-read
            ExpectedStep {
                line: "asdf 해줘",
                subject_kind: None,
                subject_name: None,
                scope_mode: None,
                guide: None,
                instruction: None,
                verb_id: None,
                verb_ending: None,
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &["asdf 해줘"],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            // 9. endings-and-synonyms
            ExpectedStep {
                line: "자료 폴더에 새로 들어온 거 세 줄로 요약해서 기록에 넣고 주제별로 태그 붙여 줘",
                subject_kind: Some("folder"),
                subject_name: Some("자료"),
                scope_mode: Some("new"),
                guide: None,
                instruction: Some("세 줄로"),
                verb_id: Some("summarize"),
                verb_ending: Some("connective"),
                ambiguous_synonym: false,
                extra_verb_ids: &["meta"],
                ambiguous_verb: None,
                dest_kind: Some("folder"),
                dest_name: Some("기록"),
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "자료 폴더에 새로 온 노트를 세 줄로 요약해 기록 폴더에 둔다",
                subject_kind: Some("folder"),
                subject_name: Some("자료"),
                scope_mode: Some("new"),
                guide: None,
                instruction: Some("세 줄로"),
                verb_id: Some("summarize"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: Some("folder"),
                dest_name: Some("기록"),
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "이전 결과에 주제로 태그를 단다",
                subject_kind: Some("prev"),
                subject_name: None,
                scope_mode: None,
                guide: None,
                instruction: Some("주제로"),
                verb_id: Some("meta"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            // 10. wiki-verb-synonym
            ExpectedStep {
                line: "자료 폴더에 바뀐 노트를 위키에 정리해줘",
                subject_kind: Some("folder"),
                subject_name: Some("자료"),
                scope_mode: Some("changed"),
                guide: None,
                instruction: None,
                verb_id: Some("wiki_update"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: true,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "자료 폴더에 바뀐 노트를 「위키 쓰는 법」대로 위키에 정리해줘",
                subject_kind: Some("folder"),
                subject_name: Some("자료"),
                scope_mode: Some("changed"),
                guide: Some("위키 쓰는 법"),
                instruction: None,
                verb_id: Some("wiki_update"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: true,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            // 11. topic-append-synonym
            ExpectedStep {
                line: "기록 폴더에 새로 온 노트를 주제 노트에 덧붙인다",
                subject_kind: Some("folder"),
                subject_name: Some("기록"),
                scope_mode: Some("new"),
                guide: None,
                instruction: None,
                verb_id: Some("wiki_add"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            // 12. topic-rewrite-synonym
            ExpectedStep {
                line: "위키 폴더를 「위키 쓰는 법」대로 처음부터 다시 정리해",
                subject_kind: Some("folder"),
                subject_name: Some("위키"),
                scope_mode: Some("all"),
                guide: Some("위키 쓰는 법"),
                instruction: None,
                verb_id: Some("wiki_rewrite"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "기록 폴더로 「위키 쓰는 법」대로 주제 노트를 새로 정리한다",
                subject_kind: Some("folder"),
                subject_name: Some("기록"),
                scope_mode: Some("all"),
                guide: Some("위키 쓰는 법"),
                instruction: None,
                verb_id: Some("wiki_rewrite"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "위키 폴더로 「위키 쓰는 법」대로 주제 노트를 새로 정리한다",
                subject_kind: Some("folder"),
                subject_name: Some("위키"),
                scope_mode: Some("all"),
                guide: Some("위키 쓰는 법"),
                instruction: None,
                verb_id: Some("wiki_rewrite"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "자료 폴더로 「위키 쓰는 법」대로 주제 노트를 새로 정리한다",
                subject_kind: Some("folder"),
                subject_name: Some("자료"),
                scope_mode: Some("all"),
                guide: Some("위키 쓰는 법"),
                instruction: None,
                verb_id: Some("wiki_rewrite"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "주제 노트를 「위키 쓰는 법」대로 새로 정리한다",
                subject_kind: None,
                subject_name: None,
                scope_mode: None,
                guide: Some("위키 쓰는 법"),
                instruction: None,
                verb_id: Some("wiki_rewrite"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            // 13. ambiguous-verb-ask
            ExpectedStep {
                line: "회의록 폴더에 새로 온 노트를 정리해줘",
                subject_kind: Some("folder"),
                subject_name: Some("회의록"),
                scope_mode: Some("new"),
                guide: None,
                instruction: None,
                verb_id: None,
                verb_ending: None,
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: Some("정리해줘"),
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "회의록 폴더에 새로 온 노트를 분류해 ‹폴더›로 옮긴다",
                subject_kind: Some("folder"),
                subject_name: Some("회의록"),
                scope_mode: Some("new"),
                guide: None,
                instruction: None,
                verb_id: Some("tidy"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: Some("hole"),
                dest_name: Some("‹폴더›"),
                holes: &["‹폴더›"],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            ExpectedStep {
                line: "회의록 폴더에 새로 온 노트로 주제 노트를 업데이트한다",
                subject_kind: Some("folder"),
                subject_name: Some("회의록"),
                scope_mode: Some("new"),
                guide: None,
                instruction: None,
                verb_id: Some("wiki_update"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: None,
                dest_name: None,
                holes: &[],
                unknown: &[],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
            // 14. verified-unknown-kept
            ExpectedStep {
                line: "회의록 폴더에 새로 온 노트를 요약해 기록 폴더에 날짜순으로 둔다",
                subject_kind: Some("folder"),
                subject_name: Some("회의록"),
                scope_mode: Some("new"),
                guide: None,
                instruction: None,
                verb_id: Some("summarize"),
                verb_ending: Some("terminal"),
                ambiguous_synonym: false,
                extra_verb_ids: &[],
                ambiguous_verb: None,
                dest_kind: Some("folder"),
                dest_name: Some("기록"),
                holes: &[],
                unknown: &["날짜순으로"],
                vague_words: &[],
                mixed_when: None,
                mixed_notify: None,
            },
        ];

        // 1) 모든 기대 when 구조 검증
        let mut verified_when_lines = HashSet::new();
        for exp in expected_whens {
            let res = parse_line("when", exp.line, &folders, &notes, "ko");
            let w = res.when.expect("when parse present");
            assert_eq!(w.trigger_kind.as_deref(), exp.trigger_kind, "when line: {}", exp.line);
            assert_eq!(w.freq.as_deref(), exp.freq, "when line: {}", exp.line);
            assert_eq!(w.days, exp.days, "when line: {}", exp.line);
            assert_eq!(w.month_day, exp.month_day, "when line: {}", exp.line);
            assert_eq!(w.time.as_deref(), exp.time, "when line: {}", exp.line);
            assert_eq!(w.delay_min, exp.delay_min, "when line: {}", exp.line);
            assert_eq!(w.after_action.as_deref(), exp.after_action, "when line: {}", exp.line);
            let assumed_words: Vec<&str> = w.assumed.iter().map(|a| a.word.as_str()).collect();
            assert_eq!(assumed_words, exp.assumed_words, "when line: {}", exp.line);
            assert_eq!(w.unknown, exp.unknown, "when line: {}", exp.line);
            verified_when_lines.insert(exp.line.to_string());
        }

        // 2) 모든 기대 notify 구조 검증
        let mut verified_notify_lines = HashSet::new();
        for exp in expected_notifys {
            let res = parse_line("notify", exp.line, &folders, &notes, "ko");
            let n = res.notify.expect("notify parse present");
            assert_eq!(n.channel.as_deref(), exp.channel, "notify line: {}", exp.line);
            assert_eq!(n.hint.as_deref(), exp.hint, "notify line: {}", exp.line);
            assert_eq!(n.unknown, exp.unknown, "notify line: {}", exp.line);
            verified_notify_lines.insert(exp.line.to_string());
        }

        // 3) 모든 기대 step 구조 검증
        let mut verified_step_lines = HashSet::new();
        for exp in expected_steps {
            let res = parse_line("step", exp.line, &folders, &notes, "ko");
            let s = res.step.expect("step parse present");
            assert_eq!(
                s.subject.as_ref().map(|x| x.kind.as_str()),
                exp.subject_kind,
                "step subject_kind for: {}",
                exp.line
            );
            assert_eq!(
                s.subject.as_ref().and_then(|x| x.name.as_deref()),
                exp.subject_name,
                "step subject_name for: {}",
                exp.line
            );
            assert_eq!(
                s.scope_mode.as_deref(),
                exp.scope_mode,
                "step scope_mode for: {}",
                exp.line
            );
            assert_eq!(s.guide.as_deref(), exp.guide, "step guide for: {}", exp.line);
            assert_eq!(
                s.instruction.as_deref(),
                exp.instruction,
                "step instruction for: {}",
                exp.line
            );
            assert_eq!(
                s.verb.as_ref().map(|v| v.id.as_str()),
                exp.verb_id,
                "step verb_id for: {}",
                exp.line
            );
            assert_eq!(
                s.verb.as_ref().map(|v| v.ending.as_str()),
                exp.verb_ending,
                "step verb_ending for: {}",
                exp.line
            );
            if let Some(ref v) = s.verb {
                assert_eq!(
                    v.ambiguous_synonym, exp.ambiguous_synonym,
                    "step ambiguous_synonym for: {}",
                    exp.line
                );
            }
            let extra_ids: Vec<&str> = s.extra_verbs.iter().map(|v| v.id.as_str()).collect();
            assert_eq!(extra_ids, exp.extra_verb_ids, "step extra_verbs for: {}", exp.line);
            assert_eq!(
                s.ambiguous_verb.as_deref(),
                exp.ambiguous_verb,
                "step ambiguous_verb for: {}",
                exp.line
            );
            assert_eq!(
                s.dest.as_ref().map(|d| d.kind.as_str()),
                exp.dest_kind,
                "step dest_kind for: {}",
                exp.line
            );
            assert_eq!(
                s.dest.as_ref().and_then(|d| d.name.as_deref()),
                exp.dest_name,
                "step dest_name for: {}",
                exp.line
            );
            assert_eq!(s.holes, exp.holes, "step holes for: {}", exp.line);
            assert_eq!(s.unknown, exp.unknown, "step unknown for: {}", exp.line);
            assert_eq!(s.vague_words, exp.vague_words, "step vague_words for: {}", exp.line);
            assert_eq!(
                s.mixed_when.as_deref(),
                exp.mixed_when,
                "step mixed_when for: {}",
                exp.line
            );
            assert_eq!(
                s.mixed_notify.as_deref(),
                exp.mixed_notify,
                "step mixed_notify for: {}",
                exp.line
            );
            verified_step_lines.insert(exp.line.to_string());
        }

        // 4) `specs/brain/ai-tidy-cases.json` 안의 모든 줄이 위 기대 구조 표에 빠짐없이 들어 있는지 전수 확인
        let doc: serde_json::Value =
            serde_json::from_str(AI_TIDY_CASES_JSON).expect("parse ai-tidy-cases.json");
        let cases = doc["cases"].as_array().expect("cases array");
        assert_eq!(cases.len(), 14, "all 14 cases in ai-tidy-cases.json must be checked");

        for c in cases {
            let cid = c["id"].as_str().unwrap();
            for section in ["input", "output"] {
                let sec = &c[section];
                let w_str = sec["when"].as_str().unwrap();
                assert!(
                    verified_when_lines.contains(w_str),
                    "case '{cid}' {section}.when not in expected_whens: '{w_str}'"
                );
                let n_str = sec["notify"].as_str().unwrap();
                assert!(
                    verified_notify_lines.contains(n_str),
                    "case '{cid}' {section}.notify not in expected_notifys: '{n_str}'"
                );
                for st in sec["steps"].as_array().unwrap() {
                    let st_str = st.as_str().unwrap();
                    assert!(
                        verified_step_lines.contains(st_str),
                        "case '{cid}' {section}.steps line not in expected_steps: '{st_str}'"
                    );
                }
            }
            if let Some(qs) = c["output"]["questions"].as_array() {
                for q in qs {
                    if let Some(opts) = q["options"].as_array() {
                        for opt in opts {
                            let Some(txt) = opt["text"].as_str() else {
                                continue;
                            };
                            let line_target = opt["line"].as_str().unwrap_or("0");
                            match line_target {
                                "t" => assert!(
                                    verified_when_lines.contains(txt),
                                    "case '{cid}' option when line not in expected_whens: '{txt}'"
                                ),
                                "n" => assert!(
                                    verified_notify_lines.contains(txt),
                                    "case '{cid}' option notify line not in expected_notifys: '{txt}'"
                                ),
                                _ => assert!(
                                    verified_step_lines.contains(txt),
                                    "case '{cid}' option step line not in expected_steps: '{txt}'"
                                ),
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn adverb_inside_verb_phrase_does_not_break_verb_recognition() {
        // PLAN §1.1: "위키로 완벽하게 가꾼다" — 부사는 지시 내용으로 넘기고 동사구를 끊지 않는다.
        let (folders, notes) = test_vocab();
        let res = parse_line(
            "step",
            "회의록 폴더에 새로 온 노트를 위키로 완벽하게 가꾼다",
            &folders,
            &notes,
            "ko",
        );
        let s = res.step.unwrap();
        assert_eq!(s.subject.as_ref().unwrap().name.as_deref(), Some("회의록"));
        assert_eq!(s.scope_mode.as_deref(), Some("new"));
        assert_eq!(s.instruction.as_deref(), Some("완벽하게"));
        assert_eq!(s.vague_words, vec!["완벽하게".to_string()]);
        let v = s.verb.expect("wiki_update verb must be recognized across adverb");
        assert_eq!(v.id, "wiki_update");
        assert_eq!(v.kind, "wiki");
        assert_eq!(v.wiki_mode.as_deref(), Some("update"));
        assert_eq!(v.word, "위키로 … 가꾼다");
        assert!(s.unknown.is_empty());
    }

    #[test]
    fn particle_allomorphs_and_guide_validation_work() {
        let (folders, notes) = test_vocab();

        // 틀린 조사 이형태("회의록 폴더을", "기록 폴더로 둔다")를 써도 문제로 잡지 않고 해석한다 (§1.1)
        let res = parse_line(
            "step",
            "회의록 폴더을 요약해줘",
            &folders,
            &notes,
            "ko",
        );
        let s = res.step.unwrap();
        assert_eq!(s.subject.as_ref().unwrap().name.as_deref(), Some("회의록"));
        assert_eq!(s.verb.as_ref().unwrap().id, "summarize");
        assert!(s.unknown.is_empty());

        // 지침 자리에 폴더 이름을 쓰면 guide_is_folder = true (§3 "지침이 폴더")
        let res_folder_guide = parse_line(
            "step",
            "회의록 폴더에 새로 온 노트를 「규칙」대로 요약해 기록 폴더에 둔다",
            &folders,
            &notes,
            "ko",
        );
        let sg = res_folder_guide.step.unwrap();
        assert_eq!(sg.guide.as_deref(), Some("규칙"));
        assert!(sg.guide_is_folder);
    }

    #[test]
    fn shape_signature_and_numeric_patching_work_without_reparsing() {
        assert_eq!(
            shape_signature("when", "매일 아침 9시에"),
            shape_signature("when", "매일 아침 14시에")
        );
        assert_eq!(
            shape_signature("step", "「회의」 폴더의 노트를 3줄로 요약해서 「기록」에 둔다"),
            shape_signature("step", "「회의」 폴더의 노트를 5줄로 요약해서 「기록」에 둔다")
        );
        assert_ne!(
            shape_signature("step", "「2025 회의」 폴더의 노트를 요약해서 「기록」에 둔다"),
            shape_signature("step", "「2026 회의」 폴더의 노트를 요약해서 「기록」에 둔다"),
            "폴더 이름 안 숫자가 바뀌면 서명도 달라진다"
        );

        let mut tr = serde_json::json!({
            "rrule": "FREQ=MONTHLY;BYMONTHDAY=1",
            "start": "2026-11-01",
            "time": "09:00",
            "trigger_text": "매달 1일 9:00에"
        });
        patch_when_trigger_numbers(&mut tr, "매달 1일 9:00에", "매달 15일 14:30에").unwrap();
        assert_eq!(tr["time"], "14:30");
        assert_eq!(tr["rrule"], "FREQ=MONTHLY;BYMONTHDAY=15");
        assert_eq!(tr["trigger_text"], "매달 15일 14:30에");

        let mut arr = serde_json::json!({
            "settle_min": 10,
            "trigger_text": "새 노트가 들어온 지 10분 뒤"
        });
        patch_when_trigger_numbers(&mut arr, "새 노트가 들어온 지 10분 뒤", "새 노트가 들어온 지 30분 뒤").unwrap();
        assert_eq!(arr["settle_min"], 30);

        let patched = patch_step_instruction_numbers(
            "「회의」 폴더의 노트를 3줄로 요약해서 「기록」에 둔다",
            "「회의」 폴더의 노트를 5줄로 요약해서 「기록」에 둔다",
            "3줄로 요약",
        );
        assert_eq!(patched, "5줄로 요약");
    }

    fn step_conds(line: &str) -> (StepParse, Vec<(String, String)>) {
        let (folders, notes) = test_vocab();
        let r = parse_line("step", line, &folders, &notes, "ko");
        let segs = r.segments.iter().map(|s| (s.kind.clone(), s.text.clone())).collect();
        (r.step.unwrap(), segs)
    }

    /// 손으로 친 알림 글과 엔진에 없는 토스트(힌트만). 화면 알림 라벨(roles.notify_s_*, ko·en·fr) → 채널 왕복은 `ui_lines_tests`(화면 글 픽스처)가 지킨다.
    #[test]
    fn notify_free_text_and_toast_hint() {
        for (text, ch) in [("챗에 알린다", Some("chat")), ("하루 보고서에 모은다", Some("report")), ("토스트로 알린다", None)] {
            let p = parse_line("notify", text, &[], &[], "ko");
            assert_eq!(p.notify.as_ref().and_then(|n| n.channel.as_deref()), ch, "{text}");
        }
        assert_eq!(parse_line("notify", "토스트로 알린다", &[], &[], "ko").notify.and_then(|n| n.hint).as_deref(), Some("챗"));
    }

    /// "이름 폴더" 로 줄이 끝나도 폴더 낱말이다(@ 로 고른 직후) — 폴더 낱말 없는 이름만은 여전히 아니다.
    #[test]
    fn a_line_ending_in_name_and_folder_word_is_a_folder() {
        let (folders, notes) = test_vocab();
        let name = folders[0].clone();
        let r = parse_line("step", &format!("{name} 폴더"), &folders, &notes, "ko");
        assert!(r.segments.iter().any(|s| s.kind == "folder" && s.text == format!("{name} 폴더")), "{:?}", r.segments);
        let bare = parse_line("step", &name, &folders, &notes, "ko");
        assert!(!bare.segments.iter().any(|s| s.kind == "folder"), "{:?}", bare.segments);
    }

    /// 대상 조건 — 조건 종류(field)마다 화면 문장(`roles.cs_*`)과 유사형이 `scope.conds` 한 줄로 읽힌다.
    #[test]
    fn cond_phrases_parse_to_scope_conds_for_every_field() {
        use serde_json::json;
        let cases: &[(&str, serde_json::Value)] = &[
            ("만든 날 7일 넘게 지난", json!({"field":"created","op":"before","n":7,"unit":"day","from":"today"})),
            ("고친 날이 2주 넘게 지난", json!({"field":"edited","op":"before","n":2,"unit":"week","from":"today"})),
            ("연 날 3달 안인", json!({"field":"opened","op":"within","n":3,"unit":"month","from":"today"})),
            ("고친 날 1개월 이내인", json!({"field":"edited","op":"within","n":1,"unit":"month","from":"today"})),
            ("노트 속 일정 날짜 1일 넘게 뒤인", json!({"field":"event","op":"after","n":1,"unit":"day","from":"today"})),
            ("만든 날 노트 속 일정 기준 3일 넘게 앞선", json!({"field":"created","op":"before","n":3,"unit":"day","from":"event"})),
            ("고친 날 만든 날 기준 7일 안인", json!({"field":"edited","op":"within","n":7,"unit":"day","from":"created"})),
            ("노트 속 일정 날짜 만든 날 기준 2주 넘게 뒤인", json!({"field":"event","op":"after","n":2,"unit":"week","from":"created"})),
            ("「급함」 태그가 있는", json!({"field":"tag","op":"has","value":"급함"})),
            ("「회의 메모」 태그가 붙은", json!({"field":"tag","op":"has","value":"회의 메모"})),
            ("「보관」 태그가 없는", json!({"field":"tag","op":"not","value":"보관"})),
            ("웹 클립인", json!({"field":"type","op":"is","value":"clip"})),
            ("음성 메모 아닌", json!({"field":"type","op":"not","value":"voice"})),
            ("이미지 노트가 아닌", json!({"field":"type","op":"not","value":"image"})),
            ("다른 노트가 링크하지 않은", json!({"field":"link_in","op":"none"})),
            ("다른 노트의 링크가 3개 이상 있는", json!({"field":"link_in","op":"atleast","n":3})),
            ("칸반이 「진행 중」인", json!({"field":"status","op":"is","value":"진행 중"})),
            ("칸반이 「완료」가 아닌", json!({"field":"status","op":"not","value":"완료"})),
            ("칸반이 「보류」이 아닌", json!({"field":"status","op":"not","value":"보류"})),
            ("즐겨찾기인", json!({"field":"favorite","op":"is"})),
            ("즐겨찾기가 아닌", json!({"field":"favorite","op":"not"})),
            ("제목에 「회의」가 들어간", json!({"field":"title","op":"has","value":"회의"})),
            ("제목에 「초안」이 없는", json!({"field":"title","op":"not","value":"초안"})),
            ("3줄보다 짧은", json!({"field":"length","op":"lt","n":3})),
            ("200줄보다 긴", json!({"field":"length","op":"gt","n":200})),
        ];
        for (phrase, want) in cases {
            let line = format!("회의록 폴더의 {phrase} 노트를 요약해서 기록 폴더에 둔다");
            let (st, segs) = step_conds(&line);
            assert_eq!(st.conds, vec![want.clone()], "{line}");
            assert!(segs.contains(&("cond".to_string(), phrase.to_string())), "{line}: {segs:?}");
            // 조건 문구가 대상·동사·결과 위치를 흔들지 않는다.
            assert_eq!(st.subject.as_ref().and_then(|s| s.name.as_deref()), Some("회의록"), "{line}");
            assert_eq!(st.verb.as_ref().map(|v| v.id.as_str()), Some("summarize"), "{line}");
            assert_eq!(st.dest.as_ref().and_then(|d| d.name.as_deref()), Some("기록"), "{line}");
            assert!(st.unknown.is_empty(), "{line}: {:?}", st.unknown);
            // 조건 문구는 지시 내용으로 새지 않는다.
            assert!(!st.instruction.clone().unwrap_or_default().contains(phrase), "{line}: {:?}", st.instruction);
        }
    }

    /// 단어집의 모든 틀(화면 문장 + 유사형)이 자리표를 채운 그대로 읽히고, 틀 키대로 field·op 가 나온다 — 틀을 늘려도 이 테스트가 지킨다.
    #[test]
    fn every_lexicon_cond_template_round_trips() {
        for loc in ["ko", "en", "fr"] {
            let lex = lexicon(loc);
            assert_eq!(lex.conds.patterns.len(), 20, "{loc}");
            for (key, tpls) in &lex.conds.patterns {
                for tpl in tpls {
                    let (field_key, ref_key) = ("edited", "event");
                    let filled = tpl
                        .replace("{{field}}", &lex.conds.fields[field_key][0])
                        .replace("{{ref}}", &lex.conds.refs[ref_key][0])
                        .replace("{{amount}}", &lex.conds.units["day"][0].replace("{{n}}", "5"))
                        .replace("{{n}}", "4")
                        .replace("{{value}}", "급함")
                        .replace("{{status}}", "진행")
                        .replace("{{what}}", &lex.conds.types["clip"][0]);
                    let (c, len) = match_one_cond(&filled, lex).unwrap_or_else(|| panic!("{loc} {key}: {filled}"));
                    assert_eq!(len, filled.len(), "{loc} {key}: {filled}");
                    let (head, op) = key.split_once('_').unwrap();
                    let field = match head {
                        "date" => field_key,
                        "link" => "link_in",
                        "fav" => "favorite",
                        "len" => "length",
                        h => h,
                    };
                    assert_eq!(c["field"], field, "{loc} {key}: {filled}");
                    assert_eq!(c["op"], op.trim_end_matches("_from"), "{loc} {key}: {filled}");
                    if key.ends_with("_from") {
                        assert_eq!(c["from"], ref_key, "{loc} {key}");
                    }
                }
            }
        }
    }

    /// 조건 여럿 = 그리고 — 화면이 잇는 " · ", 쉼표, 공백 어느 것으로 이어도 모두 읽는다. 범위 낱말은 조건 앞뒤 어디든.
    #[test]
    fn multiple_conds_and_scope_order() {
        use serde_json::json;
        let tag = json!({"field":"tag","op":"has","value":"급함"});
        let fav = json!({"field":"favorite","op":"not"});
        let old = json!({"field":"created","op":"before","n":7,"unit":"day","from":"today"});
        for sep in [" · ", ", ", " "] {
            let line = format!("회의록 폴더의 「급함」 태그가 있는{sep}즐겨찾기가 아닌{sep}만든 날 7일 넘게 지난 노트 전체를 기록 폴더로 옮긴다");
            let (st, segs) = step_conds(&line);
            assert_eq!(st.conds, vec![tag.clone(), fav.clone(), old.clone()], "{line}");
            assert_eq!(segs.iter().filter(|s| s.0 == "cond").count(), 3, "{line}");
            assert_eq!(st.verb.as_ref().map(|v| v.id.as_str()), Some("move"), "{line}");
            assert_eq!(st.dest.as_ref().and_then(|d| d.name.as_deref()), Some("기록"), "{line}");
        }
        for line in ["회의록 폴더에 새로 온 「급함」 태그가 있는 노트를 요약해", "회의록 폴더의 「급함」 태그가 있는 새로 온 노트를 요약해"] {
            let (st, _) = step_conds(line);
            assert_eq!(st.scope_mode.as_deref(), Some("new"), "{line}");
            assert_eq!(st.conds, vec![tag.clone()], "{line}");
            assert_eq!(st.verb.as_ref().map(|v| v.id.as_str()), Some("summarize"), "{line}");
        }
        // 대상 없이 줄 머리에 온 조건도 읽는다 · 노트 제목과 같은 「…」 이라도 뒤가 "태그가 …" 면 대상이 아니라 조건이다.
        let (st, _) = step_conds("「주간 회의」 태그가 있는 노트를 요약해");
        assert_eq!(st.subject, None);
        assert_eq!(st.conds, vec![json!({"field":"tag","op":"has","value":"주간 회의"})]);
    }

    /// 음성 — 조건처럼 보여도 틀에 안 맞거나 관문이 거부할 값이면 조건이 아니다(오늘처럼 지시 내용/모르는 말로 남는다).
    #[test]
    fn cond_like_words_outside_the_grammar_stay_unparsed() {
        for phrase in [
            "즐겨찾기인데",                       // 낱말 경계
            "7일 넘게 지난",                      // 날짜 대상(field) 없음 — 넘겨짚지 않는다
            "만든 날 0일 넘게 지난",              // n 범위 밖(1..=3650)
            "만든 날 9999일 넘게 지난",           // n 범위 밖
            "만든 날 만든 날 기준 7일 넘게 앞선", // 기준 = 대상
            "다른 노트의 링크가 0개 이상 있는",  // n 범위 밖
            "「」 태그가 있는",                   // 빈 값
            "동영상인",                           // 모르는 종류
            "중요한",                             // 조건 사전 밖 낱말
            "+ 조건",                             // 빈 조건 칩 자리표
        ] {
            let line = format!("회의록 폴더의 {phrase} 노트를 요약해서 기록 폴더에 둔다");
            let (st, segs) = step_conds(&line);
            assert!(st.conds.is_empty(), "{line}: {:?}", st.conds);
            assert!(segs.iter().all(|s| s.0 != "cond"), "{line}: {segs:?}");
        }
        // 조건 없는 줄은 예전과 같다.
        let (st, _) = step_conds("회의록 폴더에 새로 온 노트를 3줄로 요약해서 기록 폴더에 둔다");
        assert!(st.conds.is_empty());
    }
}
