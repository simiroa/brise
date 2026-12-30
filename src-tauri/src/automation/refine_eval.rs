//! AI 다듬기 실측·회귀 도구(PLAN-2026-11-13 §5.3) — 다듬기 로직(nl_refine)과 따로 둔다(관심사: 측정).
//!
//! 두 갈래:
//! 1. **불변식 시험(늘 돈다, 모델 0)** — 손으로 쓴 사례 14개 + 만든 지저분한 카드 묶음(`stress_corpus`)을 코드 층만으로 돌려
//!    "결과가 입력보다 나빠지지 않는다"를 본다: 출력 단계 줄은 파서로 읽히거나 원문 그대로 · 문제(●) 수가 늘지 않는다 ·
//!    질문 ≤ 상한 · 노트북에 없는 폴더를 만들지 않는다. 기대값을 일일이 쓰지 않아도 입력을 늘릴 수 있다.
//! 2. **실측(#[ignore], 관찰용)** — 같은 묶음을 실제 모델로. 모델·통신 경로를 여럿 한 번에:
//!      BRISE_LIVE_MODEL="ollama:qwen3.5:4b,ollama:gemma4:e2b,gemini:gemma-4-31b-it,app-ollama:qwen3.5:4b"
//!        ollama:<m>      로컬 Ollama 직통(스키마를 format 에 — 디코딩 때 enum)
//!        gemini:<m>      Gemini 직통(GEMINI_API_KEY, 요청 180초·500/503/429 재시도)
//!        app-ollama:<m>  **앱 통신**(RealTextTransport — 앱의 45초 한도·재시도·대체 모델 그대로) = 실제로 어디서 막히나
//!      BRISE_LIVE_SET=cases|stress|ambiguous|all(기본 all) — ambiguous = 튜닝용(읽히지만 코드가 못 푸는 카드, 정답 있음) · BRISE_LIVE_CASES=<id,..> · BRISE_LIVE_RAW=1(모델 원문)
//!      BRISE_LIVE_OUT=<파일.json> — 행마다 기록(실행 비교용)
//!      BRISE_LIVE_THINK=1 — ollama: 경로에서 생각 켬(기본 끔). 앱은 지금 켠 채 보낸다 — 켬/끔 품질 비교용
//!    cargo test --lib refine_eval::live -- --ignored --nocapture
//! 행마다: AI 불림 · 받음/거절(까닭) · 시간 · ● 전→후 · 질문 수 · 사례면 기대 줄 일치.
use super::nl_refine::{refine_card_with_transport, tests::setup_eval_db, RefineCardInput, RefineCardResult};
use crate::automation::nl_parser;
use crate::error::{AppError, AppResult};
use crate::repo::ai::{self, Provider, TextTransport};
use crate::repo::automation::passed;
use parking_lot::Mutex;
use rusqlite::Connection;
use serde_json::{json, Value};

const CASES: &str = include_str!("../../../specs/brain/ai-tidy-cases.json");
const AMBIGUOUS: &str = include_str!("../../../specs/brain/ai-tidy-ambiguous.json");

pub(crate) struct EvalCard {
    pub id: String,
    pub card: (String, Vec<String>, String),
    /// 맞다고 볼 (언제, 단계, 알림) — 비면 기대값 없음(불변식으로만 봄)
    pub expect: Vec<(String, Vec<String>, String)>,
}

fn strs(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

fn cases_from(json: &str) -> Vec<EvalCard> {
    let doc: Value = serde_json::from_str(json).unwrap();
    doc["cases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| {
            let (i, o) = (&c["input"], &c["output"]);
            let s = |v: &Value| v.as_str().unwrap_or("").to_string();
            let mut expect = vec![(s(&o["when"]), strs(&o["steps"]), s(&o["notify"]))];
            // alt = 단계 줄만 다른 똑같이 맞는 답
            for a in c["alt"].as_array().into_iter().flatten() {
                expect.push((s(&o["when"]), strs(a), s(&o["notify"])));
            }
            EvalCard { id: s(&c["id"]), card: (s(&i["when"]), strs(&i["steps"]), s(&i["notify"])), expect }
        })
        .collect()
}

pub(crate) fn hand_cases() -> Vec<EvalCard> {
    cases_from(CASES)
}

/// 튜닝용 — 사람은 읽지만 코드 층이 못 푸는 카드(정답 있음). `specs/brain/ai-tidy-ambiguous.json`.
pub(crate) fn ambiguous_cases() -> Vec<EvalCard> {
    cases_from(AMBIGUOUS)
}

/// 만든 지저분한 카드 — 사람이 실제로 쓸 법한 말투(활용·유사어·연결 어미·섞인 언제/알림·모호어·오타·없는 폴더)를 조합. 결정적(같은 순서).
/// ponytail: 손으로 고른 조각 표의 곱 — 단어집이 늘면 조각 표도 늘린다. 기대값이 없어 불변식으로만 본다.
pub(crate) fn stress_corpus() -> Vec<EvalCard> {
    let folders = ["회의록", "자료", "받은편지", "회의", "메모장"]; // 뒤 둘 = 노트북에 없는 폴더
    let scopes = ["", "새로 온 ", "새로 들어온 거 ", "바뀐 ", "새 노트 "];
    let preds = [
        "요약해줘",
        "요약해서 기록에 넣어줘",
        "세 줄로 간추려 기록 폴더에 둬",
        "핵심만 뽑아서 기록에 넣고 태그 달아줘",
        "요약하고 프로젝트별로 태그 달아서 위키에 정리해줘",
        "분류해줘",
        "폴더별로 나눠서 자료로 옮겨줘",
        "기록으로 옮겨줘",
        "태그 붙여 줘",
        "주제 노트에 반영해",
        "위키로 가꿔줘",
        "처음부터 다시 정리해",
        "점검해줘",
        "보고서로 묶어 기록 폴더에 둬",
        "정리해줘",
        "처리해줘",
        "완벽하게 될 때까지 요약해줘",
        "알아서 잘 좀",
        "asdf 해줘",
    ];
    let whens = ["", "매일 아침", "평일 저녁마다", "새 노트가 오면", "매주 금 18:00", "언젠가"];
    let notifies = ["", "챗에", "카톡으로", "메일로", "하루 보고서에 모아서", "알려줘"];
    let mut out = vec![];
    // 하나씩 돌며 조합 — 서로 다른 소수 간격으로 섞어 전수 곱(수천 개) 대신 고르게 덮는다.
    for (i, p) in preds.iter().enumerate() {
        for k in 0..3 {
            let n = i * 3 + k;
            let f = folders[(n * 7) % folders.len()];
            let sc = scopes[(n * 3) % scopes.len()];
            let w = whens[(n * 5) % whens.len()];
            let no = notifies[(n * 11) % notifies.len()];
            let step = format!("{f} 폴더에 {sc}{p}").replace("폴더에  ", "폴더에 ");
            // 셋째마다 두 줄 카드(둘째 줄은 앞 결과를 잇는 말)
            let steps = if k == 2 { vec![step, "이전 결과를 기록 폴더로 옮긴다".to_string()] } else { vec![step] };
            out.push(EvalCard { id: format!("stress-{n:02}"), card: (w.to_string(), steps, no.to_string()), expect: vec![] });
        }
    }
    out
}

/// 한 카드의 결과 행.
#[derive(Debug, Clone, serde::Serialize)]
pub(crate) struct Row {
    pub model: String,
    pub id: String,
    pub ai_calls: usize,
    pub accepted: bool,
    pub ms: u128,
    pub error: Option<String>,
    pub errors_before: usize,
    pub errors_after: usize,
    pub questions: usize,
    pub exact: Option<bool>,
    /// 글자는 달라도 시스템이 읽는 뜻(동사·대상·범위·둘 곳·지침, 언제 모양, 알림)이 정답과 같은가
    pub meaning: Option<bool>,
    /// 결과가 입력 카드와 다른가(그대로 돌려준 것은 "틀리게 받음"이 아니다)
    pub changed: bool,
    pub violations: Vec<String>,
    pub out_steps: Vec<String>,
    /// 코드·AI 다듬기를 받지 않은 까닭(보존 검사)
    pub rejects: Vec<String>,
}

/// 카드가 시스템에 뜻하는 것 — 단계 줄은 지시 내용(무엇만)·말투를 빼고 실행을 가르는 칸만, 언제·알림은 글 그대로.
/// ponytail: 언제 줄은 글자 비교 — 「매일 저녁」≡「매일 18:00」 같은 동치는 못 본다. 언제가 흔들리는 사례가 생기면 when 파스 결과로.
fn meaning_sig(when: &str, steps: &[String], notify: &str, folders: &[String], notes: &[String]) -> String {
    let st: Vec<String> = steps
        .iter()
        .map(|l| {
            let p = nl_parser::parse_line("step", l, folders, notes, "ko").step;
            match p {
                Some(sp) if sp.verb.is_some() && sp.extra_verbs.is_empty() && !sp.has_connective => format!(
                    "{}|{:?}|{:?}|{:?}|{:?}",
                    sp.verb.map(|v| v.id).unwrap_or_default(),
                    sp.subject.map(|x| (x.kind, x.name)),
                    sp.scope_mode,
                    sp.dest.map(|x| (x.kind, x.name)),
                    sp.guide
                ),
                _ => format!("unread:{}", l.trim()),
            }
        })
        .collect();
    format!("{}#{}#{}", when.trim(), st.join(";"), notify.trim())
}

fn errors_of(r: &[passed::NlSystemProblem]) -> usize {
    r.iter().filter(|p| p.level == "error").count()
}

/// 불변식 — 다듬기가 카드를 나쁘게 만들지 않는다.
pub(crate) fn violations(input: &(String, Vec<String>, String), res: &RefineCardResult, before: usize, folder_names: &[String], note_titles: &[String]) -> Vec<String> {
    let mut v = vec![];
    let lex = nl_parser::lexicon("ko");
    for st in &res.steps {
        let kept = input.1.iter().any(|s| s.trim() == st);
        let p = nl_parser::parse_line("step", st, folder_names, note_titles, "ko");
        let ok = p.step.as_ref().is_some_and(|sp| sp.verb.is_some() && sp.extra_verbs.is_empty() && !sp.has_connective);
        if !kept && !ok {
            v.push(format!("new line not a single-verb line: {st}"));
        }
        if !kept {
            if let Some(sp) = p.step {
                for d in [sp.subject.and_then(|s| s.name.filter(|_| s.kind == "folder")), sp.dest.and_then(|d| d.name.filter(|_| d.kind == "folder"))].into_iter().flatten() {
                    if !folder_names.contains(&d) {
                        v.push(format!("unknown folder in new line: {d}"));
                    }
                }
            }
        }
    }
    for st in res.steps.iter().filter(|st| !input.1.iter().any(|s| s.trim() == st.as_str())) {
        // 같은 두 낱말이 한 줄에 두 번(동사구 조각이 지시 칸에 샌 꼴 — "주제 노트에 주제 노트를")
        let w: Vec<&str> = st.split_whitespace().collect();
        let pairs: Vec<String> = w.windows(2).map(|p| p.join(" ")).collect();
        if let Some(d) = pairs.iter().enumerate().find(|(i, p)| pairs[i + 1..].contains(p)).map(|(_, p)| p) {
            v.push(format!("repeated phrase '{d}': {st}"));
        }
        // 범위 말이 범위 자리가 아닌 데 남음("‹폴더›를 새로 온 요약해")
        let sp = nl_parser::parse_line("step", st, folder_names, note_titles, "ko").step;
        let scoped = sp.as_ref().and_then(|s| s.scope_mode.clone()).is_some_and(|m| m != "all");
        if !scoped && lex.scope.new_phrases.iter().chain(lex.scope.changed_phrases.iter()).any(|p| st.contains(p.as_str())) {
            v.push(format!("scope phrase outside scope: {st}"));
        }
    }
    // 사용자가 대상·둘 곳으로 말한 폴더(파서가 읽은 것)가 결과 글에서 사라짐
    let out_text = format!("{} {} {}", res.when, res.steps.join(" "), res.notify);
    for line in &input.1 {
        if let Some(sp) = nl_parser::parse_line("step", line, folder_names, note_titles, "ko").step {
            for f in [sp.subject.and_then(|s| s.name.filter(|_| s.kind == "folder")), sp.dest.and_then(|d| d.name.filter(|_| d.kind == "folder"))].into_iter().flatten() {
                if !out_text.contains(f.as_str()) {
                    v.push(format!("lost folder {f}"));
                }
            }
        }
    }
    let after = errors_of(&res.system_problems);
    if after > before {
        v.push(format!("errors grew {before} -> {after}"));
    }
    if res.questions.len() > lex.question_presets.max_questions_per_check {
        v.push(format!("too many questions {}", res.questions.len()));
    }
    v
}

/// 부른 횟수를 세는 감싸개.
struct Counting<'a, T: TextTransport> {
    inner: &'a T,
    calls: Mutex<usize>,
}

impl<T: TextTransport> TextTransport for Counting<'_, T> {
    async fn send_text(&self, p: Provider, e: String, k: Option<String>, m: Option<String>, s: String, u: String) -> AppResult<String> {
        *self.calls.lock() += 1;
        self.inner.send_text(p, e, k, m, s, u).await
    }
    async fn send_json(&self, p: Provider, e: String, k: Option<String>, m: Option<String>, s: String, u: String, schema: Value) -> AppResult<Value> {
        *self.calls.lock() += 1;
        self.inner.send_json(p, e, k, m, s, u, schema).await
    }
}

pub(crate) fn run_one<T: TextTransport>(db: &Mutex<Connection>, ws: &str, model: &str, c: &EvalCard, transport: &T, rt: &tokio::runtime::Runtime) -> Row {
    let (folder_names, note_titles): (Vec<String>, Vec<String>) = {
        let conn = db.lock();
        crate::commands::automation::resolve_line_parse_vocab(&conn, ws, None, None).unwrap()
    };
    let counting = Counting { inner: transport, calls: Mutex::new(0) };
    let input = RefineCardInput { workspace_id: ws.into(), group_id: None, name: None, when: c.card.0.clone(), steps: c.card.1.clone(), notify: c.card.2.clone(), locale: Some("ko".into()) };
    let before = super::nl_refine::input_error_count(&db.lock(), &input).unwrap_or(0);
    super::nl_refine::LAST_REJECTS.with(|r| r.borrow_mut().clear());
    let t0 = std::time::Instant::now();
    let res = rt.block_on(refine_card_with_transport(db, input, &counting));
    let rejects = super::nl_refine::LAST_REJECTS.with(|r| r.borrow().clone());
    let ms = t0.elapsed().as_millis();
    let ai_calls = *counting.calls.lock();
    match res {
        Ok(r) => Row {
            model: model.into(),
            id: c.id.clone(),
            ai_calls,
            accepted: !r.ai_rejected,
            ms,
            error: None,
            errors_before: before,
            errors_after: errors_of(&r.system_problems),
            questions: r.questions.len(),
            exact: (!c.expect.is_empty()).then(|| c.expect.iter().any(|e| r.when == e.0 && r.steps == e.1 && r.notify == e.2)),
            changed: (r.when.as_str(), &r.steps, r.notify.as_str()) != (c.card.0.trim(), &c.card.1.iter().map(|x| x.trim().to_string()).collect::<Vec<_>>(), c.card.2.trim()),
            meaning: (!c.expect.is_empty()).then(|| {
                let got = meaning_sig(&r.when, &r.steps, &r.notify, &folder_names, &note_titles);
                c.expect.iter().any(|e| meaning_sig(&e.0, &e.1, &e.2, &folder_names, &note_titles) == got)
            }),
            violations: violations(&c.card, &r, before, &folder_names, &note_titles),
            out_steps: r.steps.clone(),
            rejects,
        },
        Err(e) => Row {
            model: model.into(),
            id: c.id.clone(),
            ai_calls,
            accepted: false,
            ms,
            error: Some(e.to_string().chars().take(160).collect()),
            errors_before: before,
            errors_after: before,
            questions: 0,
            exact: None,
            meaning: None,
            changed: false,
            violations: vec![],
            out_steps: vec![],
            rejects,
        },
    }
}

/// 모델을 부르지 않는 통신 — 코드 층만 본다(AI 가 필요하면 "그대로" 응답).
struct NoModel;
impl TextTransport for NoModel {
    async fn send_text(&self, _: Provider, _: String, _: Option<String>, _: Option<String>, _: String, _: String) -> AppResult<String> {
        Ok("{}".into())
    }
}

pub(crate) fn summary(rows: &[Row]) -> String {
    let mut models: Vec<&str> = rows.iter().map(|r| r.model.as_str()).collect();
    models.dedup();
    let mut out = String::new();
    for m in models {
        let rs: Vec<&Row> = rows.iter().filter(|r| r.model == m).collect();
        let n = rs.len();
        let ai = rs.iter().filter(|r| r.ai_calls > 0).count();
        let rejected = rs.iter().filter(|r| r.ai_calls > 0 && !r.accepted && r.error.is_none()).count();
        let errs = rs.iter().filter(|r| r.error.is_some()).count();
        let viol = rs.iter().filter(|r| !r.violations.is_empty()).count();
        let exact: Vec<bool> = rs.iter().filter_map(|r| r.exact).collect();
        let meaning: Vec<bool> = rs.iter().filter_map(|r| r.meaning).collect();
        // 받았는데 뜻이 틀림 — 검사를 느슨하게 할 때 이게 0 으로 남아야 이득이다
        let wrong = rs.iter().filter(|r| r.ai_calls > 0 && r.accepted && r.changed && r.error.is_none() && r.meaning == Some(false)).count();
        let (eb, ea): (usize, usize) = (rs.iter().map(|r| r.errors_before).sum(), rs.iter().map(|r| r.errors_after).sum());
        let mut ms: Vec<u128> = rs.iter().filter(|r| r.ai_calls > 0).map(|r| r.ms).collect();
        ms.sort();
        let pct = |p: usize| ms.get((ms.len() * p / 100).min(ms.len().saturating_sub(1))).copied().unwrap_or(0);
        out.push_str(&format!(
            "SUMMARY {m}: cards={n} ai_called={ai} rejected={rejected} errors={errs} violations={viol} exact={}/{} meaning={}/{} wrong_accepts={wrong} ●{eb}→{ea} ai_ms p50={} p95={}\n",
            exact.iter().filter(|x| **x).count(),
            exact.len(),
            meaning.iter().filter(|x| **x).count(),
            meaning.len(),
            pct(50),
            pct(95)
        ));
    }
    out
}

/// 불변식 시험 — 사례 + 만든 카드를 코드 층만으로. 다듬기가 입력보다 나쁜 카드를 내면 실패(모델 0, 늘 돈다).
#[test]
fn code_layer_never_makes_a_card_worse() {
    let (db, ws) = setup_eval_db();
    let rt = tokio::runtime::Runtime::new().unwrap();
    let all: Vec<EvalCard> = hand_cases().into_iter().chain(stress_corpus()).chain(ambiguous_cases()).collect();
    let rows: Vec<Row> = all.iter().map(|c| run_one(&db, &ws, "code", c, &NoModel, &rt)).collect();
    let bad: Vec<String> = rows.iter().filter(|r| !r.violations.is_empty() || r.error.is_some()).map(|r| format!("{}: {:?} {:?} -> {:?}", r.id, r.error, r.violations, r.out_steps)).collect();
    println!("{}", summary(&rows));
    for r in rows.iter().filter(|r| r.ai_calls > 0) {
        println!("AI-NEEDED {} accepted={} -> {:?}", r.id, r.accepted, r.out_steps);
    }
    if std::env::var("BRISE_EVAL_DUMP").is_ok() {
        for (c, r) in all.iter().zip(rows.iter()) {
            println!("DUMP {} | {:?} {:?} {:?}
     -> {:?} q={}", r.id, c.card.0, c.card.1, c.card.2, r.out_steps, r.questions);
        }
    }
    for r in rows.iter().filter(|r| !r.rejects.is_empty()) {
        println!("REJECTED {} {:?}", r.id, r.rejects);
    }
    assert!(bad.is_empty(), "{}", bad.join("\n"));
    assert!(rows.len() >= 14 + 50 + 20, "묶음이 줄었다: {}", rows.len());
}

// ─── 실측(관찰용) ────────────────────────────────────────────────────────────

/// 직통 통신(Ollama·Gemini) — 앱 한도를 우회해 모델 품질만 본다.
struct Direct {
    kind: &'static str,
    model: String,
    key: String,
}

impl Direct {
    async fn gemini(&self, body: Value) -> AppResult<String> {
        let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(180)).build().map_err(|e| AppError::Io(e.to_string()))?;
        let url = format!("https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent", self.model);
        let mut last = String::new();
        for attempt in 0..4 {
            match client.post(&url).header("x-goog-api-key", &self.key).json(&body).send().await {
                Ok(resp) => {
                    let status = resp.status();
                    let v: Value = resp.json().await.unwrap_or(Value::Null);
                    if status.is_success() {
                        let parts = v["candidates"][0]["content"]["parts"].as_array().cloned().unwrap_or_default();
                        return Ok(parts.iter().filter(|p| !p["thought"].as_bool().unwrap_or(false)).filter_map(|p| p["text"].as_str()).collect());
                    }
                    last = format!("{status} {}", v["error"]["message"].as_str().unwrap_or(""));
                    if !matches!(status.as_u16(), 500 | 503 | 429) {
                        break;
                    }
                }
                Err(e) => last = e.to_string(),
            }
            std::thread::sleep(std::time::Duration::from_secs(2 + attempt * 3));
        }
        Err(AppError::Io(last))
    }
}

impl TextTransport for Direct {
    async fn send_text(&self, _: Provider, _: String, _: Option<String>, _: Option<String>, system: String, user: String) -> AppResult<String> {
        self.gemini(json!({ "contents": [{ "role": "user", "parts": [{ "text": format!("{system}\n\n---\n\n{user}") }] }] })).await
    }
    async fn send_json(&self, _: Provider, _: String, _: Option<String>, _: Option<String>, system: String, user: String, schema: Value) -> AppResult<Value> {
        let raw = if self.kind == "ollama" {
            let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(600)).build().map_err(|e| AppError::Io(e.to_string()))?;
            // BRISE_LIVE_THINK=1 — 생각 켬(앱 현행 동작)과 끔의 품질 비교용. 생각은 토큰을 먹으니 상한도 넉넉히.
            let think = std::env::var("BRISE_LIVE_THINK").is_ok();
            let body = json!({ "model": self.model, "stream": false, "think": think, "format": schema, "options": { "temperature": 0, "num_predict": if think { 16384 } else { 2048 } },
                "messages": [{ "role": "system", "content": system }, { "role": "user", "content": user }] });
            let v: Value = client.post("http://localhost:11434/api/chat").json(&body).send().await.map_err(|e| AppError::Io(e.to_string()))?.json().await.map_err(|e| AppError::Io(e.to_string()))?;
            v["message"]["content"].as_str().ok_or_else(|| AppError::Io(format!("ollama: {}", v["error"].as_str().unwrap_or("no content"))))?.to_string()
        } else {
            self.gemini(json!({ "contents": [{ "role": "user", "parts": [{ "text": format!("{system}\n\n---\n\n{user}") }] }], "generationConfig": { "responseMimeType": "application/json", "responseSchema": schema } }))
                .await?
        };
        if std::env::var("BRISE_LIVE_RAW").is_ok() {
            println!("LIVE   raw {}", raw.split_whitespace().collect::<Vec<_>>().join(" "));
        }
        ai::parse_json_object_lenient(&raw)
    }
}

#[test]
#[ignore]
fn live() {
    let models = std::env::var("BRISE_LIVE_MODEL").unwrap_or_else(|_| "ollama:qwen3.5:4b".into());
    let set = std::env::var("BRISE_LIVE_SET").unwrap_or_else(|_| "all".into());
    let only: Vec<String> = std::env::var("BRISE_LIVE_CASES").map(|v| v.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()).unwrap_or_default();
    let mut cards: Vec<EvalCard> = vec![];
    if set == "all" || set == "cases" {
        cards.extend(hand_cases());
    }
    if set == "all" || set == "stress" {
        cards.extend(stress_corpus());
    }
    if set == "all" || set == "ambiguous" {
        cards.extend(ambiguous_cases());
    }
    cards.retain(|c| only.is_empty() || only.contains(&c.id));
    let rt = tokio::runtime::Runtime::new().unwrap();
    let mut rows = vec![];
    for spec in models.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        let (kind, model) = spec.split_once(':').unwrap_or(("ollama", spec));
        let (db, ws) = setup_eval_db();
        println!("\nLIVE model={spec} cards={}", cards.len());
        let mut run = |c: &EvalCard, row: Row| {
            println!(
                "LIVE | {} | ai={} {} | {}ms | ●{}→{} q={} {}{}",
                c.id,
                row.ai_calls,
                if row.error.is_some() { "ERR" } else if row.accepted { "ok" } else { "rejected" },
                row.ms,
                row.errors_before,
                row.errors_after,
                row.questions,
                row.meaning.map(|e| if e { "= " } else { "≠ " }).unwrap_or(""),
                row.error
                    .clone()
                    .or_else(|| (!row.violations.is_empty()).then(|| format!("VIOLATION {:?}", row.violations)))
                    .or_else(|| (!row.rejects.is_empty()).then(|| format!("{:?}", row.rejects)))
                    .unwrap_or_default()
            );
            rows.push(row);
        };
        match kind {
            "app-ollama" => {
                // 앱 통신 그대로 — 설정에 모델을 심고 RealTextTransport(45초 작업 한도·재시도·대체 모델)
                {
                    let mut conn = db.lock();
                    let entries = [("ai_model".to_string(), json!(model))].into_iter().collect();
                    crate::repo::settings::set(&mut conn, &entries).unwrap();
                }
                let t = ai::gateway::Gateway::eval_text();
                for c in &cards {
                    let r = run_one(&db, &ws, spec, c, &t, &rt);
                    run(c, r);
                }
            }
            "gemini" | "ollama" => {
                let t = Direct { kind: if kind == "gemini" { "gemini" } else { "ollama" }, model: model.into(), key: std::env::var("GEMINI_API_KEY").unwrap_or_default() };
                for c in &cards {
                    let r = run_one(&db, &ws, spec, c, &t, &rt);
                    run(c, r);
                }
            }
            other => panic!("unknown transport {other} (ollama:|gemini:|app-ollama:)"),
        }
    }
    let s = summary(&rows);
    println!("\n{s}");
    if let Ok(path) = std::env::var("BRISE_LIVE_OUT") {
        std::fs::write(&path, serde_json::to_string_pretty(&json!({ "rows": rows, "summary": s })).unwrap()).unwrap();
        println!("LIVE wrote {path}");
    }
}

/// 튜닝 말뭉치의 정답이 시스템이 읽는 글인지 — 정답이 틀리면 모델 점수가 무의미하다. 빈칸(‹…›) 줄은 빈칸 칸을 빼고 본다.
#[test]
fn ambiguous_answers_are_parseable() {
    let (db, ws) = setup_eval_db();
    let (folders, notes) = crate::commands::automation::resolve_line_parse_vocab(&db.lock(), &ws, None, None).unwrap();
    let mut bad = vec![];
    for c in ambiguous_cases() {
        for (_, steps, _) in &c.expect {
            for st in steps {
                let p = nl_parser::parse_line("step", st, &folders, &notes, "ko");
                let ok = p.step.as_ref().is_some_and(|sp| sp.verb.is_some() && sp.extra_verbs.is_empty() && !sp.has_connective);
                if !ok {
                    bad.push(format!("{}: {st}", c.id));
                }
            }
        }
    }
    assert!(bad.is_empty(), "정답 줄이 단일 동사로 안 읽힘:
{}", bad.join("
"));
}


