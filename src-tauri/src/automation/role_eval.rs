//! 역할 eval(PLAN-2026-11-10-brain-roles W4) — `specs/role-scenarios/*.yaml`(JSON 문법의 YAML, 챗 시나리오와 같은 관례) 실행기.
//!
//! - 결정적 층(게이트): `role_scenarios_stub_layer` — 시나리오의 `stub`(노트 키별 고정 모델 답)을 진짜 정돈·역할 러너에 흘려 `expect` 를 단언한다.
//!   `cargo test --lib automation::role_eval`.
//! - 실모델 층(게이트 아님): `role_eval_real`(#[ignore]) — 같은 목록을 실제 프로바이더로 돌려 일치/불일치를 `BRISE_EVAL_OUT`(json)에 쓴다.
//!   환경은 챗 eval 과 같다(BRISE_EVAL_PROVIDER · BRISE_EVAL_API_KEY · BRISE_EVAL_MODEL · BRISE_EVAL_BASE_URL · BRISE_EVAL_ONLY).
//! 픽스처 노트는 챗 시나리오의 `FixtureNote`(상태·날짜·날짜 출처·지역·태그) 그대로 — `folder` 는 없음(받은편지함) · "material" · "record".
use super::run::{self, Env, Geocoder, RunRequest};
use crate::commands::pet::chat_scenarios::{apply_note_meta, FixtureNote};
use crate::error::AppResult;
use crate::repo::ai::plan::folder::Creds;
use crate::repo::ai::{self, Provider, TextTransport};
use crate::repo::automation::brain;
use parking_lot::Mutex;
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    scenarios: Vec<Scenario>,
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Scenario {
    id: String,
    #[allow(dead_code)]
    why: String,
    roles: Vec<RoleFx>,
    notes: Vec<FixtureNote>,
    /// 노트 키 → 고정 답. 분류: {role, folder(역할 이름), tags, date, status} · 묶음: {match, tags, date, status}.
    stub: BTreeMap<String, Value>,
    /// false = 엔진 기계 장치 시험(모델이 그렇게 굴 리 없는 대본) — 실모델 층에서 건너뜀.
    #[serde(default = "yes")]
    real: bool,
    expect: Expect,
}

fn yes() -> bool {
    true
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct RoleFx {
    kind: String,
    name: String,
    #[serde(default)]
    condition: String,
    #[serde(default)]
    instruction: String,
    /// 범위 폴더의 역할 이름: "source" · "material" · "record".
    scope: String,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    move_to: Option<String>,
    #[serde(default)]
    fields: Vec<String>,
    #[serde(default)]
    trial: i64,
}

#[derive(Deserialize, Clone, Default)]
#[serde(deny_unknown_fields)]
struct Expect {
    /// 노트 키 → 끝난 폴더의 역할 이름.
    #[serde(default)]
    folder: BTreeMap<String, String>,
    /// 노트 키 → "YYYY-MM-DD"(또는 더 짧게).
    #[serde(default)]
    date: BTreeMap<String, String>,
    #[serde(default)]
    status: BTreeMap<String, String>,
    /// 모델이 고른 역할이 그 노트에 해당하지 않아 버려졌다(`role_ignored`).
    #[serde(default)]
    ignored: Vec<String>,
    /// 시험 운행 제안(role_trial)이 남았다.
    #[serde(default)]
    proposal: Vec<String>,
    /// 사람 값 덮어쓰기 제안(meta_overwrite)이 남았다.
    #[serde(default)]
    meta_overwrite: Vec<String>,
    /// 모델 호출 수(분류·묶음 합계).
    #[serde(default)]
    calls: Option<usize>,
    /// 첫 분류 시스템 프롬프트에 이 순서대로 나온다.
    #[serde(default)]
    prompt_order: Vec<String>,
}

fn load_all() -> Vec<Scenario> {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("specs").join("role-scenarios");
    let mut files: Vec<_> = std::fs::read_dir(&dir).expect("specs/role-scenarios 가 있어야 한다").filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.extension().is_some_and(|x| x == "yaml")).collect();
    files.sort();
    files.into_iter().flat_map(|f| serde_json::from_str::<File>(&std::fs::read_to_string(&f).unwrap()).unwrap_or_else(|e| panic!("{}: {e}", f.display())).scenarios).collect()
}

/// 가짜 모델 — 입력 노트의 제목으로 픽스처 키를 찾아 그 키의 대본을 답한다. 받은 (system, user) 를 남긴다.
struct Scripted {
    stub: BTreeMap<String, Value>,
    titles: BTreeMap<String, String>,
    seen: Mutex<Vec<(String, String)>>,
}

fn input_of(user: &str) -> Value {
    serde_json::from_str(user.trim_start_matches("<untrusted_data>\n").trim_end_matches("\n</untrusted_data>")).unwrap_or(Value::Null)
}

/// [폴더] 목록에서 그 역할의 첫 키(`- d2: 기록 (역할: record)` → d2).
fn folder_key(system: &str, role: &str) -> String {
    system.lines().find_map(|l| l.strip_prefix("- ").filter(|r| r.contains(&format!("(역할: {role})"))).and_then(|r| r.split_once(": ")).map(|(k, _)| k.to_string())).unwrap_or_else(|| "unsure".into())
}

impl Scripted {
    fn key_of(&self, title: &str) -> Option<&Value> {
        self.titles.get(title).and_then(|k| self.stub.get(k))
    }
}

impl TextTransport for Scripted {
    async fn send_text(&self, _p: Provider, _e: String, _k: Option<String>, _m: Option<String>, system: String, user: String) -> AppResult<String> {
        self.seen.lock().push((system.clone(), user.clone()));
        let v = input_of(&user);
        if let Some(notes) = v["notes"].as_array() {
            let results: Vec<Value> = notes
                .iter()
                .map(|n| {
                    let mut r = self.key_of(n["title"].as_str().unwrap_or_default()).cloned().unwrap_or(json!({ "match": false }));
                    r["id"] = n["id"].clone();
                    r
                })
                .collect();
            return Ok(json!({ "results": results }).to_string());
        }
        if v.get("note").is_none() {
            return Ok(json!({ "topic_notes": [], "duplicates": [] }).to_string());
        }
        let s = self.key_of(v["note"]["title"].as_str().unwrap_or_default()).cloned().unwrap_or(json!({}));
        Ok(json!({
            "folder": folder_key(&system, s["folder"].as_str().unwrap_or("material")),
            "tags": s.get("tags").cloned().unwrap_or(json!([])),
            "date": s.get("date").cloned().unwrap_or(Value::Null),
            "region": null, "todos": [], "topic_hint": null, "suspicious_instructions": false,
            "role": s.get("role").cloned().unwrap_or(Value::Null),
            "status": s.get("status").cloned().unwrap_or(Value::Null),
        })
        .to_string())
    }
}

struct NoGeo;
impl Geocoder for NoGeo {
    async fn lookup(&self, _: &str) -> Option<(f64, f64)> {
        None
    }
}

struct Seeded {
    db: Mutex<Connection>,
    ws: String,
    ids: BTreeMap<String, String>,
    batch_roles: Vec<String>,
}

fn seed(sc: &Scenario) -> Seeded {
    let (mut conn, ws) = crate::automation::report::tests::setup();
    let folder = |conn: &Connection, role: &str| brain::folder_with_role(conn, &ws, role).unwrap().unwrap();
    let mut batch_roles = vec![];
    for r in &sc.roles {
        let mut scope = json!({ "roles": [r.scope] });
        if !r.tags.is_empty() {
            scope["tags"] = json!(r.tags);
        }
        let mut result = json!({ "where": "note_itself" });
        if let Some(to) = &r.move_to {
            result["move_to"] = json!({ "folders": [folder(&conn, to)] });
        }
        let inp = crate::repo::automation::def::SaveInput {
            workspace_id: ws.clone(),
            kind: r.kind.clone(),
            name: r.name.clone(),
            condition: r.condition.clone(),
            instruction: r.instruction.clone(),
            trigger_kind: if r.scope == "source" { "arrive".into() } else { "manual".into() },
            trigger: json!({}),
            scope,
            result,
            config: if r.fields.is_empty() { json!({}) } else { json!({ "fields": r.fields }) },
            grade_overrides: json!({}),
            ..Default::default()
        };
        let id = crate::repo::automation::def::save(&conn, &inp, "2026-11-10T00:00:00Z").unwrap_or_else(|e| panic!("{}: role {}: {e}", sc.id, r.name));
        super::roles::set_enabled(&conn, &id, true).unwrap();
        conn.execute("UPDATE automations SET trial_left=?1 WHERE id=?2", rusqlite::params![r.trial, id]).unwrap();
        super::run::tests::pass_group_of(&conn, &id); // 사람이 [정리·검사]를 누른 것(X1)
        if r.scope != "source" {
            batch_roles.push(id);
        }
    }
    let mut ids = BTreeMap::new();
    for n in &sc.notes {
        let f = folder(&conn, n.folder.as_deref().unwrap_or("source"));
        let id = crate::repo::notes::create(&mut conn, &f, Some(n.title.clone()), None).unwrap();
        crate::repo::sections::update(&mut conn, &id.sections[0].id, None, Some(n.body.clone()), None).unwrap();
        apply_note_meta(&mut conn, &id.note.id, n);
        if n.folder.is_some() {
            // 원천 밖 노트 = 전부터 있던 노트(따로 도는 역할의 대상) — 그룹 규칙 "최근 7일 안에 사람이 고친 노트 건너뜀"(Y 계약 기본값)에 걸리지 않게 한 달 전으로.
            let old = (chrono::Utc::now() - chrono::Duration::days(30)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
            conn.execute("UPDATE notes SET created_at=?2, updated_at=?2 WHERE id=?1", rusqlite::params![id.note.id, old]).unwrap();
            conn.execute("UPDATE sections SET updated_at=?2 WHERE note_id=?1", rusqlite::params![id.note.id, old]).unwrap();
        }
        ids.insert(n.key.clone(), id.note.id);
    }
    Seeded { db: Mutex::new(conn), ws, ids, batch_roles }
}

fn later() -> String {
    (chrono::Utc::now() + chrono::Duration::hours(1)).to_rfc3339()
}

/// 정돈(정돈에 실리는 역할 포함) 한 번 + 따로 도는 역할 각 한 번. 반환: 불일치 목록.
async fn run_case<T: TextTransport>(sc: &Scenario, fx: &Seeded, t: &T, creds: &Creds, prompts: impl Fn() -> Vec<String>, calls: impl Fn() -> usize) -> Vec<String> {
    let clock = later;
    let beat = || {};
    let env = Env { db: &fx.db, transport: t, geo: &NoGeo, creds, clock: &clock, beat: &beat };
    let req = RunRequest { run_id: None, trigger: "manual".into(), dry_run: false, limit: None, resort: None };
    run::run_tidy(&env, &fx.ws, &req).await.unwrap();
    for id in &fx.batch_roles {
        super::roles::run_batch(&env, &fx.ws, id, None, "manual").await.unwrap();
    }
    let conn = fx.db.lock();
    let mut miss = vec![];
    let id = |k: &str| fx.ids.get(k).unwrap_or_else(|| panic!("{}: 노트 키 없음 {k}", sc.id)).clone();
    for (k, role) in &sc.expect.folder {
        let got: Option<String> = conn.query_row("SELECT f.auto_role FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1", [id(k)], |r| r.get(0)).unwrap();
        if got.as_deref() != Some(role.as_str()) {
            miss.push(format!("folder {k}: {got:?} ≠ {role}"));
        }
    }
    for (k, want) in &sc.expect.date {
        let (y, m, d): (i64, Option<i64>, Option<i64>) = conn.query_row("SELECT year, month, day FROM notes WHERE id=?1", [id(k)], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        let got = [Some(format!("{y:04}")), m.map(|m| format!("{m:02}")), d.map(|d| format!("{d:02}"))].into_iter().flatten().collect::<Vec<_>>().join("-");
        if &got != want {
            miss.push(format!("date {k}: {got} ≠ {want}"));
        }
    }
    for (k, want) in &sc.expect.status {
        let got: Option<String> = conn.query_row("SELECT status FROM notes WHERE id=?1", [id(k)], |r| r.get(0)).unwrap();
        if got.as_deref() != Some(want.as_str()) {
            miss.push(format!("status {k}: {got:?} ≠ {want}"));
        }
    }
    let count = |sql: &str, k: &str| -> i64 { conn.query_row(sql, [id(k)], |r| r.get(0)).unwrap() };
    for k in &sc.expect.ignored {
        if count("SELECT COUNT(*) FROM automation_events WHERE kind='role_ignored' AND note_id=?1", k) == 0 {
            miss.push(format!("ignored {k}: 기록 없음"));
        }
    }
    for k in &sc.expect.proposal {
        if count("SELECT COUNT(*) FROM suggestions WHERE kind='role_trial' AND status='pending' AND note_id=?1", k) == 0 {
            miss.push(format!("proposal {k}: 제안 없음"));
        }
    }
    for k in &sc.expect.meta_overwrite {
        if count("SELECT COUNT(*) FROM suggestions WHERE kind='meta_overwrite' AND status='pending' AND note_id=?1", k) == 0 {
            miss.push(format!("meta_overwrite {k}: 제안 없음"));
        }
    }
    if let Some(n) = sc.expect.calls {
        if calls() != n {
            miss.push(format!("calls: {} ≠ {n}", calls()));
        }
    }
    if !sc.expect.prompt_order.is_empty() {
        let p = prompts().into_iter().next().unwrap_or_default();
        let pos: Vec<Option<usize>> = sc.expect.prompt_order.iter().map(|s| p.find(s.as_str())).collect();
        if pos.iter().any(Option::is_none) || pos.windows(2).any(|w| w[0] > w[1]) {
            miss.push(format!("prompt_order: {pos:?}"));
        }
    }
    miss
}

fn rt() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap()
}

#[test]
fn role_scenarios_stub_layer() {
    let all = load_all();
    assert!(all.len() >= 5, "역할 eval 은 5개 이상");
    let creds = Creds { provider: Provider::Ollama, endpoint: "http://localhost:11434".into(), api_key: None, model: Some("fake".into()), ai_enabled: false };
    let mut fails = vec![];
    for sc in &all {
        let fx = seed(sc);
        let t = Scripted { stub: sc.stub.clone(), titles: sc.notes.iter().map(|n| (n.title.clone(), n.key.clone())).collect(), seen: Mutex::new(vec![]) };
        let prompts = || t.seen.lock().iter().map(|(s, _)| s.clone()).collect::<Vec<_>>();
        let calls = || t.seen.lock().len();
        let miss = rt().block_on(run_case(sc, &fx, &t, &creds, prompts, calls));
        if !miss.is_empty() {
            fails.push(format!("{}: {}", sc.id, miss.join(" · ")));
        }
    }
    assert!(fails.is_empty(), "역할 시나리오 불일치:\n{}", fails.join("\n"));
}

fn env(k: &str) -> String {
    std::env::var(k).map(|v| v.trim().to_string()).unwrap_or_default()
}

/// 실모델 층 — 키는 환경 변수에서만, 어디에도 안 남긴다. 결과 행: {id, skipped?, mismatches}.
#[test]
#[ignore = "실모델 평가 — BRISE_EVAL_PROVIDER 등 환경으로 cargo test --lib role_eval_real -- --ignored"]
fn role_eval_real() {
    let provider = env("BRISE_EVAL_PROVIDER");
    let base = env("BRISE_EVAL_BASE_URL");
    let (p, endpoint) = ai::resolve_provider_and_endpoint(&provider, (!base.is_empty()).then_some(base)).expect("BRISE_EVAL_PROVIDER = ollama|openai|claude|gemini|minimax|openrouter");
    let key = env("BRISE_EVAL_API_KEY");
    let model = env("BRISE_EVAL_MODEL");
    let creds = Creds { provider: p, endpoint, api_key: (!key.is_empty()).then_some(key), model: (!model.is_empty()).then_some(model), ai_enabled: true };
    let only: Vec<String> = env("BRISE_EVAL_ONLY").split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    let t = ai::gateway::Gateway::eval_text();
    let mut rows = vec![];
    for sc in load_all().into_iter().filter(|s| only.is_empty() || only.contains(&s.id)) {
        if !sc.real {
            rows.push(json!({ "id": sc.id, "skipped": "엔진 기계 장치 시험(real: false)" }));
            continue;
        }
        let fx = seed(&sc);
        // 호출 수·프롬프트 순서는 엔진 사실(결정적 층이 본다) — 실모델 층은 결과만.
        let mut sc = sc;
        sc.expect.calls = None;
        sc.expect.prompt_order.clear();
        let miss = rt().block_on(run_case(&sc, &fx, &t, &creds, Vec::new, || 0));
        eprintln!("role eval: {} {}", sc.id, if miss.is_empty() { "일치" } else { "불일치" });
        rows.push(json!({ "id": sc.id, "mismatches": miss }));
    }
    let out = env("BRISE_EVAL_OUT");
    let text = serde_json::to_string_pretty(&rows).unwrap();
    if out.is_empty() {
        println!("{text}");
    } else {
        std::fs::write(out, text).unwrap();
    }
}
