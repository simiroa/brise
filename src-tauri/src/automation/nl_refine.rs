//! W4: 세컨드 브레인 자연어 액션 "AI 다듬기 + 질문 프리셋" (PLAN-2026-11-13 §4·§5·§9).
//!
//! - 입력 카드(`when`, `steps[]`, `notify`)를 §3 시스템 검사(`passed::inspect_nl_card`)에 먼저 통과시킨다.
//! - 기존 통과본(`passed::get`)과 `shape_signature` 가 같고 ● 오류가 0개이면 AI 를 호출하지 않고 `skipped_ai: true` 를 반환한다(§1.6·§9).
//! - AI 응답의 `when`, `steps[]`, `notify` 와 질문 프리셋이 만든 각 보기 `text` 를 모두 `nl_parser::parse_line` 으로 재검증하고,
//!   파서를 통과하지 못한 출력/보기는 `diag::warn` 으로 남긴 뒤 안전 폴백하거나 버린다.

use crate::automation::{nl_parser, nl_slots, verb_catalog};
use crate::error::{db as dberr, AppError, AppResult};
use crate::repo::ai::{self, redact, TextTransport};
use crate::repo::automation::decisions::{self, Decisions};
use crate::repo::automation::passed;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use parking_lot::Mutex;

const MAX_LINE_LEN: usize = 500;
const MAX_STEPS: usize = 20;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct RefineCardInput {
    pub workspace_id: String,
    #[serde(default)]
    pub group_id: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    pub when: String,
    pub steps: Vec<String>,
    pub notify: String,
    #[serde(default)]
    pub locale: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct RefineChange {
    pub kind: String,
    pub why: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct RefineOption {
    pub label: String,
    pub line: String,
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub loop_warning: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct RefineQuestion {
    pub kind: String,
    pub line: String,
    pub ask: String,
    #[serde(default)]
    pub candidates: Vec<String>,
    #[serde(rename = "default", skip_serializing_if = "Option::is_none")]
    pub default_idx: Option<usize>,
    pub options: Vec<RefineOption>,
    /// 이 질문이 저장을 막는 문제(●)에서 나왔다 — 답하기 전에는 통과본을 만들지 않는다(W4 R2). ○·모델 판단 질문은 false.
    #[serde(default)]
    pub blocking: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RefineCardResult {
    pub when: String,
    pub steps: Vec<String>,
    pub notify: String,
    pub changes: Vec<RefineChange>,
    pub questions: Vec<RefineQuestion>,
    pub note: String,
    pub skipped_ai: bool,
    /// AI 응답을 보존 검사(§5.1-4)가 거절해 원문을 그대로 돌려줬는가 — 화면이 "AI 제안을 받지 않았다" 한 줄을 띄운다.
    #[serde(default)]
    pub ai_rejected: bool,
    /// AI 가 필요한 카드인데 AI 를 못 불렀다(꺼짐·한도·시간 초과·오류) — 오류 코드. 코드 다듬기 결과와 질문은 그대로 실린다(W4 R1). 화면이 검사 칸에 ○ 한 줄.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_unavailable: Option<String>,
    pub system_problems: Vec<passed::NlSystemProblem>,
}

#[derive(Debug, Clone, Deserialize)]
struct RawQuestion {
    kind: String,
    #[serde(default = "default_line_zero")]
    line: String,
    #[serde(default)]
    candidates: Vec<String>,
    #[serde(rename = "default", default)]
    default_idx: Option<usize>,
    #[serde(default)]
    ask_tail: Option<String>,
}

fn default_line_zero() -> String {
    "0".to_string()
}

struct WorkspaceVocab {
    locale: String,
    folders: Vec<(String, String, Option<String>)>,
    folder_names: Vec<String>,
    note_titles: Vec<String>,
    folder_note_counts: HashMap<String, i64>,
}

fn resolve_locale(conn: &Connection, ws: &str, explicit: Option<&str>) -> String {
    if let Some(loc) = explicit.map(str::trim).filter(|s| !s.is_empty()) {
        return loc.to_string();
    }
    if let Ok(Some(Value::String(s))) = crate::repo::settings::notebook_setting_raw(conn, ws, "ui_lang") {
        return s;
    }
    if let Ok(Some(raw)) = conn
        .query_row("SELECT value FROM settings WHERE key='ui_lang'", [], |r| r.get::<_, String>(0))
        .optional()
    {
        if let Ok(Value::String(s)) = serde_json::from_str::<Value>(&raw) {
            return s;
        }
    }
    "ko".to_string()
}

fn load_workspace_vocab(conn: &Connection, ws: &str, locale_opt: Option<&str>) -> AppResult<WorkspaceVocab> {
    let locale = resolve_locale(conn, ws, locale_opt);
    let folders: Vec<(String, String, Option<String>)> = {
        let mut stmt = conn
            .prepare(concat!("SELECT id, name, auto_role FROM folders WHERE workspace_id=?1 AND ai_excluded=0 AND ", crate::repo::folders::not_excluded_by_parent!("", "ai_excluded"), " ORDER BY position, created_at"))
            .map_err(dberr)?;
        let rows = stmt
            .query_map([ws], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(dberr)?
            .collect::<Result<_, _>>()
            .map_err(dberr)?;
        rows
    };
    let folder_names = folders.iter().map(|(_, n, _)| n.clone()).collect();
    let note_titles: Vec<String> = {
        let mut stmt = conn
            .prepare(concat!(
                "SELECT n.title FROM notes n
                 JOIN folders f ON f.id=n.folder_id
                 WHERE f.workspace_id=?1 AND f.ai_excluded=0 AND ",
                crate::repo::folders::not_excluded_by_parent!("f.", "ai_excluded"),
                " AND n.deleted_at IS NULL AND n.archived_at IS NULL AND n.title != ''
                 ORDER BY n.updated_at DESC"
            ))
            .map_err(dberr)?;
        let rows = stmt
            .query_map([ws], |r| r.get::<_, String>(0))
            .map_err(dberr)?
            .collect::<Result<_, _>>()
            .map_err(dberr)?;
        rows
    };
    let folder_note_counts: HashMap<String, i64> = {
        let mut stmt = conn
            .prepare(concat!(
                "SELECT n.folder_id, COUNT(*) FROM notes n
                 JOIN folders f ON f.id=n.folder_id
                 WHERE f.workspace_id=?1 AND f.ai_excluded=0 AND ",
                crate::repo::folders::not_excluded_by_parent!("f.", "ai_excluded"),
                " AND n.deleted_at IS NULL AND n.archived_at IS NULL
                 GROUP BY n.folder_id"
            ))
            .map_err(dberr)?;
        let rows = stmt
            .query_map([ws], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
            .map_err(dberr)?
            .collect::<Result<_, _>>()
            .map_err(dberr)?;
        rows
    };
    Ok(WorkspaceVocab {
        locale,
        folders,
        folder_names,
        note_titles,
        folder_note_counts,
    })
}

/// §1.6 · §9: 기존 통과본의 `shape_signature` 와 지금 카드가 같으면 true.
fn signatures_match(old_def: &Value, when: &str, steps: &[String], notify: &str) -> bool {
    let cur_when_sig = (!when.trim().is_empty()).then(|| nl_parser::shape_signature("when", when));
    let old_when_sig = old_def.get("trigger_sig").and_then(Value::as_str).map(str::to_string);
    if cur_when_sig != old_when_sig {
        return false;
    }

    let Some(old_steps) = old_def.get("steps").and_then(Value::as_array) else {
        return false;
    };
    if old_steps.len() != steps.len() {
        return false;
    }
    for (old_step, line) in old_steps.iter().zip(steps.iter()) {
        let cur_sig = (!line.trim().is_empty()).then(|| nl_parser::shape_signature("step", line));
        let old_sig = old_step.get("sig").and_then(Value::as_str).map(str::to_string);
        if cur_sig != old_sig {
            return false;
        }
    }

    let cur_notify_sig = (!notify.trim().is_empty()).then(|| nl_parser::shape_signature("notify", notify));
    let old_notify_sig = old_steps
        .iter()
        .rev()
        .find_map(|s| s.get("notify_sig").and_then(Value::as_str))
        .map(str::to_string);
    cur_notify_sig == old_notify_sig
}

fn validate_input(input: &RefineCardInput) -> AppResult<()> {
    if input.workspace_id.trim().is_empty() {
        return Err(AppError::Validation("workspace_id is required".into()));
    }
    if input.steps.len() > MAX_STEPS {
        return Err(AppError::Validation(format!("at most {MAX_STEPS} steps are allowed")));
    }
    if input.when.chars().count() > MAX_LINE_LEN || input.notify.chars().count() > MAX_LINE_LEN {
        return Err(AppError::Validation(format!("line exceeds {MAX_LINE_LEN} characters")));
    }
    for s in &input.steps {
        if s.chars().count() > MAX_LINE_LEN {
            return Err(AppError::Validation(format!("step exceeds {MAX_LINE_LEN} characters")));
        }
    }
    Ok(())
}

/// §5.1 모델은 칸만 고른다 — 폴더·노트는 짧은 id 로만 오간다(이름은 스키마에 싣지 않는다, 외부 모델엔 가린 이름만).
/// 칸에 쓸 수 있는 폴더·노트는 **입력 카드에 나온 것만**(`slot_*`), 보기 후보 힌트는 노트북 전체(노트는 최근 것 상한).
struct IdBook {
    folders: Vec<(String, String, Option<String>)>, // (id, 이름, 역할)
    notes: Vec<(String, String)>,                    // (id, 제목)
    slot_folders: Vec<String>,
    slot_notes: Vec<String>,
    /// 꾸밈말(what) 보기 — 입력 줄에서 잘라 낸 짧은 말 + 질문 프리셋(§5.1). 작은 모델이 이 칸에 줄 전체를 써 넣어서(실측) enum 으로 묶는다.
    whats: Vec<String>,
    steps_len: usize,
    /// 해석 기록으로 입력 낱말에서 읽힌 동사(보존 검사의 "사용자가 한 말")
    said_verbs: HashSet<String>,
}

// ponytail: 힌트용 노트는 최근 30개 + 입력에 나온 것 — 노트북 노트 전부를 enum 에 실으면 스키마가 끝없이 커진다. 후보 검색이 필요해지면 제목 유사도로 고른다.
const HINT_NOTES: usize = 30;

impl IdBook {
    fn new(input: &RefineCardInput, vocab: &WorkspaceVocab, dec: &Decisions) -> Self {
        let text = format!("{}\n{}\n{}", input.when, input.steps.join("\n"), input.notify);
        let folders: Vec<(String, String, Option<String>)> =
            vocab.folders.iter().enumerate().map(|(i, (_, name, role))| (format!("f{i}"), name.clone(), role.clone())).collect();
        let mut notes: Vec<(String, String)> = Vec::new();
        for t in vocab.note_titles.iter() {
            let mentioned = !t.trim().is_empty() && text.contains(t.as_str());
            if (mentioned || notes.len() < HINT_NOTES) && !notes.iter().any(|(_, x)| x == t) {
                notes.push((format!("n{}", notes.len()), t.clone()));
            }
        }
        // §5.2b 해석 기록의 폴더 짝("회의" 폴더 = 회의록)도 "입력에 나온 것"으로 친다 — 기록대로 읽은 결과가 지어낸 폴더로 거절되지 않게.
        let slot_folders = folders
            .iter()
            .filter(|(_, n, _)| !n.trim().is_empty() && (text.contains(n.as_str()) || dec.said_folder(&text, n)))
            .map(|(id, ..)| id.clone())
            .collect();
        let said_verbs: HashSet<String> = dec.verbs.iter().filter(|(w, _)| text.contains(w.as_str())).map(|(_, v)| v.clone()).collect();
        let slot_notes = notes.iter().filter(|(_, t)| text.contains(t.as_str())).map(|(id, _)| id.clone()).collect();
        // ponytail: 낱말 1~4개 n-gram — 줄이 길어도 수십 개. 꾸밈말이 조사·어미 경계에 걸쳐 잘리면 못 고른다(그땐 keep 이 남는다).
        let mut whats: Vec<String> = Vec::new();
        // 동사구·범위 말·조립 틀의 낱말은 꾸밈말 보기에서 뺀다(실측: "주제"·"새로"·"보고서로" 를 골라 "주제 주제 노트를" 이 됐다).
        let lex = nl_parser::lexicon(&vocab.locale);
        let mut stop: HashSet<String> = ["둔다", "옮긴다", "그", "자리에", "묶어", "보고서로", "이전", "결과", "신규", "저장", "넣어", "둬", "적어", "바랍니다"].map(String::from).into_iter().collect();
        let mut stems: Vec<&str> = vec![];
        for v in lex.verbs.values() {
            stop.extend(v.canonical.split_whitespace().map(String::from));
            for st in v.stems.iter().chain(v.synonyms.iter()) {
                stop.extend(st.split_whitespace().map(String::from));
                stems.extend(st.split_whitespace().last());
            }
        }
        for ph in lex.scope.new_phrases.iter().chain(lex.scope.changed_phrases.iter()) {
            stop.extend(ph.split_whitespace().map(String::from));
        }
        let stop_word = |t: &str| stop.contains(t) || stems.iter().any(|st| st.chars().count() >= 2 && t.starts_with(st));
        for line in &input.steps {
            let words: Vec<&str> = line.split_whitespace().collect();
            for n in 1..=4 {
                for w in words.windows(n) {
                    if w.iter().any(|t| stop_word(t)) {
                        continue;
                    }
                    let cand = w.join(" ");
                    // 장소 조사(에·에서)로 끝나는 말은 둘 곳이지 꾸밈말이 아니다(실측: 없는 폴더 "보관함에" 가 꾸밈말로 샜다)
                    if cand.ends_with('에') || cand.ends_with("에서") {
                        continue;
                    }
                    // 군말·두는 말·느슨한 범위 말·문장 부호·지침 노트 이름은 꾸밈말이 아니다
                    // (실측: "그거 좀"·"넣어줘,"·"새로온거"·"요약 지침대로" 가 꾸밈말 칸에 샜다)
                    let junk = |t: &str| {
                        FILLER.contains(&t)
                            || PUT_HEADS.iter().chain(LOOSE_NEW.iter()).any(|h| t.starts_with(h))
                            || t.chars().any(|c| c.is_ascii_punctuation())
                            || t.ends_with('면') // 조건 어미(들어오면) = 언제 말
                            || lex.when.arrive_phrases.iter().any(|a| a.contains(t))
                            || lex.particles.guide_suffixes.iter().any(|g| !g.contains(' ') && t.ends_with(g.as_str()))
                            || vocab.note_titles.iter().any(|n| !n.is_empty() && (n.contains(t) || t.contains(n.as_str())))
                    };
                    if w.iter().any(|t| junk(t)) || vocab.note_titles.iter().any(|n| !n.is_empty() && cand.contains(n.as_str())) {
                        continue;
                    }
                    if what_allowed(&cand, &input.steps, vocab).is_some() && !whats.contains(&cand) {
                        whats.push(cand);
                    }
                }
            }
        }
        for p in what_presets(vocab, &input.steps) {
            if !whats.contains(&p) {
                whats.push(p);
            }
        }
        IdBook { folders, notes, slot_folders, slot_notes, whats, steps_len: input.steps.len(), said_verbs }
    }
    fn folder(&self, id: &str) -> Option<&str> {
        self.folders.iter().find(|(i, ..)| i == id).map(|(_, n, _)| n.as_str())
    }
    fn note(&self, id: &str) -> Option<&str> {
        self.notes.iter().find(|(i, _)| i == id).map(|(_, t)| t.as_str())
    }
    fn slot_folder(&self, id: &str) -> Option<&str> {
        self.slot_folders.iter().any(|x| x == id).then(|| self.folder(id)).flatten()
    }
    fn slot_note(&self, id: &str) -> Option<&str> {
        self.slot_notes.iter().any(|x| x == id).then(|| self.note(id)).flatten()
    }
    fn folder_id(&self, name: &str) -> Option<&str> {
        self.folders.iter().find(|(_, n, _)| n == name).map(|(i, ..)| i.as_str())
    }
    fn note_id(&self, title: &str) -> Option<&str> {
        self.notes.iter().find(|(_, t)| t == title).map(|(i, _)| i.as_str())
    }
}

const NONE: &str = "none";

/// 파서가 문법 자리로 못 읽은 줄에서 코드가 느슨하게 건진 칸(PLAN-2026-11-13 §5.3 "칸 미리 채우기").
/// 실측: 작은 모델은 원본 폴더를 대상 칸에 거의 못 넣는다(prev 로 둠) — 코드가 아는 칸은 코드가 채우고 모델은 빈 칸만.
#[derive(Debug, Default, Clone, PartialEq)]
struct Draft {
    /// 원본으로 보이는 폴더 이름(나온 순서)
    sources: Vec<String>,
    /// 둘 곳으로 보이는 폴더 이름(뒤에 에·로 + 넣/둬/저장 류)
    dests: Vec<String>,
    scope: Option<&'static str>,
    guide: Option<String>,
}

/// 폴더 이름 뒤 말(조사·범위 말)로 원본/둘 곳을 가른다.
/// ponytail: 글자 휴리스틱 — "위키에 깨진 링크"처럼 원본인데 뒤에 에 가 붙으면 둘 곳으로 본다(채움 쪽에서 동사가 둘 곳을 안 쓰면 원본으로 되돌림).
/// 화살표 줄임("→ 기록")은 못 본다. 거절 기록이 쌓이면 꼴을 늘린다.
fn draft_slots(line: &str, folders: &[String], notes: &[String], lex: &nl_parser::Lexicon) -> Draft {
    let heads: Vec<&str> = lex.scope.new_phrases.iter().chain(lex.scope.changed_phrases.iter()).filter_map(|p| p.split_whitespace().next()).collect();
    let is_new = |t: &str| lex.scope.new_phrases.iter().filter_map(|p| p.split_whitespace().next()).chain(["신규", "새 ", "새로", "new", "쌓인"]).any(|h| t.starts_with(h));
    // 겹치는 이름은 긴 쪽(「자료실」 안의 「자료」 ✕)
    let mut hits: Vec<(usize, &str)> = vec![];
    let mut names: Vec<&String> = folders.iter().filter(|f| !f.trim().is_empty()).collect();
    names.sort_by_key(|f| std::cmp::Reverse(f.len()));
    for f in names {
        for (pos, _) in line.match_indices(f.as_str()) {
            if !hits.iter().any(|(p, n)| pos < p + n.len() && *p < pos + f.len()) {
                hits.push((pos, f.as_str()));
            }
        }
    }
    hits.sort();
    let mut d = Draft::default();
    for (pos, name) in hits {
        let rest = line[pos + name.len()..].trim_start();
        let rest = rest.strip_prefix("폴더").unwrap_or(rest).trim_start();
        let (josa, after) = ["에서", "으로", "이랑", "에", "로", "의", "랑"].iter().find_map(|j| rest.strip_prefix(j).map(|a| (*j, a.trim_start()))).unwrap_or(("", rest));
        let placing = matches!(josa, "에" | "로" | "으로") && !is_new(after) && !heads.iter().any(|h| after.starts_with(h));
        if placing {
            d.dests.push(name.to_string());
        } else if !d.sources.iter().any(|s| s == name) {
            d.sources.push(name.to_string());
        }
    }
    if is_new(line) || line.split_whitespace().any(is_new) {
        d.scope = Some("new");
    } else if lex.scope.changed_phrases.iter().any(|p| line.contains(p.split_whitespace().next().unwrap_or(p))) {
        d.scope = Some("changed");
    }
    d.guide = notes.iter().filter(|t| !t.trim().is_empty() && line.contains(t.as_str())).max_by_key(|t| t.len()).cloned();
    d
}

/// 파서가 줄을 덜 읽었나 — 검사 문제(●)로는 안 잡히지만 실행하면 뜻이 틀리는 꼴. 하나라도 있으면 AI 를 부른다.
/// ① 줄에 나온 폴더·노트 이름이 어느 칸(대상·둘 곳·지침)에도 안 들어감(「」 없이 쓴 지침, 못 읽은 원본·둘 곳)
/// ② 단계 줄에 섞인 도착 말("새 노트가 들어오면") — 언제 줄로 가야 한다 ③ 동사 꼴로 끝나는 미등록 낱말("적어") — 사전 밖 동사.
///    "날짜순으로" 같은 확인된 미등록 꾸밈말은 아니다 ④ 동사는 읽었는데 대상이 없음.
/// ponytail: ③ 은 어미 목록 끝맞춤 — "…해서" 같은 연결형 꾸밈말이 걸리면 AI 를 한 번 더 부를 뿐(받지 못하면 원문 유지).
fn leftover_reading(line: &str, vocab: &WorkspaceVocab) -> bool {
    let p = nl_parser::parse_line("step", line, &vocab.folder_names, &vocab.note_titles, &vocab.locale);
    let Some(sp) = p.step else { return false };
    let lex = nl_parser::lexicon(&vocab.locale);
    let mut taken: Vec<String> = [sp.subject.as_ref().and_then(|x| x.name.clone()), sp.dest.as_ref().and_then(|x| x.name.clone()), sp.guide.clone()].into_iter().flatten().collect();
    // 이름이 다른 이름 안에 든 경우("위키" ⊂ "위키 쓰는 법")는 긴 쪽부터 지운 뒤 본다
    let mut rest = line.to_string();
    // 동사구 안의 이름("위키에 정리"·"주제 노트에 덧붙여")은 폴더 지목이 아니다 — 먼저 지운다
    for v in lex.verbs.values() {
        for form in v.stems.iter().chain(v.synonyms.iter()).chain(v.contextual_synonyms.iter()).chain(v.ambiguous_synonyms.iter().map(|a| &a.form)) {
            // 활용 어미를 뗀 줄기로 맞춘다("위키에 정리한다" → "위키에 정리" ⊂ "위키에 정리해줘")
            let stem = lex.endings.terminal.iter().filter(|e| form.ends_with(e.as_str())).max_by_key(|e| e.len()).map(|e| &form[..form.len() - e.len()]).unwrap_or(form).trim_end();
            if stem.contains(' ') && rest.contains(stem) {
                rest = rest.replace(stem, " ");
            }
        }
    }
    let mut names: Vec<&String> = vocab.folder_names.iter().chain(vocab.note_titles.iter()).filter(|n| !n.trim().is_empty()).collect();
    names.sort_by_key(|n| std::cmp::Reverse(n.len()));
    let mut mentioned = vec![];
    for n in names {
        if rest.contains(n.as_str()) {
            mentioned.push(n.clone());
            rest = rest.replace(n.as_str(), " ");
        }
    }
    taken.retain(|t| !t.is_empty());
    let unplaced = mentioned.iter().any(|m| !taken.contains(m));
    let arrive = lex.when.arrive_phrases.iter().any(|a| line.contains(a.as_str()));
    let verbish = sp.unknown.iter().any(|u| {
        let w = u.split_whitespace().last().unwrap_or("");
        !u.contains('「') && !u.contains("폴더") && lex.endings.terminal.iter().chain(lex.endings.connective.iter()).any(|e| !e.contains(' ') && w.ends_with(e.as_str()))
    });
    let no_subject = sp.verb.is_some() && sp.subject.is_none();
    unplaced || arrive || verbish || no_subject
}

/// 둘 곳을 쓰는 동사(조립 꼴에 "… 에 둔다 / 로 옮긴다"가 있는 것)
fn verb_places(verb: &str) -> bool {
    matches!(verb, "summarize" | "tidy" | "move" | "report")
}

/// 앞 줄이 이미 둔 결과를 다시 두는 새 줄(이전 결과를 옮김·그 자리에 요약)을 뺀다 — 사례 `drop-redundant` 의 겹친 줄.
/// 실측: 작은 모델이 "요약해서 기록에 넣어줘" 를 요약 + 옮기기 두 줄로 쪼갠다(→ 지어낸 동사로 카드 전체가 거절).
fn drop_reput_steps(steps: Vec<Value>) -> Vec<Value> {
    let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(str::trim).filter(|x| !x.is_empty() && *x != NONE).map(str::to_string);
    let mut out: Vec<Value> = vec![];
    let mut placed: Option<String> = None; // 앞 줄이 결과를 둔 폴더 id
    let mut seen: Vec<(String, Option<String>, Option<String>)> = vec![];
    for v in steps {
        let new = s(&v, "keep").as_deref() == Some("new");
        let verb = s(&v, "verb").unwrap_or_default();
        let dest = s(&v, "dest_id").filter(|_| s(&v, "dest_kind").as_deref() == Some("folder"));
        let reput = new
            && placed.is_some()
            && s(&v, "subject_kind").as_deref() == Some("prev")
            && matches!(verb.as_str(), "move" | "summarize")
            && (dest.is_none() || dest == placed || placed.as_deref() == Some("hole"));
        // 같은 대상에 같은 일을 또 — 겹친 줄(실측: 첫 줄을 고쳐 쓰고 원본 줄을 한 번 더 냈다)
        let key = (verb.clone(), s(&v, "subject_kind"), s(&v, "subject_id"));
        // 빈칸 대상으로 앞 줄과 같은 일을 또 하는 줄도 메아리(실측: qwen 이 "‹폴더›에서 … 요약해" 를 덧붙였다)
        let dup = new
            && ((key.1.as_deref() == Some("folder") && seen.contains(&key))
                || (key.1.as_deref() == Some("hole") && seen.iter().any(|k| k.0 == key.0))
                // 바로 앞 줄 결과에 같은 일을 또(다시 쓴 걸 다시 쓰기) — 메아리
                || (key.1.as_deref() == Some("prev") && seen.last().is_some_and(|k| k.0 == key.0)));
        if reput || dup {
            continue;
        }
        if new {
            seen.push(key);
        }
        if new && verb_places(&verb) {
            placed = Some(dest.unwrap_or_else(|| "hole".into())); // 빈칸에 둔 것도 "둔 것"
        } else {
            placed = None;
        }
        out.push(v);
    }
    out
}

/// 응답 첫 새 줄(keep="new")의 빈 칸을 초안으로 채운다 — 모델이 고른 칸은 건드리지 않는다(비었거나 첫 줄에 쓸 수 없는 prev 일 때만).
fn fill_from_draft(v: &Value, draft: &Draft, book: &IdBook, parser_verb: Option<&str>) -> Value {
    let mut v = v.clone();
    let Some(o) = v.as_object_mut() else { return v };
    let get = |o: &serde_json::Map<String, Value>, k: &str| o.get(k).and_then(Value::as_str).map(str::trim).filter(|x| !x.is_empty() && *x != NONE).map(str::to_string);
    if get(o, "keep").is_some_and(|k| k != "new") {
        return v;
    }
    if get(o, "verb").is_none() {
        if let Some(pv) = parser_verb {
            o.insert("verb".into(), json!(pv));
        }
    }
    let verb = get(o, "verb").unwrap_or_default();
    let places = verb_places(&verb);
    // 둘 곳을 안 쓰는 동사면 "에" 가 붙은 폴더도 원본 후보(위키에 깨진 링크 … 봐줘)
    let mut sources = draft.sources.clone();
    if !places {
        sources.extend(draft.dests.iter().cloned());
    }
    let dest_now = get(o, "dest_id").filter(|_| get(o, "dest_kind").as_deref() == Some("folder")).and_then(|id| book.folder(&id).map(str::to_string));
    // 코드가 둘 곳으로만 읽은 폴더를 원본으로 고른 답도 못 쓴 칸(실측: "요약해서 기록에 넣어줘" → 「기록 폴더를 요약해」)
    let dest_only = |id: &str| book.folder(id).is_some_and(|n| draft.dests.iter().any(|d| d == n) && !draft.sources.iter().any(|s| s == n));
    let subject_ok = match get(o, "subject_kind").as_deref() {
        Some("folder") => get(o, "subject_id").is_some_and(|id| book.slot_folder(&id).is_some() && !dest_only(&id)),
        Some("note") => get(o, "subject_id").is_some_and(|id| book.slot_note(&id).is_some()),
        _ => false,
    };
    if !subject_ok {
        // 원본을 못 건지면 빈칸(‹폴더›)으로 묻는다 — 쓸 수 없는 칸(folder + none)이 카드 전체를 버리게 두지 않는다
        o.insert("subject_kind".into(), json!("hole"));
        o.insert("subject_id".into(), json!(NONE));
    }
    if !subject_ok {
        // 모델 둘 곳이 코드가 원본으로 읽은 폴더면 그 둘 곳이 틀린 것 — 원본을 비우지 않는다(뒤 둘 곳 채움이 고친다)
        let dest_is_dest = dest_now.as_ref().is_some_and(|d| draft.dests.contains(d));
        if let Some(id) = sources.iter().find(|s| !dest_is_dest || Some(*s) != dest_now.as_ref()).and_then(|s| book.folder_id(s)) {
            o.insert("subject_kind".into(), json!("folder"));
            o.insert("subject_id".into(), json!(id));
        }
    }
    // 범위는 입력 글이 정한다 — 모델이 고른 범위가 입력에 없으면 지어낸 것(실측: qwen 이 말 없는 줄에 「바뀐」을 골랐다)
    let scope = draft.scope.filter(|_| matches!(get(o, "subject_kind").as_deref(), Some("folder" | "hole")));
    o.insert("scope".into(), json!(scope.unwrap_or(NONE)));
    // 원본 폴더에 그대로 두는 둘 곳도 못 쓴 칸(실측: 없는 둘 곳 "보관함" 을 원본 폴더로 바꿔 골랐다)
    let dest_ok = get(o, "dest_kind").as_deref() == Some("folder")
        && get(o, "dest_id").is_some_and(|id| book.slot_folder(&id).is_some() && Some(&id) != get(o, "subject_id").as_ref());
    if places && !dest_ok {
        let subj = get(o, "subject_id").and_then(|id| book.folder(&id).map(str::to_string));
        if let Some(id) = draft.dests.iter().rev().find(|d| Some(*d) != subj.as_ref()).and_then(|d| book.folder_id(d)) {
            o.insert("dest_kind".into(), json!("folder"));
            o.insert("dest_id".into(), json!(id));
        } else {
            // 둘 곳을 쓰는 동사의 그 자리(same_place)·쓸 수 없는 id·없음 → 빈칸으로 묻는다. 「그 자리에 둔다」는 rewrite 꼴뿐이고,
            // 노트북에 없는 둘 곳("보관함")을 그 자리로 바꿔 받던 것(실측 오수용).
            o.insert("dest_kind".into(), json!("hole"));
            o.insert("dest_id".into(), json!(NONE));
        }
    }
    if get(o, "guide_id").is_none() {
        if let Some(id) = draft.guide.as_deref().and_then(|g| book.note_id(g)) {
            o.insert("guide_id".into(), json!(id));
        }
    }
    v
}

/// 응답 스키마 — enum 이 디코딩 때 막는다(Gemini `responseSchema`). 다른 provider 는 시스템 프롬프트에 실리고 코드가 다시 확인한다.
fn response_schema(book: &IdBook) -> Value {
    let en = |extra: &[String], base: &[&str]| -> Value {
        let mut v: Vec<String> = base.iter().map(|s| s.to_string()).collect();
        v.extend(extra.iter().cloned());
        json!({ "type": "string", "enum": v })
    };
    let slot_ids: Vec<String> = book.slot_folders.iter().chain(book.slot_notes.iter()).cloned().collect();
    let hint_ids: Vec<String> = book.folders.iter().map(|(i, ..)| i.clone()).chain(book.notes.iter().map(|(i, _)| i.clone())).collect();
    let verbs: Vec<String> = nl_slots::VERBS.iter().map(|s| s.to_string()).collect();
    let mut notify: Vec<String> = vec!["keep".into()];
    notify.extend(nl_slots::NOTIFY_CHANNELS.iter().map(|s| s.to_string()));
    json!({
        "type": "object",
        "properties": {
            "when": { "type": "string" },
            "notify": en(&notify, &[]),
            "steps": { "type": "array", "items": { "type": "object", "properties": {
                "keep": en(&(0..book.steps_len).map(|i| i.to_string()).collect::<Vec<_>>(), &["new"]),
                "verb": en(&verbs, &[NONE]),
                "subject_kind": en(&[], &[NONE, "folder", "note", "prev", "hole"]),
                "subject_id": en(&slot_ids, &[NONE]),
                "scope": en(&[], &[NONE, "new", "changed"]),
                "guide_id": en(&book.slot_notes, &[NONE]),
                "what": en(&book.whats, &[NONE]),
                "dest_kind": en(&[], &[NONE, "folder", "same_place", "hole"]),
                "dest_id": en(&book.slot_folders, &[NONE]),
            // 칸을 전부 필수로 — 작은 모델이 verb 만 내고 나머지를 빼먹는다(실측). 해당 없음은 "none"/"".
            }, "required": ["keep", "verb", "subject_kind", "subject_id", "scope", "guide_id", "what", "dest_kind", "dest_id"] } },
            "changes": { "type": "array", "items": { "type": "object", "properties": {
                "kind": en(&[], &["split", "merge", "drop", "move", "rewrite", "assume"]),
                "why": { "type": "string" },
            }, "required": ["kind", "why"] } },
            "questions": { "type": "array", "items": { "type": "object", "properties": {
                "kind": en(&[], &MODEL_QUESTION_KINDS),
                "line": { "type": "string" },
            }, "required": ["kind", "line"] } },
            "hints": { "type": "array", "items": { "type": "object", "properties": {
                "line": { "type": "string" },
                "ids": { "type": "array", "items": en(&hint_ids, &[]) },
            }, "required": ["line", "ids"] } },
            "note": { "type": "string" },
        },
        "required": ["when", "notify", "steps", "changes", "questions", "note"],
    })
}

/// §5 · §5.1 시스템 프롬프트 — 줄 글이 아니라 칸을 고르게 한다(문장은 시스템이 조립, 질문도 시스템이 정한다).
pub fn build_system_prompt(lex: &nl_parser::Lexicon, catalog: &verb_catalog::VerbCatalog, locale: &str) -> String {
    let verb_rows: Vec<String> = catalog
        .verbs
        .iter()
        .map(|v| {
            let syns = lex.verbs.get(&v.id).map(|lv| lv.synonyms.join("·")).unwrap_or_default();
            format!("- {} = {} : {} | 유사어: {}", v.id, v.canonical.get(locale), v.one_line_meaning.get(locale), syns)
        })
        .collect();
    format!(
        r#"너는 Brise 세컨드 브레인 '액션' 카드를 다듬는다. 입력은 카드(when, steps[], notify), 폴더·노트 id 표(ids), 입력 줄마다 시스템이 읽은 칸(readings), 시스템 검사 문제(system.problems)다.
너는 문장을 쓰지 않는다. 칸만 고르면 시스템이 정해진 꼴로 문장을 만든다. 사용자의 뜻은 바꾸지 않는다.

규칙:
1. steps 는 출력 줄마다 하나. 입력 줄을 그대로 둘 때는 keep="<입력 줄 번호>"(나머지 칸은 none). 시스템이 이미 읽은 줄(readings 에 verb 가 있고 문제가 없는 줄)·유사어로 쓴 줄은 keep 이다.
2. 고치거나 나눌 때만 keep="new" 와 칸을 낸다: verb(아래 id), subject_kind(folder|note|prev|hole), subject_id, scope(new=새로 온 | changed=바뀐 | none), guide_id(지침 노트, 입력에 있을 때만), what(꾸밈말 보기 중 하나 — '세 줄로'·'결정사항과 할 일만'·'프로젝트 이름으로' 같은 짧은 말. 문장을 쓰는 칸이 아니다. 없으면 none), dest_kind(folder|same_place|hole|none), dest_id.
   readings 의 draft 는 시스템이 그 줄에서 건진 칸이다 — subject_ids(원본 폴더 후보) · dest_ids(둘 곳 후보) · scope · guide_id. 첫 줄의 원본은 draft.subject_ids 의 폴더(subject_kind=folder)이지 prev 가 아니다. draft 칸은 그대로 쓰고 비어 있는 것(동사·꾸밈말·줄 나누기)만 정한다.
3. 한 줄에 일이 여럿(연결 어미 -하고·-해서·-한 뒤, 동사 2개 이상)이면 줄을 나눈다 — 한 줄에 동사 하나. 둘째 줄부터는 보통 subject_kind=prev. 겹치거나 쓸모없는 줄은 빼고 changes 에 drop/merge 로 밝힌다. 입력에 있던 일을 말없이 빠뜨리지 않는다.
4. 폴더·노트는 스키마에 있는 id 만 쓴다(= 입력에 나온 것). 정할 수 없으면 kind=hole. 질문 글은 시스템이 만든다.
5. 입력의 범위 말(새로 온·바뀐)·지침·조건은 그대로 남긴다. 시키지 않은 지침을 붙이지 않는다.
6. 끝이 안 보이는 말(완벽하게·될 때까지·알아서 등)은 what 에 넣지 않고 changes(rewrite) 에 적는다.
7. 단계에 섞인 '언제' 말은 when 줄로(시스템 낱말로 고쳐 쓴다), '알림' 말은 notify 채널 id 로 옮긴다. 알림을 바꿀 게 없으면 notify="keep". 지원하지 않는 채널(카톡 등)은 가장 가까운 채널로 고르고 changes 에 밝힌다.
8. 넘겨짚은 값(아침=09:00 등)은 changes 에 kind="assume" 로 밝힌다.
9. questions 에는 판단이 필요한 것만 낸다: Q-scope(볼 노트가 너무 넓음) · Q-what(무엇을 남길지) · Q-tag(태그 기준) · Q-often(빈도). line 은 출력 기준("t"|"n"|"0"..). 빈칸·폴더·지침·동사 질문은 시스템이 만든다 — 내지 않는다.
10. hints: 시스템이 물을 줄(빈칸·둘 곳·지침)에 맞는 보기 후보 id 를 좋은 순서로(줄마다 2개까지).
11. 출력은 JSON 하나.

동사(id = 정규형 : 뜻 | 유사어):
{verbs}"#,
        verbs = verb_rows.join("\n"),
    )
}

fn build_user_payload(
    input: &RefineCardInput,
    vocab: &WorkspaceVocab,
    book: &IdBook,
    problems: &[passed::NlSystemProblem],
    lex: &nl_parser::Lexicon,
    local: bool,
) -> String {
    let hide = |s: &str| if local { s.to_string() } else { redact::redact(s).0 };
    let folders: Vec<Value> = book.folders.iter().map(|(id, name, role)| json!({ "id": id, "name": hide(name), "role": role })).collect();
    let notes: Vec<Value> = book.notes.iter().map(|(id, t)| json!({ "id": id, "title": hide(t) })).collect();
    let readings: Vec<Value> = input
        .steps
        .iter()
        .map(|line| {
            let p = nl_parser::parse_line("step", line, &vocab.folder_names, &vocab.note_titles, &vocab.locale);
            match p.step.as_ref().and_then(nl_slots::from_parse) {
                Some(s) => json!({
                    "verb": s.verb,
                    "subject_kind": s.subject_kind,
                    "subject_id": s.subject.as_deref().and_then(|n| book.folder_id(n).or_else(|| book.note_id(n))),
                    "scope": s.scope,
                    "guide_id": s.guide.as_deref().and_then(|g| book.note_id(g)),
                    "dest_kind": s.dest_kind,
                    "dest_id": s.dest.as_deref().and_then(|d| book.folder_id(d)),
                }),
                // 문법 자리로 못 읽은 줄 — 코드가 느슨하게 건진 칸을 초안으로(모델은 빈 칸만 고르면 된다)
                None => {
                    let d = draft_slots(line, &vocab.folder_names, &vocab.note_titles, lex);
                    let sp = p.step.as_ref();
                    json!({
                        "verb": sp.and_then(|sp| sp.verb.as_ref()).map(|v| v.id.clone()),
                        "draft": {
                            "subject_ids": d.sources.iter().filter_map(|n| book.folder_id(n)).collect::<Vec<_>>(),
                            "scope": d.scope,
                            "dest_ids": d.dests.iter().filter_map(|n| book.folder_id(n)).collect::<Vec<_>>(),
                            "guide_id": d.guide.as_deref().and_then(|g| book.note_id(g)),
                        },
                        "unread": sp.map(|sp| sp.unknown.clone()).unwrap_or_default(),
                    })
                }
            }
        })
        .collect();
    let steps: Vec<String> = input.steps.iter().map(|s| hide(s)).collect();
    let probs: Vec<Value> = problems
        .iter()
        .map(|p| json!({ "level": p.level, "code": p.code, "line": p.line, "message": hide(&p.message) }))
        .collect();
    json!({
        "locale": vocab.locale,
        "ids": { "folders": folders, "notes": notes },
        "vocab": {
            "ambiguous_verbs": lex.ambiguous_verbs,
            "assumed_times": lex.assumed.times,
        },
        "input": {
            "name": input.name.as_deref().map(hide).unwrap_or_default(),
            "when": hide(&input.when),
            "steps": steps,
            "notify": hide(&input.notify),
        },
        "readings": readings,
        "system": { "problems": probs },
    })
    .to_string()
}

fn validate_ai_when(
    ai_when: &str,
    orig_when: &str,
    folder_names: &[String],
    note_titles: &[String],
    locale: &str,
) -> String {
    let trimmed = ai_when.trim();
    let orig_trimmed = orig_when.trim();
    if trimmed == orig_trimmed {
        return trimmed.to_string();
    }
    if trimmed.is_empty() || trimmed.contains('‹') || trimmed.contains('›') {
        crate::diag::warn("automation", "nl_refine_invalid_when", format!("rejected AI when: {trimmed}"));
        return orig_trimmed.to_string();
    }
    let wr = nl_parser::parse_line("when", trimmed, folder_names, note_titles, locale);
    if wr.when.as_ref().is_some_and(|w| w.trigger_kind.is_some()) {
        trimmed.to_string()
    } else {
        crate::diag::warn("automation", "nl_refine_invalid_when", format!("unparseable AI when: {trimmed}"));
        orig_trimmed.to_string()
    }
}

/// 응답의 단계 칸 하나 → 줄 글. keep 은 입력 줄 그대로, 칸은 정규형으로 조립. 쓸 수 없는 칸이면 None(→ 보존 검사가 카드를 원문으로 돌린다).
fn step_from_ai(v: &Value, input_steps: &[String], book: &IdBook, vocab: &WorkspaceVocab) -> Option<String> {
    // keep = "new" | "<입력 줄 번호>" (숫자도 받는다 — 스키마 없는 provider).
    let keep = v.get("keep").and_then(|k| k.as_i64().or_else(|| k.as_str().and_then(|s| s.trim().parse().ok())));
    if let Some(k) = keep.filter(|k| *k >= 0) {
        return input_steps.get(k as usize).map(|s| s.trim().to_string());
    }
    if vocab.locale != "ko" {
        return None; // ponytail: 조립표는 한국어만(nl_slots) — 다른 언어는 keep 만 받는다
    }
    let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::trim).filter(|x| !x.is_empty() && *x != NONE);
    let subject_kind = s("subject_kind")?;
    let subject = match subject_kind {
        "folder" => Some(book.slot_folder(s("subject_id")?)?.to_string()),
        "note" => Some(book.slot_note(s("subject_id")?)?.to_string()),
        "prev" | "hole" => None,
        _ => return None,
    };
    // 둘 곳 쓰는 동사의 「그 자리」는 빈칸으로 묻는다 — 그 자리에 두는 꼴은 rewrite 뿐(실측: 대상 둘째 줄이 "요약해 그 자리에 둔다")
    let dest_kind = s("dest_kind").map(|d| if d == "same_place" && s("verb").is_some_and(verb_places) { "hole" } else { d });
    let dest = match dest_kind {
        Some("folder") => Some(book.slot_folder(s("dest_id")?)?.to_string()),
        Some("same_place" | "hole") | None => None,
        Some(_) => return None,
    };
    let guide = match s("guide_id") {
        Some(id) => Some(book.slot_note(id)?.to_string()),
        None => None,
    };
    let what = match s("what") {
        Some(w) if book.whats.iter().any(|x| x == w) => Some(w.to_string()),
        Some(_) => return None,
        None => None,
    };
    let slots = nl_slots::StepSlots {
        verb: s("verb")?.to_string(),
        subject_kind: subject_kind.into(),
        subject,
        // 범위는 입력 글에 그 말이 있을 때만(실측: 말 없는 카드에 「바뀐」을 지어냈다)
        scope: s("scope").filter(|x| matches!(*x, "new" | "changed")).filter(|x| input_steps.iter().any(|l| draft_slots(l, &vocab.folder_names, &vocab.note_titles, nl_parser::lexicon(&vocab.locale)).scope == Some(*x))).map(str::to_string),
        guide,
        what,
        dest_kind: dest_kind.map(str::to_string),
        dest,
    };
    let line = nl_slots::render_ko(&slots)?;
    // 꾸밈말(what)에 동사가 섞이면 조립한 줄이 겹친다 — 파서가 한 동사로 읽는 줄만 받는다.
    let p = nl_parser::parse_line("step", &line, &vocab.folder_names, &vocab.note_titles, &vocab.locale);
    p.step.as_ref().is_some_and(|sp| sp.verb.is_some() && sp.extra_verbs.is_empty() && !sp.has_connective).then_some(line)
}

/// Q-what·Q-tag 프리셋 보기(… 로 끝나는 "직접 고르기…" 류 제외)와 그 "으로/로" 꼴 — **첫 낱말이 입력에 있는 것만**
/// ("프로젝트별로" → 「프로젝트 이름으로」 ○, 입력에 없는 「결정사항·할 일만」 ✕ — 실측에서 사용자가 안 한 말을 끼워 넣었다).
fn what_presets(vocab: &WorkspaceVocab, input_steps: &[String]) -> Vec<String> {
    let lex = nl_parser::lexicon(&vocab.locale);
    let text = input_steps.join(" ");
    ["Q-what", "Q-tag"]
        .iter()
        .filter_map(|k| lex.question_presets.items.get(*k))
        .flat_map(|q| q.default_options.iter().filter(|o| !o.ends_with('…') && *o != &q.escape_option))
        .filter(|o| o.split([' ', '·']).next().is_some_and(|head| !head.is_empty() && text.contains(head)))
        .flat_map(|o| [o.clone(), nl_parser::attach_josa(o, "으로/로")])
        .collect()
}

/// 꾸밈말(what) 관문 — 입력 카드에 이미 있는 말이거나 질문 프리셋 보기(Q-what·Q-tag, 조사 붙은 꼴 포함)만. 대상·동사 낱말은 금지.
/// 실측에서 이 칸이 마지막 자유 글이라 영어 번역("decisions and tasks only")·대상 되풀이("주제 노트 주제 노트를")가 새어 나왔다.
fn what_allowed<'a>(w: &'a str, input_steps: &[String], vocab: &WorkspaceVocab) -> Option<&'a str> {
    if w.contains(['‹', '「', '»']) || ["노트", "폴더", "결과"].iter().any(|x| w.contains(x)) || vocab.folder_names.iter().any(|f| !f.is_empty() && w.contains(f.as_str())) {
        return None;
    }
    let lex = nl_parser::lexicon(&vocab.locale);
    let scope_or_vague = lex.scope.new_phrases.iter().chain(lex.scope.changed_phrases.iter()).chain(lex.vague_words.iter());
    if scope_or_vague.into_iter().any(|x| w.contains(x.as_str())) {
        return None; // 범위 말은 scope 칸, 끝 안 보이는 말은 빼는 것(실측: "새로 온 요약해")
    }
    let p = nl_parser::parse_line("step", w, &vocab.folder_names, &vocab.note_titles, &vocab.locale);
    if p.step.as_ref().is_some_and(|sp| sp.verb.is_some() || sp.ambiguous_verb.is_some() || sp.scope_mode.as_deref().is_some_and(|m| m != "all")) {
        return None;
    }
    (what_presets(vocab, input_steps).iter().any(|o| o == w) || input_steps.iter().any(|s| s.contains(w))).then_some(w)
}

/// 알림 칸 → 줄 글. keep = 입력 그대로, 채널이 입력과 같으면 입력 글을 살린다("실행이 끝나면 챗에").
fn notify_from_ai(v: Option<&str>, input_notify: &str, vocab: &WorkspaceVocab) -> String {
    let orig = input_notify.trim();
    let ch = match v.map(str::trim) {
        Some(c) if nl_slots::NOTIFY_CHANNELS.contains(&c) => c,
        _ => return orig.to_string(),
    };
    let orig_ch = nl_parser::parse_line("notify", orig, &vocab.folder_names, &vocab.note_titles, &vocab.locale).notify.and_then(|n| n.channel);
    if orig_ch.as_deref() == Some(ch) || vocab.locale != "ko" {
        return orig.to_string();
    }
    nl_slots::render_notify_ko(ch).map(str::to_string).unwrap_or_else(|| orig.to_string())
}

/// 보존 검사에 쓰는 카드의 사실들(§5.1-4).
#[derive(Default)]
struct CardFacts {
    folders: HashSet<String>,
    notes: HashSet<String>,
    scopes: HashSet<String>,
    conds: HashSet<String>,
    verbs: HashSet<String>,
    channel: Option<String>,
    notify_said: bool,
    trigger: Option<String>,
    /// 지시 내용·확인된 미등록 낱말("세 줄로"·"날짜순으로") — 출력 글 어딘가에 남아야 한다.
    words: Vec<String>,
    /// 파서가 못 읽은 덩어리 — 낱말 단위로 본다(`unread_lost`). 덩어리째 보면 못 읽은 줄은 원문 유지만 통과한다.
    unread: Vec<String>,
    /// 줄마다 (글, 둘 곳 폴더)
    dests: Vec<(String, Option<String>)>,
}

fn card_facts(when: &str, steps: &[String], notify: &str, vocab: &WorkspaceVocab) -> CardFacts {
    let parse = |role: &str, text: &str| nl_parser::parse_line(role, text, &vocab.folder_names, &vocab.note_titles, &vocab.locale);
    let mut f = CardFacts::default();
    let trigger_of = |text: &str| parse("when", text).when.and_then(|w| w.trigger_kind);
    f.trigger = (!when.trim().is_empty()).then(|| trigger_of(when)).flatten();
    let n = parse("notify", notify);
    f.channel = n.notify.and_then(|x| x.channel);
    f.notify_said = !notify.trim().is_empty();
    for line in steps {
        let Some(sp) = parse("step", line).step else { continue };
        for (kind, name) in [sp.subject.as_ref().map(|s| (s.kind.as_str(), s.name.clone())), sp.dest.as_ref().map(|d| (d.kind.as_str(), d.name.clone()))].into_iter().flatten() {
            match (kind, name) {
                ("folder", Some(n)) => drop(f.folders.insert(n)),
                ("note", Some(n)) => drop(f.notes.insert(n)),
                _ => {}
            }
        }
        if let Some(g) = sp.guide.clone() {
            f.notes.insert(g);
        }
        if let Some(m) = sp.scope_mode.clone().filter(|m| m != "all") {
            f.scopes.insert(m);
        }
        f.conds.extend(sp.conds.iter().map(Value::to_string));
        f.verbs.extend(sp.verb.iter().chain(sp.extra_verbs.iter()).map(|v| v.id.clone()));
        let vague = |w: &String| sp.vague_words.iter().any(|v| w.contains(v.as_str())); // 끝 안 보이는 말은 빼는 게 맞다(§5 규칙 6)
        // 범위 말("새로 들어온 거")은 범위 칸으로 옮겨 가는 것 — 글자 그대로 남을 필요가 없다(범위 보존은 scopes 가 본다).
        let lex = nl_parser::lexicon(&vocab.locale);
        let unscope = |w: &String| {
            let mut r = w.clone();
            for ph in lex.scope.new_phrases.iter().chain(lex.scope.changed_phrases.iter()) {
                r = r.replace(ph.as_str(), "");
            }
            r.split_whitespace().collect::<Vec<_>>().join(" ")
        };
        // 지시 칸은 한 동사로 읽힌 줄에서만 믿는다 — 반쯤 읽힌 줄(연결 어미·동사 여럿)에선 군말이 지시 칸에 담긴다(실측 "음 그러니까 … 그거 좀")
        let clean = sp.verb.is_some() && sp.subject.is_some() && sp.extra_verbs.is_empty() && !sp.has_connective;
        let instr = sp.instruction.iter().filter(|w| !vague(w)).map(unscope).filter(|w| !w.is_empty());
        if clean {
            f.words.extend(instr);
        } else {
            f.unread.extend(instr);
        }
        f.unread.extend(sp.unknown.iter().filter(|u| !u.contains("폴더") && !u.contains('「') && !vague(u)).map(unscope).filter(|w| !w.is_empty()));
        f.dests.push((line.trim().to_string(), sp.dest.as_ref().filter(|d| d.kind == "folder").and_then(|d| d.name.clone())));
        if sp.mixed_notify.is_some() {
            f.notify_said = true;
        }
        if f.trigger.is_none() {
            f.trigger = sp.mixed_when.as_deref().and_then(trigger_of);
        }
    }
    f
}

/// 군말(뜻 없는 말) · 부정 말 · 두는 말 머리 — 한국어. 보존 검사(`unread_lost`)와 꾸밈말 보기(IdBook.whats)가 같이 쓴다.
/// ponytail: 단어집(Lexicon)은 코드젠 표면이라 칸을 늘리지 않고 상수로 — 다른 언어가 필요해지면 단어집으로 옮긴다.
const FILLER: [&str; 14] = ["음", "그러니까", "있잖아", "그거", "그", "좀", "거", "건", "것", "걸로", "줘", "해줘", "해서", "바랍니다"];
const NEGATION: [&str; 6] = ["말고", "않", "마", "빼고", "제외", "없이"];
const PUT_HEADS: [&str; 6] = ["넣", "둬", "두", "저장", "적어", "save"];
const LOOSE_NEW: [&str; 6] = ["새로", "새", "신규", "new", "쌓인", "들어온"];

/// 못 읽은 덩어리의 낱말 중 출력에서 사라진 것. 다른 검사가 지키는 낱말은 덮인 것으로 본다 —
/// 폴더·노트 이름(folders·notes), 범위 말(scopes), 출력 동사의 어간·유사어(verbs), 군말. 나머지는 그대로 또는 조사를 뗀 꼴로 출력에 남아야 한다.
/// 부정 말(말고·않…)은 늘 남아야 한다 — 부정을 따로 보는 사실이 아직 없어서, 부정이 든 줄은 원문 유지만 통과한다.
/// ponytail: 군말·부정 목록은 한국어 상수 — 단어집(Lexicon)은 코드젠 표면이라 칸을 늘리지 않았다. 다른 언어는 덩어리째(엄격).
fn unread_lost(chunks: &[String], out_text: &str, out: &CardFacts, vocab: &WorkspaceVocab) -> Vec<String> {
    if vocab.locale != "ko" {
        return chunks.iter().filter(|c| !out_text.contains(c.as_str())).cloned().collect();
    }
    let lex = nl_parser::lexicon(&vocab.locale);
    let mut josa: Vec<&str> = [&lex.particles.object, &lex.particles.subject, &lex.particles.topic, &lex.particles.direction, &lex.particles.conjunction, &lex.particles.locative, &lex.particles.genitive]
        .into_iter()
        .flatten()
        .map(String::as_str)
        .chain(["이랑", "랑", "도", "에도"])
        .collect();
    josa.sort_by_key(|j| std::cmp::Reverse(j.len()));
    let names: Vec<&str> = out.folders.iter().chain(out.notes.iter()).map(String::as_str).chain(["폴더", "노트"]).collect();
    let verb_heads: Vec<String> = out
        .verbs
        .iter()
        .filter_map(|id| lex.verbs.get(id))
        .flat_map(|v| v.stems.iter().chain(v.synonyms.iter()).chain(v.contextual_synonyms.iter()))
        // 유사어 구의 **끝** 낱말(동사 쪽)만 — 앞 낱말은 꾸밈말일 수 있다("핵심만 뽑아" 의 핵심만)
        .filter_map(|w| w.split_whitespace().last().map(|h| h.chars().take(2).collect::<String>()))
        .filter(|h| h.chars().count() >= 2)
        .collect();
    let scope_heads: Vec<&str> = if out.scopes.is_empty() {
        vec![]
    } else {
        lex.scope.new_phrases.iter().chain(lex.scope.changed_phrases.iter()).filter_map(|p| p.split_whitespace().next()).chain(LOOSE_NEW).collect()
    };
    let mut lost = vec![];
    for chunk in chunks {
        for tok in chunk.split_whitespace().map(|t| t.trim_matches(|c: char| c.is_ascii_punctuation() || c == '→')) {
            if tok.is_empty() || out_text.contains(tok) {
                continue;
            }
            if NEGATION.iter().any(|n| tok.contains(n)) {
                lost.push(tok.to_string());
                continue;
            }
            let core = josa.iter().find_map(|j| tok.strip_suffix(j).filter(|c| !c.is_empty())).unwrap_or(tok);
            let covered = FILLER.contains(&tok)
                || FILLER.contains(&core)
                || out_text.contains(core)
                || names.iter().any(|n| tok.contains(n))
                || scope_heads.iter().any(|h| tok.starts_with(h))
                || verb_heads.iter().any(|h| tok.starts_with(h.as_str()))
                // 두는 말(넣어줘·저장·적어 둬)은 출력의 「… 에 둔다 / 로 옮긴다」 꼴이 받는다
                || ((out_text.contains("둔다") || out_text.contains("옮긴다")) && PUT_HEADS.iter().any(|h| tok.starts_with(h)));
            if !covered {
                lost.push(tok.to_string());
            }
        }
    }
    lost
}

/// §5.1-4 보존 법칙 — 다듬은 카드가 입력의 사실을 잃거나 지어냈으면 까닭들을 돌려준다(빈 = 통과).
fn conservation_violations(
    input: &RefineCardInput,
    out: (&str, &[String], &str),
    changes: &[RefineChange],
    problems: &[passed::NlSystemProblem],
    book: &IdBook,
    vocab: &WorkspaceVocab,
) -> Vec<String> {
    let a = card_facts(&input.when, &input.steps, &input.notify, vocab);
    let b = card_facts(out.0, out.1, out.2, vocab);
    let mut why = vec![];
    // 문제 없는 줄은 얼린다 — 고칠 게 없는 줄을 모델이 다시 쓰면 뜻만 흔들린다(실측: "매일 새벽 3시" → "03:00"). 밝힌 drop/merge 로 뺄 수만 있다.
    let declared_drop = changes.iter().any(|c| matches!(c.kind.as_str(), "drop" | "merge"));
    let has_problem = |line: &str| problems.iter().any(|p| p.line == line);
    // 빼도 되는 깨끗한 줄 = 밝힌 drop/merge + 같은 폴더에 결과를 두는 줄이 출력에 남아 있을 때(겹친 일)뿐. ponytail: 겹침 판정은 둘 곳 폴더 하나 — 더 넓은 중복은 질문으로.
    let out_dests: Vec<Option<String>> = out
        .1
        .iter()
        .map(|l| nl_parser::parse_line("step", l, &vocab.folder_names, &vocab.note_titles, &vocab.locale).step.and_then(|sp| sp.dest).filter(|d| d.kind == "folder").and_then(|d| d.name))
        .collect();
    for (i, st) in input.steps.iter().enumerate() {
        // 덜 읽힌 줄(호출 문턱 `leftover_reading`)은 ● 이 없어도 얼리지 않는다 — 고치라고 AI 를 부른 줄이다
        if has_problem(&i.to_string()) || leftover_reading(st, vocab) || st.trim().is_empty() || out.1.iter().any(|o| o == st.trim()) {
            continue;
        }
        let dest = a.dests.iter().find(|(l, _)| l == st.trim()).and_then(|(_, d)| d.clone());
        let redundant = declared_drop && dest.is_some() && out_dests.iter().any(|d| *d == dest);
        if !redundant {
            why.push(format!("rewrote clean step {i}"));
        }
    }
    let when_assumed = nl_parser::parse_line("when", &input.when, &vocab.folder_names, &vocab.note_titles, &vocab.locale).when.is_some_and(|w| !w.assumed.is_empty());
    if !input.when.trim().is_empty() && !has_problem("t") && !when_assumed && out.0 != input.when.trim() {
        why.push("rewrote clean when".into());
    }
    if !input.notify.trim().is_empty() && !has_problem("n") && out.2 != input.notify.trim() {
        why.push("rewrote clean notify".into());
    }
    let mentioned_f: HashSet<&str> = book.slot_folders.iter().filter_map(|id| book.folder(id)).collect();
    let mentioned_n: HashSet<&str> = book.slot_notes.iter().filter_map(|id| book.note(id)).collect();
    why.extend(b.folders.iter().filter(|x| !mentioned_f.contains(x.as_str())).map(|x| format!("invented folder {x}")));
    // 사용자가 대상·둘 곳으로 말한 폴더가 사라지면 거절(실측: "기록에 넣어줘" 를 못 읽어 둘 곳이 빈칸이 됐다) — 글에 이름이 남아 있으면 된다.
    // 파서가 대상·둘 곳으로 읽은 것만 — 동사구 속 낱말("위키에 정리해줘" 의 위키)은 폴더 지목이 아니다.
    let out_all = format!("{} {} {}", out.0, out.1.join(" "), out.2);
    why.extend(a.folders.iter().filter(|f| !out_all.contains(f.as_str())).map(|f| format!("lost folder {f}")));
    why.extend(b.notes.iter().filter(|x| !mentioned_n.contains(x.as_str())).map(|x| format!("invented note {x}")));
    why.extend(a.scopes.difference(&b.scopes).map(|x| format!("lost scope {x}")));
    why.extend(a.conds.difference(&b.conds).map(|x| format!("lost cond {x}")));
    // 지어낸 단계 금지 — 새 동사는 그 어간이 입력 글에 있을 때만(파서가 엉킨 문장에서 놓친 동사: "위키 업데이트하고").
    let in_text = format!("{} {}", input.steps.join(" "), input.when);
    let lex = nl_parser::lexicon(&vocab.locale);
    let said = |id: &str| lex.verbs.get(id).is_some_and(|v| v.stems.iter().chain(v.contextual_synonyms.iter()).any(|st| in_text.contains(st.as_str())));
    why.extend(b.verbs.difference(&a.verbs).filter(|x| !said(x) && !book.said_verbs.contains(*x)).map(|x| format!("added verb {x}")));
    let out_text = out.1.join(" ");
    why.extend(a.words.iter().filter(|w| !out_text.contains(w.as_str())).map(|w| format!("lost words {w}")));
    let lost = unread_lost(&a.unread, &out_text, &b, vocab);
    if !lost.is_empty() {
        why.push(format!("lost words {}", lost.join(" ")));
    }
    if !declared_drop {
        why.extend(a.verbs.difference(&b.verbs).map(|x| format!("lost verb {x}")));
    }
    if a.channel.is_some() && a.channel != b.channel {
        why.push(format!("changed notify {:?} -> {:?}", a.channel, b.channel));
    }
    // 알림 말이 있었는데 출력에 채널이 없다 = 잃음. 단, 못 읽는 알림 줄("메일로")을 그대로 둔 것은 잃은 게 아니다(검사가 ● 로 남긴다).
    if a.notify_said && b.channel.is_none() && (out.2.trim().is_empty() || out.2.trim() != input.notify.trim()) {
        why.push("lost notify".into());
    }
    // 다듬은 카드가 입력보다 ● 가 많으면 거절 — 실측: 작은 모델 결과가 ●3→5 로 나빠진 채 받아졌다(코드·AI 모두 이 관문).
    let probe = RefineCardInput { when: out.0.to_string(), steps: out.1.to_vec(), notify: out.2.to_string(), ..input.clone() };
    let (before, after) = (problems.iter().filter(|p| p.level == "error").count(), inspect(&probe, vocab).problems.iter().filter(|p| p.level == "error").count());
    if after > before {
        why.push(format!("errors grew {before} -> {after}"));
    }
    if a.trigger.is_some() && a.trigger != b.trigger {
        why.push(format!("changed when {:?} -> {:?}", a.trigger, b.trigger));
    }
    why
}


fn is_assumed_time_question(
    raw: &RawQuestion,
    when_line: &str,
    orig_when: &str,
    folder_names: &[String],
    note_titles: &[String],
    locale: &str,
    problems: &[passed::NlSystemProblem],
) -> bool {
    if raw.line != "t" {
        return false;
    }
    let has_token_heavy = problems.iter().any(|p| p.code == "nl_token_heavy");
    let wr_in = nl_parser::parse_line("when", orig_when, folder_names, note_titles, locale);
    let wr_out = nl_parser::parse_line("when", when_line, folder_names, note_titles, locale);
    let has_assumed = wr_in.when.as_ref().is_some_and(|w| !w.assumed.is_empty())
        || wr_out.when.as_ref().is_some_and(|w| !w.assumed.is_empty());

    // `when` 줄에 합법적인 질문은 토큰 경고로 인한 Q-often 뿐이다(판독 불가는 Q-free).
    if raw.kind == "Q-often" && has_token_heavy {
        return false;
    }
    if raw.kind == "Q-free" && wr_out.when.as_ref().is_none_or(|w| w.trigger_kind.is_none()) {
        return false;
    }
    if has_assumed || !matches!(raw.kind.as_str(), "Q-often" | "Q-free") {
        return true;
    }
    false
}

/// 보기의 `text` 가 `nl_parser` 를 통과하는지 검증한다(빈칸 `‹폴더›` 등 정규형 슬롯은 허용, 미등록 낱말 증가는 거부).
fn option_passes_parser(
    role: &str,
    text: &str,
    base_unknown: &HashSet<String>,
    folder_names: &[String],
    note_titles: &[String],
    locale: &str,
) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return false;
    }
    match role {
        "when" => {
            let r = nl_parser::parse_line("when", trimmed, folder_names, note_titles, locale);
            r.when.is_some_and(|w| w.trigger_kind.is_some() && w.unknown.is_empty())
        }
        "notify" => {
            let r = nl_parser::parse_line("notify", trimmed, folder_names, note_titles, locale);
            r.notify.is_some_and(|n| n.channel.is_some() && n.unknown.is_empty())
        }
        _ => {
            let r = nl_parser::parse_line("step", trimmed, folder_names, note_titles, locale);
            r.step.is_some_and(|sp| {
                sp.verb.is_some()
                    && sp.extra_verbs.is_empty()
                    && !sp.has_connective
                    && !sp.guide_is_folder
                    && sp.unknown.iter().all(|u| base_unknown.contains(u))
            })
        }
    }
}

fn artifact_label(sp: Option<&nl_parser::StepParse>, locale: &str) -> &'static str {
    let verb_id = sp.and_then(|s| s.verb.as_ref()).map(|v| v.id.as_str()).unwrap_or("");
    match (locale, verb_id) {
        ("en", "summarize") => "the summary notes",
        ("en", "report") => "the report",
        ("en", "move") => "the moved notes",
        ("en", _) => "the output",
        ("fr", "summarize") => "les notes résumées",
        ("fr", "report") => "le rapport",
        ("fr", "move") => "les notes déplacées",
        ("fr", _) => "le résultat",
        (_, "summarize") => "요약 노트를",
        (_, "report") => "보고서를",
        (_, "move") => "옮길 노트를",
        _ => "결과를",
    }
}

fn rewrite_dest_to_folder(step_line: &str, sp: Option<&nl_parser::StepParse>, folder: &str, locale: &str) -> Option<String> {
    if step_line.contains("‹폴더›") {
        let rep = if locale == "ko" { format!("{folder} 폴더") } else { folder.to_string() };
        return Some(step_line.replacen("‹폴더›", &rep, 1));
    }
    if step_line.contains("‹…›") {
        let rep = if locale == "ko" { format!("{folder} 폴더") } else { folder.to_string() };
        return Some(step_line.replacen("‹…›", &rep, 1));
    }
    if let Some(dest) = sp.and_then(|s| s.dest.as_ref()) {
        if let Some(old_name) = dest.name.as_deref() {
            if step_line.contains(&format!("{old_name} 폴더")) {
                return Some(step_line.replacen(&format!("{old_name} 폴더"), &format!("{folder} 폴더"), 1));
            }
            if step_line.contains(old_name) {
                return Some(step_line.replacen(old_name, folder, 1));
            }
        }
    }
    if locale == "ko" {
        let verb_id = sp.and_then(|s| s.verb.as_ref()).map(|v| v.id.as_str()).unwrap_or("");
        let tail = match verb_id {
            "move" | "tidy" => format!("{folder} 폴더로 옮긴다"),
            _ => format!("{folder} 폴더에 둔다"),
        };
        if let Some(v) = sp.and_then(|s| s.verb.as_ref()) {
            if let Some(pos) = step_line.rfind(&v.word) {
                let prefix = step_line[..pos].trim_end();
                return Some(match verb_id {
                    "summarize" => format!("{prefix} 요약해 {tail}"),
                    "report" => format!("{prefix} 보고서로 묶어 {tail}"),
                    "tidy" => format!("{prefix} 분류해 {tail}"),
                    _ => format!("{prefix} {tail}"),
                });
            }
        }
    }
    None
}

fn rewrite_dest_to_same_place(step_line: &str, sp: Option<&nl_parser::StepParse>, locale: &str) -> Option<String> {
    if locale != "ko" {
        let same = match locale {
            "fr" => "dans le même dossier",
            _ => "in the same folder",
        };
        if step_line.contains("‹") {
            return Some(step_line.replacen("‹폴더›", same, 1));
        }
        return None;
    }
    for pat in ["‹폴더›에 둔다", "‹폴더›로 옮긴다", "‹폴더›에", "‹폴더›로"] {
        if step_line.contains(pat) {
            let rep = if pat.ends_with('다') { "그 자리에 둔다" } else { "그 자리에" };
            return Some(step_line.replacen(pat, rep, 1));
        }
    }
    if let Some(dest) = sp.and_then(|s| s.dest.as_ref()).and_then(|d| d.name.as_deref()) {
        for pat in [
            format!("{dest} 폴더에 둔다"),
            format!("{dest} 폴더로 옮긴다"),
            format!("{dest}에 둔다"),
            format!("{dest}로 옮긴다"),
        ] {
            if step_line.contains(&pat) {
                return Some(step_line.replacen(&pat, "그 자리에 둔다", 1));
            }
        }
    }
    if let Some(v) = sp.and_then(|s| s.verb.as_ref()) {
        if let Some(pos) = step_line.rfind(&v.word) {
            let prefix = step_line[..pos].trim_end();
            if v.id == "summarize" {
                return Some(format!("{prefix} 요약해 그 자리에 둔다"));
            }
            if v.id == "report" {
                return Some(format!("{prefix} 보고서로 묶어 그 자리에 둔다"));
            }
        }
    }
    None
}

fn insert_guide_into_step(step_line: &str, guide: &str, sp: Option<&nl_parser::StepParse>) -> String {
    let token = format!("「{guide}」대로");
    if step_line.contains("‹지침›대로") {
        return step_line.replacen("‹지침›대로", &token, 1);
    }
    if let Some(old_g) = sp.and_then(|s| s.guide.as_deref()) {
        let old_tok = format!("「{old_g}」대로");
        if step_line.contains(&old_tok) {
            return step_line.replacen(&old_tok, &token, 1);
        }
    }
    if let Some(instr) = sp.and_then(|s| s.instruction.as_deref()).filter(|x| !x.is_empty()) {
        if let Some(pos) = step_line.find(instr) {
            return format!("{} {token} {}", step_line[..pos].trim_end(), step_line[pos..].trim_start());
        }
    }
    if let Some(v) = sp.and_then(|s| s.verb.as_ref()) {
        if let Some(pos) = step_line.find(&v.word) {
            return format!("{} {token} {}", step_line[..pos].trim_end(), step_line[pos..].trim_start());
        }
    }
    format!("{token} {step_line}")
}

fn insert_instruction_into_step(step_line: &str, instr: &str, sp: Option<&nl_parser::StepParse>) -> String {
    if step_line.contains("‹지시›") {
        return step_line.replacen("‹지시›", instr, 1);
    }
    if let Some(v) = sp.and_then(|s| s.verb.as_ref()) {
        if let Some(pos) = step_line.find(&v.word) {
            return format!("{} {instr} {}", step_line[..pos].trim_end(), step_line[pos..].trim_start());
        }
    }
    format!("{instr} {step_line}")
}

fn rewrite_verb_option(
    step_line: &str,
    sp: Option<&nl_parser::StepParse>,
    cand: &str,
    locale: &str,
) -> Option<(String, String)> {
    let cat = verb_catalog::catalog();
    let lex = nl_parser::lexicon(locale);
    let trimmed = cand.trim();
    let matched_spec = cat.verbs.iter().find(|v| {
        let can = v.canonical.get(locale);
        let syns = lex.verbs.get(&v.id).map(|lv| lv.synonyms.as_slice()).unwrap_or(&[]);
        v.id == trimmed
            || can == trimmed
            || syns.iter().any(|s| s == trimmed)
            || trimmed.contains(can)
    });

    let amb_word = sp
        .and_then(|s| s.ambiguous_verb.as_deref())
        .or_else(|| sp.and_then(|s| s.verb.as_ref()).map(|v| v.word.as_str()))
        .or_else(|| lex.ambiguous_verbs.iter().find(|w| step_line.contains(w.as_str())).map(String::as_str))?;
    let pos = step_line.rfind(amb_word)?;
    let prefix = step_line[..pos].trim_end();

    let (label, replacement_clause) = match matched_spec.map(|v| v.id.as_str()) {
        Some("summarize") => ("요약해서 따로 두기".to_string(), "요약해 ‹폴더›에 둔다"),
        Some("tidy") => ("폴더별로 나누기".to_string(), "분류해 ‹폴더›로 옮긴다"),
        Some("move") => ("다른 폴더로 옮기기".to_string(), "‹폴더›로 옮긴다"),
        Some("meta") => ("태그 달기".to_string(), "‹무엇›으로 태그를 단다"),
        Some("report") => ("보고서로 묶기".to_string(), "보고서로 묶어 ‹폴더›에 둔다"),
        Some("rewrite") => ("다시 쓰기".to_string(), "다시 쓴다"),
        Some("lint") => ("점검하기".to_string(), "점검한다"),
        Some("wiki_add") => ("주제 노트에 추가".to_string(), "주제 노트에 추가한다"),
        Some("wiki_update") => ("주제 노트 업데이트".to_string(), "주제 노트를 업데이트한다"),
        Some("wiki_rewrite") => ("주제 노트 새로 정리".to_string(), "주제 노트를 새로 정리한다"),
        _ => return None,
    };

    // 위키/보고서 등 목적어가 바뀌는 경우 `…를` → `…로` 조사 보정
    let adjusted_prefix = if matches!(
        matched_spec.map(|v| v.id.as_str()),
        Some("wiki_update" | "wiki_add" | "wiki_rewrite")
    ) {
        if let Some(stripped) = prefix.strip_suffix("를").or_else(|| prefix.strip_suffix("을")) {
            let last_word = stripped.split_whitespace().last().unwrap_or("");
            if !last_word.is_empty() {
                let with_josa = nl_parser::attach_josa(last_word, "으로/로");
                let head = stripped[..stripped.len() - last_word.len()].trim_end();
                if head.is_empty() {
                    with_josa
                } else {
                    format!("{head} {with_josa}")
                }
            } else {
                prefix.to_string()
            }
        } else {
            prefix.to_string()
        }
    } else {
        prefix.to_string()
    };

    Some((label, format!("{adjusted_prefix} {replacement_clause}")))
}

fn line_order_key(line: &str) -> (u8, usize) {
    match line {
        "t" => (0, 0),
        "n" => (2, 0),
        s => match s.parse::<usize>() {
            Ok(i) => (1, i),
            Err(_) => (3, 0),
        },
    }
}

/// §4 13종 질문 프리셋 빌더 — LLM 이 낸 `{kind, line, candidates?, default?, ask_tail?}` 로 질문 글과 보기를 만들고,
/// 각 보기 `text` 를 `nl_parser` 로 재검증해 실패한 보기는 버린다.
/// 판단이 필요해 모델만 낼 수 있는 질문 종류 — 나머지(빈칸·둘 곳·폴더·노트·지침·동사·판독 불가)는 코드가 검사 문제에서 정한다(§5.2).
const MODEL_QUESTION_KINDS: [&str; 4] = ["Q-scope", "Q-what", "Q-tag", "Q-often"];

/// §5.2 질문은 코드가 정한다 — 다듬은 카드의 검사 문제(코드·줄) → 줄마다 질문 하나(● 가 ○ 보다 먼저).
/// 모델이 고를 수 있는 것은 보기 후보의 순서(`hints`)와 판단 질문(`MODEL_QUESTION_KINDS`)뿐이다.
fn questions_from_problems(problems: &[passed::NlSystemProblem], steps: &[String], vocab: &WorkspaceVocab) -> Vec<RawQuestion> {
    let kind_of = |p: &passed::NlSystemProblem| -> Option<&'static str> {
        let i: usize = p.line.parse().ok()?; // 언제·알림 줄은 넘겨짚기 금지(§1.4) — 판독 불가는 검사 ● 로 남는다
        let line = steps.get(i)?;
        let parsed = nl_parser::parse_line("step", line, &vocab.folder_names, &vocab.note_titles, &vocab.locale);
        let sp = parsed.step.as_ref()?;
        let verb = sp.verb.as_ref().map(|v| v.id.as_str()).unwrap_or("");
        Some(match p.code.as_str() {
            "nl_hole" if sp.subject.as_ref().is_some_and(|s| s.kind == "hole") => "Q-folder",
            "nl_hole" if sp.dest.as_ref().is_some_and(|d| d.kind == "hole") => "Q-dest",
            "nl_hole" => "Q-note",
            "nl_bad_subject" => "Q-folder",
            "nl_dest_required" | "nl_loop" => "Q-dest",
            "nl_guide_is_folder" => "Q-guide",
            "nl_no_verb" if sp.ambiguous_verb.is_some() => "Q-verb",
            "nl_no_verb" | "nl_multi_verb" => "Q-free",
            "nl_unknown" => {
                let w = p.params.get("word").and_then(Value::as_str).unwrap_or("");
                if w.contains('「') {
                    "Q-note"
                } else if w.contains("폴더") {
                    "Q-folder"
                } else {
                    return None; // 확인된 미등록 낱말(날짜순으로 등)은 실행 지시로 남긴다
                }
            }
            // ponytail: 지침 질문은 위키 동사만 — 요약·다시 쓰기의 지침 없음 ○ 은 검사 표시로 충분하다(사례 기대값). 묻고 싶어지면 여기 동사를 늘린다.
            "nl_no_guide" if matches!(verb, "wiki_update" | "wiki_rewrite") => "Q-guide",
            "nl_token_heavy" => "Q-scope",
            _ => return None,
        })
    };
    let mut out: Vec<RawQuestion> = Vec::new();
    for level in ["error", "warning"] {
        for p in problems.iter().filter(|p| p.level == level) {
            let Some(kind) = kind_of(p) else { continue };
            if out.iter().any(|q| q.line == p.line) {
                continue;
            }
            out.push(RawQuestion { kind: kind.into(), line: p.line.clone(), candidates: vec![], default_idx: None, ask_tail: None });
        }
    }
    out.sort_by_key(|q| q.line.parse::<usize>().unwrap_or(usize::MAX));
    out
}

fn build_questions(
    raw_questions: &[RawQuestion],
    when_line: &str,
    orig_when: &str,
    steps: &[String],
    notify_line: &str,
    vocab: &WorkspaceVocab,
    problems: &[passed::NlSystemProblem],
    loop_steps: &[usize],
) -> Vec<RefineQuestion> {
    let lex = nl_parser::lexicon(&vocab.locale);
    let mut built: Vec<RefineQuestion> = Vec::new();

    for raw in raw_questions {
        let Some(preset) = lex.question_presets.items.get(&raw.kind) else {
            crate::diag::warn("automation", "nl_refine_unknown_question_kind", format!("unknown kind: {}", raw.kind));
            continue;
        };
        if is_assumed_time_question(
            raw,
            when_line,
            orig_when,
            &vocab.folder_names,
            &vocab.note_titles,
            &vocab.locale,
            problems,
        ) {
            continue;
        }

        let (role, target_line, step_idx_opt): (&str, &str, Option<usize>) = match raw.line.as_str() {
            "t" => ("when", when_line, None),
            "n" => ("notify", notify_line, None),
            idx_str => match idx_str.parse::<usize>() {
                Ok(i) if i < steps.len() => ("step", steps[i].as_str(), Some(i)),
                _ => {
                    crate::diag::warn("automation", "nl_refine_bad_question_line", format!("invalid line: {}", raw.line));
                    continue;
                }
            },
        };

        let base_parsed = nl_parser::parse_line(role, target_line, &vocab.folder_names, &vocab.note_titles, &vocab.locale);
        let sp = base_parsed.step.as_ref();
        let base_unknown: HashSet<String> = match role {
            "step" => sp.map(|s| s.unknown.iter().cloned().collect()).unwrap_or_default(),
            "when" => base_parsed.when.as_ref().map(|w| w.unknown.iter().cloned().collect()).unwrap_or_default(),
            _ => base_parsed.notify.as_ref().map(|n| n.unknown.iter().cloned().collect()).unwrap_or_default(),
        };

        let target_token = raw
            .candidates
            .first()
            .filter(|_| matches!(raw.kind.as_str(), "Q-folder" | "Q-note") && !target_line.contains('‹'))
            .cloned();
        let template_target = match raw.kind.as_str() {
            "Q-verb" => sp
                .and_then(|s| s.ambiguous_verb.as_deref())
                .map(|w| w.trim_end_matches("해줘").trim_end_matches("해").to_string())
                .filter(|w| !w.is_empty())
                .unwrap_or_else(|| "정리".into()),
            "Q-folder" => base_unknown
                .iter()
                .next()
                .map(|u| u.trim_end_matches("를").trim_end_matches("을").trim_end_matches("에").to_string())
                .or(target_token)
                .unwrap_or_else(|| "폴더".into()),
            "Q-note" => base_unknown
                .iter()
                .next()
                .map(|u| u.trim_matches(|c| c == '「' || c == '」').to_string())
                .or(target_token)
                .unwrap_or_else(|| "지침".into()),
            _ => String::new(),
        };

        let verb_name = sp
            .and_then(|s| s.verb.as_ref())
            .map(|v| v.word.as_str())
            .unwrap_or("실행");
        let mut ask = preset
            .ask_template
            .replace("{artifact}", artifact_label(sp, &vocab.locale))
            .replace("{verb}", verb_name)
            .replace("{target}", &template_target);
        if let Some(tail) = raw.ask_tail.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            ask = format!("{ask} {tail}");
        }

        if raw.kind == "Q-free" {
            built.push(RefineQuestion {
                kind: raw.kind.clone(),
                line: raw.line.clone(),
                ask,
                candidates: raw.candidates.clone(),
                default_idx: None,
                options: vec![],
                blocking: false,
            });
            continue;
        }

        let mut raw_options: Vec<RefineOption> = Vec::new();
        match raw.kind.as_str() {
            "Q-dest" => {
                for cand in raw
                    .candidates
                    .iter()
                    .filter(|c| vocab.folder_names.iter().any(|f| f == *c))
                    .take(2)
                {
                    if let Some(txt) = rewrite_dest_to_folder(target_line, sp, cand, &vocab.locale) {
                        let label = if vocab.locale == "ko" {
                            format!("{cand} 폴더")
                        } else {
                            cand.clone()
                        };
                        raw_options.push(RefineOption {
                            label,
                            line: raw.line.clone(),
                            text: Some(txt),
                            loop_warning: false,
                        });
                    }
                }
                if lex.question_presets.always_show_same_folder_in_dest {
                    if let Some(same_label) = preset.same_folder_option.as_deref() {
                        let same_txt = rewrite_dest_to_same_place(target_line, sp, &vocab.locale);
                        let verb_id = sp.and_then(|s| s.verb.as_ref()).map(|v| v.id.as_str()).unwrap_or("");
                        let step_loops = step_idx_opt.is_some_and(|i| loop_steps.contains(&i))
                            || matches!(verb_id, "summarize" | "report" | "move" | "tidy");
                        let warn = step_loops && preset.loop_warning.is_some();
                        raw_options.push(RefineOption {
                            label: same_label.to_string(),
                            line: raw.line.clone(),
                            text: same_txt,
                            loop_warning: warn,
                        });
                    }
                }
                if raw_options.len() < 3 {
                    if let Some(new_folder_opt) = preset.default_options.iter().find(|o| o.contains("새 폴더") || o.contains("New folder") || o.contains("Nouveau dossier")) {
                        raw_options.push(RefineOption {
                            label: new_folder_opt.clone(),
                            line: raw.line.clone(),
                            text: None,
                            loop_warning: false,
                        });
                    }
                }
            }
            "Q-guide" => {
                for cand in raw
                    .candidates
                    .iter()
                    .filter(|c| vocab.note_titles.iter().any(|n| n == *c))
                    .take(2)
                {
                    let label = if vocab.locale == "ko" {
                        format!("「{cand}」대로")
                    } else {
                        cand.clone()
                    };
                    let txt = insert_guide_into_step(target_line, cand, sp);
                    raw_options.push(RefineOption {
                        label,
                        line: raw.line.clone(),
                        text: Some(txt),
                        loop_warning: false,
                    });
                }
                if let Some(create_opt) = preset.default_options.first().filter(|o| *o != &preset.escape_option) {
                    raw_options.push(RefineOption {
                        label: create_opt.clone(),
                        line: raw.line.clone(),
                        text: None,
                        loop_warning: false,
                    });
                }
            }
            "Q-folder" => {
                for cand in raw
                    .candidates
                    .iter()
                    .filter(|c| vocab.folder_names.iter().any(|f| f == *c))
                    .take(2)
                {
                    let rep = if vocab.locale == "ko" { format!("{cand} 폴더") } else { cand.clone() };
                    let txt = if target_line.contains("‹폴더›") {
                        target_line.replacen("‹폴더›", &rep, 1)
                    } else if target_line.contains(&format!("{template_target} 폴더")) {
                        target_line.replacen(&format!("{template_target} 폴더"), &rep, 1)
                    } else {
                        target_line.replacen(&template_target, cand, 1)
                    };
                    let label = if vocab.locale == "ko" { format!("{cand} 폴더") } else { cand.clone() };
                    raw_options.push(RefineOption {
                        label,
                        line: raw.line.clone(),
                        text: Some(txt),
                        loop_warning: false,
                    });
                }
                if let Some(create_tpl) = preset.default_options.first().filter(|o| *o != &preset.escape_option) {
                    raw_options.push(RefineOption {
                        label: create_tpl.replace("{target}", &template_target),
                        line: raw.line.clone(),
                        text: None,
                        loop_warning: false,
                    });
                }
            }
            "Q-note" => {
                for cand in raw
                    .candidates
                    .iter()
                    .filter(|c| vocab.note_titles.iter().any(|n| n == *c))
                    .take(2)
                {
                    let txt = if target_line.contains("‹노트›") {
                        target_line.replacen("‹노트›", &format!("「{cand}」"), 1)
                    } else {
                        target_line.replacen(&template_target, cand, 1)
                    };
                    raw_options.push(RefineOption {
                        label: format!("「{cand}」"),
                        line: raw.line.clone(),
                        text: Some(txt),
                        loop_warning: false,
                    });
                }
                if let Some(create_tpl) = preset.default_options.first().filter(|o| *o != &preset.escape_option) {
                    raw_options.push(RefineOption {
                        label: create_tpl.replace("{target}", &template_target),
                        line: raw.line.clone(),
                        text: None,
                        loop_warning: false,
                    });
                }
            }
            "Q-verb" => {
                let cands: Vec<String> = if raw.candidates.is_empty() {
                    preset.default_options.iter().filter(|o| *o != &preset.escape_option).cloned().collect()
                } else {
                    raw.candidates.clone()
                };
                for cand in cands.iter().take(3) {
                    if let Some((label, txt)) = rewrite_verb_option(target_line, sp, cand, &vocab.locale) {
                        raw_options.push(RefineOption {
                            label,
                            line: raw.line.clone(),
                            text: Some(txt),
                            loop_warning: false,
                        });
                    }
                }
            }
            "Q-tag" => {
                let cands: Vec<String> = if raw.candidates.is_empty() {
                    preset.default_options.iter().filter(|o| *o != &preset.escape_option).take(3).cloned().collect()
                } else {
                    raw.candidates.iter().take(3).cloned().collect()
                };
                for cand in cands {
                    let josa_word = nl_parser::attach_josa(&cand, "으로/로");
                    let txt = if target_line.contains("‹무엇›") {
                        target_line.replacen("‹무엇›", &cand, 1)
                    } else if let Some(v) = sp.and_then(|s| s.verb.as_ref()) {
                        if let Some(pos) = target_line.rfind(&v.word) {
                            format!("{} {josa_word} 태그를 단다", target_line[..pos].trim_end())
                        } else {
                            format!("{josa_word} 태그를 단다")
                        }
                    } else {
                        format!("{josa_word} 태그를 단다")
                    };
                    raw_options.push(RefineOption {
                        label: cand,
                        line: raw.line.clone(),
                        text: Some(txt),
                        loop_warning: false,
                    });
                }
            }
            "Q-what" => {
                let cands: Vec<String> = if raw.candidates.is_empty() {
                    preset.default_options.iter().filter(|o| *o != &preset.escape_option).take(2).cloned().collect()
                } else {
                    raw.candidates.iter().take(2).cloned().collect()
                };
                for cand in cands {
                    let txt = insert_instruction_into_step(target_line, &cand, sp);
                    raw_options.push(RefineOption {
                        label: cand,
                        line: raw.line.clone(),
                        text: Some(txt),
                        loop_warning: false,
                    });
                }
            }
            "Q-scope" => {
                if vocab.locale == "ko" {
                    if let Some(subj_folder) = sp.and_then(|s| s.subject.as_ref()).and_then(|s| s.name.as_deref()) {
                        let base = target_line
                            .replace(&format!("{subj_folder} 폴더를 "), &format!("{subj_folder} 폴더에서 "))
                            .replace("전부", "");
                        let changed_txt = if base.contains(&format!("{subj_folder} 폴더에서 ")) {
                            base.replacen(&format!("{subj_folder} 폴더에서 "), &format!("{subj_folder} 폴더에서 바뀐 노트를 "), 1)
                        } else {
                            format!("{subj_folder} 폴더에서 바뀐 노트를 점검한다")
                        };
                        let new_txt = if base.contains(&format!("{subj_folder} 폴더에서 ")) {
                            base.replacen(&format!("{subj_folder} 폴더에서 "), &format!("{subj_folder} 폴더에서 새로 온 노트를 "), 1)
                        } else {
                            format!("{subj_folder} 폴더에 새로 온 노트를 점검한다")
                        };
                        raw_options.push(RefineOption {
                            label: "바뀐 노트만".into(),
                            line: raw.line.clone(),
                            text: Some(changed_txt),
                            loop_warning: false,
                        });
                        raw_options.push(RefineOption {
                            label: "새로 온 노트만".into(),
                            line: raw.line.clone(),
                            text: Some(new_txt),
                            loop_warning: false,
                        });
                    }
                }
                if raw_options.is_empty() {
                    for opt in preset.default_options.iter().filter(|o| *o != &preset.escape_option).take(2) {
                        raw_options.push(RefineOption {
                            label: opt.clone(),
                            line: raw.line.clone(),
                            text: None,
                            loop_warning: false,
                        });
                    }
                }
            }
            "Q-often" => {
                let time_part = base_parsed.when.as_ref().and_then(|w| w.time.as_deref()).unwrap_or("09:00");
                let weekly_txt = if vocab.locale == "ko" {
                    format!("매주 월 {time_part}")
                } else {
                    format!("Every Monday {time_part}")
                };
                let manual_txt = if vocab.locale == "ko" { "직접 실행" } else { "Manual" };
                raw_options.push(RefineOption {
                    label: preset.default_options.first().cloned().unwrap_or_else(|| "매주".into()),
                    line: "t".into(),
                    text: Some(weekly_txt),
                    loop_warning: false,
                });
                raw_options.push(RefineOption {
                    label: preset.default_options.last().cloned().unwrap_or_else(|| "직접 실행할 때만".into()),
                    line: "t".into(),
                    text: Some(manual_txt.into()),
                    loop_warning: false,
                });
            }
            "Q-cands" => {
                let valid_cands: Vec<&String> = raw
                    .candidates
                    .iter()
                    .filter(|c| vocab.folder_names.iter().any(|f| f == *c))
                    .take(2)
                    .collect();
                for cand in valid_cands {
                    if let Some(txt) = rewrite_dest_to_folder(target_line, sp, cand, &vocab.locale) {
                        raw_options.push(RefineOption {
                            label: format!("{cand} 폴더"),
                            line: raw.line.clone(),
                            text: Some(txt),
                            loop_warning: false,
                        });
                    }
                }
                for opt in preset.default_options.iter().filter(|o| *o != &preset.escape_option).take(2) {
                    raw_options.push(RefineOption {
                        label: opt.clone(),
                        line: raw.line.clone(),
                        text: None,
                        loop_warning: false,
                    });
                }
            }
            "Q-split" => {
                for (idx, cand) in raw.candidates.iter().take(2).enumerate() {
                    let parsed_cand = nl_parser::parse_line("step", cand, &vocab.folder_names, &vocab.note_titles, &vocab.locale);
                    let has_valid = parsed_cand.step.is_some_and(|s| s.verb.is_some());
                    raw_options.push(RefineOption {
                        label: if has_valid { format!("나눈 안 {}", idx + 1) } else { cand.clone() },
                        line: raw.line.clone(),
                        text: has_valid.then(|| cand.clone()),
                        loop_warning: false,
                    });
                }
            }
            "Q-end" => {
                let cleaned = sp
                    .map(|s| {
                        let mut line = target_line.to_string();
                        for vw in &s.vague_words {
                            line = line.replace(vw, "");
                        }
                        line.split_whitespace().collect::<Vec<_>>().join(" ")
                    })
                    .unwrap_or_else(|| target_line.to_string());
                for opt in preset.default_options.iter().filter(|o| *o != &preset.escape_option).take(2) {
                    let opt_txt = if !cleaned.is_empty() && cleaned != target_line {
                        Some(cleaned.clone())
                    } else {
                        None
                    };
                    raw_options.push(RefineOption {
                        label: opt.clone(),
                        line: raw.line.clone(),
                        text: opt_txt,
                        loop_warning: false,
                    });
                }
            }
            _ => {}
        }

        // 모든 non-null 보기 `text` 를 `nl_parser` 로 재검증하고, 실패한 보기는 버린다(§4).
        let mut validated: Vec<RefineOption> = Vec::new();
        let mut seen_labels: HashSet<String> = HashSet::new();
        for opt in raw_options {
            if !seen_labels.insert(opt.label.clone()) {
                continue;
            }
            let opt_role = match opt.line.as_str() {
                "t" => "when",
                "n" => "notify",
                _ => "step",
            };
            if let Some(ref txt) = opt.text {
                if !option_passes_parser(
                    opt_role,
                    txt,
                    &base_unknown,
                    &vocab.folder_names,
                    &vocab.note_titles,
                    &vocab.locale,
                ) {
                    crate::diag::warn("automation", "nl_refine_invalid_option", format!("dropped invalid option '{}': {txt}", opt.label));
                    continue;
                }
            }
            validated.push(opt);
        }

        // 빠져나갈 보기(text: null)가 1개 이상 있고 전체 2~4개가 되도록 맞춘다(§4).
        while validated.len() > 3 {
            if let Some(pos) = validated.iter().rposition(|o| o.text.is_some() && !o.loop_warning) {
                validated.remove(pos);
            } else {
                validated.pop();
            }
        }
        if !validated.iter().any(|o| o.text.is_none()) {
            validated.push(RefineOption {
                label: preset.escape_option.clone(),
                line: raw.line.clone(),
                text: None,
                loop_warning: false,
            });
        }
        if validated.len() < 2 {
            let fallback_lbl = preset
                .default_options
                .iter()
                .find(|o| *o != &preset.escape_option && !validated.iter().any(|v| v.label == **o))
                .cloned()
                .unwrap_or_else(|| "직접 수정".to_string());
            validated.insert(
                0,
                RefineOption {
                    label: fallback_lbl,
                    line: raw.line.clone(),
                    text: None,
                    loop_warning: false,
                },
            );
        }
        if validated.len() > 4 {
            validated.truncate(4);
        }

        let default_idx = raw.default_idx.filter(|&i| i < validated.len());
        built.push(RefineQuestion {
            kind: raw.kind.clone(),
            line: raw.line.clone(),
            ask,
            candidates: raw.candidates.clone(),
            default_idx,
            options: validated,
            blocking: false,
        });
    }

    built.sort_by_key(|q| line_order_key(&q.line));
    built.truncate(lex.question_presets.max_questions_per_check);
    built
}

/// 카드 전체 AI 다듬기 — `TextTransport` 를 주입받아 테스트·실호출이 같은 파이프라인을 탄다.
/// 거절 기록(§5.2c) — 받지 않은 다듬기를 로컬 파일 `refine-rejects.jsonl`(data_dir) 에 한 줄씩. 개선점 찾기·회귀 사례 올리기용
/// (`node scripts/brain-rejects-to-cases.mjs`). 사용자가 쓴 카드 줄과 모델 칸(폴더·노트는 id)·거절 까닭만 — 노트 본문은 없다. 기기 밖으로 안 나간다.
#[cfg(test)]
thread_local! {
    /// 실측 도구가 행마다 거절 까닭을 본다(refine_eval). 같은 스레드에서 block_on 으로 돈다.
    pub(crate) static LAST_REJECTS: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

fn record_reject(source: &str, provider: &str, card: &RefineCardInput, problems: &[passed::NlSystemProblem], why: &[String], slots: Option<&Value>) {
    #[cfg(test)]
    LAST_REJECTS.with(|r| r.borrow_mut().extend(why.iter().map(|w| format!("{source}: {w}"))));
    let entry = json!({
        "ts": crate::util::now_iso(),
        "source": source,
        "provider": provider,
        "locale": card.locale,
        "input": { "when": card.when, "steps": card.steps, "notify": card.notify },
        "problems": problems.iter().map(|p| format!("{}@{}", p.code, p.line)).collect::<Vec<_>>(),
        "why": why,
        "slots": slots.cloned().unwrap_or(Value::Null),
    });
    crate::diag::append_capped_jsonl("refine-rejects.jsonl", &entry, REJECTS_KEPT);
}

// ponytail: 최근 300건만(오래된 줄부터 버림) — 파일 하나라 순환 로그 없이 다시 쓴다. 많아지면 날짜별 파일로.
const REJECTS_KEPT: usize = 300;

/// 실측 도구용 — 입력 카드의 ● 개수(다듬기 전 기준선).
#[cfg(test)]
pub(crate) fn input_error_count(conn: &Connection, card: &RefineCardInput) -> AppResult<usize> {
    let vocab = load_workspace_vocab(conn, &card.workspace_id, card.locale.as_deref())?;
    Ok(inspect(card, &vocab).problems.iter().filter(|p| p.level == "error").count())
}

fn inspect(card: &RefineCardInput, vocab: &WorkspaceVocab) -> passed::NlCardCheck {
    passed::inspect_nl_card(&card.when, &card.steps, &card.notify, &vocab.folders, &vocab.note_titles, &vocab.folder_note_counts, &vocab.locale)
}

/// §5.2a 코드 다듬기를 적용한 카드와 그 검사·변경. 보존 검사에 걸리면(코드 버그) 원문 그대로 + 진단.
fn code_layer(input: RefineCardInput, check: passed::NlCardCheck, vocab: &WorkspaceVocab, dec: &Decisions) -> (RefineCardInput, passed::NlCardCheck, Vec<RefineChange>) {
    if vocab.locale != "ko" {
        return (input, check, vec![]);
    }
    let fx = super::nl_autofix::autofix(&input.when, &input.steps, &input.notify, &check.problems, dec, &vocab.folder_names, &vocab.note_titles);
    if fx.when == input.when.trim() && fx.steps == input.steps.iter().map(|s| s.trim().to_string()).collect::<Vec<_>>() && fx.notify == input.notify.trim() {
        return (input, check, vec![]);
    }
    // 나누다 보면 단계 상한을 넘을 수 있다(20줄 × 동사 셋 = 60) — 상한을 넘기면 고치지 않는다(입력 검사와 같은 천장).
    if fx.steps.len() > MAX_STEPS {
        crate::diag::warn("automation", "nl_autofix_too_many_steps", format!("{} > {MAX_STEPS}", fx.steps.len()));
        return (input, check, vec![]);
    }
    let changes: Vec<RefineChange> = fx.changes.iter().map(|(k, w)| RefineChange { kind: k.clone(), why: w.clone() }).collect();
    let book = IdBook::new(&input, vocab, dec);
    let why = conservation_violations(&input, (&fx.when, &fx.steps, &fx.notify), &changes, &check.problems, &book, vocab);
    if !why.is_empty() {
        crate::diag::warn("automation", "nl_autofix_conservation", why.join("; "));
        record_reject("code", "", &input, &check.problems, &why, None);
        return (input, check, vec![]);
    }
    let card = RefineCardInput { when: fx.when, steps: fx.steps, notify: fx.notify, ..input };
    let check = inspect(&card, vocab);
    (card, check, changes)
}

pub async fn refine_card_with_transport<T: TextTransport>(
    db: &Mutex<Connection>,
    input: RefineCardInput,
    transport: &T,
) -> AppResult<RefineCardResult> {
    validate_input(&input)?;

    let (vocab, sys_check, can_skip, dec) = {
        let conn = db.lock();
        let vocab = load_workspace_vocab(&conn, &input.workspace_id, input.locale.as_deref())?;
        let sys_check = inspect(&input, &vocab);
        let dec = decisions::load(&conn, &input.workspace_id)?;
        let can_skip = !sys_check.has_errors
            && match input.group_id.as_deref().filter(|g| !g.trim().is_empty()) {
                Some(gid) => passed::get(&conn, gid)?.is_some_and(|(old_def, _, _)| signatures_match(&old_def, &input.when, &input.steps, &input.notify)),
                None => false,
            };
        (vocab, sys_check, can_skip, dec)
    };

    if can_skip {
        return Ok(RefineCardResult {
            when: input.when.trim().to_string(),
            steps: input.steps.iter().map(|s| s.trim().to_string()).collect(),
            notify: input.notify.trim().to_string(),
            changes: vec![],
            questions: vec![],
            note: String::new(),
            skipped_ai: true,
            ai_rejected: false,
            ai_unavailable: None,
            system_problems: sys_check.problems,
        });
    }

    // §5.2a 코드 다듬기 층 — 단어집·파서로 풀 수 있는 고침은 AI 전에 코드가. 그 결과도 보존 검사를 지나야 받는다.
    let original_when = input.when.clone(); // 넘겨짚은 시각 질문 거르기는 사용자가 쓴 언제 줄 기준
    let (input, sys_check, code_changes) = code_layer(input, sys_check, &vocab, &dec);
    // 코드가 다 못 읽은 줄(판독 불가·엉킨 문장 = Q-free 감)이 남았을 때만 AI 를 부른다.
    // 검사가 문제를 못 찾아도 파서가 줄을 덜 읽은 흔적이 있으면 부른다(§5.3 호출 문턱 — 실측 5장이 AI 없이 뜻이 틀렸다).
    let needs_ai = questions_from_problems(&sys_check.problems, &input.steps, &vocab).iter().any(|q| q.kind == "Q-free")
        || input.steps.iter().any(|l| leftover_reading(l, &vocab));

    let lex = nl_parser::lexicon(&vocab.locale);
    let book = IdBook::new(&input, &vocab, &dec);
    // R1 — AI 를 못 부르면(꺼짐·한도·시간 초과·전송 오류) 카드 전체를 버리지 않는다: 이미 계산한 코드 다듬기·질문을 그대로 돌려주고 `ai_unavailable` 로 알린다.
    let mut ai_unavailable: Option<String> = None;
    let (parsed, provider_label): (Value, String) = if needs_ai {
        let sent: AppResult<(Value, String)> = async {
            let creds = {
                let conn = db.lock();
                super::admit_tidy(&conn, &input.workspace_id, "brain:nl_refine")?
            };
            let system_prompt = build_system_prompt(lex, verb_catalog::catalog(), &vocab.locale);
            let user_text = build_user_payload(&input, &vocab, &book, &sys_check.problems, lex, super::run::is_local(&creds));
            let provider_name = super::run::provider_label(&creds.provider);
            let sent = ai::gateway::Gateway::settled(db, &input.workspace_id, &provider_name, "brain:nl_refine", transport.send_json(creds.provider, creds.endpoint, creds.api_key, creds.model, system_prompt, user_text, response_schema(&book))).await; // 실패한 호출도 센다(Q5)
            Ok((sent?, provider_name))
        }
        .await;
        match sent {
            Ok(v) => v,
            Err(e) => {
                crate::diag::warn("automation", "nl_refine_ai_unavailable", e.code().to_string());
                ai_unavailable = Some(e.code().to_string());
                (json!({}), String::new())
            }
        }
    } else {
        (json!({}), String::new()) // AI 없음 = 코드 다듬기 결과를 그대로(아래 경로가 keep 으로 읽는다)
    };

    let changes: Vec<RefineChange> = parsed
        .get("changes")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| {
                    let kind = v.get("kind").and_then(Value::as_str)?.trim();
                    let why = v.get("why").and_then(Value::as_str)?.trim();
                    if why.is_empty() || !matches!(kind, "split" | "merge" | "drop" | "move" | "rewrite" | "assume") {
                        return None;
                    }
                    Some(RefineChange { kind: kind.to_string(), why: why.to_string() })
                })
                .collect()
        })
        .unwrap_or_default();

    let ai_when = parsed.get("when").and_then(Value::as_str).unwrap_or(&input.when);
    let ai_steps: Option<Vec<String>> = parsed
        .get("steps")
        .and_then(Value::as_array)
        .map(|arr| {
            // 첫 새 줄 = 첫 입력 줄의 일 — 그 줄의 초안으로 모델이 비운 칸을 채운다(§5.3 칸 미리 채우기)
            // keep="<번호>" 인데 칸(동사)을 채운 답 — 그 입력 줄이 못 읽힌 줄이면 고치려던 것(실측: gemma 가 칸을 다 채우고 keep 을 남긴다)
            let arr: Vec<Value> = arr
                .iter()
                .map(|v| {
                    let k = v.get("keep").and_then(|k| k.as_i64().or_else(|| k.as_str().and_then(|s| s.trim().parse().ok())));
                    let has_verb = v.get("verb").and_then(Value::as_str).is_some_and(|x| !x.trim().is_empty() && x != NONE);
                    let unread = k.and_then(|k| input.steps.get(k as usize)).is_some_and(|l| {
                        nl_parser::parse_line("step", l, &vocab.folder_names, &vocab.note_titles, &vocab.locale).step.as_ref().and_then(nl_slots::from_parse).is_none()
                    });
                    let mut v = v.clone();
                    if has_verb && unread {
                        v["keep"] = json!("new");
                    }
                    v
                })
                .collect();
            let arr = &arr;
            let first_new = arr.iter().position(|v| v.get("keep").and_then(Value::as_str).map(str::trim) == Some("new"));
            let first_line = input.steps.first().map(String::as_str).unwrap_or("");
            let first_parse = nl_parser::parse_line("step", first_line, &vocab.folder_names, &vocab.note_titles, &vocab.locale);
            let first_draft = draft_slots(first_line, &vocab.folder_names, &vocab.note_titles, lex);
            let first_verb = first_parse.step.as_ref().and_then(|sp| sp.verb.as_ref()).map(|v| v.id.clone());
            let filled: Vec<Value> = arr
                .iter()
                .enumerate()
                .map(|(i, v)| {
                    if Some(i) == first_new && first_parse.step.as_ref().and_then(nl_slots::from_parse).is_none() {
                        fill_from_draft(v, &first_draft, &book, first_verb.as_deref())
                    } else {
                        v.clone()
                    }
                })
                .collect();
            // 새 줄이 있으면 못 읽은 입력 줄을 그대로 남긴 keep 은 고쳐 쓴 줄의 원본 메아리 — 뺀다(실측: 고친 줄 + 원문 줄이 같이 나왔다).
            // 빠진 일이 있으면 보존 검사(lost verb·folder)가 카드째 되돌린다.
            let mut kept_idx: HashSet<i64> = HashSet::new();
            let any_new = filled.iter().any(|v| v.get("keep").and_then(Value::as_str).map(str::trim) == Some("new"));
            let filled: Vec<Value> = filled
                .into_iter()
                .filter(|v| {
                    let k = v.get("keep").and_then(|k| k.as_i64().or_else(|| k.as_str().and_then(|s| s.trim().parse().ok())));
                    let unread = k.and_then(|k| input.steps.get(k as usize)).is_some_and(|l| {
                        nl_parser::parse_line("step", l, &vocab.folder_names, &vocab.note_titles, &vocab.locale).step.as_ref().and_then(nl_slots::from_parse).is_none()
                    });
                    // 같은 입력 줄을 두 번 이상 keep — 첫 번만(실측: gemma 가 한 줄을 세 번 남겼다)
                    let repeat = k.is_some_and(|k| !kept_idx.insert(k));
                    !(any_new && unread) && !repeat
                })
                .collect();
            drop_reput_steps(filled)
                .iter()
                .enumerate()
                .map(|(i, v)| {
                    let line = step_from_ai(v, &input.steps, &book, &vocab);
                    if line.is_none() {
                        // 칸 id·종류만(이름 없음) — 어느 칸이 왜 못 쓰였는지 진단 탭에서 본다.
                        let mut shown = v.clone();
                        if let Some(o) = shown.as_object_mut() {
                            o.remove("what");
                        }
                        crate::diag::warn("automation", "nl_refine_bad_slots", format!("step {i}: {}", shown.to_string().chars().take(240).collect::<String>()));
                    }
                    line
                })
                .collect::<Option<Vec<_>>>()
        })
        .unwrap_or_else(|| Some(input.steps.iter().map(|s| s.trim().to_string()).collect()));
    // 문제 없는 언제·알림 줄은 모델 답을 버리고 원문 그대로 — 보존 검사가 이걸로 카드 전체를 거절하면 맞게 고친 단계까지 잃는다
    // (실측: 칸은 정답인데 "매일 18:00"→"저녁" 하나로 거절).
    let frozen = |line: &str, text: &str| !text.trim().is_empty() && !sys_check.problems.iter().any(|p| p.line == line);
    let when_assumed = nl_parser::parse_line("when", &input.when, &vocab.folder_names, &vocab.note_titles, &vocab.locale).when.is_some_and(|w| !w.assumed.is_empty());
    // 언제 줄이 비었고 단계에 도착 말이 섞였으면 언제 = 도착(코드가 아는 것 — 모델이 비워 둬도) §5.3
    let arrive_when = (input.when.trim().is_empty() && ai_when.trim().is_empty())
        .then(|| input.steps.iter().any(|l| lex.when.arrive_phrases.iter().any(|a| l.contains(a.as_str()))).then(|| lex.when.arrive_phrases.first().cloned()).flatten())
        .flatten();
    let out_when = if let Some(w) = arrive_when {
        w
    } else if frozen("t", &input.when) && !when_assumed { input.when.trim().to_string() } else { validate_ai_when(ai_when, &input.when, &vocab.folder_names, &vocab.note_titles, &vocab.locale) };
    let out_notify = if frozen("n", &input.notify) { input.notify.trim().to_string() } else { notify_from_ai(parsed.get("notify").and_then(Value::as_str), &input.notify, &vocab) };

    // §5.1-4 카드 단위 — 칸을 못 쓰거나 보존을 어기면 입력 카드 그대로(줄 단위 땜질 없음).
    let why = match &ai_steps {
        None => vec!["unusable step slots".to_string()],
        Some(steps) if steps.is_empty() && !input.steps.is_empty() => vec!["empty steps".to_string()],
        Some(steps) => conservation_violations(&input, (&out_when, steps, &out_notify), &changes, &sys_check.problems, &book, &vocab),
    };
    let accepted = why.is_empty();
    if !accepted {
        crate::diag::warn("automation", "nl_refine_conservation", why.join("; "));
        record_reject("ai", &provider_label, &input, &sys_check.problems, &why, parsed.get("steps"));
    }
    let (final_when, final_steps, final_notify, ai_changes) = match ai_steps {
        Some(steps) if accepted => (out_when, steps, out_notify, changes),
        _ => (input.when.trim().to_string(), input.steps.iter().map(|s| s.trim().to_string()).collect(), input.notify.trim().to_string(), vec![]),
    };
    let changes: Vec<RefineChange> = code_changes.into_iter().chain(ai_changes).collect();

    let final_check = passed::inspect_nl_card(
        &final_when,
        &final_steps,
        &final_notify,
        &vocab.folders,
        &vocab.note_titles,
        &vocab.folder_note_counts,
        &vocab.locale,
    );

    // §5.2 질문 = 코드 판정 + 모델의 판단 질문(받아들인 카드일 때만 — 줄 번호가 그 카드 기준이다). 후보는 모델 힌트 → 없으면 코드 기본.
    let mut raw_questions = questions_from_problems(&final_check.problems, &final_steps, &vocab);
    if accepted {
        for q in parsed.get("questions").and_then(Value::as_array).into_iter().flatten() {
            let (Some(kind), Some(line)) = (q.get("kind").and_then(Value::as_str), q.get("line").and_then(Value::as_str)) else { continue };
            if MODEL_QUESTION_KINDS.contains(&kind) && !raw_questions.iter().any(|r| r.line == line) {
                raw_questions.push(RawQuestion { kind: kind.into(), line: line.into(), candidates: vec![], default_idx: None, ask_tail: None });
            }
        }
    }
    let hints: Vec<(String, Vec<String>)> = parsed
        .get("hints")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|_| accepted)
        .filter_map(|h| {
            let line = h.get("line")?.as_str()?.to_string();
            let ids = h.get("ids")?.as_array()?.iter().filter_map(Value::as_str).map(str::to_string).collect();
            Some((line, ids))
        })
        .collect();
    for q in raw_questions.iter_mut() {
        q.candidates = question_candidates(q, &hints, &book, &final_steps, &vocab);
    }
    raw_questions.sort_by_key(|q| line_order_key(&q.line));

    let questions = build_questions(
        &raw_questions,
        &final_when,
        &original_when,
        &final_steps,
        &final_notify,
        &vocab,
        &final_check.problems,
        &final_check.loop_steps,
    );

    // R2 — 저장을 막는 문제(●)에서 나온 질문 표시. 질문의 줄 글로 그 줄의 자리(t·n·단계 번호)를 찾아 ● 문제가 있는지 본다.
    let mut questions = questions;
    for q in questions.iter_mut() {
        let key = if q.line == "t" || q.line == "n" || q.line.parse::<usize>().is_ok() {
            q.line.clone()
        } else if q.line.trim() == final_when.trim() {
            "t".to_string()
        } else if q.line.trim() == final_notify.trim() {
            "n".to_string()
        } else {
            final_steps.iter().position(|s| s.trim() == q.line.trim()).map(|i| i.to_string()).unwrap_or_default()
        };
        q.blocking = final_check.problems.iter().any(|p| p.level == "error" && p.line == key);
    }

    let note = if accepted { parsed.get("note").and_then(Value::as_str).unwrap_or("").trim().to_string() } else { String::new() };

    Ok(RefineCardResult {
        when: final_when,
        steps: final_steps,
        notify: final_notify,
        changes,
        questions,
        note,
        skipped_ai: false,
        ai_rejected: !accepted,
        ai_unavailable,
        system_problems: final_check.problems,
    })
}

/// 질문 보기 후보(이름) — 모델 힌트 id 를 질문 종류에 맞는 것만 이름으로, 없으면 코드 기본(읽는 폴더·이미 쓴 것을 뺀 노트북 순서).
fn question_candidates(q: &RawQuestion, hints: &[(String, Vec<String>)], book: &IdBook, steps: &[String], vocab: &WorkspaceVocab) -> Vec<String> {
    let wants_folder = matches!(q.kind.as_str(), "Q-dest" | "Q-folder");
    let wants_note = matches!(q.kind.as_str(), "Q-guide" | "Q-note");
    if !wants_folder && !wants_note {
        return vec![];
    }
    let pick = |id: &str| if wants_folder { book.folder(id) } else { book.note(id) }.map(str::to_string);
    let mut out: Vec<String> = hints.iter().filter(|(l, _)| *l == q.line).flat_map(|(_, ids)| ids.iter().filter_map(|id| pick(id))).collect();
    if out.is_empty() {
        let line = q.line.parse::<usize>().ok().and_then(|i| steps.get(i)).map(String::as_str).unwrap_or("");
        out = if wants_folder {
            let reads = nl_parser::parse_line("step", line, &vocab.folder_names, &vocab.note_titles, &vocab.locale)
                .step
                .and_then(|sp| sp.subject)
                .and_then(|s| s.name);
            // 둘 곳 후보는 결과를 담는 역할(기록·자료) 폴더부터 — 위키·받은편지함은 엔진이 맡는다.
            let mut fs: Vec<&(String, String, Option<String>)> = book.folders.iter().filter(|(_, n, _)| Some(n) != reads.as_ref()).collect();
            fs.sort_by_key(|(_, _, role)| match role.as_deref() {
                Some("record") => 0,
                Some("material") => 1,
                None => 2,
                _ => 3,
            });
            fs.into_iter().map(|(_, n, _)| n.clone()).collect()
        } else {
            book.notes.iter().map(|(_, t)| t.clone()).collect()
        };
    }
    out.dedup();
    out.truncate(2);
    out
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::repo::automation::runs;
    use crate::repo::ai::{Provider, TextTransport};
    use crate::repo::automation::{brain, def, groups};

    const AI_TIDY_CASES_JSON: &str = include_str!("../../../specs/brain/ai-tidy-cases.json");

    struct FakeTransport {
        reply: Mutex<Option<String>>,
        calls: Mutex<usize>,
    }

    impl FakeTransport {
        fn returning(reply: &str) -> Self {
            Self {
                reply: Mutex::new(Some(reply.to_string())),
                calls: Mutex::new(0),
            }
        }

        fn call_count(&self) -> usize {
            *self.calls.lock()
        }
    }

    impl TextTransport for FakeTransport {
        async fn send_text(
            &self,
            _provider: Provider,
            _endpoint: String,
            _api_key: Option<String>,
            _model: Option<String>,
            _system: String,
            _user: String,
        ) -> AppResult<String> {
            *self.calls.lock() += 1;
            self.reply
                .lock()
                .take()
                .ok_or_else(|| AppError::Io("FakeTransport reply exhausted".into()))
        }
    }

    pub(crate) fn setup_eval_db() -> (Mutex<Connection>, String) {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        // 로컬 프로필 설정 (프라이버시 게이트 통과)
        let entries = [
            ("ai_enabled", json!(true)),
            ("ai_provider", json!("ollama")),
            ("ai_endpoint", json!("http://localhost:11434")),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect();
        crate::repo::settings::set(&mut conn, &entries).unwrap();

        let mat = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let rec = brain::folder_with_role(&conn, &ws, "record").unwrap().unwrap();
        let wiki = brain::folder_with_role(&conn, &ws, "wiki").unwrap().unwrap();
        let src = brain::folder_with_role(&conn, &ws, "source").unwrap().unwrap();
        conn.execute("UPDATE folders SET name='회의록' WHERE id=?1", [&mat]).unwrap();
        conn.execute("UPDATE folders SET name='기록' WHERE id=?1", [&rec]).unwrap();
        conn.execute("UPDATE folders SET name='위키' WHERE id=?1", [&wiki]).unwrap();
        conn.execute("UPDATE folders SET name='받은편지' WHERE id=?1", [&src]).unwrap();

        let rule_folder = "rule_folder_eval".to_string();
        conn.execute(
            "INSERT INTO folders(id, workspace_id, name, auto_role, ai_excluded, created_at) VALUES (?1, ?2, '자료', NULL, 0, 't')",
            rusqlite::params![&rule_folder, &ws],
        )
        .unwrap();

        for title in ["요약 지침", "위키 쓰는 법"] {
            crate::repo::notes::create(&mut conn, &rule_folder, Some(title.into()), None).unwrap();
        }
        (Mutex::new(conn), ws)
    }

    /// 사례의 기대 출력 카드 → 그 카드를 내는 칸 응답(§5.1). 입력 줄과 같으면 keep, 아니면 파서가 읽은 칸을 id 로.
    fn slot_reply(card: &RefineCardInput, out: &Value, vocab: &WorkspaceVocab) -> Value {
        let book = IdBook::new(card, vocab, &Decisions::default());
        let id_of = |n: &str| book.folder_id(n).or_else(|| book.note_id(n)).map(str::to_string).unwrap_or_else(|| panic!("no id for {n}"));
        let or_none = |v: Option<String>| v.unwrap_or_else(|| NONE.into());
        let steps: Vec<Value> = out["steps"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| {
                let exp = v.as_str().unwrap();
                if let Some(i) = card.steps.iter().position(|s| s.trim() == exp) {
                    return json!({ "keep": i });
                }
                let p = nl_parser::parse_line("step", exp, &vocab.folder_names, &vocab.note_titles, "ko");
                let s = p.step.as_ref().and_then(nl_slots::from_parse).unwrap_or_else(|| panic!("not slot-expressible: {exp}"));
                json!({
                    "keep": -1,
                    "verb": s.verb,
                    "subject_kind": s.subject_kind,
                    "subject_id": or_none(s.subject.as_deref().map(id_of)),
                    "scope": or_none(s.scope),
                    "guide_id": or_none(s.guide.as_deref().map(id_of)),
                    "what": s.what.unwrap_or_default(),
                    "dest_kind": or_none(s.dest_kind),
                    "dest_id": or_none(s.dest.as_deref().map(id_of)),
                })
            })
            .collect();
        let exp_notify = out["notify"].as_str().unwrap();
        let notify = if exp_notify == card.notify.trim() {
            "keep".to_string()
        } else {
            nl_parser::parse_line("notify", exp_notify, &vocab.folder_names, &vocab.note_titles, "ko").notify.and_then(|n| n.channel).unwrap()
        };
        let qs = out["questions"].as_array().unwrap();
        let questions: Vec<Value> = qs
            .iter()
            .filter(|q| MODEL_QUESTION_KINDS.contains(&q["kind"].as_str().unwrap()))
            .map(|q| json!({ "kind": q["kind"], "line": q["line"] }))
            .collect();
        let hints: Vec<Value> = qs
            .iter()
            .map(|q| {
                let ids: Vec<String> = q["candidates"].as_array().into_iter().flatten().filter_map(Value::as_str).filter_map(|n| book.folder_id(n).or_else(|| book.note_id(n)).map(str::to_string)).collect();
                json!({ "line": q["line"], "ids": ids })
            })
            .collect();
        json!({ "when": out["when"], "notify": notify, "steps": steps, "changes": out["changes"], "questions": questions, "hints": hints, "note": out["note"] })
    }

    #[test]
    fn eval_harness_covers_all_14_ai_tidy_cases() {
        let doc: Value = serde_json::from_str(AI_TIDY_CASES_JSON).expect("parse ai-tidy-cases.json");
        let cases = doc["cases"].as_array().expect("cases array");
        assert_eq!(cases.len(), 14);

        let rt = tokio::runtime::Runtime::new().unwrap();
        let (db, ws) = setup_eval_db();
        let vocab = {
            let conn = db.lock();
            load_workspace_vocab(&conn, &ws, Some("ko")).unwrap()
        };

        for c in cases {
            let cid = c["id"].as_str().unwrap();
            let inp = &c["input"];
            let out = &c["output"];

            let card_input = RefineCardInput {
                workspace_id: ws.clone(),
                group_id: None,
                name: inp["name"].as_str().map(str::to_string),
                when: inp["when"].as_str().unwrap().to_string(),
                steps: inp["steps"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_str().unwrap().to_string())
                    .collect(),
                notify: inp["notify"].as_str().unwrap().to_string(),
                locale: Some("ko".to_string()),
            };
            // §5.1 모델 응답 = 칸. 기대 출력 줄이 전부 keep 이나 칸으로 쓸 수 있어야 한다(못 쓰면 여기서 터진다).
            let model_reply = slot_reply(&card_input, out, &vocab).to_string();
            let transport = FakeTransport::returning(&model_reply);

            let res = rt
                .block_on(refine_card_with_transport(&db, card_input, &transport))
                .unwrap_or_else(|e| panic!("case '{cid}' failed: {e}"));

            assert!(!res.skipped_ai, "case '{cid}' should run AI");
            assert_eq!(res.when, out["when"].as_str().unwrap(), "case '{cid}' when");
            let expected_steps: Vec<String> = out["steps"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_string())
                .collect();
            assert_eq!(res.steps, expected_steps, "case '{cid}' steps");
            assert_eq!(res.notify, out["notify"].as_str().unwrap(), "case '{cid}' notify");

            // ⓐ 출력 줄 전부 파서 통과(예외: cannot-read / ambiguous-verb-ask 는 원문 유지)
            for st in &res.steps {
                let p = nl_parser::parse_line("step", st, &vocab.folder_names, &vocab.note_titles, "ko");
                let sp = p.step.unwrap();
                if cid != "cannot-read" && cid != "ambiguous-verb-ask" {
                    assert!(sp.verb.is_some(), "case '{cid}' output step lost verb: {st}");
                    assert!(sp.extra_verbs.is_empty() && !sp.has_connective, "case '{cid}' multi-verb output: {st}");
                }
            }

            // ⓑ 질문 kind · line · 프리셋 규칙(빠져나갈 보기, 2~4개, 최대 3개, 모든 보기 파서 통과) 일치
            // 코드 층에서 끝난 사례(AI 0회)는 모델 몫 판단 질문이 나올 수 없다 — 기대에서 뺀다.
            let ai_called = transport.call_count() > 0;
            let exp_qs: Vec<&Value> = out["questions"].as_array().unwrap().iter().filter(|q| ai_called || !MODEL_QUESTION_KINDS.contains(&q["kind"].as_str().unwrap())).collect();
            assert_eq!(res.questions.len(), exp_qs.len(), "case '{cid}' question count: {:?}", res.questions);
            assert!(res.questions.len() <= 3, "case '{cid}' exceeded max 3 questions");
            for (got_q, exp_q) in res.questions.iter().zip(exp_qs.iter()) {
                assert_eq!(got_q.kind, exp_q["kind"].as_str().unwrap(), "case '{cid}' q kind");
                assert_eq!(got_q.line, exp_q["line"].as_str().unwrap(), "case '{cid}' q line");
                if got_q.kind == "Q-free" {
                    assert!(got_q.options.is_empty(), "case '{cid}' Q-free must have no options");
                } else {
                    assert!(
                        (2..=4).contains(&got_q.options.len()),
                        "case '{cid}' {} option len={}: {:?}",
                        got_q.kind,
                        got_q.options.len(),
                        got_q.options
                    );
                    assert!(
                        got_q.options.iter().any(|o| o.text.is_none()),
                        "case '{cid}' {} missing escape option: {:?}",
                        got_q.kind,
                        got_q.options
                    );
                    if got_q.kind == "Q-dest" {
                        let same = got_q.options.iter().find(|o| o.label.contains("원본과 같은 폴더"));
                        assert!(same.is_some(), "case '{cid}' Q-dest must always include same-folder option");
                        assert!(same.unwrap().loop_warning, "case '{cid}' Q-dest same-folder should carry loop_warning");
                    }
                    for opt in &got_q.options {
                        if let Some(ref txt) = opt.text {
                            let r = match opt.line.as_str() {
                                "t" => "when",
                                "n" => "notify",
                                _ => "step",
                            };
                            assert!(
                                option_passes_parser(r, txt, &HashSet::new(), &vocab.folder_names, &vocab.note_titles, "ko"),
                                "case '{cid}' option failed parser: {txt}"
                            );
                        }
                    }
                }
            }
        }
    }

    /// §5.2a 코드 다듬기 층만으로(모델 0) 사례 기대 줄이 나오는가 — 나온 사례는 AI 를 부르지 않는다.
    #[test]
    fn autofix_alone_reproduces_case_lines() {
        let doc: Value = serde_json::from_str(AI_TIDY_CASES_JSON).unwrap();
        let (db, ws) = setup_eval_db();
        let vocab = load_workspace_vocab(&db.lock(), &ws, Some("ko")).unwrap();
        let mut report = vec![];
        let mut hit = 0;
        for c in doc["cases"].as_array().unwrap() {
            let (inp, out) = (&c["input"], &c["output"]);
            let strs = |v: &Value| v.as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect::<Vec<_>>();
            let card = RefineCardInput { workspace_id: ws.clone(), group_id: None, name: None, when: inp["when"].as_str().unwrap().into(), steps: strs(&inp["steps"]), notify: inp["notify"].as_str().unwrap().into(), locale: Some("ko".into()) };
            let check = inspect(&card, &vocab);
            let (fixed, check2, _) = code_layer(card, check, &vocab, &Decisions::default());
            let needs_ai = questions_from_problems(&check2.problems, &fixed.steps, &vocab).iter().any(|q| q.kind == "Q-free");
            let same = fixed.when == out["when"].as_str().unwrap() && fixed.steps == strs(&out["steps"]) && fixed.notify == out["notify"].as_str().unwrap();
            hit += same as usize;
            if !same {
                report.push(format!("{}: got when={:?} steps={:?} notify={:?} needs_ai={needs_ai}", c["id"], fixed.when, fixed.steps, fixed.notify));
            }
        }
        assert_eq!(hit, 14, "{hit}/14
{}", report.join("
"));
    }

    /// §5.2b 해석 기록 — 한 번 답한 해석은 다음 카드부터 코드 층이 그대로 읽는다(AI 0회, 같은 질문 없음). 다른 낱말엔 번지지 않는다.
    #[test]
    fn recorded_decisions_resolve_the_next_card_without_asking_again() {
        let (db, ws) = setup_eval_db();
        let ask = |steps: &[&str]| run_reply(&db, card("매일 18:00", steps, "챗에", &ws), json!("MUST_NOT_BE_CALLED"));
        let kinds = |r: &RefineCardResult| r.questions.iter().map(|q| q.kind.clone()).collect::<Vec<_>>();
        // 기록 전: 모호 동사는 Q-verb, 없는 폴더는 Q-folder
        let before = ask(&["회의록 폴더에 새로 온 노트를 정리해줘"]);
        assert!(kinds(&before).contains(&"Q-verb".to_string()), "{:?}", before.questions);
        // 질문에 답한 것처럼 기록(전·후 줄에서 뽑는 길 그대로)
        {
            let mut conn = db.lock();
            let vocab = load_workspace_vocab(&conn, &ws, Some("ko")).unwrap();
            let (fa, w, t) = decisions::derive("Q-verb", "회의록 폴더에 새로 온 노트를 정리해줘", "회의록 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다", &vocab.folder_names, &vocab.note_titles).unwrap();
            assert!(decisions::record(&mut conn, &ws, fa, &w, &t, "2026-11-14T00:00:00Z").unwrap());
            let (fa, w, t) = decisions::derive("Q-folder", "회의 폴더를 요약해 기록 폴더에 둔다", "회의록 폴더를 요약해 기록 폴더에 둔다", &vocab.folder_names, &vocab.note_titles).unwrap();
            assert!(decisions::record(&mut conn, &ws, fa, &w, &t, "2026-11-14T00:00:00Z").unwrap());
            // 같은 낱말을 다시 답하면 줄을 바꾼다(겹쳐 쌓지 않음)
            assert!(decisions::record(&mut conn, &ws, false, "정리해줘", "summarize", "2026-11-14T00:00:01Z").unwrap());
            let body: String = conn.query_row("SELECT s.body_md FROM sections s JOIN notes n ON n.id=s.note_id WHERE n.title=?1", [decisions::NOTE_TITLE], |r| r.get(0)).unwrap();
            assert_eq!(body.matches("「정리해줘」").count(), 1, "{body}");
        }
        let after = ask(&["회의록 폴더에 새로 온 노트를 정리해줘"]);
        assert_eq!(after.steps, vec!["회의록 폴더에 새로 온 노트를 요약해 ‹폴더›에 둔다"], "기록대로 요약으로 읽고, 둘 곳은 여전히 묻는다");
        assert!(!kinds(&after).contains(&"Q-verb".to_string()), "같은 질문을 다시 하지 않는다: {:?}", after.questions);
        assert!(after.changes.iter().any(|c| c.why.contains("해석 기록")), "{:?}", after.changes);
        // 기록된 폴더 짝 — 지어낸 폴더로 거절되지 않는다(보존 검사가 기록을 "사용자가 한 말"로 친다)
        let folder = ask(&["회의 폴더를 요약해 기록 폴더에 둔다"]);
        assert_eq!(folder.steps, vec!["회의록 폴더를 요약해 기록 폴더에 둔다"]);
        assert!(!folder.ai_rejected);
        // 다른 낱말엔 번지지 않는다
        let other = ask(&["회의록 폴더에 새로 온 노트를 고쳐줘"]);
        assert_eq!(other.steps, vec!["회의록 폴더에 새로 온 노트를 고쳐줘"]);
        assert!(kinds(&other).contains(&"Q-verb".to_string()));
    }

    /// 규모 리스크 — 큰 노트북(폴더 200·노트 1500)·긴 카드(20줄)에서 응답 스키마·프롬프트 크기와 코드 층 시간. 숫자를 찍고 넉넉한 천장만 건다.
    #[test]
    fn scale_probe_schema_payload_and_code_layer_time() {
        let (db, ws) = setup_eval_db();
        {
            let mut conn = db.lock();
            for i in 0..200 {
                conn.execute("INSERT INTO folders(id, workspace_id, name, auto_role, ai_excluded, created_at) VALUES (?1, ?2, ?3, NULL, 0, 't')", rusqlite::params![format!("sf{i}"), &ws, format!("주제폴더{i}")]).unwrap();
            }
            for i in 0..1500 {
                crate::repo::notes::create(&mut conn, &format!("sf{}", i % 200), Some(format!("노트 제목 {i}")), None).unwrap();
            }
        }
        let vocab = load_workspace_vocab(&db.lock(), &ws, Some("ko")).unwrap();
        let long: Vec<String> = (0..20).map(|i| format!("주제폴더{i} 폴더에 새로 들어온 거 세 줄로 요약하고 프로젝트별로 태그 달아서 위키에 정리해줘")).collect();
        let card = RefineCardInput { workspace_id: ws.clone(), group_id: None, name: None, when: "평일 아침마다".into(), steps: long, notify: "카톡으로".into(), locale: Some("ko".into()) };
        let t0 = std::time::Instant::now();
        let check = inspect(&card, &vocab);
        let (fixed, check2, _) = code_layer(card.clone(), check, &vocab, &Decisions::default());
        let code_ms = t0.elapsed().as_millis();
        let book = IdBook::new(&fixed, &vocab, &Decisions::default());
        let schema = response_schema(&book).to_string();
        let lex = nl_parser::lexicon("ko");
        let payload = build_user_payload(&fixed, &vocab, &book, &check2.problems, lex, true);
        let system = build_system_prompt(lex, verb_catalog::catalog(), "ko");
        println!(
            "SCALE folders={} notes={} steps_in={} steps_out={} code_ms={code_ms} schema_bytes={} enum_whats={} enum_hint_ids={} payload_bytes={} system_bytes={}",
            vocab.folders.len(),
            vocab.note_titles.len(),
            card.steps.len(),
            fixed.steps.len(),
            schema.len(),
            book.whats.len(),
            book.folders.len() + book.notes.len(),
            payload.len(),
            system.len()
        );
        assert!(code_ms < 5_000, "코드 층이 느리다: {code_ms}ms");
        assert!(fixed.steps.len() <= MAX_STEPS, "나눈 결과가 단계 상한을 넘었다: {}", fixed.steps.len());
        assert!(schema.len() < 200_000, "스키마가 너무 크다: {}", schema.len());
    }

    /// §5.2 질문 종류는 코드가 정한다 — 사례의 기대 출력 카드만 검사해 나온 질문(kind·줄)이 기대 질문과 같다. 모델 0.
    #[test]
    fn code_derived_questions_match_case_expectations() {
        let doc: Value = serde_json::from_str(AI_TIDY_CASES_JSON).unwrap();
        let (db, ws) = setup_eval_db();
        let vocab = load_workspace_vocab(&db.lock(), &ws, Some("ko")).unwrap();
        let mut diffs = vec![];
        for c in doc["cases"].as_array().unwrap() {
            let out = &c["output"];
            let steps: Vec<String> = out["steps"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
            let check = passed::inspect_nl_card(
                out["when"].as_str().unwrap(),
                &steps,
                out["notify"].as_str().unwrap(),
                &vocab.folders,
                &vocab.note_titles,
                &vocab.folder_note_counts,
                "ko",
            );
            let got: Vec<(String, String)> = questions_from_problems(&check.problems, &steps, &vocab).into_iter().map(|q| (q.kind, q.line)).collect();
            let want: Vec<(String, String)> = out["questions"]
                .as_array()
                .unwrap()
                .iter()
                .map(|q| (q["kind"].as_str().unwrap().to_string(), q["line"].as_str().unwrap().to_string()))
                .filter(|(k, _)| !MODEL_QUESTION_KINDS.contains(&k.as_str())) // 판단 질문은 모델 몫
                .collect();
            if got != want {
                diffs.push(format!("{}: got {got:?} want {want:?} problems {:?}", c["id"], check.problems.iter().map(|p| (&p.code, &p.line)).collect::<Vec<_>>()));
            }
        }
        assert!(diffs.is_empty(), "{}", diffs.join("\n"));
    }

    #[test]
    fn skips_ai_when_passed_signature_matches_and_no_errors() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let (db, ws) = setup_eval_db();
        let (gid, mat, rec) = {
            let conn = db.lock();
            let mat = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
            let rec = brain::folder_with_role(&conn, &ws, "record").unwrap().unwrap();
            let gid = groups::save_group(
                &conn,
                &groups::GroupInput {
                    workspace_id: ws.clone(),
                    name: "자연어".into(),
                    trigger_kind: "repeat".into(),
                    trigger: json!({ "rrule": "FREQ=DAILY", "start": "2026-11-13", "time": "09:00", "trigger_text": "매일 09:00" }),
                    enabled: false,
                    rules: None,
                    ..Default::default()
                },
                "2026-11-13T00:00:00Z",
            )
            .unwrap();
            let sid = def::save(
                &conn,
                &def::SaveInput {
                    workspace_id: ws.clone(),
                    kind: "move".into(),
                    name: "단계".into(),
                    trigger_kind: "manual".into(),
                    trigger: json!({}),
                    scope: json!({ "folders": [mat] }),
                    instruction: "결정사항만".into(),
                    result: json!({ "where": "note_itself", "move_to": { "folders": [rec] }, "notify_text": "챗에" }),
                    config: json!({ "line": "회의록 폴더에 새로 온 노트를 결정사항만 기록 폴더로 옮긴다" }),
                    grade_overrides: json!({}),
                    ..Default::default()
                },
                "2026-11-13T00:00:00Z",
            )
            .unwrap();
            groups::place(&conn, &sid, &gid, Some(0)).unwrap();
            let rep = passed::check(&conn, &gid, "2026-11-13T01:00:00Z").unwrap();
            assert!(rep.ok, "{rep:?}");
            (gid, mat, rec)
        };
        let _ = (mat, rec);

        // 숫자만 바꾼 동일 서명("09:00" -> "10:00") -> ● 문제 없음 + 서명 일치 → AI 생략!
        let transport = FakeTransport::returning("MUST_NOT_BE_CALLED");
        let res = rt
            .block_on(refine_card_with_transport(
                &db,
                RefineCardInput {
                    workspace_id: ws.clone(),
                    group_id: Some(gid.clone()),
                    name: Some("자연어".into()),
                    when: "매일 10:00".into(),
                    steps: vec!["회의록 폴더에 새로 온 노트를 결정사항만 기록 폴더로 옮긴다".into()],
                    notify: "챗에".into(),
                    locale: Some("ko".into()),
                },
                &transport,
            ))
            .unwrap();
        assert!(res.skipped_ai, "{res:?}");
        assert_eq!(transport.call_count(), 0);

        // 서명이 달라지면 AI 를 호출한다.
        let reply = json!({
            "when": "매일 10:00",
            "steps": [{ "keep": 0 }],
            "notify": "챗에",
            "changes": [],
            "questions": [],
            "note": "ok"
        })
        .to_string();
        let transport2 = FakeTransport::returning(&reply);
        let res2 = rt
            .block_on(refine_card_with_transport(
                &db,
                RefineCardInput {
                    workspace_id: ws,
                    group_id: Some(gid),
                    name: Some("자연어".into()),
                    when: "매주 월 10:00".into(),
                    steps: vec!["회의록 폴더에 새로 온 노트를 결정사항만 기록 폴더로 옮긴다".into()],
                    notify: "챗에".into(),
                    locale: Some("ko".into()),
                },
                &transport2,
            ))
            .unwrap();
        assert!(!res2.skipped_ai);
        // §5.2a 깨끗한 카드는 코드 층에서 끝난다 — 서명이 달라도 AI 0회(코드가 못 읽은 줄이 있을 때만 부른다).
        assert_eq!(transport2.call_count(), 0);
    }

    fn card(when: &str, steps: &[&str], notify: &str, ws: &str) -> RefineCardInput {
        RefineCardInput {
            workspace_id: ws.into(),
            group_id: None,
            name: Some("시험".into()),
            when: when.into(),
            steps: steps.iter().map(|s| s.to_string()).collect(),
            notify: notify.into(),
            locale: Some("ko".into()),
        }
    }

    fn run_reply(db: &Mutex<Connection>, input: RefineCardInput, reply: Value) -> RefineCardResult {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let transport = FakeTransport::returning(&reply.to_string());
        rt.block_on(refine_card_with_transport(db, input, &transport)).unwrap()
    }

    #[test]
    fn filters_invalid_options_assumed_time_questions_and_caps_at_3() {
        let (db, ws) = setup_eval_db();
        // 못 읽는 줄("asdf 해줘")이 있어 AI 를 부른다(§5.2a). 질문 거르기·자르기를 본다.
        let input = card(
            "매일 아침",
            &["회의록 폴더를 요약해 ‹폴더›에 둔다", "이전 결과에 태그를 단다", "이전 결과로 주제 노트를 업데이트한다", "위키 폴더를 점검한다", "asdf 해줘"],
            "챗에",
            &ws,
        );
        let vocab = load_workspace_vocab(&db.lock(), &ws, Some("ko")).unwrap();
        let book = IdBook::new(&input, &vocab, &Decisions::default());
        let fid = |n: &str| book.folder_id(n).unwrap().to_string();
        let nid = |n: &str| book.note_id(n).unwrap().to_string();
        let reply = json!({
            "when": "매일 09:00",
            "notify": "keep",
            "steps": [{ "keep": 0 }, { "keep": 1 }, { "keep": 2 }, { "keep": 3 }, { "keep": 4 }],
            "changes": [],
            "questions": [
                { "kind": "Q-often", "line": "t" },
                { "kind": "Q-tag", "line": "1" },
                { "kind": "Q-dest", "line": "3" },
                { "kind": "Q-scope", "line": "3" }
            ],
            "hints": [
                { "line": "0", "ids": ["f99", fid("기록")] },
                { "line": "2", "ids": ["n99", nid("위키 쓰는 법")] }
            ],
            "note": "테스트"
        });
        let res = run_reply(&db, input, reply);
        assert_eq!(
            res.steps,
            vec!["회의록 폴더를 요약해 ‹폴더›에 둔다", "이전 결과에 태그를 단다", "이전 결과로 주제 노트를 업데이트한다", "위키 폴더를 점검한다", "asdf 해줘"]
        );
        // 넘겨짚은 시각 질문·모델이 낸 Q-dest(코드 몫) 는 빠지고, 코드 질문 + 판단 질문이 줄 순서로 최대 3개.
        assert_eq!(res.questions.iter().map(|q| (q.kind.as_str(), q.line.as_str())).collect::<Vec<_>>(), vec![("Q-dest", "0"), ("Q-tag", "1"), ("Q-guide", "2")]);
        // 없는 id 힌트는 버리고 아는 것만 보기로.
        assert!(res.questions[0].options.iter().any(|o| o.label == "기록 폴더"), "{:?}", res.questions[0].options);
        assert!(res.questions[2].options.iter().any(|o| o.label.contains("위키 쓰는 법")));
    }

    /// W4 R1 — AI 가 필요한 카드인데 AI 호출이 실패하면(전송 오류) 카드 전체가 Err 가 아니다: 코드 다듬기·코드 질문은 그대로 오고 `ai_unavailable` 이 실린다.
    #[test]
    fn w4_ai_failure_keeps_the_code_layer_and_reports_ai_unavailable() {
        let (db, ws) = setup_eval_db();
        // 한국어 "정리해줘" 같은 모호 동사는 코드 층이 질문으로 만들고, 못 읽는 줄("asdf 해줘")이 있어 AI 를 부른다.
        let input = card("매일 09:00", &["회의록 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다", "asdf 해줘"], "챗에", &ws);
        let rt = tokio::runtime::Runtime::new().unwrap();
        let down = FakeTransport { reply: Mutex::new(None), calls: Mutex::new(0) };
        let res = rt.block_on(refine_card_with_transport(&db, input, &down)).expect("AI 실패가 카드 전체의 오류가 아니다");
        assert_eq!(down.call_count(), 1, "AI 를 불렀다가 실패");
        assert!(res.ai_unavailable.is_some(), "{res:?}");
        assert!(!res.ai_rejected);
        assert_eq!(res.steps, vec!["회의록 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다", "asdf 해줘"], "코드 다듬기 결과(여기선 원문)가 그대로");
        assert!(res.system_problems.iter().any(|p| p.line == "1"), "일반 검사 문제는 그대로 실린다");
    }

    /// W4 R2 — 질문에 `blocking`: 저장을 막는 문제(●)에서 나온 질문만 true.
    #[test]
    fn w4_questions_from_error_problems_are_blocking() {
        let (db, ws) = setup_eval_db();
        let input = card("매일 09:00", &["회의록 폴더에 새로 온 노트를 요약해 ‹폴더›에 둔다"], "챗에", &ws); // 빈칸 ‹폴더› = nl_hole ●
        let rt = tokio::runtime::Runtime::new().unwrap();
        let t = FakeTransport { reply: Mutex::new(None), calls: Mutex::new(0) };
        let res = rt.block_on(refine_card_with_transport(&db, input, &t)).unwrap();
        let q = res.questions.iter().find(|q| q.kind == "Q-dest").expect("빈칸 질문");
        assert!(q.blocking, "● 에서 나온 질문 — 통과본을 막는다: {q:?}");
    }

    #[test]
    fn falls_back_safely_when_ai_returns_invalid_lines() {
        let (db, ws) = setup_eval_db();
        // 코드가 못 읽는 줄("asdf 해줘")이 있어야 AI 를 부른다(§5.2a).
        let input = card("매일 09:00", &["회의록 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다", "asdf 해줘"], "챗에", &ws);
        let reply = json!({
            "when": "이해못할언제",
            "notify": "알수없는채널",
            "steps": [{ "keep": -1, "verb": "summarize", "subject_kind": "folder", "subject_id": "f99" }, "회의록 폴더를 요약하고 분류한다"],
            "changes": [],
            "questions": [],
            "note": "망가진 응답"
        });
        let res = run_reply(&db, input, reply);
        assert_eq!(res.when, "매일 09:00");
        assert_eq!(res.notify, "챗에");
        assert_eq!(res.steps, vec!["회의록 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다", "asdf 해줘"]);
        assert!(res.note.is_empty() && res.changes.is_empty(), "받지 않은 응답의 설명은 싣지 않는다");
        assert!(res.ai_rejected, "거절은 화면에 알린다");
    }

    /// §5.1-4 보존 법칙 — Gemma 4 26B 실측에서 나온 실패 꼴마다 카드 전체가 원문으로 돌아온다.
    #[test]
    fn conservation_rejects_observed_failure_patterns() {
        let (db, ws) = setup_eval_db();
        let line = "회의록 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다";
        const UNREAD: &str = "asdf 해줘"; // 코드가 못 읽는 줄 — 이게 있어야 AI 를 부른다(§5.2a)
        let input = || card("매일 09:00", &[line, "이전 결과에 프로젝트 이름으로 태그를 단다", UNREAD], "챗에", &ws);
        let vocab = load_workspace_vocab(&db.lock(), &ws, Some("ko")).unwrap();
        let book = IdBook::new(&input(), &vocab, &Decisions::default());
        let fid = |n: &str| book.folder_id(n).unwrap().to_string();
        let summarize = |scope: &str, guide: &str| json!({ "keep": -1, "verb": "summarize", "subject_kind": "folder", "subject_id": fid("회의록"), "scope": scope, "guide_id": guide, "dest_kind": "folder", "dest_id": fid("기록") });
        let base = |steps: Value, notify: &str| {
            let mut st = steps.as_array().unwrap().clone();
            st.push(json!({ "keep": 2 }));
            json!({ "when": "매일 09:00", "notify": notify, "steps": st, "changes": [{ "kind": "rewrite", "why": "x" }], "questions": [], "note": "고쳤어요" })
        };
        let cases = [
            ("범위 말 소실(새로 온 → 전부)", base(json!([summarize("none", "none"), { "keep": 1 }]), "keep")),
            ("단계 누락(밝히지 않음)", base(json!([{ "keep": 0 }]), "keep")),
            ("시키지 않은 지침(입력에 없는 노트)", base(json!([summarize("new", "n0"), { "keep": 1 }]), "keep")),
            ("꾸밈말 칸에 영어", base(json!([{ "keep": -1, "verb": "summarize", "subject_kind": "folder", "subject_id": fid("회의록"), "scope": "new", "what": "decisions only", "dest_kind": "folder", "dest_id": fid("기록") }, { "keep": 1 }]), "keep")),
            ("꾸밈말 칸에 대상 되풀이", base(json!([{ "keep": -1, "verb": "summarize", "subject_kind": "folder", "subject_id": fid("회의록"), "scope": "new", "what": "새로 온 노트를", "dest_kind": "folder", "dest_id": fid("기록") }, { "keep": 1 }]), "keep")),
            ("입력에 없는 폴더", base(json!([{ "keep": -1, "verb": "summarize", "subject_kind": "folder", "subject_id": fid("회의록"), "scope": "new", "dest_kind": "folder", "dest_id": fid("위키") }, { "keep": 1 }]), "keep")),
        ];
        for (label, reply) in cases {
            let res = run_reply(&db, input(), reply);
            assert_eq!(res.steps, vec![line.to_string(), "이전 결과에 프로젝트 이름으로 태그를 단다".into(), UNREAD.into()], "{label}");
            assert_eq!(res.notify, "챗에", "{label}");
            assert!(res.note.is_empty(), "{label}: 받지 않은 응답");
            assert!(res.ai_rejected, "{label}: 거절 표시");
        }
        // 문제 없는 언제·알림을 바꿔 쓰면 그 칸만 원문으로 — 카드 전체를 버리지 않는다(맞게 고친 단계까지 잃던 것, §5.3).
        for (label, when, notify) in [("깨끗한 언제 바꿔 쓰기", "09:00", "keep"), ("알림 바꿔치기", "매일 09:00", "toast")] {
            let r = json!({ "when": when, "notify": notify, "steps": [{ "keep": 0 }, { "keep": 1 }, { "keep": 2 }], "changes": [], "questions": [], "note": "" });
            let res = run_reply(&db, input(), r);
            assert_eq!((res.when.as_str(), res.notify.as_str()), ("매일 09:00", "챗에"), "{label}: 원문 유지");
            assert!(!res.ai_rejected, "{label}: 그 칸만 버린다");
        }
        // 밝힌 drop 이라도 겹치지 않는 깨끗한 줄(태그 달기)은 못 뺀다.
        let not_redundant = json!({ "when": "매일 09:00", "notify": "keep", "steps": [{ "keep": 0 }, { "keep": 2 }], "changes": [{ "kind": "drop", "why": "겹침" }], "questions": [], "note": "뺐어요" });
        assert_eq!(run_reply(&db, input(), not_redundant).steps.len(), 3, "겹치지 않는 줄 빼기는 거절");
        // 대조: 같은 폴더에 두는 겹친 줄(요약 → 기록, 다시 기록으로 옮기기)은 밝힌 drop 으로 뺄 수 있다.
        // 대조: 받는 응답(줄 그대로 + 밝힌 고침)은 note 까지 싣는다.
        let ok = json!({ "when": "매일 09:00", "notify": "keep", "steps": [{ "keep": 0 }, { "keep": 1 }, { "keep": 2 }], "changes": [], "questions": [], "note": "그대로예요" });
        let res = run_reply(&db, input(), ok);
        assert_eq!(res.steps.len(), 3);
        assert_eq!(res.note, "그대로예요");
        assert!(!res.ai_rejected);
        // 입력에 없던 동사(단계 지어내기)는 거절.
        let added = json!({ "when": "매일 09:00", "notify": "keep", "steps": [{ "keep": 0 }, { "keep": 1 }, { "keep": 2 }, { "keep": "new", "verb": "lint", "subject_kind": "folder", "subject_id": fid("기록") }], "changes": [], "questions": [], "note": "더했어요" });
        assert_eq!(run_reply(&db, input(), added).steps.len(), 3, "지어낸 단계는 거절");
    }

    /// §5.3 칸 미리 채우기 — 문법 자리로 못 읽은 줄에서 원본·둘 곳·범위·지침을 건진다.
    #[test]
    fn draft_slots_reads_loose_lines() {
        let lex = nl_parser::lexicon("ko");
        let folders: Vec<String> = ["회의록", "기록", "위키", "받은편지", "자료"].map(String::from).to_vec();
        let notes = vec!["요약 지침".to_string()];
        let d = |l: &str| draft_slots(l, &folders, &notes, lex);
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        let r = d("회의록폴더 새로온거 요약해서 기록폴더에 넣어조");
        assert_eq!((r.sources, r.dests, r.scope), (s(&["회의록"]), s(&["기록"]), Some("new")));
        let r = d("기록 폴더에 넣어줘, 회의록에 새로 온 거 요약해서");
        assert_eq!((r.sources, r.dests), (s(&["회의록"]), s(&["기록"])), "뒤집힌 순서");
        let r = d("요약해서 기록에 넣어줘");
        assert!(r.sources.is_empty() && r.dests == s(&["기록"]), "원본 없음 = 빈칸 그대로");
        assert_eq!(d("회의록 새로 온 거 요약 지침대로 요약해서 기록에").guide.as_deref(), Some("요약 지침"));
        assert_eq!(d("회의록이랑 자료 폴더 새 노트를 요약해서 기록에 둬").sources, s(&["회의록", "자료"]));
    }

    /// 겹친 줄 빼기 + 첫 줄 칸 채우기 — 실측 응답 모양(gemma4:e2b, "요약해서 기록에 넣어줘").
    #[test]
    fn reput_steps_dropped_and_first_step_filled() {
        let summarize = json!({ "keep": "new", "verb": "summarize", "subject_kind": "hole", "subject_id": "none", "scope": "none", "dest_kind": "folder", "dest_id": "f5" });
        let reput = |verb: &str, dk: &str, di: &str| json!({ "keep": "new", "verb": verb, "subject_kind": "prev", "subject_id": "none", "dest_kind": dk, "dest_id": di });
        assert_eq!(drop_reput_steps(vec![summarize.clone(), reput("summarize", "same_place", "none")]).len(), 1, "그 자리에 다시 요약");
        assert_eq!(drop_reput_steps(vec![summarize.clone(), reput("move", "folder", "f5")]).len(), 1, "같은 곳으로 옮기기");
        assert_eq!(drop_reput_steps(vec![summarize.clone(), reput("move", "folder", "f6")]).len(), 2, "다른 곳으로 옮기기는 남긴다");
        assert_eq!(drop_reput_steps(vec![summarize.clone(), reput("meta", "none", "none")]).len(), 2, "태그 달기는 남긴다");
        let from = |f: &str| json!({ "keep": "new", "verb": "summarize", "subject_kind": "folder", "subject_id": f, "dest_kind": "hole", "dest_id": "none" });
        assert_eq!(drop_reput_steps(vec![from("f4"), from("f4")]).len(), 1, "같은 대상 같은 일 두 번");
        assert_eq!(drop_reput_steps(vec![from("f4"), from("f3")]).len(), 2, "대상 둘(회의록·자료)은 남긴다");
        let hole = json!({ "keep": "new", "verb": "summarize", "subject_kind": "hole", "subject_id": "none", "dest_kind": "hole", "dest_id": "none" });
        assert_eq!(drop_reput_steps(vec![from("f4"), hole]).len(), 1, "빈칸 대상으로 같은 일 또");
        let rw = |k: &str| json!({ "keep": "new", "verb": "rewrite", "subject_kind": k, "subject_id": if k == "folder" { "f6" } else { "none" }, "dest_kind": "same_place", "dest_id": "none" });
        assert_eq!(drop_reput_steps(vec![rw("folder"), rw("prev")]).len(), 1, "다시 쓴 걸 다시 쓰기");

        let (db, ws) = setup_eval_db();
        let vocab = load_workspace_vocab(&db.lock(), &ws, Some("ko")).unwrap();
        let line = "회의록폴더 새로온거 요약해서 기록폴더에 넣어조";
        let inp = card("매일 18:00", &[line], "챗에", &ws);
        let book = IdBook::new(&inp, &vocab, &Decisions::default());
        let lex = nl_parser::lexicon("ko");
        let draft = draft_slots(line, &vocab.folder_names, &vocab.note_titles, lex);
        let junk_inp = card("매일 18:00", &["음 그러니까 회의록 새로 온 거 있잖아 그거 좀 요약 지침대로 세 줄로 요약해서 기록에 넣어줘,"], "챗에", &ws);
        let jb = IdBook::new(&junk_inp, &vocab, &Decisions::default());
        assert!(jb.whats.iter().any(|w| w == "세 줄로"), "진짜 꾸밈말은 보기에 남는다: {:?}", jb.whats);
        for bad in ["그거 좀", "넣어줘,", "요약 지침대로", "지침대로", "새로", "음"] {
            assert!(!jb.whats.iter().any(|w| w.contains(bad)), "꾸밈말 보기에 군말 {bad}: {:?}", jb.whats);
        }
        // 모델이 원본을 prev 로, 둘 곳을 그 자리로 둔 답
        let v = json!({ "keep": "new", "verb": "summarize", "subject_kind": "prev", "subject_id": "none", "scope": "none", "guide_id": "none", "what": "none", "dest_kind": "same_place", "dest_id": "none" });
        let f = fill_from_draft(&v, &draft, &book, None);
        assert_eq!(step_from_ai(&f, &inp.steps, &book, &vocab).as_deref(), Some("회의록 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다"));
    }

    /// 못 읽은 덩어리 낱말 보존 — 말투·띄어쓰기·조사·군말은 덮이고, 지시 내용·부정은 남아야 한다.
    #[test]
    fn unread_lost_tolerates_wording_but_not_meaning() {
        let (db, ws) = setup_eval_db();
        let vocab = load_workspace_vocab(&db.lock(), &ws, Some("ko")).unwrap();
        let out = vec!["회의록 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다".to_string()];
        let facts = card_facts("매일 18:00", &out, "챗에", &vocab);
        let text = out.join(" ");
        let lost = |chunk: &str| unread_lost(&[chunk.to_string()], &text, &facts, &vocab);
        assert!(lost("회의록폴더 새로온거 요약해서 기록폴더에 넣어조").is_empty(), "띄어쓰기·말투");
        assert!(lost("음 그러니까 회의록 폴더에 새로 들어온 거 있잖아 그거 좀 요약해서 기록 폴더에 넣어줄래").is_empty(), "군말");
        assert!(lost("기록 폴더에 넣어줘, 회의록에 새로 온 거 요약해서").is_empty(), "뒤집힌 순서");
        assert!(lost("회의록 새로 온 거 세 줄로 요약해서 기록에 넣어줘").iter().any(|w| w.contains("줄로")), "지시 내용(세 줄로)은 남아야 한다");
        assert!(lost("회의록 새로 온 건 요약하지 말고 태그만 달아줘").iter().any(|w| w.contains("말고")), "부정은 남아야 한다");
        assert!(lost("회의록 새로 온 거 훑어보고 기록에 넣어줘").contains(&"훑어보고".to_string()), "단어집 밖 동사는 사라지면 안 된다");
        assert!(lost("회의록 새로 온 거 핵심만 뽑아서 기록에 넣어줘").iter().any(|w| w.contains("핵심만")), "유사어 구의 꾸밈말(핵심만)은 덮이지 않는다");
    }

    /// §5.3 호출 문턱 — 검사 ● 없이 덜 읽힌 줄은 AI 를 부르고, 다 읽힌 줄·동사구 안 이름은 부르지 않는다.
    #[test]
    fn leftover_reading_flags_half_read_lines() {
        let (db, ws) = setup_eval_db();
        let vocab = load_workspace_vocab(&db.lock(), &ws, Some("ko")).unwrap();
        for l in ["받은편지에 새 노트가 들어오면 자료 폴더로 옮겨줘", "위키 노트들 문장만 매끄럽게 다듬어줘", "기록에 새로 쌓인 걸로 위키 쓰는 법 따라 위키 갱신해 줘", "받은편지 새로 온 거 자료로 정리해줘", "회의록 새로 온 거 훑어보고 핵심만 뽑아 기록에 적어 둬"] {
            assert!(leftover_reading(l, &vocab), "덜 읽힘: {l}");
        }
        for l in ["회의록 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다", "자료 폴더에 바뀐 노트를 위키에 정리해줘", "기록 폴더에 새로 온 노트를 주제 노트에 덧붙인다", "회의록 폴더에 새로 온 노트를 요약해 기록 폴더에 날짜순으로 둔다"] {
            assert!(!leftover_reading(l, &vocab), "다 읽힘: {l}");
        }
    }

    /// 레드팀 P1b(AUDIT-2026-11-30) — 다듬기가 모델에 싣는 폴더 이름·노트 제목에 상속 제외 폴더가 없다.
    #[test]
    fn redteam_p1b_refine_vocab_skips_inherited_ai_exclusion() {
        let (db, ws) = setup_eval_db();
        {
            let mut conn = db.lock();
            let p = crate::repo::folders::create(&conn, "비공개", Some(ws.clone()), None, None, None, None).unwrap().id;
            let c = crate::repo::folders::create(&conn, "비공개 하위", Some(ws.clone()), None, None, None, Some(p.clone())).unwrap().id;
            crate::repo::notes::create(&mut conn, &c, Some("비밀 회의".into()), None).unwrap();
            crate::repo::folders::set_exclusions(&mut conn, &p, false, true).unwrap();
        }
        let vocab = load_workspace_vocab(&db.lock(), &ws, Some("ko")).unwrap();
        assert!(!vocab.folder_names.iter().any(|n: &String| n.starts_with("비공개")), "{:?}", vocab.folder_names);
        assert!(!vocab.note_titles.iter().any(|t| t == "비밀 회의"));
    }
}
