//! 첫 정돈 미리보기(PLAN-2026-12-14-brain-reuse W2) — 분류 dry_run 의 계획을 적용 범위·통과 버전·유효 시간에 묶어 두고,
//! 사람이 고른 항목만 실제 실행과 **같은 ④(`apply_stage`)** 로 적용한다. 다시 추론하지 않고, 클라이언트가 준 변경도 받지 않는다(계획 속 항목 id 만).
use super::*;
use crate::repo::ai::plan::ApplyScope;
use crate::repo::automation::passed;
use serde::{Deserialize, Serialize};

/// 계획 유효 시간(분) — 실행 상세 정리(`runs::expire_details`, 365일)보다 훨씬 짧다. 지나면 다시 미리본다.
pub(crate) const TTL_MIN: i64 = 30;

/// dry_run 의 분류 결과 — `classify_batch` 가 넘긴다.
pub(super) struct Draft<'a> {
    pub ws: &'a str,
    pub automation_id: &'a str,
    pub candidates: &'a [Cand],
    pub classified: &'a [(usize, Classified)],
    pub dests: &'a [Dest],
    pub riding: &'a [super::super::roles::UserRole],
    pub role_keys: &'a HashMap<String, Vec<String>>,
    pub skipped: Vec<(String, &'static str)>,
}

#[derive(Serialize, Deserialize)]
struct Item {
    note_id: String,
    from_folder_id: String,
    /// 옮길 곳 — None 이면 제자리.
    folder_id: Option<String>,
    /// 미리볼 때의 `notes.updated_at` — 적용 때 다르면 건너뛴다("changed").
    revision: String,
    hash: String,
    decision: bool,
    tainted: bool,
    /// 맡은 사용자 역할의 자동화 id(프롬프트 키 `r1`… 는 실행마다 다시 매겨진다).
    role_id: Option<String>,
    role_name: Option<String>,
    /// 이 노트에 해당했던 역할 id(`roles::mark_seen`).
    role_ids: Vec<String>,
    cl: Classified,
    /// 미리볼 때의 폴더 이름·태그·날짜·지역(화면의 "전").
    before: Value,
    /// 적용해도 미리본 대로 바뀌지 않는 항목(결정 노트·시험 운행·확인 필요 등급) — 고를 수 없다(PLAN W2 "같게 보장할 수 없는 작업은 선택 대상에서 제외").
    hold: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Excluded {
    note_id: String,
    reason: String,
}

#[derive(Serialize, Deserialize)]
struct Plan {
    v: u8,
    group_id: Option<String>,
    /// 그룹 통과 사본의 해시 — 적용 때 다르면 거절(`preview_outdated`).
    passed_hash: Option<String>,
    scope: ApplyScope,
    /// (프롬프트 키, 폴더 id) — 적용 때 지금 역할 폴더로 다시 푼다.
    dests: Vec<(String, String)>,
    items: Vec<Item>,
    excluded: Vec<Excluded>,
    expires_at: String,
    /// 적용한 실행 — 채워지면 다시 적용할 수 없다.
    applied_run_id: Option<String>,
}

/// ④ 와 같은 목적지 고르기 — 옮기기 역할의 목적지가 있으면 그것, 아니면 분류가 고른 키.
fn target<'a>(cl: &Classified, dests: &'a [Dest], riding: &[super::super::roles::UserRole]) -> Option<&'a Dest> {
    let role_dest = cl.role.as_deref().and_then(|k| riding.iter().find(|r| r.key == k)).filter(|r| r.kind == "move").and_then(|r| r.move_to.as_ref()).and_then(|(id, _)| dests.iter().find(|d| &d.id == id));
    role_dest.or_else(|| dests.iter().find(|d| d.key == cl.folder_key))
}

fn rev_and_folder(conn: &Connection, note_id: &str) -> AppResult<Option<(String, String)>> {
    conn.query_row("SELECT updated_at, folder_id FROM notes WHERE id=?1 AND deleted_at IS NULL", [note_id], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(crate::error::db)
}

fn date_text(d: &DateOut) -> Option<String> {
    let mut s = format!("{:04}", d.year?);
    if let Some(m) = d.month {
        s.push_str(&format!("-{m:02}"));
        if let Some(dd) = d.day {
            s.push_str(&format!("-{dd:02}"));
        }
    }
    if let Some(t) = d.time.as_deref() {
        s.push_str(&format!(" {t}"));
    }
    Some(s)
}

pub(super) fn plan(conn: &Connection, d: Draft<'_>, now: &str) -> AppResult<Value> {
    let mut scope = ApplyScope { workspace_id: Some(d.ws.to_string()), ..Default::default() };
    let mut items = vec![];
    let auto = |id: &str| -> AppResult<bool> { Ok(crate::automation::registry::Grades::load(conn, id)?.of("move_source_to_role", policy::Action::MoveSourceToRole) == policy::Grade::Auto) };
    let tidy_auto = auto(d.automation_id)?;
    for (i, cl) in d.classified {
        let cand = &d.candidates[*i];
        let dest = target(cl, d.dests, d.riding).map(|x| x.id.clone()).filter(|id| *id != cand.folder_id);
        let Some((revision, _)) = rev_and_folder(conn, &cand.id)? else { continue };
        let st = classify_input::load_state(conn, &cand.id)?;
        scope.note_revisions.insert(cand.id.clone(), revision.clone());
        scope.note_folder_ids.insert(cand.id.clone(), cand.folder_id.clone());
        for f in std::iter::once(&cand.folder_id).chain(dest.as_ref()) {
            if !scope.folder_ids.contains(f) {
                scope.folder_ids.push(f.clone());
            }
        }
        let role = cl.role.as_deref().and_then(|k| d.riding.iter().find(|r| r.key == k));
        // ④ 가 보류로 돌릴 것 — 같은 판정(`apply_stage` 의 결정 노트 · 조여진 이동 · 시험 운행).
        let move_role = role.filter(|r| r.kind == "move" && r.move_to.is_some());
        let hold = if cand.decision {
            Some("decision_note")
        } else if dest.is_some() && move_role.is_some_and(|r| r.trial_left > 0) {
            Some("role_trial")
        } else if dest.is_some() && !match move_role {
            Some(r) => auto(&r.id)?,
            None => tidy_auto,
        } {
            Some("grade_review")
        } else {
            None
        };
        let role_ids = d.role_keys.get(&cand.id).into_iter().flatten().filter_map(|k| d.riding.iter().find(|r| &r.key == k)).map(|r| r.id.clone()).collect();
        items.push(Item {
            note_id: cand.id.clone(),
            from_folder_id: cand.folder_id.clone(),
            folder_id: dest,
            revision,
            hash: cand.hash.clone(),
            decision: cand.decision,
            tainted: cand.tainted,
            role_id: role.map(|r| r.id.clone()),
            role_name: role.map(|r| r.name.clone()),
            role_ids,
            cl: cl.clone(),
            before: json!({ "folder": st.folder_name, "tags": st.tags, "date": st.date, "region": st.region }),
            hold: hold.map(str::to_string),
        });
    }
    let mut excluded: Vec<Excluded> = d.skipped.into_iter().map(|(note_id, r)| Excluded { note_id, reason: r.to_string() }).collect();
    // 고른 후보 중 분류까지 못 간 것(전송 오류 등) — 다음 미리보기·실행이 다시 본다.
    for c in d.candidates {
        if !items.iter().any(|it| it.note_id == c.id) && !excluded.iter().any(|e| e.note_id == c.id) {
            excluded.push(Excluded { note_id: c.id.clone(), reason: "not_reached".into() });
        }
    }
    let group_id: Option<String> = conn.query_row("SELECT group_id FROM automations WHERE id=?1", [d.automation_id], |r| r.get(0)).optional().map_err(crate::error::db)?.flatten();
    let passed_hash = match &group_id {
        Some(g) => passed::get(conn, g)?.map(|(_, h, _)| h),
        None => None,
    };
    let expires_at = runs::parse_ts(now).map(|t| (t + Duration::minutes(TTL_MIN)).to_rfc3339()).unwrap_or_default();
    let plan = Plan { v: 1, group_id, passed_hash, scope, dests: d.dests.iter().map(|x| (x.key.clone(), x.id.clone())).collect(), items, excluded, expires_at, applied_run_id: None };
    serde_json::to_value(plan).map_err(|e| AppError::Validation(e.to_string()))
}

// ── 보기 ────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct PreviewItem {
    pub note_id: String,
    pub title: String,
    pub folder_before: String,
    /// 옮길 폴더 이름 — None 이면 제자리.
    pub folder_after: Option<String>,
    pub tags_before: Vec<String>,
    pub tags_after: Vec<String>,
    pub date_before: Option<String>,
    pub date_after: Option<String>,
    pub region_before: Option<String>,
    pub region_after: Option<String>,
    /// 맡은 사용자 역할 이름(이유).
    pub role: Option<String>,
    pub topic_hint: Option<String>,
    /// 미리본 뒤 노트가 바뀌었다 — 적용하면 건너뛴다.
    pub stale: bool,
    /// 고를 수 없는 이유(decision_note · role_trial · grade_review) — None 이면 고를 수 있다.
    pub hold: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct PreviewExcluded {
    pub note_id: String,
    pub title: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
pub struct PreviewView {
    pub run_id: String,
    /// running · ok · partial · failed
    pub status: String,
    pub error_code: Option<String>,
    pub ai_calls: i64,
    pub expires_at: Option<String>,
    pub expired: bool,
    pub applied_run_id: Option<String>,
    pub items: Vec<PreviewItem>,
    pub excluded: Vec<PreviewExcluded>,
}

fn title_of(conn: &Connection, id: &str) -> String {
    conn.query_row("SELECT title FROM notes WHERE id=?1", [id], |r| r.get::<_, Option<String>>(0)).ok().flatten().unwrap_or_default()
}

pub fn view(conn: &Connection, run_id: &str, now: &str) -> AppResult<PreviewView> {
    let run = runs::get_run(conn, run_id)?;
    if !run.dry_run {
        return Err(AppError::Validation("preview_not_found".into()));
    }
    let plan = run.plan.and_then(|p| serde_json::from_value::<Plan>(p).ok());
    let mut out = PreviewView { run_id: run.id, status: run.status, error_code: run.error_code, ai_calls: run.ai_calls, expires_at: None, expired: false, applied_run_id: None, items: vec![], excluded: vec![] };
    let Some(plan) = plan else { return Ok(out) };
    out.expired = runs::parse_ts(now).zip(runs::parse_ts(&plan.expires_at)).is_none_or(|(n, e)| n > e);
    out.expires_at = Some(plan.expires_at);
    out.applied_run_id = plan.applied_run_id;
    let folder_name = |id: &str| conn.query_row("SELECT name FROM folders WHERE id=?1", [id], |r| r.get::<_, String>(0)).ok();
    for it in plan.items {
        let b = &it.before;
        let strs = |v: &Value| v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default();
        out.items.push(PreviewItem {
            title: title_of(conn, &it.note_id),
            stale: rev_and_folder(conn, &it.note_id)? != Some((it.revision.clone(), it.from_folder_id.clone())),
            folder_before: b["folder"].as_str().unwrap_or_default().to_string(),
            folder_after: it.folder_id.as_deref().and_then(folder_name),
            tags_before: strs(&b["tags"]),
            tags_after: it.cl.tags.clone(),
            date_before: b["date"].as_str().map(str::to_string),
            date_after: it.cl.date.as_ref().and_then(date_text),
            region_before: b["region"].as_str().map(str::to_string),
            region_after: it.cl.region.clone(),
            role: it.role_name,
            hold: it.hold,
            topic_hint: it.cl.topic_hint,
            note_id: it.note_id,
        });
    }
    out.excluded = plan.excluded.into_iter().map(|e| PreviewExcluded { title: title_of(conn, &e.note_id), note_id: e.note_id, reason: e.reason }).collect();
    Ok(out)
}

// ── 적용 ────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct SkippedItem {
    pub note_id: String,
    /// changed(미리본 뒤 바뀜·이미 정돈됨) · excluded(AI·검색 제외) · held(확인 필요·제안으로 돌림) · not_in_plan
    pub reason: String,
}

#[derive(Debug, Serialize)]
pub struct ApplyOutcome {
    /// 적용한 실행 — `brain_run_undo` 로 되돌린다.
    pub run_id: String,
    pub applied: usize,
    pub skipped: Vec<SkippedItem>,
    pub failed: usize,
}

fn refuse<T>(code: &str) -> AppResult<T> {
    Err(AppError::Validation(code.to_string()))
}

/// 고른 항목만 적용한다. 거절(VALIDATION): preview_not_found · preview_expired · preview_already_applied · preview_outdated(그룹 통과 버전이 바뀜) ·
/// already_running · 꺼진 스위치 코드(`Allowed::off`). 노트 단위 문제는 거절이 아니라 `skipped` 로.
pub async fn apply<G: Geocoder>(db: &Mutex<Connection>, geo: &G, creds: &Creds, clock: Clock<'_>, preview_run_id: &str, item_ids: &[String]) -> AppResult<ApplyOutcome> {
    let now = clock();
    let mut skipped: Vec<SkippedItem> = vec![];
    let (ws, automation_id, run_id, def_hash, dests, riding, todo) = {
        let conn = db.lock();
        let run = runs::get_run(&conn, preview_run_id)?;
        let Some(mut plan) = run.plan.filter(|_| run.dry_run).and_then(|p| serde_json::from_value::<Plan>(p).ok()) else { return refuse("preview_not_found") };
        if plan.applied_run_id.is_some() {
            return refuse("preview_already_applied");
        }
        if runs::parse_ts(&now).zip(runs::parse_ts(&plan.expires_at)).is_none_or(|(n, e)| n > e) {
            return refuse("preview_expired");
        }
        let ws = plan.scope.workspace_id.clone().unwrap_or_default();
        let automation_id = run.automation_id.clone();
        if let Some(code) = still_allowed(&conn, &ws, &automation_id, creds)?.off() {
            return refuse(code);
        }
        let passed_now = match &plan.group_id {
            Some(g) => passed::get(&conn, g)?.map(|(_, h, _)| h),
            None => None,
        };
        if passed_now != plan.passed_hash {
            return refuse("preview_outdated");
        }
        let def_hash = passed::step_hash(&conn, &ws, &automation_id)?;
        let riding = super::super::roles::load_riding(&conn, &ws, Some(&automation_id))?;
        let role_folders = crate::repo::ai::plan::folder::role_folders(&conn, &ws)?;
        let dests: Vec<Dest> = plan
            .dests
            .iter()
            .filter_map(|(key, id)| role_folders.iter().find(|f| &f.id == id && policy::role_allows(Some(f.role), ActionKind::MoveIn)).map(|f| Dest { key: key.clone(), id: f.id.clone(), name: f.name.clone(), rules: None, role: f.role }))
            .collect();
        let eligible_sql = format!("SELECT EXISTS (SELECT 1 FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?3 AND {})", crate::repo::automation::brain::TIDY_ELIGIBLE_SQL);
        let tidy_conds = super::super::cond::of_scope(&super::step_json(&conn, &ws, &automation_id)?.0);
        let mut todo: Vec<(Cand, Classified, Vec<String>)> = vec![];
        let mut seen: HashSet<&str> = HashSet::new();
        for id in item_ids.iter().filter(|id| seen.insert(id.as_str())) {
            let mut skip = |reason: &str| skipped.push(SkippedItem { note_id: id.clone(), reason: reason.into() });
            let Some(it) = plan.items.iter().find(|i| &i.note_id == id) else {
                skip("not_in_plan");
                continue;
            };
            if it.hold.is_some() {
                skip("held");
                continue;
            }
            if rev_and_folder(&conn, id)? != Some((it.revision.clone(), it.from_folder_id.clone())) {
                skip("changed");
                continue;
            }
            // AI·검색 제외(부모 상속 포함) — 지금 폴더와 옮길 곳 둘 다.
            let excluded = std::iter::once(&it.from_folder_id).chain(it.folder_id.as_ref()).try_fold(false, |acc, f| crate::repo::folders::effective_exclusions(&conn, f).map(|x| acc || x.is_some_and(|(s, a)| s || a)))?;
            if excluded {
                skip("excluded");
                continue;
            }
            // 정돈 후보 조건 — 보관됨·그 사이 실제 실행이 처리함(원장)·scope.conds 불일치면 바뀐 것으로.
            let eligible: bool = conn.query_row(&eligible_sql, rusqlite::params![ws, automation_id, id], |r| r.get(0)).map_err(crate::error::db)?;
            let cond_ok = it.decision || super::super::cond::matches(&conn, &tidy_conds, id, None)?;
            let mut cl = it.cl.clone();
            let role_key = it.role_id.as_ref().map(|rid| riding.iter().find(|r| &r.id == rid).map(|r| r.key.clone()));
            if !eligible || !cond_ok || matches!(role_key, Some(None)) {
                skip("changed");
                continue;
            }
            cl.role = role_key.flatten();
            // 목적지가 미리볼 때와 같아야 한다(역할 폴더가 바뀌었으면 건너뛴다).
            if target(&cl, &dests, &riding).map(|d| d.id.clone()).filter(|d| *d != it.from_folder_id) != it.folder_id {
                skip("changed");
                continue;
            }
            let keys = it.role_ids.iter().filter_map(|rid| riding.iter().find(|r| &r.id == rid)).map(|r| r.key.clone()).collect();
            let cand = Cand { id: id.clone(), title: String::new(), created_at: String::new(), folder_id: it.from_folder_id.clone(), origin: "user", tainted: it.tainted, body: String::new(), hash: it.hash.clone(), decision: it.decision };
            todo.push((cand, cl, keys));
        }
        // 노트마다 판정이 끝난 뒤에야 자리를 잡는다 — 그 앞의 `?` 가 자리를 남기지 않게(U4 와 같은 함정).
        if !runs::try_begin(&conn, &automation_id, &now)? {
            return refuse("already_running");
        }
        // 이중 적용 막기 — 표식을 먼저 쓴다(같은 연결 잠금 안이라 읽기·쓰기 사이에 끼어들 수 없다). 실행 기록의 trigger 는 'manual'(표 CHECK) — 미리보기 적용은 report.preview_of 로 갈린다.
        let marked = (|| -> AppResult<String> {
            let run_id = runs::create_run(&conn, &automation_id, "manual", false, &now)?;
            plan.applied_run_id = Some(run_id.clone());
            let plan_json = serde_json::to_string(&plan).map_err(|e| AppError::Validation(e.to_string()))?;
            conn.execute("UPDATE automation_runs SET plan_json=?1 WHERE id=?2", rusqlite::params![plan_json, preview_run_id]).map_err(crate::error::db)?;
            Ok(run_id)
        })();
        let run_id = match marked {
            Ok(r) => r,
            Err(e) => {
                runs::release_running(&conn, &automation_id)?;
                return Err(e);
            }
        };
        (ws, automation_id, run_id, def_hash, dests, riding, todo)
    };

    let items: Vec<StageItem<'_>> = todo.iter().map(|(cand, cl, keys)| StageItem { cand, cl, keys: keys.clone() }).collect();
    let st = Stage { ws: &ws, automation_id: &automation_id, def_hash: &def_hash, run_id: &run_id, resort: false, dests: &dests, riding: &riding };
    let mut c = RunCounters { notes_scanned: items.len() as i64, ..Default::default() };
    // ponytail: 3회 실패 셈(`failed_ids`)은 적용에서 쓰지 않는다 — 실제 실행의 묶음 끝 판정이라. 미리보기 적용이 잦아지면 같은 판정을 붙인다.
    let mut failed_ids = vec![];
    let res = apply_stage(db, geo, clock, &st, &items, &mut c, &mut failed_ids).await;
    let conn = db.lock();
    let end = clock();
    let (applied, failed) = match res {
        Ok((staged, hints)) => {
            let (mut applied, mut failed) = (0, 0);
            for ((cand, ..), s) in todo.iter().zip(&staged) {
                match s {
                    Staged::Done => applied += 1,
                    Staged::Failed => failed += 1,
                    Staged::Held => skipped.push(SkippedItem { note_id: cand.id.clone(), reason: "held".into() }),
                }
            }
            let rep = json!({ "dry_run": false, "preview_of": preview_run_id, "handled": applied, "failed": failed, "skipped": skipped.len(), "topic_hints": hints });
            runs::finish_run(&conn, &run_id, if failed > 0 { "partial" } else { "ok" }, &c, None, &rep, None, &end)?;
            (applied, failed)
        }
        Err(e) => {
            let _ = runs::finish_run(&conn, &run_id, "failed", &c, Some(e.code()), &json!({ "dry_run": false, "preview_of": preview_run_id }), None, &end);
            runs::release_running(&conn, &automation_id)?;
            return Err(e);
        }
    };
    // 자리만 푼다 — 예약 상태(마지막 실행·실패 셈)는 실제 실행의 것이다.
    runs::release_running(&conn, &automation_id)?;
    Ok(ApplyOutcome { run_id, applied, skipped, failed })
}

#[cfg(test)]
mod tests {
    use super::super::tests::{is_classify, later, local, reply, role, rt, Fake, NoGeo};
    use super::*;

    /// 호출 장부·실행 기록·진단 성격의 표 — dry 실행이 늘려도 된다(PLAN W2 "호출 장부만 늘어난다").
    const LEDGER_TABLES: &[&str] = &["automation_runs", "automation_events", "ai_usage", "ai_call_log", "ai_history", "isolate_cache", "settings", "diag_log"];

    fn world(n: usize) -> (Mutex<Connection>, String, Vec<String>) {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let mut e = BTreeMap::new();
        e.insert("brain_enabled".to_string(), json!(true));
        e.insert("brain_daily_call_cap".to_string(), json!(200));
        settings::set(&mut conn, &e).unwrap();
        let src = role(&conn, &ws, "source");
        let ids = (0..n).map(|i| super::super::tests::note(&mut conn, &src, &format!("메모{i}"), &format!("본문 {i}"))).collect();
        (Mutex::new(conn), ws, ids)
    }

    fn to_material() -> Fake {
        Fake::new(|s, _| Ok(if is_classify(s) { reply(s, "자료", None) } else { json!({ "topic_notes": [], "duplicates": [] }).to_string() }))
    }

    fn preview(db: &Mutex<Connection>, ws: &str, fake: &Fake) -> String {
        let (clock, beat, c) = (later, || {}, local());
        let env = Env { db, transport: fake, geo: &NoGeo, creds: &c, clock: &clock, beat: &beat };
        let req = RunRequest { run_id: None, trigger: "manual".into(), dry_run: true, limit: Some(10), resort: None };
        rt().block_on(run_tidy(&env, ws, &req)).unwrap().run_id
    }

    fn apply_at(db: &Mutex<Connection>, run: &str, ids: &[String], clock: Clock<'_>) -> AppResult<ApplyOutcome> {
        rt().block_on(apply(db, &NoGeo, &local(), clock, run, ids))
    }

    fn go(db: &Mutex<Connection>, run: &str, ids: &[String]) -> AppResult<ApplyOutcome> {
        apply_at(db, run, ids, &later)
    }

    fn dump(conn: &Connection) -> BTreeMap<String, Vec<String>> {
        let tables: Vec<String> = conn
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%fts%'")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        tables
            .into_iter()
            .filter(|t| !LEDGER_TABLES.contains(&t.as_str()))
            .map(|t| {
                let mut stmt = conn.prepare(&format!("SELECT * FROM \"{t}\"")).unwrap();
                let cols = stmt.column_count();
                let mut rows: Vec<String> = stmt
                    .query_map([], |r| Ok((0..cols).map(|i| format!("{:?}", r.get_ref(i).unwrap())).collect::<Vec<_>>().join("|")))
                    .unwrap()
                    .collect::<Result<_, _>>()
                    .unwrap();
                rows.sort();
                (t, rows)
            })
            .collect()
    }

    fn src_of(db: &Mutex<Connection>, ws: &str) -> String {
        role(&db.lock(), ws, "source")
    }

    /// 경계 ① — dry 실행 전후 DB 가 같다(노트·섹션·원장·노트 흔적·저널·처리 표시·뒤 단계). 호출 장부·실행 기록만 늘고 계획이 남는다.
    #[test]
    fn preview_leaves_the_db_unchanged_except_the_call_ledger() {
        let (db, ws, ids) = world(3);
        let before = dump(&db.lock());
        for t in ["notes", "sections", "automation_ledger", "note_trace", "automation_journal", "automation_state"] {
            assert!(before.contains_key(t), "표 {t} 가 비교에 든다");
        }
        let runs_before: i64 = db.lock().query_row("SELECT COUNT(*) FROM automation_runs", [], |r| r.get(0)).unwrap();
        let fake = to_material();
        let run = preview(&db, &ws, &fake);
        let after = dump(&db.lock());
        for (t, rows) in &before {
            assert_eq!(after.get(t), Some(rows), "dry 실행이 표 {t} 를 바꿨다");
        }
        assert_eq!(fake.calls(), 3, "AI 는 불렀다");
        let runs_after: i64 = db.lock().query_row("SELECT COUNT(*) FROM automation_runs", [], |r| r.get(0)).unwrap();
        assert_eq!(runs_after, runs_before + 1, "실행 기록은 미리보기 하나뿐(뒤 단계 실행 없음)");
        let v = view(&db.lock(), &run, &later()).unwrap();
        assert_eq!(v.items.len(), 3);
        assert!(v.items.iter().all(|i| i.folder_after.is_some() && !i.stale && i.hold.is_none()));
        let src = src_of(&db, &ws);
        assert!(ids.iter().all(|id| folder_of(&db.lock(), id) == src));
    }

    /// 10개 중 2개만 고르면 그 2개만 바뀐다 · 한 계획은 한 번만 · 되돌리면 돌아온다.
    #[test]
    fn apply_only_the_chosen_items_once_and_undo_restores() {
        let (db, ws, ids) = world(4);
        let run = preview(&db, &ws, &to_material());
        let out = go(&db, &run, &ids[..2]).unwrap();
        assert_eq!((out.applied, out.failed, out.skipped.len()), (2, 0, 0), "{out:?}");
        let src = src_of(&db, &ws);
        let material = role(&db.lock(), &ws, "material");
        assert_eq!(ids.iter().map(|id| folder_of(&db.lock(), id) == material).collect::<Vec<_>>(), vec![true, true, false, false]);
        let ledger: i64 = db.lock().query_row("SELECT COUNT(*) FROM automation_ledger WHERE run_id=?1", [&out.run_id], |r| r.get(0)).unwrap();
        assert_eq!(ledger, 2, "원장에 실제 실행처럼 남는다");
        let trace: i64 = db.lock().query_row("SELECT COUNT(*) FROM note_trace WHERE run_id=?1", [&out.run_id], |r| r.get(0)).unwrap();
        assert!(trace >= 2, "노트 흔적도 실제 실행처럼");

        let again = go(&db, &run, &ids[2..]).unwrap_err();
        assert!(again.to_string().contains("preview_already_applied"), "{again}");
        assert!(ids[2..].iter().all(|id| folder_of(&db.lock(), id) == src), "두 번째 적용은 아무것도 안 바꾼다");

        let rep = crate::repo::automation::journal::undo(&mut db.lock(), &out.run_id, None, &later()).unwrap();
        assert!(rep.undone >= 2, "{rep:?}");
        assert!(ids.iter().all(|id| folder_of(&db.lock(), id) == src), "되돌리면 원천으로");
    }

    /// 미리본 뒤 다른 창에서 고친 노트는 건너뛰고("changed") 나머지만 적용한다.
    #[test]
    fn a_note_edited_after_the_preview_is_skipped_as_changed() {
        let (db, ws, ids) = world(2);
        let run = preview(&db, &ws, &to_material());
        let src = src_of(&db, &ws);
        db.lock().execute("UPDATE notes SET updated_at='2999-01-01T00:00:00Z' WHERE id=?1", [&ids[0]]).unwrap();
        assert!(view(&db.lock(), &run, &later()).unwrap().items.iter().any(|i| i.note_id == ids[0] && i.stale));
        let out = go(&db, &run, &ids).unwrap();
        assert_eq!(out.applied, 1);
        assert_eq!(out.skipped.iter().map(|s| (s.note_id.as_str(), s.reason.as_str())).collect::<Vec<_>>(), vec![(ids[0].as_str(), "changed")]);
        assert_eq!(folder_of(&db.lock(), &ids[0]), src);
    }

    /// 유효 시간(30분)이 지난 계획은 거절 — 아무것도 바꾸지 않고 자리도 잡지 않는다.
    #[test]
    fn an_expired_plan_is_refused() {
        let (db, ws, ids) = world(1);
        let run = preview(&db, &ws, &to_material());
        let src = src_of(&db, &ws);
        let late = || (Utc::now() + Duration::hours(3)).to_rfc3339();
        let err = apply_at(&db, &run, &ids, &late).unwrap_err();
        assert!(err.to_string().contains("preview_expired"), "{err}");
        assert!(view(&db.lock(), &run, &late()).unwrap().expired);
        assert_eq!(folder_of(&db.lock(), &ids[0]), src);
        // 만료 거절 뒤에도 계획은 소비되지 않는다(다시 미리보면 된다) — 자리(running_since)도 비어 있다.
        assert!(view(&db.lock(), &run, &later()).unwrap().applied_run_id.is_none());
    }

    /// 미리본 뒤 폴더가 (부모 상속으로) AI 제외가 되면 건너뛴다("excluded").
    #[test]
    fn a_folder_excluded_after_the_preview_is_skipped() {
        let (db, ws, ids) = world(1);
        let run = preview(&db, &ws, &to_material());
        let src = src_of(&db, &ws);
        let parent: Option<String> = db.lock().query_row("SELECT parent_id FROM folders WHERE id=?1", [&src], |r| r.get(0)).unwrap();
        db.lock().execute("UPDATE folders SET ai_excluded=1 WHERE id=?1", [parent.as_ref().unwrap_or(&src)]).unwrap();
        let out = go(&db, &run, &ids).unwrap();
        assert_eq!((out.applied, out.skipped[0].reason.as_str()), (0, "excluded"));
        assert_eq!(folder_of(&db.lock(), &ids[0]), src);
    }

    /// 그룹을 다시 고쳐 통과 버전이 바뀌면 거절(`preview_outdated`). 스위치가 꺼졌으면 그 코드로 거절.
    #[test]
    fn a_changed_passed_version_or_a_switch_off_refuses_the_apply() {
        let (db, ws, ids) = world(1);
        let run = preview(&db, &ws, &to_material());
        let gid: String = db.lock().query_row("SELECT a.group_id FROM automation_runs r JOIN automations a ON a.id=r.automation_id WHERE r.id=?1", [&run], |r| r.get(0)).unwrap();
        db.lock().execute("UPDATE automation_group_passed SET def_hash='edited' WHERE group_id=?1", [&gid]).unwrap();
        let err = go(&db, &run, &ids).unwrap_err();
        assert!(err.to_string().contains("preview_outdated"), "{err}");

        let run = {
            let (db2, ws2, ids2) = world(1);
            let run2 = preview(&db2, &ws2, &to_material());
            let mut e = BTreeMap::new();
            e.insert("brain_enabled".to_string(), json!(false));
            settings::set(&mut db2.lock(), &e).unwrap();
            let err = go(&db2, &run2, &ids2).unwrap_err();
            assert!(err.to_string().contains("brain_disabled"), "{err}");
            let src2 = src_of(&db2, &ws2);
            assert_eq!(folder_of(&db2.lock(), &ids2[0]), src2);
            run2
        };
        assert!(!run.is_empty());
        let src = src_of(&db, &ws);
        assert_eq!(folder_of(&db.lock(), &ids[0]), src);
    }
}
