// automation/report.rs — 정돈 보고서(PLAN-2026-10-30-chat-agent W6, GRILL Q3·Q4). **코드만** — 모델 호출 없음(싸고 결정적이다).
//
// 창(window) = 직전 `ok` 보고서 실행의 시작 시각 이후(없으면 이전 워터마크 슬롯). 같은 주기에서 정돈이 먼저 돌므로 "정돈 직후"가 되고,
// 다음 창은 이번 보고서 시작 뒤부터라 같은 정돈을 두 번 세지 않는다. 그 창에 끝난 정돈 실행(ok/partial, dry_run 아님)의 저널·개선 로그만 본다.
// 결과: 기록 폴더 노트 하나(`YYYY-MM-DD 정돈 보고`, 태그 `보고서`, 대표 날짜 = 발행일) + 챗 배달 한 줄(meta.report). 본문 복사 없음 — 제목 링크·숫자만.
//
// 되돌리기 규칙: 보고서 노트의 create_note·set_meta 저널은 **보고서 실행 id** 아래 남는다. 정돈 실행을 되돌려도(`brain_run_undo(tidy)`)
// 보고서 노트는 남는다(그때 일어난 일의 기록). 보고서 실행 자체를 되돌리면(`brain_run_undo(report)`) 보고서 노트가 지워진다.
use crate::error::{db as dberr, AppError, AppResult};
use crate::repo::ai::plan_apply::{apply_actions, Actor, AiPlanAction, AiPlanActionKind, AiPlanActionPayload, AiPlanActionStatus, AiPlanScope};
use crate::repo::automation::{brain, chat_signals, runs};
use chrono::{Datelike, NaiveDate};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

pub const REPORT_TAG: &str = "보고서";
/// 목록 하나의 상한 — 넘치면 "… 외 n건". 본문이 노트 본문 상한(8192자)을 넘지 않게 한다.
const LIST_CAP: usize = 20;

#[derive(Debug, Clone, PartialEq)]
pub struct ReportOutcome {
    pub run_id: String,
    pub status: String,
    /// 보고서 노트(없으면 이번엔 보고할 게 없었다).
    pub note_id: Option<String>,
    pub report: Value,
}

struct Window {
    tidy_run_ids: Vec<String>,
    applied: usize,
    new_topics: Vec<(String, String)>,
    links: Vec<((String, String), (String, String))>,
    needs_review: Vec<(String, String)>,
    stalled: Vec<(String, String)>,
    /// 지식 봉투 확인(L2 ⓔ, K1) — 사람 검토 뒤 요약이 바뀐 주제. (미확인 수는 `BrainSummary.unverified`.)
    changed_after_verify: Vec<(String, String)>,
    /// 아주 커진 주제(L6) — 기록 줄(지난 기록 포함) SPLIT_LINES 이상. 나누기는 승인 등급(policy SplitTopic) — 제안만.
    split: Vec<(String, String)>,
    /// 위키 점검(L8, 모델 호출 없음).
    lint: super::lint::Lint,
    /// 병합 제안(L7) — 이 창의 정돈 실행이 남긴 것 중 두 주제가 아직 살아 있는 것. 보고서 모달의 [합치기] 칩.
    merge_suggestions: Vec<super::merge::MergeSuggestion>,
    /// 챗 검색이 근거를 못 찾은 횟수(L9, chat_no_hit — 개수만).
    no_hit: i64,
    /// 이 창에 갱신된 주제 요약의 엇갈림·열린 질문 줄(L10 ②) — (주제 id, 제목, 줄).
    disagreements: Vec<(String, String, String)>,
    open_questions: Vec<(String, String, String)>,
    /// 이 창에서 새로 생긴 확인 필요 수(대기열 전체가 아니라) — 보고서를 쓸지 판정.
    fresh_review: usize,
    /// 바깥 에이전트가 원천에 남긴 메모 수(K3 knowledge_drop, 에이전트별).
    agent_drops: Vec<(String, i64)>,
}

/// 오늘 할 일(L10 ⓪) — 확인 필요 > 승인 대기 제안(합치기·지침·나누기) > 점검 이상(점검·확인 뒤 바뀜) 순, 같은 종류는 한 줄, 최대 3줄.
/// (종류, 줄). 보고서 모달이 종류별로 칩을 붙인다(review = [확인], merge = [합치기]).
fn today_lines(w: &Window, has_rule: bool) -> Vec<(&'static str, String)> {
    let l = &w.lint;
    let lint_n = l.orphan_topics.len() + l.no_source_lines + l.broken_links.len() + l.duplicate_titles.len() + l.archive_candidates.len();
    let mut out: Vec<(&'static str, String)> = vec![];
    if !w.needs_review.is_empty() {
        out.push(("review", format!("확인 필요 {}", w.needs_review.len())));
    }
    if !w.merge_suggestions.is_empty() {
        out.push(("merge", format!("합치기 제안 {}", w.merge_suggestions.len())));
    }
    if has_rule {
        out.push(("rule", "지침 제안 1".to_string()));
    }
    if !w.split.is_empty() {
        out.push(("split", format!("나누기 제안 {}", w.split.len())));
    }
    if lint_n > 0 {
        out.push(("lint", format!("점검 {lint_n}")));
    }
    if !w.changed_after_verify.is_empty() {
        out.push(("verify", format!("확인 뒤 바뀜 {}", w.changed_after_verify.len())));
    }
    out.truncate(3);
    out
}

/// 확인 필요가 목록에 남는 날 수 — 이벤트 보존 기간(journal.rs expire_events)과 같다(L10 ③).
pub const REVIEW_KEEP_DAYS: i64 = 180;

/// 아직 안 풀린 확인 필요(L10 ③) — 분류 불확실·수상한 내용·3회 실패(`unsure`/`suspicious` 이벤트, 180일 안) 중 그 뒤에 사람이 옮기지도
/// (`override_move`) [확인]하지도(`review_done`) 않은 살아 있는 노트. (id, 제목), 최근 것 먼저.
pub fn pending_review(conn: &Connection, ws: &str, now: &str) -> AppResult<Vec<(String, String)>> {
    Ok(pending_review_flagged(conn, ws, now)?.into_iter().map(|(id, title, _)| (id, title)).collect())
}

/// `pending_review` + 왜 걸렸나(W12 D3) — 그 노트에 `suspicious` 이벤트가 하나라도 (뒤에 풀리지 않은 채) 있으면 `true`(수상한 내용), 없으면 `unsure`(분류 불확실·실패)만이다.
/// 같은 노트에 두 종류가 다 있으면 더 무거운 쪽(suspicious)을 말한다. 집계로 푼다(`MAX(CASE …)`) — GROUP BY 에서 맨 열(bare column)이 어느 행 것인지에 기대지 않는다.
pub fn pending_review_flagged(conn: &Connection, ws: &str, now: &str) -> AppResult<Vec<(String, String, bool)>> {
    let Some(tidy) = runs::state_of(conn, ws, "tidy")?.map(|s| s.id) else { return Ok(vec![]) };
    let cut = runs::parse_ts(now).map(|t| (t - chrono::Duration::days(REVIEW_KEEP_DAYS)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)).unwrap_or_default();
    let mut stmt = conn
        .prepare(
            "SELECT e.note_id, n.title, MAX(e.at) AS last, MAX(CASE WHEN e.kind='suspicious' THEN 1 ELSE 0 END) AS sus FROM automation_events e JOIN notes n ON n.id=e.note_id
             WHERE e.automation_id=?1 AND e.kind IN ('unsure','suspicious') AND e.at>=?2 AND n.deleted_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM automation_events r WHERE r.note_id=e.note_id AND r.kind IN ('override_move','review_done') AND r.at>=e.at)
             GROUP BY e.note_id ORDER BY last DESC LIMIT 100",
        )
        .map_err(dberr)?;
    let rows = stmt.query_map(params![tidy, cut], |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(3)? != 0))).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    Ok(rows)
}

/// [확인](L10 ③, 승인 등급 사람 행동) — 그 노트의 확인 필요를 푼다. 이벤트 하나(본문 없음).
pub fn review_done(conn: &Connection, ws: &str, note_id: &str, now: &str) -> AppResult<()> {
    let tidy = runs::state_of(conn, ws, "tidy")?.ok_or_else(|| AppError::Validation("brain is not enabled for this notebook".into()))?;
    runs::log_event(conn, &tidy.id, None, "review_done", None, None, Some(note_id), None, now);
    Ok(())
}

/// 브리프 제안 덱의 한 장(PLAN-2026-11-08-brief-tab D10) — 세컨드 브레인이 사람의 승인·확인을 기다리는 것 세 종류.
/// `kind` = `review`(확인 필요 노트) · `merge`(주제 합치기 제안) · `rule`(폴더 지침 제안) · `trial`(사용자 역할 시험 운행, W4). 종류별로 안 쓰는 칸은 None.
#[derive(Debug, Clone, Default, serde::Serialize, PartialEq)]
pub struct Proposal {
    pub kind: String,
    /// 안정 열쇠 — review = 노트 id, merge = `keep:drop`, rule = 지침 제안 키.
    pub id: String,
    /// 카드 제목 — review = 노트 제목, merge = keep 제목, rule = 폴더 이름.
    pub title: String,
    pub note_id: Option<String>,
    pub keep_id: Option<String>,
    pub keep_title: Option<String>,
    pub drop_id: Option<String>,
    pub drop_title: Option<String>,
    pub folder_id: Option<String>,
    pub reason: Option<String>,
    pub line: Option<String>,
    pub key: Option<String>,
    /// review 만 — "suspicious"(수상한 내용) | "unsure"(분류 불확실·실패). 그 밖은 None.
    pub flag: Option<String>,
    /// review 만 — 이 노트에 대해 정돈이 사람 값(날짜·지역)을 바꾸자고 남긴 제안(suggestions kind='meta_overwrite', pending). 수락은 `suggestion_set_status`.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub meta_overwrite: Vec<MetaOverwriteItem>,
    /// trial 만 — 사용자 역할의 시험 운행 결과(PLAN-2026-11-10-brain-roles W4, suggestions kind='role_trial'). [확인] = suggestion_set_status accepted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trial: Option<super::roles::TrialItem>,
}

/// 덮어쓰기 제안 한 줄 — `current` → `proposed` 를 사람 말(날짜는 2026-05-03 14:30 꼴)로 미리 만들어 보낸다.
#[derive(Debug, Clone, Default, serde::Serialize, PartialEq)]
pub struct MetaOverwriteItem {
    pub suggestion_id: String,
    /// "date" | "region"
    pub field: String,
    pub current: String,
    pub proposed: String,
}

fn date_text(v: &serde_json::Value) -> String {
    let mut s = v["year"].as_i64().map(|y| format!("{y:04}")).unwrap_or_default();
    if let Some(m) = v["month"].as_i64() {
        s.push_str(&format!("-{m:02}"));
        if let Some(d) = v["day"].as_i64() {
            s.push_str(&format!("-{d:02}"));
        }
    }
    if let Some(t) = v["start_time"].as_str() {
        s.push(' ');
        s.push_str(t);
    }
    s
}

/// 노트의 pending 덮어쓰기 제안들 — 최신 payload 그대로 읽는다(정돈이 다시 돌면 같은 행의 값이 갈린다).
fn meta_overwrites(conn: &Connection, note_id: &str) -> Vec<MetaOverwriteItem> {
    let Ok(mut stmt) = conn.prepare("SELECT id, payload FROM suggestions WHERE kind='meta_overwrite' AND status='pending' AND note_id=?1 ORDER BY created_at") else { return vec![] };
    let rows = stmt.query_map([note_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))).map(|r| r.flatten().collect::<Vec<_>>()).unwrap_or_default();
    rows.into_iter()
        .filter_map(|(id, payload)| {
            let p: serde_json::Value = serde_json::from_str(&payload?).ok()?;
            let field = p["field"].as_str()?.to_string();
            let (current, proposed) = if field == "date" { (date_text(&p["current"]), date_text(&p["value"])) } else { (p["current"]["region"].as_str()?.to_string(), p["value"]["region"].as_str()?.to_string()) };
            Some(MetaOverwriteItem { suggestion_id: id, field, current, proposed })
        })
        .collect()
}

#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct Proposals {
    /// 이 노트북의 세컨드 브레인이 켜져 있나 — 꺼져 있으면 `items` 는 비고 브리프는 카드를 그리지 않는다.
    pub enabled: bool,
    pub items: Vec<Proposal>,
}

/// 합치기 제안을 훑는 최근 정돈 실행 수(매일 한 번이면 2주).
const PROPOSAL_TIDY_RUNS: i64 = 14;

/// 지금 사람의 손을 기다리는 제안 — 세 가지를 **현재 상태로** 다시 읽는다(보고서 JSON 은 쓴 날의 스냅샷이라 그대로 믿으면 이미 처리한 것이 되살아난다):
/// ① 확인 필요 = `pending_review`(이벤트 기반 — [확인]·사람 이동·180일로 빠진다), ② 합치기 = 최근 정돈 실행의 제안 중 두 주제가 아직 살아 있는 것
/// (합치면 drop 이 휴지통으로 가 저절로 빠진다), ③ 지침 = 가장 최근 보고서의 제안 중 폴더 지침에 이미 그 줄이 없고 보고서 뒤에 수락·무시 기록이 없는 것.
/// 읽기 전용 — 쓰기는 기존 명령(`brain_review_done`·`brain_topic_merge`·`chat_rule_add`)이 한다.
pub fn proposals(conn: &Connection, ws: &str, now: &str) -> AppResult<Proposals> {
    if !brain::is_enabled(conn, ws)? {
        return Ok(Proposals { enabled: false, items: vec![] });
    }
    let mut items: Vec<Proposal> = vec![];
    for (id, title, suspicious) in pending_review_flagged(conn, ws, now)? {
        let flag = Some(if suspicious { "suspicious" } else { "unsure" }.to_string());
        let meta_overwrite = meta_overwrites(conn, &id);
        items.push(Proposal { kind: "review".into(), id: id.clone(), title, note_id: Some(id), flag, meta_overwrite, ..Default::default() });
    }
    // ④ 시험 운행(W4) — 사용자 역할의 처음 결과들. 제안 행이 현재 상태다(수락·무시·역할 삭제로 빠진다).
    for (note_id, title, trial) in super::roles::pending_trials(conn, ws)? {
        items.push(Proposal { kind: "trial".into(), id: trial.suggestion_id.clone(), title, note_id: Some(note_id), trial: Some(trial), ..Default::default() });
    }
    let mut stmt = conn
        .prepare(
            "SELECT json_extract(r.report_json, '$.merge_suggestions') FROM automation_runs r JOIN automations a ON a.id=r.automation_id
             WHERE a.workspace_id=?1 AND a.builtin_key='tidy' AND r.report_json IS NOT NULL ORDER BY r.started_at DESC LIMIT ?2",
        )
        .map_err(dberr)?;
    let reports = stmt.query_map(params![ws, PROPOSAL_TIDY_RUNS], |r| r.get::<_, Option<String>>(0)).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    // N2(W11): 보고서 JSON 통째가 아니라 SQLite `json_extract` 로 합치기 제안 배열만 가져온다(14회 × 큰 보고서를 Rust 에서 다 파싱하던 것).
    for json in reports.into_iter().flatten() {
        let list = serde_json::from_str::<Vec<super::merge::MergeSuggestion>>(&json).unwrap_or_default();
        for m in list {
            let (Some(keep_title), Some(drop_title)) = (title_of(conn, &m.keep_id), title_of(conn, &m.drop_id)) else { continue };
            let id = format!("{}:{}", m.keep_id, m.drop_id);
            if m.keep_id == m.drop_id || items.iter().any(|x| x.kind == "merge" && x.id == id) {
                continue;
            }
            items.push(Proposal {
                kind: "merge".into(),
                id,
                title: keep_title.clone(),
                keep_id: Some(m.keep_id),
                keep_title: Some(keep_title),
                drop_id: Some(m.drop_id),
                drop_title: Some(drop_title),
                ..Default::default()
            });
        }
    }
    let latest: Option<(Option<String>, String)> = conn
        .query_row(
            "SELECT json_extract(r.report_json, '$.suggestion'), r.started_at FROM automation_runs r JOIN automations a ON a.id=r.automation_id
             WHERE a.workspace_id=?1 AND a.builtin_key='report' AND r.report_json IS NOT NULL ORDER BY r.started_at DESC LIMIT 1",
            [ws],
            |r| Ok((r.get::<_, Option<String>>(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(dberr)?;
    if let Some((json, started_at)) = latest {
        let sg = json.and_then(|j| serde_json::from_str::<Value>(&j).ok()).filter(|v| v.is_object());
        let field = |k: &str| sg.as_ref().and_then(|v| v.get(k)).and_then(Value::as_str).map(str::to_string);
        if let (Some(key), Some(folder_id), Some(reason), Some(line)) = (field("key"), field("folder_id"), field("reason"), field("line")) {
            let has_line: bool = conn
                .query_row("SELECT instr(COALESCE(rules,''), ?2) > 0 FROM folders WHERE id=?1", params![folder_id, line], |r| r.get(0))
                .unwrap_or(true);
            let decided: bool = conn
                .query_row(
                    "SELECT EXISTS (SELECT 1 FROM automation_events WHERE kind IN ('rule_add','rule_dismiss') AND json_extract(data_json,'$.key')=?1 AND at>=?2)",
                    params![key, started_at],
                    |r| r.get(0),
                )
                .unwrap_or(true);
            let folder_name: Option<String> = conn.query_row("SELECT name FROM folders WHERE id=?1", [&folder_id], |r| r.get(0)).ok();
            if !has_line && !decided {
                items.push(Proposal { kind: "rule".into(), id: key.clone(), title: folder_name.unwrap_or_default(), folder_id: Some(folder_id), reason: Some(reason), line: Some(line), key: Some(key), ..Default::default() });
            }
        }
    }
    Ok(Proposals { enabled: true, items })
}

/// 이 창(`since` 이후)에 갱신된 주제 요약의 "엇갈림:"·"열린 질문:" 줄(L10 ②, knowledge.md 규칙의 출력).
fn summary_flags(conn: &Connection, wiki: Option<&str>, index: Option<&str>, since: &str) -> AppResult<(Vec<(String, String, String)>, Vec<(String, String, String)>)> {
    let (mut dis, mut open) = (vec![], vec![]);
    let Some(wiki) = wiki else { return Ok((dis, open)) };
    let since_t = runs::parse_ts(since);
    for t in super::wiki::load_topics(conn, wiki, index)? {
        if since_t.is_some_and(|s| runs::parse_ts(&t.updated_at).is_some_and(|u| u < s)) {
            continue;
        }
        let Some((_, body)) = &t.summary_section else { continue };
        for line in body.lines().map(str::trim) {
            if let Some(rest) = line.strip_prefix("엇갈림:") {
                dis.push((t.id.clone(), t.title.clone(), rest.trim().to_string()));
            } else if let Some(rest) = line.strip_prefix("열린 질문:") {
                open.push((t.id.clone(), t.title.clone(), rest.trim().to_string()));
            }
        }
    }
    Ok((dis, open))
}

/// 나누기 제안 문턱(L6) — 지난 기록까지 센 기록 줄 수.
const SPLIT_LINES: usize = 300;

fn title_of(conn: &Connection, id: &str) -> Option<String> {
    conn.query_row("SELECT title FROM notes WHERE id=?1 AND deleted_at IS NULL", [id], |r| r.get(0)).ok()
}

fn since_of(conn: &Connection, report_automation_id: &str, fallback: &str) -> String {
    let mut stmt = match conn.prepare("SELECT started_at FROM automation_runs WHERE automation_id=?1 AND status='ok'") {
        Ok(s) => s,
        Err(_) => return fallback.to_string(),
    };
    let last = stmt
        .query_map([report_automation_id], |r| r.get::<_, String>(0))
        .map(|rows| rows.filter_map(Result::ok).filter_map(|s| runs::parse_ts(&s).map(|t| (t, s))).max_by_key(|(t, _)| *t).map(|(_, s)| s))
        .ok()
        .flatten();
    last.unwrap_or_else(|| fallback.to_string())
}

fn gather(conn: &Connection, ws: &str, since: &str) -> AppResult<Window> {
    let since_t = runs::parse_ts(since).ok_or_else(|| AppError::Validation("report window must be RFC 3339".into()))?;
    let tidy_id = runs::state_of(conn, ws, "tidy")?.map(|s| s.id).unwrap_or_default();
    // 이미 보고한 정돈은 다시 싣지 않는다 — 창 경계(밀리초 같음)에 기대지 않고 이전 보고서가 적어 둔 id 로 거른다.
    let reported: std::collections::HashSet<String> = {
        let rid = runs::state_of(conn, ws, "report")?.map(|s| s.id).unwrap_or_default();
        let mut stmt = conn.prepare("SELECT report_json FROM automation_runs WHERE automation_id=?1 AND status='ok'").map_err(dberr)?;
        let rows = stmt.query_map([&rid], |r| r.get::<_, Option<String>>(0)).map_err(dberr)?.filter_map(Result::ok).flatten().collect::<Vec<_>>();
        rows.iter()
            .filter_map(|j| serde_json::from_str::<Value>(j).ok())
            .flat_map(|v| v["tidy_run_ids"].as_array().cloned().unwrap_or_default())
            .filter_map(|x| x.as_str().map(str::to_string))
            .collect()
    };
    let tidy_run_ids: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT id, finished_at, report_json FROM automation_runs WHERE automation_id=?1 AND status IN ('ok','partial') AND finished_at IS NOT NULL")
            .map_err(dberr)?;
        let rows = stmt
            .query_map([&tidy_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?)))
            .map_err(dberr)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(dberr)?;
        rows.into_iter()
            .filter(|(_, fin, _)| runs::parse_ts(fin).is_some_and(|t| t >= since_t))
            .filter(|(id, _, _)| !reported.contains(id))
            .filter(|(_, _, rep)| !rep.as_deref().and_then(|s| serde_json::from_str::<Value>(s).ok()).and_then(|v| v["dry_run"].as_bool()).unwrap_or(false))
            .map(|(id, _, _)| id)
            .collect()
    };
    let wiki = brain::wiki_folder_of(conn, ws);
    let index = brain::index_note_of(conn, ws);
    let (mut applied, mut new_topics, mut links) = (0, vec![], vec![]);
    let mut review: Vec<(String, String)> = vec![];
    for run in &tidy_run_ids {
        let mut stmt = conn.prepare("SELECT kind, note_id, before_json FROM automation_journal WHERE run_id=?1 ORDER BY seq").map_err(dberr)?;
        let rows = stmt
            .query_map([run], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?)))
            .map_err(dberr)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(dberr)?;
        applied += rows.len();
        for (kind, note, before) in rows {
            let Some(note) = note else { continue };
            match kind.as_str() {
                "create_note" if Some(&note) != index.as_ref() => {
                    let in_wiki: Option<String> = conn.query_row("SELECT folder_id FROM notes WHERE id=?1", [&note], |r| r.get(0)).ok();
                    if in_wiki.is_some() && in_wiki == wiki {
                        if let Some(t) = title_of(conn, &note) {
                            new_topics.push((note, t));
                        }
                    }
                }
                "link_notes" => {
                    let aid = before.and_then(|b| serde_json::from_str::<Value>(&b).ok()).and_then(|v| v["post"]["attachment_id"].as_str().map(str::to_string));
                    let to: Option<String> = aid.and_then(|a| conn.query_row("SELECT url FROM attachments WHERE id=?1", [a], |r| r.get(0)).ok());
                    if let (Some(to), Some(ft)) = (to, title_of(conn, &note)) {
                        if let Some(tt) = title_of(conn, &to) {
                            links.push(((note, ft), (to, tt)));
                        }
                    }
                }
                _ => {}
            }
        }
        let mut stmt = conn
            .prepare("SELECT DISTINCT note_id FROM automation_events WHERE run_id=?1 AND kind IN ('suspicious','unsure') AND note_id IS NOT NULL")
            .map_err(dberr)?;
        let ids = stmt.query_map([run], |r| r.get::<_, String>(0)).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
        for id in ids {
            if !review.iter().any(|(r, _)| r == &id) {
                if let Some(t) = title_of(conn, &id) {
                    review.push((id, t));
                }
            }
        }
    }
    // ③ 확인 필요 대기열(L10) — 이 창 밖이어도 아직 안 풀린 것(180일 안 · 사람이 옮기거나 [확인] 안 함 · 노트가 살아 있음).
    // 보고서를 쓸지는 이 창의 새 항목으로만 정한다(fresh_review) — 안 풀린 옛 항목만으로 매일 한 장씩 쌓이지 않게.
    let fresh_review = review.len();
    for (id, t) in pending_review(conn, ws, &crate::util::now_iso())? {
        if !review.iter().any(|(r, _)| r == &id) {
            review.push((id, t));
        }
    }
    let flags = summary_flags(conn, wiki.as_deref(), index.as_deref(), since)?;
    let stalled = stalled_topics(conn, ws)?;
    let (_, changed_after_verify) = crate::repo::knowledge::topic_trust(conn, ws)?;
    let split: Vec<(String, String)> = match &wiki {
        Some(f) => super::wiki::load_topics(conn, f, index.as_deref())?.into_iter().filter(|t| t.logged_ids().len() >= SPLIT_LINES).map(|t| (t.id, t.title)).collect(),
        None => vec![],
    };
    let lint = super::lint::lint(conn, ws, &crate::util::now_iso())?;
    let live = |id: &str| title_of(conn, id).is_some();
    let mut merge_suggestions: Vec<super::merge::MergeSuggestion> = vec![];
    for run in &tidy_run_ids {
        let rep: Option<String> = conn.query_row("SELECT report_json FROM automation_runs WHERE id=?1", [run], |r| r.get(0)).optional().map_err(dberr)?.flatten();
        let list = rep.and_then(|j| serde_json::from_str::<Value>(&j).ok()).and_then(|v| v.get("merge_suggestions").cloned()).and_then(|v| serde_json::from_value::<Vec<super::merge::MergeSuggestion>>(v).ok()).unwrap_or_default();
        for m in list {
            if live(&m.keep_id) && live(&m.drop_id) && !merge_suggestions.iter().any(|x| (&x.keep_id, &x.drop_id) == (&m.keep_id, &m.drop_id)) {
                merge_suggestions.push(m);
            }
        }
    }
    let no_hit = chat_signals::count_since(conn, ws, "chat_no_hit", since);
    let agent_drops = crate::repo::okf::drops_by_agent(conn, ws, since)?;
    Ok(Window { tidy_run_ids, applied, new_topics, links, needs_review: review, stalled, changed_after_verify, split, lint, merge_suggestions, no_hit, disagreements: flags.0, open_questions: flags.1, fresh_review, agent_drops })
}

/// 사람이 고쳐 요약 갱신이 멈춘 주제(L2 ⓑ) — 요약 역할 섹션인데 `ai_origin` 이 비었고(사람 글) 꺼내 가지 않았다. 이벤트 없이 SQL 로 센다.
const STALLED_SQL: &str = "FROM automation_section_roles r JOIN sections s ON s.id=r.section_id JOIN notes n ON n.id=s.note_id JOIN folders f ON f.id=n.folder_id
     WHERE r.role='summary' AND s.ai_origin IS NULL AND r.user_released=0 AND n.deleted_at IS NULL";

pub fn stalled_topics(conn: &Connection, ws: &str) -> AppResult<Vec<(String, String)>> {
    let mut stmt = conn.prepare(&format!("SELECT DISTINCT n.id, n.title {STALLED_SQL} AND f.workspace_id=?1 ORDER BY n.title, n.id")).map_err(dberr)?;
    let rows = stmt.query_map([ws], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(dberr)
}

/// 이 노트의 요약 갱신이 멈췄는가 — 노트 더보기의 [AI에게 다시 맡기기] 노출 조건.
pub fn summary_stalled(conn: &Connection, note_id: &str) -> AppResult<bool> {
    conn.query_row(&format!("SELECT EXISTS(SELECT 1 {STALLED_SQL} AND n.id=?1)"), [note_id], |r| r.get(0)).map_err(dberr)
}

/// 위키에서 이 노트의 자리 — (목차 노트인가, 요약 갱신이 멈췄는가). 에디터 머리 띠·잠금 토글 비활성(L2 ⓓ)과
/// 더보기 [AI에게 다시 맡기기](ⓒ)의 노출 조건. 없는 노트는 (false, false).
pub fn note_role(conn: &Connection, note_id: &str) -> AppResult<(bool, bool)> {
    let ws: Option<String> = conn
        .query_row("SELECT f.workspace_id FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1", [note_id], |r| r.get(0))
        .optional()
        .map_err(dberr)?;
    let index = ws.and_then(|ws| brain::index_note_of(conn, &ws)).is_some_and(|i| i == note_id);
    Ok((index, summary_stalled(conn, note_id)?))
}

/// [AI에게 다시 맡기기](L2 ⓒ, 승인 등급 = 사람이 누름) — 멈춘 요약 섹션의 `ai_origin` 을 그 섹션을 만든 정의의 표식
/// (`automation:<tidy_id>`, plan_apply `origin_tag` 와 같은 형식)으로 되돌린다. 본문은 그대로 — 다음 정돈이 다시 쓴다. 반환 = 바뀐 섹션 수.
pub fn resume_summary(conn: &Connection, note_id: &str) -> AppResult<usize> {
    conn.execute(
        "UPDATE sections SET ai_origin = 'automation:' || (SELECT r.automation_id FROM automation_section_roles r WHERE r.section_id=sections.id)
         WHERE note_id=?1 AND ai_origin IS NULL
           AND id IN (SELECT section_id FROM automation_section_roles WHERE role='summary' AND user_released=0)",
        [note_id],
    )
    .map_err(dberr)
}

fn list<T>(out: &mut String, heading: &str, items: &[T], line: impl Fn(&T) -> String) {
    if items.is_empty() {
        return;
    }
    out.push_str(&format!("\n## {heading}\n\n"));
    for it in items.iter().take(LIST_CAP) {
        out.push_str(&format!("- {}\n", line(it)));
    }
    if items.len() > LIST_CAP {
        out.push_str(&format!("- … 외 {}건\n", items.len() - LIST_CAP));
    }
}

fn render(w: &Window, suggestion: Option<&chat_signals::RuleSuggestion>) -> String {
    let link = |(id, t): &(String, String)| super::wiki::md_link(t, id);
    // 숫자 한 줄은 없다 — 노트 본문엔 칩을 못 그리고, 같은 숫자를 보고서 모달·챗 카드·변경 검토 머리가 칩으로 보여 준다(BrainSummary, S3).
    let mut out = String::new();
    // ⓪ 오늘 할 일(L10) — 맨 위에 우선순위 3줄만(같은 종류는 한 줄로). 나머지 칸은 보고서 모달이 접는다.
    let today = today_lines(w, suggestion.is_some());
    if !today.is_empty() {
        out.push_str(&format!("\n## 오늘 할 일\n\n{}\n", today.iter().map(|(_, l)| format!("- {l}")).collect::<Vec<_>>().join("\n")));
    }
    list(&mut out, "새 주제", &w.new_topics, link);
    list(&mut out, "연결", &w.links, |(a, b)| format!("{} → {}", link(a), link(b)));
    // ② 엇갈림·열린 질문(L10) — 이 창에 갱신된 요약에서. 주제 링크 + 그 줄.
    list(&mut out, "엇갈림", &w.disagreements, |(id, t, l)| format!("{} — {l}", link(&(id.clone(), t.clone()))));
    list(&mut out, "열린 질문", &w.open_questions, |(id, t, l)| format!("{} — {l}", link(&(id.clone(), t.clone()))));
    list(&mut out, "확인 필요", &w.needs_review, link);
    if !w.needs_review.is_empty() {
        // ③ 풀리는 길과 소멸을 한 줄로 — 옮기거나 [확인]을 누르면 빠지고, 그대로 두면 180일 뒤 목록에서 빠진다.
        out.push_str(&format!("- 노트를 옮기거나 보고서에서 [확인]을 누르면 빠져요. 그대로 두면 {REVIEW_KEEP_DAYS}일 뒤 목록에서 빠져요.\n"));
    }
    // L2 ⓑ — 사람이 고친 요약은 다시 쓰지 않는다. 주제를 열어 더보기 [AI에게 다시 맡기기]로 푼다.
    list(&mut out, "요약 갱신 멈춤", &w.stalled, link);
    list(&mut out, "확인 뒤 바뀜", &w.changed_after_verify, link);
    // ponytail: 나누기 제안·미확인 수는 L10 "오늘 할 일 3개"가 생기면 그쪽으로 옮겨 접힌다(K2·R7 — 뽑힐 때만 보임).
    list(&mut out, "나누기 제안", &w.split, link);
    // L8 점검 — 숫자 한 줄(0 인 칸은 빼고) + 보관 제안 목록. 고칠 곳은 링크로.
    let l = &w.lint;
    let checks: Vec<String> = [
        ("고아 주제", l.orphan_topics.len()),
        ("출처 없음", l.no_source_lines),
        ("깨진 링크", l.broken_links.len()),
        ("제목 중복", l.duplicate_titles.len()),
        ("목차에서 빠진 씨앗", l.expired_seeds),
        ("못 찾은 질문", w.no_hit.max(0) as usize),
    ]
    .into_iter()
    .filter(|(_, n)| *n > 0)
    .map(|(k, n)| format!("{k} {n}"))
    .collect();
    if !checks.is_empty() {
        out.push_str(&format!("\n## 점검\n\n- {}\n", checks.join(" · ")));
    }
    list(&mut out, "보관 제안", &l.archive_candidates, link);
    // K3 — 바깥 에이전트 메모(원천으로만 들어온다, 다음 정돈이 분류). 에이전트별 건수.
    list(&mut out, "에이전트 메모", &w.agent_drops, |(by, n)| format!("{by} {n}건"));
    // L7 — 합치기 제안(승인). 보고서 모달의 [합치기] 칩이 같은 목록을 쓴다(report.merge_suggestions).
    list(&mut out, "합치기 제안", &w.merge_suggestions, |m| format!("{} ← {}", link(&(m.keep_id.clone(), m.keep_title.clone())), link(&(m.drop_id.clone(), m.drop_title.clone()))));
    if let Some(sg) = suggestion {
        // 효과 시점을 말한다(GRILL §5 — "내일 정돈부터"). 수락은 모달의 [지침에 추가] 한 번, 되돌릴 수 있다.
        out.push_str(&format!("\n## 제안\n\n- 최근 며칠 같은 이유로 답을 고치셨어요. 지침에 \"{}\" 를 더하면 내일 정돈부터 반영돼요.\n", sg.line));
    }
    out.push_str("\n---\n정돈을 되돌려도 이 보고서는 남아요 — 그때 일어난 일의 기록이에요.\n");
    out
}

/// 보고서 한 번 — 실행 기록을 만들고 끝까지 닫는다. `since_fallback` = 이전 보고서가 없을 때의 창 시작(이전 워터마크 슬롯, RFC 3339).
/// `today` = 발행일(로컬). 실패해도 실행 기록은 `failed` 로 닫히고 `Ok` 를 돌려준다 — `Err` 는 실행 기록조차 못 쓴 고장뿐이다.
pub fn run_report(conn: &mut Connection, ws: &str, since_fallback: &str, today: NaiveDate, clock: &dyn Fn() -> String) -> AppResult<ReportOutcome> {
    let st = runs::state_of(conn, ws, "report")?.ok_or_else(|| AppError::Validation("brain is not enabled for this notebook".into()))?;
    let since = since_of(conn, &st.id, since_fallback);
    let run_id = runs::create_run(conn, &st.id, "schedule", false, &clock())?;
    match write(conn, ws, &st.id, &run_id, &since, today, clock) {
        Ok((note_id, report, applied)) => {
            let c = runs::RunCounters { applied_count: applied, ..Default::default() };
            runs::finish_run(conn, &run_id, "ok", &c, None, &report, None, &clock())?;
            runs::log_event(conn, &st.id, Some(&run_id), "run", None, Some("ok"), None, Some(&report), &clock());
            Ok(ReportOutcome { run_id, status: "ok".into(), note_id, report })
        }
        Err(e) => {
            let code = match &e {
                AppError::Validation(m) if m.contains("record folder") => "no_record_folder",
                _ => "internal_error",
            };
            crate::diag::error("automation", "report_failed", format!("{code}: {e}"));
            // 노트가 이미 만들어진 뒤에 실패했으면 그 노트를 되돌린다 — 안 그러면 고아 노트가 남고, 마지막 `ok` 보고서
            // 이후 창을 다음 보고서가 다시 세어 같은 내용으로 한 장 더 만든다(저널이 없으면 되돌릴 게 없다 = NotFound, 정상).
            match crate::repo::automation::journal::undo(conn, &run_id, None, &clock()) {
                Ok(_) | Err(AppError::NotFound(_)) => {}
                Err(u) => crate::diag::warn("automation", "report_cleanup_failed", format!("{}", u.code())),
            }
            let report = json!({ "kind": "report", "error": e.to_string().chars().take(200).collect::<String>() });
            runs::finish_run(conn, &run_id, "failed", &Default::default(), Some(code), &report, None, &clock())?;
            Ok(ReportOutcome { run_id, status: "failed".into(), note_id: None, report })
        }
    }
}

fn write(conn: &mut Connection, ws: &str, automation_id: &str, run_id: &str, since: &str, today: NaiveDate, clock: &dyn Fn() -> String) -> AppResult<(Option<String>, Value, i64)> {
    let w = gather(conn, ws, since)?;
    // 지침 제안(W7) — 반복 교정이 있으면 보고서 한 장에 최대 1개. 제안만 있어도 보고서는 쓴다(효과 시점을 알려야 하므로).
    let suggestion = chat_signals::suggest(conn, ws, &clock())?;
    // 정돈 내용이 없으면 제안만 들고 보고서를 만들지 않는다 — 한 줄짜리 노트가 기록 폴더에 쌓인다. 제안은 다음 보고서가 싣는다.
    if w.applied == 0 && w.fresh_review == 0 {
        return Ok((None, json!({ "note": "nothing_to_report" }), 0));
    }
    let d = brain::summary(conn, ws, since)?;
    let date = today.format("%Y-%m-%d").to_string();
    let folder = brain::folder_with_role(conn, ws, "record")?.ok_or_else(|| AppError::Validation("no record folder for this notebook".into()))?;
    // 사용자 행위자 — 자동화 행위자는 기록 폴더에 노트를 만들 수 없다(policy::role_allows: CreateNote 는 위키만). 모델 호출이 없는 코드 쓰기라
    // 프라이버시·정책 관문(자동화 전용)도 해당이 없다. 저널은 실행 id(= execution id) 아래 남는다 — 위 되돌리기 규칙.
    let create = AiPlanAction {
        action_id: "create".into(),
        kind: AiPlanActionKind::CreateNote,
        payload: AiPlanActionPayload { folder_id: Some(folder.clone()), title: Some(format!("{date} 정돈 보고")), body_md: Some(render(&w, suggestion.as_ref())), ..Default::default() },
    };
    let scope = AiPlanScope::hydrate(conn, &[], vec![folder.clone()])?;
    let res = apply_actions(conn, ws, &scope, run_id, vec![create], &Actor::User, clock)?;
    let first = res.first().filter(|r| matches!(r.status, AiPlanActionStatus::Applied));
    let note_id = first.and_then(|r| r.note_id.clone()).ok_or_else(|| AppError::Db(format!("report note not created: {:?}", res.first().and_then(|r| r.error.clone()))))?;
    conn.execute("UPDATE sections SET ai_origin=?1 WHERE note_id=?2", params![format!("automation:{automation_id}"), note_id]).map_err(dberr)?;
    // 코드가 쓴 보고서 — 생성자는 프로세스(지식 봉투 K1).
    crate::repo::knowledge::note_written(conn, &note_id, crate::repo::knowledge::Writer::Process(crate::repo::knowledge::REPORT), &clock())?;
    let scope = AiPlanScope::hydrate(conn, &[note_id.clone()], vec![folder])?;
    let meta = AiPlanAction {
        action_id: "meta".into(),
        kind: AiPlanActionKind::SetMeta,
        payload: AiPlanActionPayload {
            note_id: Some(note_id.clone()),
            tags: Some(vec![REPORT_TAG.to_string()]),
            year: Some(today.year() as i64),
            month: Some(today.month() as i64),
            day: Some(today.day() as i64),
            ..Default::default()
        },
    };
    let res = apply_actions(conn, ws, &scope, run_id, vec![meta], &Actor::User, clock)?;
    if let Some(e) = res.iter().find_map(|r| r.error.clone()) {
        crate::diag::warn("automation", "report_meta_failed", e); // 노트는 이미 있다 — 태그·날짜만 빠진다
    }
    // 앞 일곱 칸 = BrainSummary 그대로(brain_digest 와 같은 구조). 나머지는 보고서만의 점검 숫자.
    let mut counts = serde_json::to_value(&d).unwrap_or_else(|_| json!({}));
    counts["stalled_summaries"] = json!(w.stalled.len());
    counts["changed_after_verify"] = json!(w.changed_after_verify.len());
    counts["lint"] = w.lint.to_json();
    let report = json!({ "kind": "report", "note_id": note_id, "date": date, "counts": counts, "tidy_run_ids": w.tidy_run_ids, "suggestion": suggestion, "merge_suggestions": w.merge_suggestions,
        "today": today_lines(&w, suggestion.is_some()).into_iter().map(|(k, t)| json!({ "kind": k, "text": t })).collect::<Vec<_>>(),
        "needs_review": w.needs_review.iter().map(|(id, t)| json!({ "id": id, "title": t })).collect::<Vec<_>>() });
    if let Some(sg) = &suggestion {
        // 실었다 — 받아들이든 무시하든 안 하든 새 근거가 쌓이기 전엔 같은 제안을 또 싣지 않는다.
        if let Err(e) = chat_signals::log_in(conn, ws, "rule_suggest", None, &[], Some(json!({ "key": sg.key })), &clock()) {
            crate::diag::warn("automation", "rule_suggest_log_failed", e.code().to_string());
        }
    }
    deliver(conn, ws, run_id, &note_id, &date, &counts);
    Ok((Some(note_id), report, w.applied as i64))
}

/// 챗 배달 — 그 노트북 라이브 세션에 어시스턴트 한 줄(meta.report). 실패해도 보고서는 남는다(기록만).
fn deliver(conn: &Connection, ws: &str, run_id: &str, note_id: &str, date: &str, counts: &Value) {
    let meta = json!({ "report": { "run_id": run_id, "note_id": note_id, "date": date, "counts": counts } }).to_string();
    let r = crate::repo::pet::ensure_live_session(conn, ws).and_then(|s| crate::repo::pet::append_message_to(conn, ws, &s, "assistant", &format!("{date} 정돈 보고"), Some(&meta)));
    match r {
        Ok(_) => crate::events::publish_event("pet-chat-updated", json!({ "reason": "append" })),
        Err(e) => crate::diag::warn("automation", "report_chat_delivery_failed", format!("{e}")),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::repo::workspaces;

    pub(crate) fn setup() -> (Connection, String) {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        let ws = workspaces::create(&mut conn, "보고 노트북").unwrap().id;
        brain::enable(&mut conn, &ws).unwrap();
        (conn, ws)
    }

    fn now() -> String {
        crate::util::now_iso()
    }

    /// 정돈 실행 하나를 흉내 낸다 — 원천 노트를 자료로 옮긴 저널, 위키 새 주제, 연결 하나, 격리 '확인 필요' 하나.
    pub(crate) fn fake_tidy(conn: &mut Connection, ws: &str) -> String {
        let tidy = runs::state_of(conn, ws, "tidy").unwrap().unwrap().id;
        let run = runs::create_run(conn, &tidy, "schedule", false, &now()).unwrap();
        let material = brain::folder_with_role(conn, ws, "material").unwrap().unwrap();
        let wiki = brain::wiki_folder_of(conn, ws).unwrap();
        let moved = crate::repo::notes::create(conn, &material, Some("옮긴 노트".into()), None).unwrap().note.id;
        let topic = crate::repo::notes::create(conn, &wiki, Some("커피 주제".into()), None).unwrap().note.id;
        let odd = crate::repo::notes::create(conn, &material, Some("수상한 노트".into()), None).unwrap().note.id;
        let att = crate::util::new_id();
        conn.execute(
            "INSERT INTO attachments(id, note_id, name, kind, url, position, created_at) VALUES (?1, ?2, 'link', 'internal', ?3, 0, ?4)",
            params![att, moved, topic, now()],
        )
        .unwrap();
        let j = |seq: i64, kind: &str, note: &str, before: Value| {
            conn.execute(
                "INSERT INTO automation_journal(run_id, seq, kind, note_id, before_json, after_hash, at) VALUES (?1, ?2, ?3, ?4, ?5, '', ?6)",
                params![run, seq, kind, note, before.to_string(), now()],
            )
            .unwrap();
        };
        j(1, "move_note", &moved, json!({ "pre": {}, "post": { "folder_id": material } }));
        j(2, "create_note", &topic, json!({ "pre": {}, "post": {} }));
        j(3, "link_notes", &moved, json!({ "pre": {}, "post": { "attachment_id": att } }));
        runs::log_event(conn, &tidy, Some(&run), "suspicious", Some("isolate"), None, Some(&odd), None, &now());
        runs::finish_run(conn, &run, "ok", &Default::default(), None, &json!({ "dry_run": false }), None, &now()).unwrap();
        run
    }

    fn day() -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 10, 30).unwrap()
    }

    const LONG_AGO: &str = "2026-01-01T00:00:00Z";

    #[test]
    fn a_window_with_work_writes_a_record_note_with_tag_date_sections_and_a_chat_card() {
        let (mut conn, ws) = setup();
        let tidy_run = fake_tidy(&mut conn, &ws);
        let out = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        assert_eq!(out.status, "ok", "{:?}", out.report);
        let note = out.note_id.clone().unwrap();
        let (title, role, y, m, d): (String, String, i64, i64, i64) = conn
            .query_row("SELECT n.title, f.auto_role, n.year, n.month, n.day FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1", [&note], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .unwrap();
        assert_eq!((title.as_str(), role.as_str(), y, m, d), ("2026-10-30 정돈 보고", "record", 2026, 10, 30));
        assert!(crate::repo::note_tags::tag_names(&conn, &note).unwrap().iter().any(|t| t == REPORT_TAG));
        assert_eq!(crate::repo::knowledge::get(&conn, &note).unwrap().generated_by, crate::repo::knowledge::REPORT, "코드가 쓴 보고서의 생성자");
        let body: String = conn.query_row("SELECT body_md FROM sections WHERE note_id=?1 ORDER BY position LIMIT 1", [&note], |r| r.get(0)).unwrap();
        let (a, b, c) = (body.find("## 새 주제").unwrap(), body.find("## 연결").unwrap(), body.find("## 확인 필요").unwrap());
        assert!(a < b && b < c, "{body}");
        assert!(!body.contains("## 엇갈림") && !body.contains("## 제안"), "빈 칸은 그리지 않는다");
        assert!(body.contains("(note://") && body.contains("수상한 노트"), "{body}");
        // 실행 기록 보고
        let r = &out.report;
        assert_eq!(r["kind"], "report");
        assert_eq!(r["date"], "2026-10-30");
        assert_eq!(r["counts"], json!({ "material": 1, "record": 0, "topics": 1, "links": 1, "pending": 0, "needs_review": 1, "unverified": 0, "stalled_summaries": 0, "changed_after_verify": 0, "lint": { "orphan_topics": 0, "no_source_lines": 0, "broken_links": 0, "duplicate_titles": 0, "expired_seeds": 0, "archive_candidates": 0 } }));
        assert_eq!(r["tidy_run_ids"], json!([tidy_run]));
        assert_eq!(runs::get_run(&conn, &out.run_id).unwrap().report.unwrap(), *r);
        // 챗 배달
        let (text, meta): (String, String) = conn.query_row("SELECT text, meta FROM pet_messages WHERE workspace_id=?1 AND role='assistant'", [&ws], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(text, "2026-10-30 정돈 보고");
        let meta: Value = serde_json::from_str(&meta).unwrap();
        assert_eq!(meta["report"]["note_id"], json!(note));
        assert_eq!(meta["report"]["run_id"], json!(out.run_id));
        assert_eq!(meta["report"]["counts"]["needs_review"], 1);
        // 되돌리기 규칙: 정돈을 되돌려도 보고서는 남고, 보고서 실행을 되돌리면 보고서 노트가 지워진다.
        let _ = crate::repo::automation::journal::undo(&mut conn, &tidy_run, None, &now());
        assert!(title_of(&conn, &note).is_some(), "정돈 되돌리기는 보고서를 지우지 않는다");
        crate::repo::automation::journal::undo(&mut conn, &out.run_id, None, &now()).unwrap();
        assert!(title_of(&conn, &note).is_none(), "보고서 실행 되돌리기는 보고서 노트를 지운다");
    }

    #[test]
    fn a_repeated_correction_adds_one_suggestion_section_and_the_report_json_carries_it() {
        let (mut conn, ws) = setup();
        fake_tidy(&mut conn, &ws);
        let material = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        for i in 0..3 {
            let n = crate::repo::notes::create(&mut conn, &material, Some(format!("근거{i}")), None).unwrap().note.id;
            let at = (chrono::Utc::now() - chrono::Duration::days(i)).to_rfc3339();
            chat_signals::log(&conn, "chat_down", Some("no_evidence"), &[n], None, &at).unwrap();
        }
        let out = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        let note = out.note_id.clone().unwrap();
        let body: String = conn.query_row("SELECT body_md FROM sections WHERE note_id=?1 ORDER BY position LIMIT 1", [&note], |r| r.get(0)).unwrap();
        assert!(body.contains("## 제안") && body.contains("내일 정돈부터"), "{body}");
        assert_eq!(out.report["suggestion"]["reason"], "no_evidence");
        assert_eq!(body.matches("## 제안").count(), 1, "보고서당 최대 1");
    }

    #[test]
    fn a_suggestion_alone_does_not_create_a_near_empty_report_note() {
        let (mut conn, ws) = setup();
        let material = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        for i in 0..3 {
            let n = crate::repo::notes::create(&mut conn, &material, Some(format!("근거{i}")), None).unwrap().note.id;
            let at = (chrono::Utc::now() - chrono::Duration::days(i)).to_rfc3339();
            chat_signals::log(&conn, "chat_down", Some("no_evidence"), &[n], None, &at).unwrap();
        }
        let out = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        assert_eq!((out.status.as_str(), out.note_id.clone()), ("ok", None), "정돈 내용 없이 제안만으론 노트를 만들지 않는다");
        // 정돈이 생긴 다음 보고서가 제안을 싣고, 그 뒤엔 같은 제안을 또 싣지 않는다.
        fake_tidy(&mut conn, &ws);
        let with = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        assert_eq!(with.report["suggestion"]["reason"], "no_evidence");
        fake_tidy(&mut conn, &ws);
        let again = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        assert!(again.report["suggestion"].is_null(), "이미 실은 제안은 새 근거 전까지 반복하지 않는다");
    }

    #[test]
    fn an_empty_window_writes_nothing_and_the_next_window_starts_after_the_last_report() {
        let (mut conn, ws) = setup();
        let out = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        assert_eq!((out.status.as_str(), out.note_id.clone(), out.report.clone()), ("ok", None, json!({ "note": "nothing_to_report" })));
        // 일이 있은 뒤 한 번 보고하고, 그다음 창에는 같은 정돈이 다시 들어가지 않는다.
        fake_tidy(&mut conn, &ws);
        assert!(run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap().note_id.is_some());
        let again = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        assert_eq!(again.report, json!({ "note": "nothing_to_report" }), "같은 정돈을 두 번 보고하지 않는다");
        let notes: i64 = conn.query_row("SELECT COUNT(*) FROM pet_messages WHERE workspace_id=?1", [&ws], |r| r.get(0)).unwrap();
        assert_eq!(notes, 1, "보고할 게 없으면 챗에도 안 간다");
    }

    #[test]
    fn a_failure_after_the_note_exists_removes_the_orphan_so_the_next_report_does_not_duplicate() {
        let (mut conn, ws) = setup();
        fake_tidy(&mut conn, &ws);
        // 노트를 만든 뒤의 단계(섹션 출처 표시)가 실패하는 상황.
        conn.execute_batch("CREATE TRIGGER boom BEFORE UPDATE OF ai_origin ON sections BEGIN SELECT RAISE(ABORT, 'boom'); END;").unwrap();
        let out = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        assert_eq!(out.status, "failed");
        let alive = |conn: &Connection| -> i64 {
            conn.query_row("SELECT COUNT(*) FROM notes WHERE title LIKE '% 정돈 보고' AND deleted_at IS NULL", [], |r| r.get(0)).unwrap()
        };
        assert_eq!(alive(&conn), 0, "실패한 보고서의 노트가 고아로 남지 않는다");
        conn.execute_batch("DROP TRIGGER boom").unwrap();
        let again = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        assert_eq!(again.status, "ok");
        assert_eq!(alive(&conn), 1, "다음 보고서는 한 장만 만든다");
    }

    #[test]
    fn without_a_record_folder_the_run_fails_and_is_closed() {
        let (mut conn, ws) = setup();
        fake_tidy(&mut conn, &ws);
        conn.execute("UPDATE folders SET auto_role=NULL WHERE workspace_id=?1 AND auto_role='record'", [&ws]).unwrap();
        let out = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        assert_eq!(out.status, "failed");
        assert_eq!(runs::get_run(&conn, &out.run_id).unwrap().error_code.as_deref(), Some("no_record_folder"));
    }

    /// 함정 3 — 새 주기 값이 allowlist 를 지나 저장·읽기 왕복된다. 모르는 값은 거부.
    #[test]
    fn report_period_setting_round_trips_twice_daily_and_rejects_unknown() {
        let (mut conn, _) = setup();
        assert_eq!(crate::repo::settings::get_all(&conn).unwrap()["brain_report_period"], json!("daily"), "기본값 매일");
        for v in ["twice_daily", "daily", "weekly", "monthly"] {
            let mut e = std::collections::BTreeMap::new();
            e.insert("brain_report_period".to_string(), json!(v));
            crate::repo::settings::set(&mut conn, &e).unwrap();
            assert_eq!(crate::repo::settings::get_all(&conn).unwrap()["brain_report_period"], json!(v));
        }
        let mut e = std::collections::BTreeMap::new();
        e.insert("brain_report_period".to_string(), json!("hourly"));
        assert!(crate::repo::settings::set(&mut conn, &e).is_err());
    }

    // ── L2 사람 편집(PLAN-2026-11-02-brain-longevity) ────────────────────────────────────────────────

    /// 위키 주제 하나 — 요약·기록 섹션과 역할 행. 두 섹션 모두 AI 글(`automation:<tidy>`)로 시작한다. (주제, 요약, 기록, tidy id)
    fn topic_with_roles(conn: &mut Connection, ws: &str, title: &str) -> (String, String, String, String) {
        let tidy = runs::state_of(conn, ws, "tidy").unwrap().unwrap().id;
        let wiki = brain::wiki_folder_of(conn, ws).unwrap();
        let note = crate::repo::notes::create(conn, &wiki, Some(title.into()), None).unwrap();
        let sum = note.sections[0].id.clone();
        let log = crate::repo::sections::create_with_body_and_kind_and_origin(conn, &note.note.id, Some("기록".into()), "- 10-01 → 옛 줄".into(), None, None).unwrap().id;
        let origin = format!("automation:{tidy}");
        crate::repo::sections::update(conn, &sum, None, Some("AI 요약".into()), Some(Some(origin.clone()))).unwrap();
        conn.execute("UPDATE sections SET ai_origin=?1 WHERE id=?2", params![origin, log]).unwrap();
        for (sid, role) in [(&sum, "summary"), (&log, "log")] {
            conn.execute("INSERT INTO automation_section_roles(section_id, automation_id, role) VALUES (?1, ?2, ?3)", params![sid, tidy, role]).unwrap();
        }
        (note.note.id, sum, log, tidy)
    }

    fn human_edit(conn: &mut Connection, section: &str, body: &str) {
        crate::repo::sections::update(conn, section, None, Some(body.into()), Some(None)).unwrap();
    }

    fn body(conn: &Connection, section: &str) -> (String, Option<String>) {
        conn.query_row("SELECT body_md, ai_origin FROM sections WHERE id=?1", [section], |r| Ok((r.get(0)?, r.get(1)?))).unwrap()
    }

    fn token(conn: &Connection, section: &str) -> String {
        conn.query_row("SELECT updated_at FROM sections WHERE id=?1", [section], |r| r.get(0)).unwrap()
    }

    /// 자동화 행위자로 동작 하나 — 워커와 같은 관문(`apply_actions_gated`, 프라이버시 게이트는 워커가 먼저 통과). 오류 문자열 또는 None(적용).
    fn auto_apply(conn: &mut Connection, ws: &str, tidy: &str, note: &str, kind: AiPlanActionKind, payload: AiPlanActionPayload) -> Option<String> {
        let wiki = brain::wiki_folder_of(conn, ws).unwrap();
        let scope = AiPlanScope::hydrate(conn, &[note.to_string()], vec![wiki]).unwrap();
        let action = AiPlanAction { action_id: crate::util::new_id(), kind, payload: AiPlanActionPayload { note_id: Some(note.into()), ..payload } };
        let res = crate::repo::ai::plan_apply::apply_actions_gated(conn, ws, &scope, &crate::util::new_id(), vec![action], &Actor::Automation(tidy.into()), &now, false).unwrap();
        match res[0].status {
            AiPlanActionStatus::Applied => None,
            _ => Some(res[0].error.clone().unwrap_or_default()),
        }
    }

    fn append(section: &str, text: &str) -> AiPlanActionPayload {
        AiPlanActionPayload { section_id: Some(section.into()), text: Some(text.into()), ..Default::default() }
    }

    /// ⓐ 사람이 고친 기록 섹션에도 자동화가 줄을 덧붙인다 — 기존 글 불변, 사람 글 표시(ai_origin NULL) 유지.
    #[test]
    fn automation_appends_to_a_human_edited_log_section_without_touching_the_human_text() {
        let (mut conn, ws) = setup();
        let (topic, _, log, tidy) = topic_with_roles(&mut conn, &ws, "수면");
        human_edit(&mut conn, &log, "- 10-01 → 옛 줄\n내 메모");
        assert_eq!(auto_apply(&mut conn, &ws, &tidy, &topic, AiPlanActionKind::AppendToSection, append(&log, "- 10-02 → 새 줄")), None);
        let (b, origin) = body(&conn, &log);
        assert_eq!(b, "- 10-01 → 옛 줄\n내 메모\n- 10-02 → 새 줄");
        assert_eq!(origin, None, "덧붙여도 사람 글 표시는 그대로");
    }

    /// ⓐ 음성 — 사람 글인 요약·역할 없는 섹션·꺼낸 기록 섹션에는 여전히 못 덧붙인다.
    #[test]
    fn automation_still_cannot_append_to_a_human_summary_an_unroled_section_or_a_released_log() {
        let (mut conn, ws) = setup();
        let (topic, sum, log, tidy) = topic_with_roles(&mut conn, &ws, "수면");
        human_edit(&mut conn, &sum, "내가 고친 요약");
        let e = auto_apply(&mut conn, &ws, &tidy, &topic, AiPlanActionKind::AppendToSection, append(&sum, "덧붙임"));
        assert!(e.as_deref().is_some_and(|m| m.contains("human-authored")), "{e:?}");
        let free = crate::repo::sections::create_with_body_and_kind_and_origin(&mut conn, &topic, Some("메모".into()), "사람 글".into(), None, None).unwrap().id;
        let e = auto_apply(&mut conn, &ws, &tidy, &topic, AiPlanActionKind::AppendToSection, append(&free, "덧붙임"));
        assert!(e.as_deref().is_some_and(|m| m.contains("human-authored")), "{e:?}");
        human_edit(&mut conn, &log, "내 기록");
        conn.execute("UPDATE automation_section_roles SET user_released=1 WHERE section_id=?1", [&log]).unwrap();
        let e = auto_apply(&mut conn, &ws, &tidy, &topic, AiPlanActionKind::AppendToSection, append(&log, "덧붙임"));
        assert!(e.as_deref().is_some_and(|m| m.contains("released")), "{e:?}");
        assert_eq!(body(&conn, &sum).0, "내가 고친 요약");
        assert_eq!(body(&conn, &free).0, "사람 글");
        assert_eq!(body(&conn, &log).0, "내 기록");
    }

    /// ⓑ 요약 update 0회 — 사람이 고친 요약은 자동화가 다시 쓰지 못한다. ⓒ 다시 맡기면 같은 쓰기가 통과한다.
    #[test]
    fn a_human_summary_rejects_automation_updates_until_it_is_handed_back() {
        let (mut conn, ws) = setup();
        let (topic, sum, _, tidy) = topic_with_roles(&mut conn, &ws, "수면");
        human_edit(&mut conn, &sum, "내가 고친 요약");
        let upd = |conn: &Connection| AiPlanActionPayload { section_id: Some(sum.clone()), body_md: Some("AI 새 요약".into()), expected_updated_at: Some(token(conn, &sum)), ..Default::default() };
        let p = upd(&conn);
        let e = auto_apply(&mut conn, &ws, &tidy, &topic, AiPlanActionKind::UpdateSection, p);
        assert!(e.as_deref().is_some_and(|m| m.contains("human-authored")), "{e:?}");
        assert_eq!(body(&conn, &sum), ("내가 고친 요약".to_string(), None));
        assert!(summary_stalled(&conn, &topic).unwrap());

        assert_eq!(resume_summary(&conn, &topic).unwrap(), 1);
        assert_eq!(body(&conn, &sum), ("내가 고친 요약".to_string(), Some(format!("automation:{tidy}"))), "본문은 그대로, 표식만 정의 id");
        assert!(!summary_stalled(&conn, &topic).unwrap());
        assert_eq!(resume_summary(&conn, &topic).unwrap(), 0, "두 번째는 바꿀 게 없다");
        let p = upd(&conn);
        assert_eq!(auto_apply(&mut conn, &ws, &tidy, &topic, AiPlanActionKind::UpdateSection, p), None);
        assert_eq!(body(&conn, &sum).0, "AI 새 요약");
    }

    /// ⓑ 멈춘 주제 수 — 사람이 고친 요약만, 이 노트북만, 휴지통·꺼낸 주제는 빼고 센다. 보고서 칸과 counts 에 실린다.
    #[test]
    fn stalled_topics_count_only_live_unreleased_human_summaries_of_this_notebook() {
        let (mut conn, ws) = setup();
        let (a, sa, _, _) = topic_with_roles(&mut conn, &ws, "수면");
        topic_with_roles(&mut conn, &ws, "커피"); // AI 요약 그대로 — 안 셈
        let (c, sc, _, _) = topic_with_roles(&mut conn, &ws, "산책");
        let (d, sd, _, _) = topic_with_roles(&mut conn, &ws, "수영");
        for s in [&sa, &sc, &sd] {
            human_edit(&mut conn, s, "사람 요약");
        }
        conn.execute("UPDATE automation_section_roles SET user_released=1 WHERE section_id=?1", [&sc]).unwrap();
        conn.execute("UPDATE notes SET deleted_at='2026-10-30T00:00:00Z' WHERE id=?1", [&d]).unwrap();
        let other = workspaces::create(&mut conn, "다른 노트북").unwrap().id;
        brain::enable(&mut conn, &other).unwrap();
        let (_, so, _, _) = topic_with_roles(&mut conn, &other, "남의 주제");
        human_edit(&mut conn, &so, "사람 요약");

        let ids: Vec<String> = stalled_topics(&conn, &ws).unwrap().into_iter().map(|(id, _)| id).collect();
        assert_eq!(ids, vec![a.clone()]);
        assert!(!summary_stalled(&conn, &c).unwrap(), "꺼낸 주제는 멈춤이 아니라 사람 것");

        fake_tidy(&mut conn, &ws);
        let out = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        assert_eq!(out.report["counts"]["stalled_summaries"], json!(1));
        let note = out.note_id.unwrap();
        let text: String = conn.query_row("SELECT body_md FROM sections WHERE note_id=?1", [&note], |r| r.get(0)).unwrap();
        assert!(text.contains("## 요약 갱신 멈춤") && text.contains(&format!("note://{a}")), "{text}");
    }

    /// ⓔ 주제 확인(K1 봉투) — 사람 검토 안 된 AI 주제는 숫자만, 사람 검토 뒤 요약이 바뀐 주제는 칸 하나. 기록 줄만 붙은 주제는 그대로 검토됨.
    #[test]
    fn report_counts_unverified_topics_and_lists_topics_changed_after_review() {
        let (mut conn, ws) = setup();
        let (a, sa, _, _) = topic_with_roles(&mut conn, &ws, "수면");
        let (b, _, lb, _) = topic_with_roles(&mut conn, &ws, "커피");
        topic_with_roles(&mut conn, &ws, "산책"); // 미확인
        for t in [&a, &b] {
            crate::repo::knowledge::set_human_verified(&conn, t, true).unwrap();
        }
        conn.execute("UPDATE sections SET body_md='AI 새 요약' WHERE id=?1", [&sa]).unwrap();
        conn.execute("UPDATE sections SET body_md=body_md || char(10) || '- 10-02 → 새 줄' WHERE id=?1", [&lb]).unwrap();
        fake_tidy(&mut conn, &ws);
        let out = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        assert_eq!((out.report["counts"]["unverified"].clone(), out.report["counts"]["changed_after_verify"].clone()), (json!(1), json!(1)));
        let note = out.note_id.unwrap();
        let text: String = conn.query_row("SELECT body_md FROM sections WHERE note_id=?1", [&note], |r| r.get(0)).unwrap();
        assert!(!text.contains("미확인 주제") && !text.starts_with("자료 "), "숫자 줄은 본문에 없다(칩이 보여 준다): {text}");
        assert!(text.contains("## 확인 뒤 바뀜") && text.contains(&format!("note://{a}")) && !text.contains(&format!("note://{b}")), "{text}");
    }

    /// L10 ③ — 확인 필요는 창 밖이어도 남고, [확인](review_done)·사람 이동(override_move)·180일로 빠진다. ⓪ 오늘 할 일이 맨 위.
    #[test]
    fn needs_review_persists_until_reviewed_moved_or_expired_and_today_leads_the_report() {
        let (mut conn, ws) = setup();
        let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        let material = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let mk = |c: &mut Connection, t: &str| crate::repo::notes::create(c, &material, Some(t.into()), None).unwrap().note.id;
        let (a, b, c, old) = (mk(&mut conn, "남는 것"), mk(&mut conn, "확인한 것"), mk(&mut conn, "옮긴 것"), mk(&mut conn, "오래된 것"));
        let at = |d: &str| format!("{d}T00:00:00.000Z");
        for id in [&a, &b, &c] {
            runs::log_event(&conn, &tidy, None, "unsure", Some("classify"), None, Some(id), None, &at("2026-10-01"));
        }
        runs::log_event(&conn, &tidy, None, "unsure", Some("classify"), None, Some(&old), None, &at("2025-01-01"));
        review_done(&conn, &ws, &b, &at("2026-10-02")).unwrap();
        runs::log_event(&conn, &tidy, None, "override_move", None, None, Some(&c), None, &at("2026-10-02"));
        let ids: Vec<String> = pending_review(&conn, &ws, &at("2026-11-01")).unwrap().into_iter().map(|(i, _)| i).collect();
        assert_eq!(ids, vec![a.clone()], "확인·이동·180일 지난 것은 빠진다");

        // W12 D3: 왜 걸렸나 — unsure 만 있으면 false, suspicious 가 하나라도 있으면 true(같은 노트에 둘 다 있어도 무거운 쪽).
        let (d, e) = (mk(&mut conn, "수상한 것"), mk(&mut conn, "둘 다인 것"));
        runs::log_event(&conn, &tidy, None, "suspicious", Some("scan"), None, Some(&d), None, &at("2026-10-03"));
        runs::log_event(&conn, &tidy, None, "suspicious", Some("scan"), None, Some(&e), None, &at("2026-10-03"));
        runs::log_event(&conn, &tidy, None, "unsure", Some("classify"), None, Some(&e), None, &at("2026-10-04"));
        let flagged: std::collections::HashMap<String, bool> =
            pending_review_flagged(&conn, &ws, &at("2026-11-01")).unwrap().into_iter().map(|(i, _, s)| (i, s)).collect();
        assert_eq!(flagged[&a], false, "unsure 만");
        assert_eq!(flagged[&d], true, "suspicious");
        assert_eq!(flagged[&e], true, "둘 다면 suspicious(최근 것이 unsure 여도)");
        let prop = proposals(&conn, &ws, &at("2026-11-01")).unwrap();
        assert_eq!(prop.items.iter().find(|p| p.id == d).unwrap().flag.as_deref(), Some("suspicious"));
        assert_eq!(prop.items.iter().find(|p| p.id == a).unwrap().flag.as_deref(), Some("unsure"));
        // F2: 덮어쓰기 제안은 그 노트의 review 항목에 실려 간다(현재 → 제안 문구까지 만들어서).
        crate::repo::suggestions::upsert_meta_overwrite(&conn, &ws, &a, "date", &json!({ "note_id": a, "field": "date", "value": { "year": 2024, "month": 3, "day": 5, "start_time": null }, "current": { "year": 2026, "month": 5, "day": null, "start_time": null } }).to_string()).unwrap();
        crate::repo::suggestions::upsert_meta_overwrite(&conn, &ws, &a, "region", &json!({ "note_id": a, "field": "region", "value": { "region": "부산" }, "current": { "region": "서울" } }).to_string()).unwrap();
        let prop = proposals(&conn, &ws, &at("2026-11-01")).unwrap();
        let mo = &prop.items.iter().find(|p| p.id == a).unwrap().meta_overwrite;
        let mut got: Vec<_> = mo.iter().map(|m| (m.field.as_str(), m.current.as_str(), m.proposed.as_str())).collect();
        got.sort();
        assert_eq!(got, vec![("date", "2026-05", "2024-03-05"), ("region", "서울", "부산")]);
        assert!(prop.items.iter().find(|p| p.id == d).unwrap().meta_overwrite.is_empty());
        // 뒤 단언이 처음의 세 노트 기준이라 새 노트의 이벤트를 걷어 둔다.
        conn.execute("DELETE FROM automation_events WHERE note_id IN (?1, ?2)", [&d, &e]).unwrap();

        fake_tidy(&mut conn, &ws);
        let out = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        let note = out.note_id.unwrap();
        let text: String = conn.query_row("SELECT body_md FROM sections WHERE note_id=?1", [&note], |r| r.get(0)).unwrap();
        let today = text.find("## 오늘 할 일").expect(&text);
        assert!(today < text.find("## 새 주제").unwrap_or(usize::MAX), "맨 위");
        assert!(text.contains(&format!("note://{a}")) && text.contains("180일"), "{text}");
        assert_eq!(out.report["today"][0]["kind"], "review");
        assert!(out.report["today"].as_array().unwrap().len() <= 3);
        assert!(out.report["needs_review"].as_array().unwrap().iter().any(|x| x["id"] == a.as_str()));
    }

    /// L10 ② — 이 창에 갱신된 요약의 "엇갈림:"·"열린 질문:" 줄이 보고서 칸으로.
    #[test]
    fn disagreements_and_open_questions_from_summaries_reach_the_report() {
        let (mut conn, ws) = setup();
        let (t, sum, _, _) = topic_with_roles(&mut conn, &ws, "수면");
        conn.execute("UPDATE sections SET body_md='잠 요약\n엇갈림: 2026-10-01 7시간 / 2026-10-05 6시간\n열린 질문: 낮잠이 도움이 될까?' WHERE id=?1", [&sum]).unwrap();
        fake_tidy(&mut conn, &ws);
        let note = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap().note_id.unwrap();
        let text: String = conn.query_row("SELECT body_md FROM sections WHERE note_id=?1", [&note], |r| r.get(0)).unwrap();
        assert!(text.contains("## 엇갈림") && text.contains("7시간 / 2026-10-05 6시간") && text.contains(&format!("note://{t}")), "{text}");
        assert!(text.contains("## 열린 질문") && text.contains("낮잠이 도움이 될까?"), "{text}");
    }

    /// L6 — 기록 줄이 300 이상(지난 기록 포함)인 주제는 "나누기 제안", 299 면 없음.
    #[test]
    fn huge_topics_are_suggested_for_splitting() {
        let (mut conn, ws) = setup();
        let (big, _, lb, _) = topic_with_roles(&mut conn, &ws, "큰 주제");
        let (small, _, ls, _) = topic_with_roles(&mut conn, &ws, "거의 큰 주제");
        let lines = |n: usize| (0..n).map(|i| crate::automation::wiki::log_line("2026-01-01", None, "t", &format!("x{i}"))).collect::<Vec<_>>().join("\n");
        conn.execute("UPDATE sections SET body_md=?1 WHERE id=?2", params![lines(300), lb]).unwrap();
        conn.execute("UPDATE sections SET body_md=?1 WHERE id=?2", params![lines(299), ls]).unwrap();
        fake_tidy(&mut conn, &ws);
        let note = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap().note_id.unwrap();
        let text: String = conn.query_row("SELECT body_md FROM sections WHERE note_id=?1", [&note], |r| r.get(0)).unwrap();
        assert!(text.contains("## 나누기 제안") && text.contains(&format!("note://{big}")) && !text.contains(&format!("note://{small}")), "{text}");
    }

    /// ⓑ 음성 — 멈춘 주제만으로는 보고서를 만들지 않는다(정돈 내용이 있을 때 함께 싣는다).
    #[test]
    fn stalled_topics_alone_do_not_create_a_report() {
        let (mut conn, ws) = setup();
        let (_, sa, _, _) = topic_with_roles(&mut conn, &ws, "수면");
        human_edit(&mut conn, &sa, "사람 요약");
        let out = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        assert_eq!(out.note_id, None);
    }

    /// ⓓ 목차 노트 판정 — 이 노트북의 `wiki_index_note_id` 만 index. 주제·없는 노트는 아님.
    #[test]
    fn note_role_marks_only_the_index_note_and_stalled_topics() {
        let (mut conn, ws) = setup();
        let index = brain::index_note_of(&conn, &ws).unwrap();
        let (topic, sum, _, _) = topic_with_roles(&mut conn, &ws, "수면");
        assert_eq!(note_role(&conn, &index).unwrap(), (true, false));
        assert_eq!(note_role(&conn, &topic).unwrap(), (false, false));
        human_edit(&mut conn, &sum, "사람 요약");
        assert_eq!(note_role(&conn, &topic).unwrap(), (false, true));
        assert_eq!(note_role(&conn, "no-such-note").unwrap(), (false, false));
    }

    // ── 브리프 제안 덱(PLAN-2026-11-08-brief-tab D10) — 현재 상태로 다시 읽는 읽기 전용 목록 ──

    fn finished_run(conn: &Connection, automation_id: &str, report: Value, at: &str) -> String {
        let run = runs::create_run(conn, automation_id, "schedule", false, at).unwrap();
        runs::finish_run(conn, &run, "ok", &Default::default(), None, &report, None, at).unwrap();
        run
    }

    #[test]
    fn proposals_is_empty_and_disabled_when_the_brain_is_off() {
        let (conn, ws) = setup();
        conn.execute("UPDATE automation_state SET enabled=0", []).unwrap();
        let p = proposals(&conn, &ws, &now()).unwrap();
        assert!(!p.enabled && p.items.is_empty());
        let unknown = proposals(&conn, "no-such-notebook", &now()).unwrap();
        assert!(!unknown.enabled && unknown.items.is_empty(), "알 수 없는 노트북도 빈 목록");
    }

    #[test]
    fn proposals_review_items_come_from_live_events_and_leave_when_reviewed() {
        let (mut conn, ws) = setup();
        let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        let material = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let mk = |c: &mut Connection, t: &str| crate::repo::notes::create(c, &material, Some(t.into()), None).unwrap().note.id;
        let (a, b) = (mk(&mut conn, "남는 것"), mk(&mut conn, "확인한 것"));
        let at = |d: &str| format!("{d}T00:00:00.000Z");
        for id in [&a, &b] {
            runs::log_event(&conn, &tidy, None, "unsure", Some("classify"), None, Some(id), None, &at("2026-10-01"));
        }
        let all = proposals(&conn, &ws, &at("2026-11-01")).unwrap();
        assert!(all.enabled);
        assert_eq!(all.items.iter().filter(|i| i.kind == "review").count(), 2);
        review_done(&conn, &ws, &b, &at("2026-10-02")).unwrap();
        let left = proposals(&conn, &ws, &at("2026-11-01")).unwrap().items;
        assert_eq!(left.len(), 1);
        assert_eq!((left[0].kind.as_str(), left[0].id.as_str(), left[0].title.as_str(), left[0].note_id.as_deref()), ("review", a.as_str(), "남는 것", Some(a.as_str())));
    }

    #[test]
    fn proposals_merge_items_need_both_topics_alive_and_are_deduped_across_runs() {
        let (mut conn, ws) = setup();
        let (keep, _, _, _) = topic_with_roles(&mut conn, &ws, "수면");
        let (drop, _, _, _) = topic_with_roles(&mut conn, &ws, "잠");
        let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        let rep = json!({ "merge_suggestions": [{ "keep_id": keep, "keep_title": "(옛 제목)", "drop_id": drop, "drop_title": "(옛 제목)" }] });
        finished_run(&conn, &tidy, rep.clone(), "2026-10-29T00:00:00.000Z");
        finished_run(&conn, &tidy, rep, "2026-10-30T00:00:00.000Z");
        let items = proposals(&conn, &ws, &now()).unwrap().items;
        let merges: Vec<_> = items.iter().filter(|i| i.kind == "merge").collect();
        assert_eq!(merges.len(), 1, "같은 쌍은 한 장");
        assert_eq!(merges[0].id, format!("{keep}:{drop}"));
        assert_eq!((merges[0].keep_title.as_deref(), merges[0].drop_title.as_deref()), (Some("수면"), Some("잠")), "제목은 지금 노트에서 다시 읽는다");
        // 합쳐서 drop 이 휴지통에 가면 그 제안은 빠진다.
        conn.execute("UPDATE notes SET deleted_at='2026-10-31T00:00:00.000Z' WHERE id=?1", [&drop]).unwrap();
        assert!(proposals(&conn, &ws, &now()).unwrap().items.iter().all(|i| i.kind != "merge"));
    }

    fn rule_report(folder: &str, key: &str) -> Value {
        json!({ "kind": "report", "suggestion": { "key": key, "folder_id": folder, "reason": "no_evidence", "line": "근거 없는 내용은 쓰지 않는다", "days": 3, "notes": 3 } })
    }

    #[test]
    fn proposals_rule_item_is_the_latest_report_suggestion_until_dismissed() {
        let (conn, ws) = setup();
        let report_id = runs::state_of(&conn, &ws, "report").unwrap().unwrap().id;
        let folder = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let key = format!("{folder}:no_evidence");
        finished_run(&conn, &report_id, rule_report(&folder, &key), "2026-10-30T00:00:00.000Z");
        let rule = |c: &Connection| proposals(c, &ws, "2026-11-01T00:00:00.000Z").unwrap().items.into_iter().find(|i| i.kind == "rule");
        let it = rule(&conn).expect("보고서의 지침 제안이 보인다");
        assert_eq!((it.key.as_deref(), it.folder_id.as_deref(), it.reason.as_deref(), it.line.as_deref()), (Some(key.as_str()), Some(folder.as_str()), Some("no_evidence"), Some("근거 없는 내용은 쓰지 않는다")));
        assert!(!it.title.is_empty(), "카드 제목은 폴더 이름");
        // 보고서보다 **앞선** 무시 기록은 새 근거 전의 것 — 이 제안을 가리지 않는다.
        chat_signals::log_in(&conn, &ws, "rule_dismiss", None, &[], Some(json!({ "key": key })), "2026-10-20T00:00:00.000Z").unwrap();
        assert!(rule(&conn).is_some());
        // 보고서 **뒤**의 무시는 빠진다.
        chat_signals::log_in(&conn, &ws, "rule_dismiss", None, &[], Some(json!({ "key": key })), "2026-10-31T00:00:00.000Z").unwrap();
        assert!(rule(&conn).is_none());
    }

    #[test]
    fn proposals_rule_item_leaves_once_accepted_and_only_the_latest_report_counts() {
        let (conn, ws) = setup();
        let report_id = runs::state_of(&conn, &ws, "report").unwrap().unwrap().id;
        let folder = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let key = format!("{folder}:no_evidence");
        finished_run(&conn, &report_id, rule_report(&folder, &key), "2026-10-30T00:00:00.000Z");
        let rule = |c: &Connection| proposals(c, &ws, "2026-11-01T00:00:00.000Z").unwrap().items.into_iter().find(|i| i.kind == "rule");
        assert!(rule(&conn).is_some());
        assert!(chat_signals::rule_add(&conn, &folder, "근거 없는 내용은 쓰지 않는다", &key, "2026-10-31T00:00:00.000Z").unwrap());
        assert!(rule(&conn).is_none(), "수락하면 폴더 지침에 줄이 생겨 빠진다");
        // 더 새 보고서에 제안이 없으면(null) 옛 보고서의 제안은 보이지 않는다 — 최신 보고서만 본다.
        let other = format!("{folder}:other");
        finished_run(&conn, &report_id, rule_report(&folder, &other), "2026-10-29T00:00:00.000Z");
        assert!(rule(&conn).is_none(), "더 옛 보고서의 제안이 되살아나지 않는다");
        finished_run(&conn, &report_id, json!({ "kind": "report", "suggestion": null }), "2026-10-31T12:00:00.000Z");
        assert!(rule(&conn).is_none());
    }

}
