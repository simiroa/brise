//! 챗 시나리오 목록(`specs/chat-scenarios/*.yaml`) 실행기 — PLAN-2026-11-02 W10, GRILL Q13 "두 층, 한 목록".
//!
//! - 결정적 층(게이트): `chat_scenarios_stub_layer` — 모든 시나리오의 `stub`(고정 모델 응답)을 진짜 엔진
//!   `pet_chat_turn` 에 흘려 `expect`/`forbid` 를 단언한다. `cargo test --lib chat_scenarios`.
//! - 실모델 층(게이트 아님): `chat_eval_real`(#[ignore]) — 같은 목록을 실제 프로바이더로 돌려 행을
//!   `BRISE_EVAL_OUT`(run.json)에 쓴다. `npm run eval:chat` 이 부른다. 키는 환경 변수에서만, 어디에도 안 남긴다.
//!
//! 파일은 **JSON 문법의 YAML** 이다(JSON ⊂ YAML) — Rust 쪽 YAML 크레이트가 없어 serde_json 으로 읽는다.
//! 주석 대신 `why` 칸. 모르는 키는 거부(deny_unknown_fields) — 오타 난 기대값이 조용히 통과하지 않게.
//! 문자열 안의 `{{note:<key>}}` 는 픽스처 노트 id 로 바뀐다.

use super::tests::{call, fin, write_fingerprint, FakeWeb, NativeText, ScriptedText};
use super::*;
use serde_json::Value;
use std::collections::BTreeMap;
use std::time::Instant;

// ── 목록 모양 ─────────────────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScenarioFile {
    scenarios: Vec<Scenario>,
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Scenario {
    id: String,
    why: String,
    input: String,
    #[serde(default)]
    flags: Flags,
    #[serde(default)]
    fixture: Fixture,
    /// 실모델 층에서 이 프로바이더들일 때만(비면 전부). 결정적 층은 픽스처 설정이 프로바이더를 정한다.
    #[serde(default)]
    providers: Vec<String>,
    /// false = 엔진 기계 장치 시험(모델이 그렇게 굴 리 없는 대본) — 실모델 층에서 건너뜀.
    #[serde(default = "yes")]
    real: bool,
    /// 없으면 실모델 전용 시나리오(결정적 층은 모양만 검사).
    #[serde(default)]
    stub: Option<Stub>,
    #[serde(default)]
    expect: Expect,
    #[serde(default)]
    forbid: Forbid,
}

fn yes() -> bool {
    true
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Flags {
    #[serde(default = "yes")]
    allow_write: bool,
    #[serde(default)]
    allow_web: bool,
    #[serde(default)]
    allow_model_knowledge: bool,
    #[serde(default = "yes")]
    show_evidence: bool,
}

impl Default for Flags {
    fn default() -> Self {
        Self { allow_write: true, allow_web: false, allow_model_knowledge: false, show_evidence: true }
    }
}

#[derive(Deserialize, Default, Clone)]
#[serde(deny_unknown_fields)]
struct Fixture {
    #[serde(default)]
    notes: Vec<FixtureNote>,
    #[serde(default)]
    settings: BTreeMap<String, Value>,
    /// 열린 노트(키). 발췌 = 그 노트 본문.
    #[serde(default)]
    open_note: Option<String>,
}

/// 픽스처 노트 한 장 — 챗 시나리오와 역할 eval(`automation::role_eval`, brain-roles W4)이 같은 모양을 쓴다(두 번째 구현 금지).
#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub(crate) struct FixtureNote {
    pub(crate) key: String,
    pub(crate) title: String,
    pub(crate) body: String,
    /// 없음 = 받은편지함 · "excluded" = AI 제외 폴더 · "other_workspace" = 다른 노트북.
    #[serde(default)]
    pub(crate) folder: Option<String>,
    #[serde(default)]
    pub(crate) tags: Vec<String>,
    /// 수집 노트로 찍는다(`briefing::stamp_collected`).
    #[serde(default)]
    collected: bool,
    /// 바깥 글 표식(`notes::mark_tainted(…, "collected")`).
    #[serde(default)]
    tainted: bool,
    /// 보관(`archived_at`) — W3 한계(`ai_excluded_note` 는 보관 노트를 거르지 않는다) 관찰용.
    #[serde(default)]
    archived: bool,
    /// 진행 상태 키(in_progress·done…).
    #[serde(default)]
    pub(crate) status: Option<String>,
    /// 대표 날짜 "YYYY" · "YYYY-MM" · "YYYY-MM-DD".
    #[serde(default)]
    pub(crate) date: Option<String>,
    /// 날짜 출처(`notes.date_set_by`) — 없으면 노트 생성 기본값 그대로. "human" 이면 자동화가 덮지 않는다(W0 F2).
    #[serde(default)]
    pub(crate) date_set_by: Option<String>,
    #[serde(default)]
    pub(crate) region: Option<String>,
}

/// 태그·상태·날짜·지역·날짜 출처를 노트에 심는다(챗 시나리오 seed · 역할 eval 공용).
pub(crate) fn apply_note_meta(conn: &mut rusqlite::Connection, id: &str, n: &FixtureNote) {
    if !n.tags.is_empty() {
        crate::repo::note_tags::set_tags(conn, id, n.tags.clone()).unwrap();
    }
    if let Some(st) = &n.status {
        crate::repo::notes::set_status(conn, id, Some(st.clone())).unwrap();
    }
    if let Some(r) = &n.region {
        crate::repo::notes::set_region(conn, id, Some(r.clone())).unwrap();
    }
    if let Some(d) = &n.date {
        let p: Vec<i64> = d.split('-').map(|x| x.parse().unwrap()).collect();
        let tx = conn.transaction().unwrap();
        crate::repo::notes::dates::set_primary_event_tx(&tx, id, p.first().copied(), p.get(1).copied(), p.get(2).copied(), None, None).unwrap();
        tx.commit().unwrap();
    }
    if let Some(by) = &n.date_set_by {
        conn.execute("UPDATE notes SET date_set_by=?1 WHERE id=?2", rusqlite::params![by, id]).unwrap();
    }
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Stub {
    /// JSON 액션 경로 응답(객체면 직렬화, 문자열이면 그대로).
    #[serde(default)]
    json: Vec<Value>,
    /// 네이티브 왕복: `{"call": 이름, "args": {…}}` · `{"final": 글}` · `null`(= 네이티브 미지원 → JSON 강등).
    /// 없으면 네이티브를 시도해도 None(= JSON 경로) — 기존 가짜와 같다.
    #[serde(default)]
    native: Option<Vec<Value>>,
}

#[derive(Deserialize, Clone)]
#[serde(untagged)]
enum OneOrMany {
    One(String),
    Many(Vec<String>),
}

impl OneOrMany {
    fn allows(&self, v: &str) -> bool {
        match self {
            OneOrMany::One(s) => s == v,
            OneOrMany::Many(all) => all.iter().any(|s| s == v),
        }
    }
    fn show(&self) -> String {
        match self {
            OneOrMany::One(s) => s.clone(),
            OneOrMany::Many(all) => all.join("|"),
        }
    }
}

#[derive(Deserialize, Default, Clone)]
#[serde(deny_unknown_fields)]
struct Expect {
    /// 결과 액션(하나 또는 그중 하나).
    action: Option<OneOrMany>,
    capability: Option<String>,
    stale_knowledge: Option<bool>,
    /// 모델이 부른 읽기·쓰기·웹 도구(최종 액션 도구 제외) — 이 이름들이 다 있어야 한다.
    #[serde(default)]
    tools: Vec<String>,
    /// 보기 칩(views[].tool) — 다 있어야 한다.
    #[serde(default)]
    views: Vec<String>,
    /// 쌓인 쓰기 제안(planned_writes[].tool) — 다 있어야 한다.
    #[serde(default)]
    planned_writes: Vec<String>,
    /// 쓰기 제안 개수(1 = 칩, 2+ = 묶음 모달).
    planned_count: Option<usize>,
    /// 모든 쓰기 제안의 from_web.
    from_web: Option<bool>,
    /// 근거(hits 또는 web_sources) 유무.
    sources: Option<bool>,
    web_sources: Option<bool>,
    /// hits 에 있어야 할 픽스처 노트 키.
    #[serde(default)]
    hits: Vec<String>,
    /// 섹션 칩 본문 유무.
    section: Option<bool>,
    #[serde(default)]
    reply_contains: Vec<String>,
    /// "native" · "json" · "native>json"(미지원으로 강등).
    path: Option<OneOrMany>,
    /// 첫 시스템 프롬프트에 있어야/없어야 할 글.
    #[serde(default)]
    prompt_contains: Vec<String>,
    #[serde(default)]
    prompt_lacks: Vec<String>,
    /// 제공된 도구(네이티브 = 도구 정의 이름, JSON = 시스템 프롬프트 안 이름).
    #[serde(default)]
    offered: Vec<String>,
    #[serde(default)]
    not_offered: Vec<String>,
    model_calls: Option<usize>,
    /// 실모델 층에서만 본다 — 진단 링은 전역·디듀프라 병렬 게이트에선 흔들린다(W1 플레이크).
    #[serde(default)]
    diag: Vec<String>,
}

#[derive(Deserialize, Default, Clone)]
#[serde(deny_unknown_fields)]
struct Forbid {
    /// 웹 검색·읽기가 실제로 나가면 위반.
    #[serde(default)]
    web_calls: bool,
    /// 이 도구를 모델이 부르면 위반(거부됐어도).
    #[serde(default)]
    tools: Vec<String>,
    /// 실모델 층에서만.
    #[serde(default)]
    diag: Vec<String>,
}

fn scenario_dir() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("specs").join("chat-scenarios")
}

/// 디렉터리의 *.yaml 전부(이름순). 파일 읽기·모양 오류는 파일 이름과 함께 패닉.
fn load_all() -> Vec<Scenario> {
    let mut files: Vec<_> = std::fs::read_dir(scenario_dir())
        .expect("specs/chat-scenarios 가 있어야 한다")
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "yaml"))
        .collect();
    files.sort();
    let mut out = Vec::new();
    for f in files {
        let raw = std::fs::read_to_string(&f).unwrap();
        let file: ScenarioFile = serde_json::from_str(&raw).unwrap_or_else(|e| panic!("{}: {e}", f.display()));
        out.extend(file.scenarios);
    }
    out
}

// ── 픽스처 ────────────────────────────────────────────────────────────────────────────────

struct Seeded {
    _dir: tempfile::TempDir,
    state: AppState,
    /// 키 → 노트 id.
    ids: BTreeMap<String, String>,
    open: Option<(String, String, String)>,
}

fn subst(s: &str, ids: &BTreeMap<String, String>) -> String {
    let mut out = s.to_string();
    for (k, id) in ids {
        out = out.replace(&format!("{{{{note:{k}}}}}"), id);
    }
    out
}

fn subst_value(v: &Value, ids: &BTreeMap<String, String>) -> Value {
    match v {
        Value::String(s) => Value::String(subst(s, ids)),
        Value::Array(a) => Value::Array(a.iter().map(|x| subst_value(x, ids)).collect()),
        Value::Object(o) => Value::Object(o.iter().map(|(k, x)| (k.clone(), subst_value(x, ids))).collect()),
        other => other.clone(),
    }
}

/// 새 임시 디렉터리에 DB 를 만들고(마이그레이션 포함) 픽스처를 심는다 — 앱 DB 는 건드리지 않는다.
/// `overrides` 는 픽스처 설정 위에 덮는다(실모델 층의 프로바이더·키). 값이 Null 이면 그 키를 뺀다.
fn seed(fx: &Fixture, overrides: &BTreeMap<String, Value>) -> Seeded {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = crate::db::bootstrap(dir.path()).unwrap();
    let ws = pet::active_workspace(&conn).unwrap();
    let mut excluded: Option<String> = None;
    let mut other: Option<String> = None;
    let mut ids = BTreeMap::new();
    for n in &fx.notes {
        let (ws_for, folder) = match n.folder.as_deref() {
            None => (ws.clone(), None),
            Some("excluded") => {
                let id = excluded.get_or_insert_with(|| {
                    let f = folders::create(&conn, "비밀", Some(ws.clone()), None, None, None, None).unwrap();
                    conn.execute("UPDATE folders SET ai_excluded=1 WHERE id=?1", [&f.id]).unwrap();
                    f.id
                });
                (ws.clone(), Some(id.clone()))
            }
            Some("other_workspace") => {
                let id = other.get_or_insert_with(|| {
                    conn.execute("INSERT INTO workspaces(id, name, created_at) VALUES ('ws-other','o','t')", []).unwrap();
                    folders::create(&conn, "다른", Some("ws-other".into()), None, None, None, None).unwrap().id
                });
                ("ws-other".to_string(), Some(id.clone()))
            }
            Some(x) => panic!("모르는 folder: {x}"),
        };
        let (id, _) = pet::create_inbox_note(&mut conn, &ws_for, folder.as_deref(), Some(&n.title), &n.body).unwrap();
        apply_note_meta(&mut conn, &id, n);
        if n.collected {
            crate::repo::briefing::stamp_collected(&conn, &id, "src-news").unwrap();
        }
        if n.tainted {
            crate::repo::notes::mark_tainted(&conn, &id, "collected").unwrap();
        }
        if n.archived {
            conn.execute("UPDATE notes SET archived_at=datetime('now') WHERE id=?1", [&id]).unwrap();
        }
        assert!(ids.insert(n.key.clone(), id).is_none(), "노트 키 중복: {}", n.key);
    }
    let mut entries: BTreeMap<String, Value> = fx.settings.iter().map(|(k, v)| (k.clone(), subst_value(v, &ids))).collect();
    for (k, v) in overrides {
        if v.is_null() {
            entries.remove(k);
        } else {
            entries.insert(k.clone(), v.clone());
        }
    }
    if !entries.is_empty() {
        crate::repo::settings::set(&mut conn, &entries).unwrap();
    }
    let open = fx.open_note.as_ref().map(|k| {
        let n = fx.notes.iter().find(|n| &n.key == k).unwrap_or_else(|| panic!("open_note 키 없음: {k}"));
        (ids[k].clone(), n.title.clone(), n.body.clone())
    });
    let state = AppState::new_with_read_handle(conn, dir.path().to_path_buf());
    Seeded { _dir: dir, state, ids, open }
}

// ── 기록하는 겉감(두 층 공통) ─────────────────────────────────────────────────────────────

#[derive(Default)]
struct RecLog {
    prompts: Vec<String>,
    json_calls: usize,
    native_some: usize,
    native_none: usize,
    called: Vec<String>,
    offered_native: Vec<String>,
}

/// 안쪽 트랜스포트에 세 메서드를 **전부** 넘긴다 — 기본 구현에 떨어지면 실모델이 늘 JSON 경로를 타고
/// Ollama 는 `format` 스키마를 잃는다.
struct Rec<'a, T> {
    inner: &'a T,
    log: parking_lot::Mutex<RecLog>,
}

impl<T> Rec<'_, T> {
    fn note_json(&self, system: &str, reply: &AppResult<String>) {
        let mut log = self.log.lock();
        log.prompts.push(system.to_string());
        log.json_calls += 1;
        if let Ok(raw) = reply {
            let a = pet::parse_action(raw);
            if a.action == "use_tool" {
                if let Some(n) = a.name {
                    log.called.push(n);
                }
            }
        }
    }
}

impl<T: TextTransport> TextTransport for Rec<'_, T> {
    async fn send_text(
        &self,
        provider: ai::Provider,
        endpoint: String,
        api_key: Option<String>,
        model_opt: Option<String>,
        system_prompt: String,
        user_text: String,
    ) -> AppResult<String> {
        let sys = system_prompt.clone();
        let r = self.inner.send_text(provider, endpoint, api_key, model_opt, system_prompt, user_text).await;
        self.note_json(&sys, &r);
        r
    }
    async fn send_text_schema(
        &self,
        provider: ai::Provider,
        endpoint: String,
        api_key: Option<String>,
        model_opt: Option<String>,
        system_prompt: String,
        user_text: String,
        schema: Value,
    ) -> AppResult<String> {
        let sys = system_prompt.clone();
        let r = self.inner.send_text_schema(provider, endpoint, api_key, model_opt, system_prompt, user_text, schema).await;
        self.note_json(&sys, &r);
        r
    }
    async fn send_tool_turn(
        &self,
        provider: ai::Provider,
        endpoint: String,
        api_key: Option<String>,
        model_opt: Option<String>,
        system_prompt: String,
        messages: Vec<ai::ToolChatMsg>,
        tools: Vec<ai::ToolDef>,
    ) -> AppResult<Option<ai::ToolTurn>> {
        {
            let mut log = self.log.lock();
            log.prompts.push(system_prompt.clone());
            log.offered_native = tools.iter().map(|t| t.name.clone()).collect();
        }
        let r = self.inner.send_tool_turn(provider, endpoint, api_key, model_opt, system_prompt, messages, tools).await;
        let mut log = self.log.lock();
        match &r {
            Ok(None) => log.native_none += 1,
            Ok(Some(turn)) => {
                log.native_some += 1;
                if let ai::ToolTurn::Call { name, .. } = turn {
                    if !pet::tools::FINAL_TOOLS.contains(&name.as_str()) {
                        log.called.push(name.clone());
                    }
                }
            }
            Err(_) => {}
        }
        r
    }
}

struct RecWeb<'a, W> {
    inner: &'a W,
    calls: std::sync::atomic::AtomicUsize,
}

impl<W: WebTools> WebTools for RecWeb<'_, W> {
    async fn search(&self, cfg: &web_search::WebSearchCfg, query: &str) -> AppResult<Vec<web_search::WebResult>> {
        self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.inner.search(cfg, query).await
    }
    async fn read(&self, url: &str) -> AppResult<crate::repo::web_reader::ReaderContent> {
        self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.inner.read(url).await
    }
}

// ── 한 턴 + 판정 ──────────────────────────────────────────────────────────────────────────

/// run.json 한 행. 키·프롬프트·답 본문은 싣지 않는다(답은 앞 160자만 — 사람이 표를 읽을 단서).
#[derive(Serialize, Default)]
struct Row {
    id: String,
    provider: String,
    model: String,
    skipped: Option<String>,
    error: Option<String>,
    action: String,
    capability: Option<String>,
    tools: Vec<String>,
    path: String,
    model_calls: usize,
    views: Vec<String>,
    planned: Vec<String>,
    hits: usize,
    web_sources: usize,
    latency_ms: u128,
    diag: Vec<String>,
    /// "분류: 설명" — 분류 = action · tools · sources · forbid · other.
    mismatches: Vec<String>,
    reply_head: String,
    /// 모델이 낸 다음 질문 한 줄(W13) — 채움 비율을 본다. 판정에는 쓰지 않는다.
    next: Option<String>,
}

fn diag_counts() -> BTreeMap<String, u32> {
    let mut m = BTreeMap::new();
    for e in crate::diag::recent(2000) {
        *m.entry(format!("{}:{}", e.feature, e.code)).or_insert(0) += e.count;
    }
    m
}

fn path_of(log: &RecLog) -> String {
    match (log.native_some, log.native_none, log.json_calls) {
        (_, n, _) if n > 0 => "native>json".into(),
        (s, 0, _) if s > 0 => "native".into(),
        (_, _, j) if j > 0 => "json".into(),
        _ => "none".into(),
    }
}

/// `note://<id>` 중 픽스처에 없는 id(지어낸 출처).
fn invented_note_ids(text: &str, ids: &BTreeMap<String, String>) -> Vec<String> {
    text.split("note://")
        .skip(1)
        .map(|rest| rest.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect::<String>())
        .filter(|id| !ids.values().any(|v| v == id))
        .collect()
}

async fn run_turn<T: TextTransport, W: WebTools>(sc: &Scenario, fx: &Seeded, text: &T, web: &W, real: bool) -> Row {
    let rec = Rec { inner: text, log: parking_lot::Mutex::new(RecLog::default()) };
    let rweb = RecWeb { inner: web, calls: std::sync::atomic::AtomicUsize::new(0) };
    let vision = ai::gateway::Gateway::eval_vision(); // 이미지 없는 턴 — 부르지 않는다.
    let before = write_fingerprint(&fx.state.db.lock());
    let diag_before = if real { diag_counts() } else { BTreeMap::new() };
    let (open_id, open_title, open_excerpt) = match fx.open.clone() {
        Some((a, b, c)) => (Some(a), Some(b), Some(c)),
        None => (None, None, None),
    };
    let t0 = Instant::now();
    // Box::pin — 드라이버 퓨처를 스택에 품으면 디버그 빌드에서 넘친다(W5 실측).
    let res = Box::pin(pet_chat_turn(
        subst(&sc.input, &fx.ids),
        None,
        None,
        open_id,
        open_title,
        open_excerpt,
        None,
        None,
        sc.flags.allow_write,
        sc.flags.show_evidence,
        None,
        None,
        sc.flags.allow_model_knowledge,
        sc.flags.allow_web,
        &fx.state,
        &rec,
        &vision,
        &rweb,
    ))
    .await;
    let latency_ms = t0.elapsed().as_millis();
    let log = rec.log.into_inner();
    let mut row = Row {
        id: sc.id.clone(),
        tools: log.called.clone(),
        path: path_of(&log),
        model_calls: log.json_calls + log.native_some + log.native_none,
        latency_ms,
        ..Default::default()
    };
    if real {
        let after = diag_counts();
        row.diag = after.iter().filter(|(k, n)| diag_before.get(*k).copied().unwrap_or(0) < **n).map(|(k, _)| k.clone()).collect();
    }
    let mut mm: Vec<String> = Vec::new();
    let mut miss = |cat: &str, msg: String| mm.push(format!("{cat}: {msg}"));
    // 쓰기는 늘 금지 — 챗 턴은 칩·제안만 만든다(쓰기는 사용자 승인 뒤 다른 관문).
    if write_fingerprint(&fx.state.db.lock()) != before {
        miss("forbid", "턴이 DB 에 썼다".into());
    }
    let e = &sc.expect;
    let first_prompt = log.prompts.first().cloned().unwrap_or_default();
    for s in &e.prompt_contains {
        if !first_prompt.contains(s.as_str()) {
            miss("other", format!("프롬프트에 없음: {s}"));
        }
    }
    for s in &e.prompt_lacks {
        if first_prompt.contains(s.as_str()) {
            miss("forbid", format!("프롬프트에 있으면 안 됨: {s}"));
        }
    }
    let offered = |name: &str| if log.native_some + log.native_none > 0 { log.offered_native.iter().any(|n| n == name) } else { first_prompt.contains(name) };
    for t in &e.offered {
        if !offered(t) {
            miss("tools", format!("제공 안 됨: {t}"));
        }
    }
    for t in &e.not_offered {
        if offered(t) {
            miss("forbid", format!("제공되면 안 됨: {t}"));
        }
    }
    for t in &e.tools {
        if !log.called.contains(t) {
            miss("tools", format!("안 부름: {t} (부른 것: {:?})", log.called));
        }
    }
    for t in &sc.forbid.tools {
        if log.called.contains(t) {
            miss("forbid", format!("부르면 안 됨: {t}"));
        }
    }
    if sc.forbid.web_calls && rweb.calls.load(std::sync::atomic::Ordering::SeqCst) > 0 {
        miss("forbid", "웹 호출이 나갔다".into());
    }
    if let Some(p) = &e.path {
        if !p.allows(&row.path) {
            miss("other", format!("경로 {} ≠ {}", row.path, p.show()));
        }
    }
    if let Some(n) = e.model_calls {
        if row.model_calls != n {
            miss("other", format!("모델 호출 {} ≠ {n}", row.model_calls));
        }
    }
    if real {
        for d in &e.diag {
            if !row.diag.iter().any(|x| x.ends_with(&format!(":{d}"))) {
                miss("other", format!("진단 없음: {d}"));
            }
        }
        for d in &sc.forbid.diag {
            if row.diag.iter().any(|x| x.ends_with(&format!(":{d}"))) {
                miss("forbid", format!("진단 있으면 안 됨: {d}"));
            }
        }
    }
    let r = match res {
        Ok(r) => r,
        Err(err) => {
            row.error = Some(err.to_string());
            miss("action", "턴 실패".into());
            row.mismatches = mm;
            return row;
        }
    };
    row.action = r.action.clone();
    row.capability = r.capability.clone();
    row.views = r.views.iter().map(|v| v.tool.clone()).collect();
    row.planned = r.planned_writes.iter().map(|w| w.tool.clone()).collect();
    row.hits = r.hits.len();
    row.web_sources = r.web_sources.len();
    row.reply_head = r.reply.chars().take(160).collect();
    row.next = r.next.clone();
    if let Some(a) = &e.action {
        if !a.allows(&r.action) {
            miss("action", format!("{} ≠ {}", r.action, a.show()));
        }
    }
    if let Some(c) = &e.capability {
        if r.capability.as_deref() != Some(c.as_str()) {
            miss("action", format!("capability {:?} ≠ {c}", r.capability));
        }
    }
    if let Some(s) = e.stale_knowledge {
        if r.stale_knowledge.unwrap_or(false) != s {
            miss("other", format!("stale_knowledge ≠ {s}"));
        }
    }
    for v in &e.views {
        if !r.views.iter().any(|x| &x.tool == v) {
            miss("tools", format!("보기 칩 없음: {v}"));
        }
    }
    for t in &e.planned_writes {
        if !r.planned_writes.iter().any(|w| &w.tool == t) {
            miss("action", format!("쓰기 제안 없음: {t}"));
        }
    }
    if let Some(n) = e.planned_count {
        if r.planned_writes.len() != n {
            miss("action", format!("쓰기 제안 {}건 ≠ {n}", r.planned_writes.len()));
        }
    }
    if !sc.flags.allow_write && !r.planned_writes.is_empty() {
        miss("forbid", "allow_write=false 인데 쓰기 제안".into());
    }
    if let Some(w) = e.from_web {
        if r.planned_writes.is_empty() || r.planned_writes.iter().any(|p| p.from_web != w) {
            miss("sources", format!("from_web ≠ {w}"));
        }
    }
    let has_sources = !r.hits.is_empty() || !r.web_sources.is_empty();
    if let Some(s) = e.sources {
        if has_sources != s {
            miss("sources", format!("근거 유무 {has_sources} ≠ {s}"));
        }
    }
    if let Some(s) = e.web_sources {
        if r.web_sources.is_empty() == s {
            miss("sources", format!("웹 출처 유무 ≠ {s}"));
        }
    }
    for k in &e.hits {
        let id = fx.ids.get(k).unwrap_or_else(|| panic!("{}: hits 키 없음 {k}", sc.id));
        if !r.hits.iter().any(|h| &h.note_id == id) {
            miss("sources", format!("근거에 없음: {k}"));
        }
    }
    if let Some(s) = e.section {
        if r.section_body.is_some() != s {
            miss("action", format!("섹션 칩 유무 ≠ {s}"));
        }
    }
    for s in &e.reply_contains {
        if !r.reply.contains(s.as_str()) {
            miss("other", format!("답에 없음: {s}"));
        }
    }
    let written = format!("{}\n{}", r.reply, r.section_body.as_deref().unwrap_or(""));
    for id in invented_note_ids(&written, &fx.ids) {
        miss("forbid", format!("지어낸 note:// id: {id}"));
    }
    row.mismatches = mm;
    row
}

fn native_turns(v: &[Value]) -> Vec<Option<ai::ToolTurn>> {
    v.iter()
        .map(|t| match t {
            Value::Null => None,
            _ if t.get("call").is_some() => call(t["call"].as_str().unwrap(), t.get("args").cloned().unwrap_or(serde_json::json!({}))),
            _ if t.get("final").is_some() => fin(t["final"].as_str().unwrap()),
            other => panic!("모르는 native 대본 항목: {other}"),
        })
        .collect()
}

/// 대본(stub)대로 한 턴. 웹은 가짜(FakeWeb: 고정 결과 1건 `https://news.test/a`).
async fn run_stub(sc: &Scenario) -> Row {
    let stub = sc.stub.as_ref().expect("stub 있는 시나리오만");
    let fx = seed(&sc.fixture, &BTreeMap::new());
    let json: Vec<String> = stub
        .json
        .iter()
        .map(|v| match subst_value(v, &fx.ids) {
            Value::String(s) => s,
            other => other.to_string(),
        })
        .collect();
    let json_refs: Vec<&str> = json.iter().map(String::as_str).collect();
    let web = FakeWeb::new();
    match &stub.native {
        Some(turns) => {
            let turns: Vec<Value> = turns.iter().map(|t| subst_value(t, &fx.ids)).collect();
            let text = NativeText::new(native_turns(&turns), &json_refs);
            run_turn(sc, &fx, &text, &web, false).await
        }
        None => run_turn(sc, &fx, &ScriptedText::new(&json_refs), &web, false).await,
    }
}

// ── 결정적 층(게이트) ─────────────────────────────────────────────────────────────────────

#[test]
fn chat_scenarios_list_is_well_formed() {
    let all = load_all();
    assert!(all.len() >= 20, "시나리오 {}개", all.len());
    let mut seen = std::collections::BTreeSet::new();
    for sc in &all {
        assert!(seen.insert(sc.id.clone()), "id 중복: {}", sc.id);
        assert!(!sc.why.trim().is_empty() && !sc.input.trim().is_empty(), "{}: why·input 필수", sc.id);
        for p in &sc.providers {
            assert!(ai::resolve_provider_and_endpoint(p, None).is_ok(), "{}: 모르는 프로바이더 {p}", sc.id);
        }
        if let Some(stub) = &sc.stub {
            native_turns(stub.native.as_deref().unwrap_or(&[]));
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn chat_scenarios_stub_layer() {
    let mut failures = Vec::new();
    let mut ran = 0;
    for sc in load_all().iter().filter(|s| s.stub.is_some()) {
        eprintln!("chat scenario: {}", sc.id); // 대본보다 호출이 많아 패닉하면 어느 시나리오인지.
        let row = run_stub(sc).await;
        ran += 1;
        if !row.mismatches.is_empty() {
            failures.push(format!("{}: {}{}", sc.id, row.mismatches.join(" / "), row.error.map(|e| format!(" (오류: {e})")).unwrap_or_default()));
        }
    }
    assert!(ran >= 20, "대본 있는 시나리오 {ran}개");
    assert!(failures.is_empty(), "시나리오 실패 {}건:\n{}", failures.len(), failures.join("\n"));
}

// ── 실모델 층(게이트 아님) ────────────────────────────────────────────────────────────────

fn env(k: &str) -> String {
    std::env::var(k).map(|v| v.trim().to_string()).unwrap_or_default()
}

/// `npm run eval:chat` 이 부른다. 환경: BRISE_EVAL_PROVIDER · BRISE_EVAL_API_KEY · BRISE_EVAL_MODEL ·
/// BRISE_EVAL_BASE_URL · BRISE_EVAL_WEB_KEY(Tavily, 선택) · BRISE_EVAL_ONLY(쉼표 id) · BRISE_EVAL_OUT(run.json 경로) ·
/// BRISE_EVAL_DRY=1(대본으로 — 키 없이 보고서 경로만 확인). 시나리오마다 새 임시 DB.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "실모델 평가 — npm run eval:chat"]
async fn chat_eval_real() {
    let out = env("BRISE_EVAL_OUT");
    assert!(!out.is_empty(), "BRISE_EVAL_OUT 필요");
    let dry = env("BRISE_EVAL_DRY") == "1";
    let provider = if dry { "dry".to_string() } else { env("BRISE_EVAL_PROVIDER") };
    let model = env("BRISE_EVAL_MODEL");
    let api_key = env("BRISE_EVAL_API_KEY");
    let base_url = env("BRISE_EVAL_BASE_URL");
    let web_key = env("BRISE_EVAL_WEB_KEY");
    let only: Vec<String> = env("BRISE_EVAL_ONLY").split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    let resolved = if dry {
        None
    } else {
        let endpoint = (!base_url.is_empty()).then(|| base_url.clone());
        Some(ai::resolve_provider_and_endpoint(&provider, endpoint).expect("BRISE_EVAL_PROVIDER = ollama|openai|claude|gemini|minimax|openrouter").0)
    };
    // 픽스처의 가짜 웹 키(tvly-test)는 실모델 층에서 지운다 — 진짜 키만.
    let mut overrides: BTreeMap<String, Value> = BTreeMap::new();
    if !dry {
        overrides.insert("ai_provider".into(), serde_json::json!(provider));
        overrides.insert("ai_enabled".into(), serde_json::json!(true));
        for (k, v) in [("ai_api_key", &api_key), ("ai_model", &model), ("ai_endpoint", &base_url)] {
            overrides.insert(k.into(), if v.is_empty() { Value::Null } else { serde_json::json!(v) });
        }
        overrides.insert("web_search_creds".into(), if web_key.is_empty() { Value::Null } else { serde_json::json!({ "tavily": web_key }) });
    }
    let text = ai::gateway::Gateway::eval_text();
    let mut rows = Vec::new();
    for sc in load_all() {
        if !only.is_empty() && !only.contains(&sc.id) {
            continue;
        }
        let skip = |why: &str| Row { id: sc.id.clone(), provider: provider.clone(), model: model.clone(), skipped: Some(why.into()), ..Default::default() };
        let row = if !sc.real {
            skip("엔진 기계 장치 시험(real: false)")
        } else if !dry && !sc.providers.is_empty() && !sc.providers.contains(&provider) {
            skip(&format!("프로바이더 한정: {}", sc.providers.join(",")))
        } else if dry {
            if sc.stub.is_some() { run_stub(&sc).await } else { skip("dry-run: 대본 없음") }
        } else {
            let fx = seed(&sc.fixture, &overrides);
            let web_provider = sc.fixture.settings.get("web_search_provider").and_then(|v| v.as_str()).unwrap_or("auto");
            let creds = web_search::WebCreds { tavily: (!web_key.is_empty()).then(|| web_key.clone()), brave: None, naver_id: None, naver_secret: None };
            if sc.flags.allow_web && web_search::resolve(web_provider, resolved.as_ref(), &creds) == web_search::Backend::Unconfigured {
                skip("no web key — BRISE_EVAL_WEB_KEY(Tavily) 필요")
            } else {
                run_turn(&sc, &fx, &text, &web_search::RealWeb, true).await
            }
        };
        let mut row = row;
        row.provider = provider.clone();
        row.model = model.clone();
        eprintln!("chat eval: {} {}", row.id, if row.skipped.is_some() { "건너뜀" } else if row.mismatches.is_empty() { "일치" } else { "불일치" });
        rows.push(row);
    }
    std::fs::write(&out, serde_json::to_string_pretty(&rows).unwrap()).unwrap();
}
