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
    /// 검사 전이라 돌지 않았다(`not_checked`).
    pub refused: bool,
}

struct Window {
    tidy_run_ids: Vec<String>,
    /// 알림 "보고서"인 사용자 단계(옮기기·메타)의 이 창 실행 — (단계 이름, 적용 수 합), 단계마다 한 줄(X1).
    steps: Vec<(String, i64)>,
    step_run_ids: Vec<String>,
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
    let cut = runs::parse_ts(now).map(|t| (t - chrono::Duration::days(REVIEW_KEEP_DAYS)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)).unwrap_or_default();
    let mut stmt = conn
        .prepare(
            "SELECT e.note_id, n.title, MAX(e.at) AS last, MAX(CASE WHEN e.kind='suspicious' THEN 1 ELSE 0 END) AS sus FROM automation_events e JOIN notes n ON n.id=e.note_id
             WHERE e.automation_id IN (SELECT id FROM automations WHERE workspace_id=?1 AND kind IN ('tidy','wiki','lint')) AND e.kind IN ('unsure','suspicious') AND e.at>=?2 AND n.deleted_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM automation_events r WHERE r.note_id=e.note_id AND r.kind IN ('override_move','review_done') AND r.at>=e.at)
             GROUP BY e.note_id ORDER BY last DESC LIMIT 100",
        )
        .map_err(dberr)?;
    let rows = stmt.query_map(params![ws, cut], |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(3)? != 0))).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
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
             WHERE a.workspace_id=?1 AND a.kind IN ('tidy','wiki','lint') AND r.report_json IS NOT NULL ORDER BY r.started_at DESC LIMIT ?2",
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
             WHERE a.workspace_id=?1 AND a.kind='report' AND r.report_json IS NOT NULL ORDER BY r.started_at DESC LIMIT 1",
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

/// 그 줄의 `result.notify`(사용자 소유 칸 — `def::set_notify`). 없으면 None.
fn notify_of(conn: &Connection, automation_id: &str) -> Option<String> {
    conn.query_row("SELECT json_extract(result_json, '$.notify') FROM automations WHERE id=?1", [automation_id], |r| r.get::<_, Option<String>>(0)).ok().flatten()
}

/// 알림 값이 없을 때의 유형 기본값 — 분류·위키 가꾸기·위키 점검 = 보고서에 싣기(예전 정돈), 보고서 = 챗 카드, 그 밖 = None(알리지 않음).
pub fn default_notify(kind: &str) -> Option<&'static str> {
    match kind {
        "tidy" | "wiki" | "lint" => Some("report"),
        "report" => Some("chat"),
        _ => None,
    }
}

/// 알림 값이 없을 때의 뜻 — `default_notify`, 없으면 알리지 않음(V1 화면이 null 을 "알리지 않음"으로 그린다).
pub(crate) fn notify_or_default(conn: &Connection, automation_id: &str) -> String {
    notify_of(conn, automation_id).unwrap_or_else(|| {
        let kind: Option<String> = conn.query_row("SELECT kind FROM automations WHERE id=?1", [automation_id], |r| r.get(0)).ok();
        kind.as_deref().and_then(default_notify).unwrap_or("silent").to_string()
    })
}

/// 알림이 가는 곳(M5 — `registry::NOTIFY` 의 뜻 한 곳). `Report` = 다음 보고서에 한 줄(보고서가 창을 모을 때 이 값을 본다).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Channel {
    Chat,
    Report,
    None,
}

pub fn notify_channel(notify: &str, status: &str, approvals: i64) -> Channel {
    match notify {
        "chat" => Channel::Chat,
        "report" => Channel::Report,
        "fail" if matches!(status, "failed" | "partial") => Channel::Chat,
        "approve" if approvals > 0 => Channel::Chat,
        _ => Channel::None,
    }
}

/// 이 행이 든 그룹의 머리 단계 — 그룹 밖이면 자신.
fn head_of_group(conn: &Connection, automation_id: &str) -> String {
    conn.query_row(
        "SELECT h.id FROM automations a JOIN automations h ON h.group_id=a.group_id AND h.step_no=0 WHERE a.id=?1",
        [automation_id],
        |r| r.get::<_, String>(0),
    )
    .unwrap_or_else(|_| automation_id.to_string())
}

/// 알림 값은 그룹 단위(X2) — 그룹 머리 단계의 값(화면이 모든 단계에 같은 값을 쓴다). 그룹 밖이면 자기 값.
pub(crate) fn group_notify(conn: &Connection, automation_id: &str) -> String {
    notify_or_default(conn, &head_of_group(conn, automation_id))
}

/// 단계가 둘 이상인 그룹인가 — 그런 그룹은 단계마다가 아니라 워커가 사슬 끝에 한 번 알린다(`notify_groups`).
fn in_multi_step_group(conn: &Connection, automation_id: &str) -> bool {
    conn.query_row(
        "SELECT (SELECT COUNT(*) FROM automations b WHERE b.group_id=a.group_id) >= 2 FROM automations a WHERE a.id=?1 AND a.group_id IS NOT NULL",
        [automation_id],
        |r| r.get::<_, bool>(0),
    )
    .unwrap_or(false)
}

/// 0개 적용·승인 0·성공 = 알릴 것이 없다(빈 카드 금지).
fn nothing_to_say(status: &str, applied: i64, approvals: i64) -> bool {
    status == "ok" && applied == 0 && approvals == 0
}

fn chat_card(conn: &Connection, ws: &str, text: &str, meta: Value) -> AppResult<()> {
    let s = crate::repo::pet::ensure_live_session(conn, ws)?;
    crate::repo::pet::append_message_to(conn, ws, &s, "assistant", text, Some(&meta.to_string()))?;
    crate::events::publish_event("pet-chat-updated", json!({ "reason": "append" }));
    Ok(())
}

fn card_text(name: &str, status: &str, applied: i64, approvals: i64) -> String {
    match status {
        "failed" => format!("{name}: 실패"),
        _ if approvals > 0 => format!("{name}: {applied}개 적용 · 승인 대기 {approvals}"),
        _ => format!("{name}: {applied}개 적용"),
    }
}

/// 이번 주기에 돈 다단계 그룹마다 알림 한 번(X2) — `since` 이후 시작한 그 그룹 단계들의 실행(미리 보기·질문 답변 제외)을 모아 머리 단계 알림 값으로.
/// 상태: 전부 ok = ok · 전부 failed = failed · 그 밖 = partial(실패한 단계에서 멈춘 경우 포함). 카드의 run_id = 마지막 실행, automation_id = 머리.
pub fn notify_groups(conn: &Connection, ws: &str, groups: &[crate::repo::automation::groups::Group], since: &str) {
    for g in groups.iter().filter(|g| g.steps.len() >= 2) {
        let r = (|| -> AppResult<()> {
            let list = serde_json::to_string(&g.steps).unwrap_or_else(|_| "[]".into());
            let mut stmt = conn
                .prepare(
                    "SELECT r.id, r.status, r.applied_count, r.error_code FROM automation_runs r JOIN automations a ON a.id=r.automation_id
                     WHERE r.automation_id IN (SELECT value FROM json_each(?1)) AND r.started_at >= ?2 AND r.finished_at IS NOT NULL AND COALESCE(json_extract(r.report_json,'$.dry_run'),0)=0 AND a.kind<>'answer'
                     ORDER BY r.started_at, r.id",
                )
                .map_err(dberr)?;
            #[allow(clippy::type_complexity)]
            let rows: Vec<(String, String, i64, Option<String>)> =
                stmt.query_map(params![list, since], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
            let Some(last) = rows.last() else { return Ok(()) };
            let status = if rows.iter().all(|r| r.1 == "ok") {
                "ok"
            } else if rows.iter().all(|r| r.1 == "failed") {
                "failed"
            } else {
                "partial"
            };
            let applied: i64 = rows.iter().map(|r| r.2).sum();
            let mut approvals = 0;
            for r in &rows {
                approvals += runs::pending_approvals(conn, &r.0)?;
            }
            let head = &g.steps[0];
            if notify_channel(&notify_or_default(conn, head), status, approvals) != Channel::Chat || nothing_to_say(status, applied, approvals) {
                return Ok(());
            }
            let error_code = rows.iter().rev().find_map(|r| r.3.clone());
            let meta = json!({ "brain_run": { "run_id": last.0, "automation_id": head, "group_id": g.id, "status": status, "applied": applied, "approvals": approvals, "error_code": error_code } });
            chat_card(conn, ws, &card_text(&g.name, status, applied, approvals), meta)
        })();
        if let Err(e) = r {
            crate::diag::warn("automation", "notify_failed", e.code().to_string());
        }
    }
}

/// 실행 하나가 끝난 뒤 알림(X1) — 사용자 단계(옮기기·메타)·정돈의 챗 카드. 보고서 줄은 자기 배달(`deliver`)이 있어 실패 알림(`fail`)만 여기로 온다.
/// 미리 보기(dry_run)·질문 답변(챗 한 턴이 곧 배달)은 건너뛴다. 실패는 기록만(함정 11) — 실행 결과는 바뀌지 않는다.
pub fn notify_run(conn: &Connection, ws: &str, automation_id: &str, run_id: &str) {
    let r = (|| -> AppResult<()> {
        let run = runs::get_run(conn, run_id)?;
        if run.dry_run || run.automation_kind == "answer" || in_multi_step_group(conn, automation_id) {
            return Ok(()); // 다단계 그룹은 사슬 끝에 한 번(`notify_groups`)
        }
        let notify = notify_or_default(conn, automation_id);
        if run.automation_kind == "report" && notify != "fail" {
            return Ok(()); // 보고서 성공 카드는 `write` 가 보낸다
        }
        let approvals = runs::pending_approvals(conn, run_id)?;
        if notify_channel(&notify, &run.status, approvals) != Channel::Chat || nothing_to_say(&run.status, run.applied_count, approvals) {
            return Ok(());
        }
        let name: String = conn.query_row("SELECT name FROM automations WHERE id=?1", [automation_id], |r| r.get(0)).map_err(dberr)?;
        let meta = json!({ "brain_run": { "run_id": run_id, "automation_id": automation_id, "status": run.status, "applied": run.applied_count, "approvals": approvals, "error_code": run.error_code } });
        chat_card(conn, ws, &card_text(&name, &run.status, run.applied_count, approvals), meta)
    })();
    if let Err(e) = r {
        crate::diag::warn("automation", "notify_failed", e.code().to_string());
    }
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
    // 정돈 계열 단계(분류·위키 가꾸기·위키 점검, 7차 Z5) 실행 — 그 그룹의 알림이 "보고서"(기본)일 때만 싣는다
    // (조용히·챗 카드·실패/승인 때만은 보고서에 싣지 않는다, M5: 알림 값 하나 = 가는 곳 하나).
    // 이미 보고한 실행은 다시 싣지 않는다 — 창 경계(밀리초 같음)에 기대지 않고 이 노트북의 보고서 단계들이 적어 둔 id 로 거른다.
    let reported: std::collections::HashSet<String> = {
        let mut stmt = conn
            .prepare("SELECT r.report_json FROM automation_runs r JOIN automations a ON a.id=r.automation_id WHERE a.workspace_id=?1 AND a.kind='report' AND r.status='ok'")
            .map_err(dberr)?;
        let rows = stmt.query_map([ws], |r| r.get::<_, Option<String>>(0)).map_err(dberr)?.filter_map(Result::ok).flatten().collect::<Vec<_>>();
        rows.iter()
            .filter_map(|j| serde_json::from_str::<Value>(j).ok())
            .flat_map(|v| v["tidy_run_ids"].as_array().cloned().unwrap_or_default())
            .filter_map(|x| x.as_str().map(str::to_string))
            .collect()
    };
    let tidy_run_ids: Vec<String> = {
        let mut stmt = conn
            .prepare(
                "SELECT r.id, r.finished_at, r.report_json, r.automation_id FROM automation_runs r JOIN automations a ON a.id=r.automation_id
                 WHERE a.workspace_id=?1 AND a.kind IN ('tidy','wiki','lint') AND r.status IN ('ok','partial') AND r.finished_at IS NOT NULL ORDER BY r.started_at, r.id",
            )
            .map_err(dberr)?;
        let rows = stmt
            .query_map([ws], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, String>(3)?)))
            .map_err(dberr)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(dberr)?;
        rows.into_iter()
            .filter(|(_, fin, _, _)| runs::parse_ts(fin).is_some_and(|t| t >= since_t))
            .filter(|(_, _, _, aid)| group_notify(conn, aid) == "report")
            .map(|(id, fin, rep, _)| (id, fin, rep))
            .filter(|(id, _, _)| !reported.contains(id))
            .filter(|(_, _, rep)| !rep.as_deref().and_then(|s| serde_json::from_str::<Value>(s).ok()).and_then(|v| v["dry_run"].as_bool()).unwrap_or(false))
            .map(|(id, _, _)| id)
            .collect()
    };
    let (steps, step_run_ids) = step_lines(conn, ws, &since_t)?;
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
    Ok(Window { tidy_run_ids, steps, step_run_ids, applied, new_topics, links, needs_review: review, stalled, changed_after_verify, split, lint, merge_suggestions, no_hit, disagreements: flags.0, open_questions: flags.1, fresh_review, agent_drops })
}

/// 알림 "보고서"로 끝난 사용자 단계의 실행(실행 기록 report.notify — 그 실행 때의 값 · 이 창에 끝남 · ok/partial · 미리 보기 아님 · 적용 1 이상 · 이전 보고서가 아직 안 실음) — 단계마다 적용 수를 합친다.
fn step_lines(conn: &Connection, ws: &str, since: &chrono::DateTime<chrono::Utc>) -> AppResult<(Vec<(String, i64)>, Vec<String>)> {
    let reported: std::collections::HashSet<String> = {
        let mut stmt = conn
            .prepare("SELECT r.report_json FROM automation_runs r JOIN automations a ON a.id=r.automation_id WHERE a.workspace_id=?1 AND a.kind='report' AND r.status='ok'")
            .map_err(dberr)?;
        let rows = stmt.query_map([ws], |r| r.get::<_, Option<String>>(0)).map_err(dberr)?.filter_map(Result::ok).flatten().collect::<Vec<_>>();
        rows.iter()
            .filter_map(|j| serde_json::from_str::<Value>(j).ok())
            .flat_map(|v| v["step_run_ids"].as_array().cloned().unwrap_or_default())
            .filter_map(|x| x.as_str().map(str::to_string))
            .collect()
    };
    let mut stmt = conn
        .prepare(
            "SELECT r.id, COALESCE(g.id, a.id), COALESCE(g.name, a.name), r.applied_count, r.finished_at, r.report_json FROM automation_runs r JOIN automations a ON a.id=r.automation_id
             LEFT JOIN automation_groups g ON g.id=a.group_id
             WHERE a.workspace_id=?1 AND a.builtin_key IS NULL AND a.kind IN ('move','meta','summarize','rewrite') AND r.status IN ('ok','partial') AND r.finished_at IS NOT NULL AND r.applied_count > 0
               AND json_extract(r.report_json,'$.notify')='report'
             ORDER BY r.finished_at, r.id",
        )
        .map_err(dberr)?;
    #[allow(clippy::type_complexity)]
    let rows: Vec<(String, String, String, i64, String, Option<String>)> =
        stmt.query_map([ws], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
    let (mut lines, mut ids): (Vec<(String, String, i64)>, Vec<String>) = (vec![], vec![]);
    for (run, aid, name, applied, fin, rep) in rows {
        let dry = rep.as_deref().and_then(|s| serde_json::from_str::<Value>(s).ok()).and_then(|v| v["dry_run"].as_bool()).unwrap_or(false);
        if dry || reported.contains(&run) || !runs::parse_ts(&fin).is_some_and(|t| t >= *since) {
            continue;
        }
        match lines.iter_mut().find(|(a, ..)| *a == aid) {
            Some(l) => l.2 += applied,
            None => lines.push((aid, name, applied)),
        }
        ids.push(run);
    }
    Ok((lines.into_iter().map(|(_, n, a)| (n, a)).collect(), ids))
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
    list(&mut out, "액션", &w.steps, |(name, n)| format!("{} — {n}개", name.trim()));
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
    run_report_as(conn, ws, since_fallback, today, clock, "schedule", None)
}

/// `run_report` + 트리거 이름·미리 만든 실행 기록(수동 [지금 실행] — 명령이 run_id 를 먼저 돌려줬다). `pre_run_id` 가 있으면 새로 만들지 않는다.
/// 보고서 단계 = 이 노트북의 첫 보고서 단계(`run_report_step` 은 단계를 받는다).
pub fn run_report_as(conn: &mut Connection, ws: &str, since_fallback: &str, today: NaiveDate, clock: &dyn Fn() -> String, trigger: &str, pre_run_id: Option<&str>) -> AppResult<ReportOutcome> {
    let st = runs::state_of(conn, ws, "report")?.ok_or_else(|| AppError::Validation("brain is not enabled for this notebook".into()))?;
    run_report_step(conn, ws, &st.id, since_fallback, today, clock, trigger, pre_run_id)
}

/// 보고서 단계 하나(7차 Z5 — 보고서도 보통 단계). 창 = 이 단계의 마지막 `ok` 실행 뒤(없으면 `since_fallback`), 놓일 곳 = 이 단계의 `result.into`(없으면 기록 역할 폴더).
#[allow(clippy::too_many_arguments)]
pub fn run_report_step(conn: &mut Connection, ws: &str, step_id: &str, since_fallback: &str, today: NaiveDate, clock: &dyn Fn() -> String, trigger: &str, pre_run_id: Option<&str>) -> AppResult<ReportOutcome> {
    let st = runs::state_by_id(conn, step_id)?.ok_or_else(|| AppError::NotFound(format!("automation not found: {step_id}")))?;
    let since = since_of(conn, &st.id, since_fallback);
    let run_id = match pre_run_id {
        Some(id) => id.to_string(),
        None => runs::create_run(conn, &st.id, trigger, false, &clock())?,
    };
    // 놓일 폴더는 통과 사본의 것(레드팀 I2) — 고치고 검사 전이면 원래 폴더로, 검사한 적 없으면 돌지 않는다.
    let result = match super::run::step_json(conn, ws, &st.id) {
        Ok((_, result)) => result,
        Err(AppError::Validation(m)) if m.starts_with("not_checked") => {
            let report = json!({ "kind": "report" });
            runs::finish_run(conn, &run_id, "failed", &Default::default(), Some("not_checked"), &report, None, &clock())?;
            return Ok(ReportOutcome { run_id, status: "failed".into(), note_id: None, report, refused: true });
        }
        Err(e) => return Err(e),
    };
    match write(conn, ws, &st.id, &run_id, &result, &since, today, clock) {
        Ok((note_id, report, applied)) => {
            let c = runs::RunCounters { applied_count: applied, ..Default::default() };
            runs::finish_run(conn, &run_id, "ok", &c, None, &report, None, &clock())?;
            runs::log_event(conn, &st.id, Some(&run_id), "run", None, Some("ok"), None, Some(&report), &clock());
            Ok(ReportOutcome { run_id, status: "ok".into(), note_id, report, refused: false })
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
            notify_run(conn, ws, &st.id, &run_id); // 알림 "실패 때만"이면 챗 카드
            Ok(ReportOutcome { run_id, status: "failed".into(), note_id: None, report, refused: false })
        }
    }
}

/// 다시 볼 기록 최대 줄 수(PLAN-2026-12-14 W4).
const REVISIT_MAX: usize = 3;
/// 기준 노트(이 보고서 기간에 사람이 편집한 노트)를 몇 개까지 훑는가.
/// ponytail: 천장 5 — 그보다 많이 고친 기간엔 가장 최근 5개만 본다. 더 필요하면 노트별 연관 조회(노트당 쿼리 1회)를 묶는 쪽으로.
const REVISIT_BASE_NOTES: i64 = 5;

/// 다시 볼 기록 — 기간(`since`~지금)에 **사람이** 편집한 노트(활동 기록 사람 행, `briefing::resume` 의 "마지막 작업"과 같은 술어)를 기준으로
/// 강한 신호 연관 노트(`related_with_reasons`)를 모은다. 미완료 체크 항목이 있는 후보가 먼저(reason `open_item`), 나머지는 `related`.
/// 기준 노트 자신은 남은 일(미완료 체크 항목)이 있을 때만 맨 앞 `open_item` 으로, 연관 후보로는 내지 않는다.
/// 검색 제외·AI 제외(상속 포함) 폴더 노트·삭제/보관 노트는 뺀다. 최대 3줄, 없으면 빈 목록. 모델 호출 없음.
/// 발행 시점에 한 번 계산해 보고서에 저장한다 — 열 때마다 달라지지 않는다.
fn revisit(conn: &Connection, ws: &str, since: &str) -> AppResult<Vec<Value>> {
    use crate::repo::{activity, checklist, folders};
    let Some(since_t) = runs::parse_ts(since) else { return Ok(vec![]) };
    let since = since_t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true); // 활동 기록 시각 형식(밀리초 Z)에 맞춘다
    let sql = format!(
        "SELECT a.note_id FROM activity_log a JOIN notes n ON n.id = a.note_id JOIN folders f ON f.id = n.folder_id
         WHERE a.workspace_id = ?1 AND f.workspace_id = ?1 AND {human} AND a.kind IN ('{create}', '{edit}') AND a.created_at >= ?2
           AND n.deleted_at IS NULL AND n.archived_at IS NULL AND NOT {empty}
           AND f.search_excluded = 0 AND {sx} AND f.ai_excluded = 0 AND {ax}
         GROUP BY a.note_id ORDER BY MAX(a.created_at) DESC, a.note_id ASC LIMIT ?3",
        human = activity::HUMAN_ONLY_SQL,
        create = activity::KIND_CREATE,
        edit = activity::KIND_EDIT,
        empty = activity::EMPTY_NOTE_SQL,
        sx = folders::not_excluded_by_parent!("f.", "search_excluded"),
        ax = folders::not_excluded_by_parent!("f.", "ai_excluded"),
    );
    let base: Vec<String> = conn
        .prepare(&sql)
        .map_err(dberr)?
        .query_map(params![ws, since, REVISIT_BASE_NOTES], |r| r.get::<_, String>(0))
        .map_err(dberr)?
        .collect::<Result<_, _>>()
        .map_err(dberr)?;
    let has_open = |id: &str| -> AppResult<bool> {
        let bodies: Vec<String> = conn
            .prepare("SELECT body_md FROM sections WHERE note_id = ?1 AND kind = 'text' AND body_md LIKE '%taskItem%'")
            .map_err(dberr)?
            .query_map([id], |r| r.get::<_, String>(0))
            .map_err(dberr)?
            .collect::<Result<_, _>>()
            .map_err(dberr)?;
        Ok(bodies.iter().any(|b| checklist::scan_checkboxes(b).iter().any(|(done, text)| !done && !text.trim().is_empty())))
    };
    let mut seen: std::collections::HashSet<String> = base.iter().cloned().collect();
    // 기준 노트 자신은 "연관"으로는 안 내고, 미완료 체크 항목(W3 의 남은 일)이 있을 때만 맨 앞에 낸다.
    let mut own = Vec::new();
    for b in &base {
        if has_open(b)? {
            let title: String = conn.query_row("SELECT title FROM notes WHERE id = ?1", [b], |r| r.get(0)).map_err(dberr)?;
            own.push(json!({ "note_id": b, "title": title, "reason": "open_item" }));
        }
    }
    let (mut with_open, mut plain) = (Vec::new(), Vec::new());
    for b in &base {
        let (cands, _) = crate::repo::notes::related_with_reasons(conn, b, 5)?;
        for c in cands {
            // 연관 쿼리는 검색 제외만 거른다 — AI 제외 폴더(상속 포함)는 여기서 뺀다.
            let ai_ok: bool = conn
                .query_row(
                    &format!("SELECT 1 FROM notes n JOIN folders f ON f.id = n.folder_id WHERE n.id = ?1 AND n.archived_at IS NULL AND f.ai_excluded = 0 AND {}", folders::not_excluded_by_parent!("f.", "ai_excluded")),
                    [&c.id],
                    |_| Ok(true),
                )
                .optional()
                .map_err(dberr)?
                .unwrap_or(false);
            if !ai_ok || !seen.insert(c.id.clone()) {
                continue;
            }
            let open = has_open(&c.id)?;
            let row = json!({ "note_id": c.id, "title": c.title, "reason": if open { "open_item" } else { "related" } });
            if open { with_open.push(row) } else { plain.push(row) }
        }
    }
    own.extend(with_open);
    own.extend(plain);
    own.truncate(REVISIT_MAX);
    Ok(own)
}

#[allow(clippy::too_many_arguments)]
fn write(conn: &mut Connection, ws: &str, automation_id: &str, run_id: &str, result: &Value, since: &str, today: NaiveDate, clock: &dyn Fn() -> String) -> AppResult<(Option<String>, Value, i64)> {
    let w = gather(conn, ws, since)?;
    // 지침 제안(W7) — 반복 교정이 있으면 보고서 한 장에 최대 1개. 제안만 있어도 보고서는 쓴다(효과 시점을 알려야 하므로).
    let suggestion = chat_signals::suggest(conn, ws, &clock())?;
    // 정돈 내용이 없으면 제안만 들고 보고서를 만들지 않는다 — 한 줄짜리 노트가 기록 폴더에 쌓인다. 제안은 다음 보고서가 싣는다.
    if w.applied == 0 && w.fresh_review == 0 && w.steps.is_empty() {
        return Ok((None, json!({ "note": "nothing_to_report" }), 0));
    }
    let d = brain::summary(conn, ws, since)?;
    let date = today.format("%Y-%m-%d").to_string();
    let folder = report_folder(conn, ws, result)?.ok_or_else(|| AppError::Validation("no record folder for this notebook".into()))?;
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
    let revisit = revisit(conn, ws, since).unwrap_or_else(|e| {
        crate::diag::warn("automation", "report_revisit_failed", e.code().to_string());
        vec![]
    });
    let report = json!({ "kind": "report", "note_id": note_id, "revisit": revisit, "date": date, "counts": counts, "tidy_run_ids": w.tidy_run_ids, "step_run_ids": w.step_run_ids, "suggestion": suggestion, "merge_suggestions": w.merge_suggestions,
        "today": today_lines(&w, suggestion.is_some()).into_iter().map(|(k, t)| json!({ "kind": k, "text": t })).collect::<Vec<_>>(),
        "needs_review": w.needs_review.iter().map(|(id, t)| json!({ "id": id, "title": t })).collect::<Vec<_>>() });
    if let Some(sg) = &suggestion {
        // 실었다 — 받아들이든 무시하든 안 하든 새 근거가 쌓이기 전엔 같은 제안을 또 싣지 않는다.
        if let Err(e) = chat_signals::log_in(conn, ws, "rule_suggest", None, &[], Some(json!({ "key": sg.key })), &clock()) {
            crate::diag::warn("automation", "rule_suggest_log_failed", e.code().to_string());
        }
    }
    // 보고서 줄의 알림 = 챗·보고서(기본) → 챗 배달 줄. 조용히·실패 때만·승인 때만 → 노트만 남긴다(보고서는 승인 거리를 만들지 않는다).
    if matches!(notify_or_default(conn, automation_id).as_str(), "chat" | "report") {
        deliver(conn, ws, run_id, &note_id, &date, &counts);
    }
    Ok((Some(note_id), report, w.applied as i64))
}

/// 보고서가 놓일 폴더 — 단계의 `result.into`(폴더·역할)가 고른 첫 **놓을 수 있는** 폴더, 칸이 없으면 기록 역할 폴더. 실행은 통과 사본의 `result`, 검사(`record_folder_missing`)는 지금 값을 준다.
/// 보고서는 사용자 행위자로 쓰므로(권한표를 안 지난다) 받은편지함·위키·지침·보관·AI 제외 폴더를 여기서 뺀다(레드팀 I2).
pub fn report_folder(conn: &Connection, ws: &str, result: &Value) -> AppResult<Option<String>> {
    use crate::repo::ai::gate::{folder_role, is_ai_excluded, Role};
    let picked = match result.get("into") {
        Some(into) => super::roles::resolve_folders(conn, ws, Some(into))?,
        None => brain::folder_with_role(conn, ws, "record")?.into_iter().collect(),
    };
    for id in picked {
        if !is_ai_excluded(conn, &id)? && !matches!(folder_role(conn, &id)?, Some(Role::Source | Role::Wiki | Role::Guide | Role::Archive)) {
            return Ok(Some(id));
        }
    }
    Ok(None)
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

    /// 테스트 노트북에 태그 어휘를 심는다 — 자동화는 노트북에 이미 있는 태그만 붙인다(PLAN-2026-11-18-brain-methods M4 ⑤). 어느 역할도 없는 폴더의 노트 하나라 정돈·역할 범위 밖이다.
    pub(crate) fn seed_tags(conn: &mut Connection, ws: &str, tags: &[&str]) {
        let f = crate::repo::folders::create(conn, "태그 씨앗", Some(ws.to_string()), None, None, None, None).unwrap().id;
        let n = crate::repo::notes::create(conn, &f, Some("씨앗".into()), Some(2026)).unwrap().note.id;
        crate::repo::note_tags::set_tags(conn, &n, tags.iter().map(|t| t.to_string()).collect()).unwrap();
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

    fn log_edit(conn: &Connection, ws: &str, note_id: &str, actor: Option<&str>) {
        conn.execute(
            "INSERT INTO activity_log(id, workspace_id, note_id, kind, summary, payload, created_at, actor) VALUES (?1, ?2, ?3, 'edit', 's', NULL, ?4, ?5)",
            params![crate::util::new_id(), ws, note_id, now(), actor],
        )
        .unwrap();
    }

    #[test]
    fn revisit_rows_come_from_human_edited_notes_and_skip_self_and_excluded_folders() {
        let (mut conn, ws) = setup();
        fake_tidy(&mut conn, &ws);
        seed_tags(&mut conn, &ws, &["공통"]);
        let f = crate::repo::folders::create(&mut conn, "작업", Some(ws.clone()), None, None, None, None).unwrap().id;
        let hidden = crate::repo::folders::create(&mut conn, "숨김", Some(ws.clone()), None, None, None, None).unwrap().id;
        crate::repo::folders::set_exclusions(&mut conn, &hidden, true, false).unwrap();
        let mk = |conn: &mut Connection, folder: &str, title: &str| {
            let id = crate::repo::notes::create(conn, folder, Some(title.into()), Some(2026)).unwrap().note.id;
            crate::repo::note_tags::set_tags(conn, &id, vec!["공통".into()]).unwrap();
            id
        };
        let a = mk(&mut conn, &f, "A 작업중");
        let b = mk(&mut conn, &f, "B 관련");
        let c = mk(&mut conn, &hidden, "C 검색제외");
        conn.execute(
            "INSERT INTO sections(id, note_id, name, body_md, position, kind) VALUES ('sb', ?1, 'x', ?2, 0, 'text')",
            params![b, "<ul data-type=\"taskList\"><li data-type=\"taskItem\" data-checked=\"false\"><div><p>남은 일</p></div></li></ul>"],
        )
        .unwrap();
        conn.execute("DELETE FROM activity_log", []).unwrap(); // 노트 생성이 남긴 사람 행 — 이 기간의 사람 편집은 A 뿐이다
        log_edit(&conn, &ws, &a, None);
        log_edit(&conn, &ws, &c, Some("automation:tidy")); // 자동 행은 기준이 아니다
        let out = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        let rows = out.report["revisit"].as_array().unwrap();
        assert!(!rows.is_empty() && rows.len() <= 3, "{rows:?}");
        let ids: Vec<&str> = rows.iter().map(|r| r["note_id"].as_str().unwrap()).collect();
        assert!(ids.contains(&b.as_str()), "{rows:?}");
        assert!(!ids.contains(&a.as_str()) && !ids.contains(&c.as_str()), "남은 일 없는 기준 노트 자신·검색 제외 노트는 뺀다 {rows:?}");
        assert_eq!(rows.iter().find(|r| r["note_id"] == b.as_str()).unwrap()["reason"], "open_item");
    }

    #[test]
    fn a_base_note_with_its_own_open_item_comes_first() {
        let (mut conn, ws) = setup();
        fake_tidy(&mut conn, &ws);
        let f = crate::repo::folders::create(&mut conn, "작업", Some(ws.clone()), None, None, None, None).unwrap().id;
        let a = crate::repo::notes::create(&mut conn, &f, Some("A 작업중".into()), Some(2026)).unwrap().note.id;
        conn.execute(
            "INSERT INTO sections(id, note_id, name, body_md, position, kind) VALUES ('sa', ?1, 'x', ?2, 0, 'text')",
            params![a, "<ul data-type=\"taskList\"><li data-type=\"taskItem\" data-checked=\"false\"><div><p>내 남은 일</p></div></li></ul>"],
        )
        .unwrap();
        conn.execute("DELETE FROM activity_log", []).unwrap();
        log_edit(&conn, &ws, &a, None);
        let out = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        let rows = out.report["revisit"].as_array().unwrap();
        assert_eq!((rows[0]["note_id"].as_str(), rows[0]["reason"].as_str()), (Some(a.as_str()), Some("open_item")), "{rows:?}");
    }

    #[test]
    fn a_period_without_human_edits_stores_an_empty_revisit_list() {
        let (mut conn, ws) = setup();
        fake_tidy(&mut conn, &ws);
        conn.execute("DELETE FROM activity_log", []).unwrap();
        let out = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        assert_eq!(out.report["revisit"], json!([]), "{:?}", out.report);
    }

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

    /// 2차 W5 — 알림 유무가 엔진에 닿는다: 보고서 줄 silent = 노트는 남고 챗 배달 줄이 없다 · 정돈 줄 silent = 보고서에 싣지 않는다(보고할 것 없음).
    #[test]
    fn silent_notify_on_the_report_row_skips_the_chat_line_and_on_the_tidy_row_skips_the_report() {
        let (mut conn, ws) = setup();
        fake_tidy(&mut conn, &ws);
        let (tidy, rep) = (runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id, runs::state_of(&conn, &ws, "report").unwrap().unwrap().id);
        let chat_rows = |c: &Connection| -> i64 { c.query_row("SELECT COUNT(*) FROM pet_messages WHERE workspace_id=?1", [&ws], |r| r.get(0)).unwrap() };
        crate::repo::automation::def::set_notify(&conn, &tidy, "silent").unwrap();
        let out = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        assert!(out.note_id.is_none() && out.report["note"] == "nothing_to_report", "정돈 silent: {:?}", out.report);
        crate::repo::automation::def::set_notify(&conn, &tidy, "report").unwrap();
        crate::repo::automation::def::set_notify(&conn, &rep, "silent").unwrap();
        fake_tidy(&mut conn, &ws); // 앞 보고서 실행(보고할 것 없음)이 창을 닫았으므로 그 뒤의 새 정돈
        let out = run_report(&mut conn, &ws, LONG_AGO, day(), &now).unwrap();
        assert!(out.note_id.is_some(), "노트는 남는다");
        assert_eq!(chat_rows(&conn), 0, "보고서 silent: 챗 배달 줄 없음");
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

    /// 7차 Z3 — 보고서 주기·시각 설정은 은퇴했다(그룹 트리거가 소유): 기본값에 없고, 쓰기는 모르는 키로 거부된다.
    #[test]
    fn retired_report_schedule_settings_are_gone() {
        let (mut conn, _) = setup();
        let all = crate::repo::settings::get_all(&conn).unwrap();
        for k in ["brain_report_period", "brain_report_day", "brain_tidy_period", "brain_tidy_at"] {
            assert!(!all.contains_key(k), "{k}");
            let mut e = std::collections::BTreeMap::new();
            e.insert(k.to_string(), json!("daily"));
            assert!(crate::repo::settings::set(&mut conn, &e).is_err(), "{k}");
        }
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
    /// 승인 대기 모아 보기(M4) — 켠 직후는 소급하지 않고(워터마크만), 다음 슬롯이 지나면 대기가 있는 노트북마다 알림 하나, 같은 슬롯엔 한 번만. 끄면("") 아무것도 안 한다.
    #[test]
    fn review_digest_notifies_once_per_slot_only_when_something_waits() {
        let _serial = crate::diag::tests::NOTICE_TEST_LOCK.lock();
        let (mut conn, ws) = setup();
        let tidy = runs::state_of(&conn, &ws, "tidy").unwrap().unwrap().id;
        let material = brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        let id = crate::repo::notes::create(&mut conn, &material, Some("애매한 것".into()), None).unwrap().note.id;
        runs::log_event(&conn, &tidy, None, "unsure", Some("classify"), None, Some(&id), None, &crate::util::now_iso());
        let at = |s: &str| chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M").unwrap();
        let digests = || crate::diag::take_notices().into_iter().filter(|n| n.code == "review_digest").count();
        let wss = vec![ws.clone()];
        let _ = digests();
        crate::automation::review_digest_tick(&mut conn, &wss, at("2026-11-18T10:00"));
        assert_eq!(digests(), 0, "켠 직후는 소급하지 않는다");
        crate::automation::review_digest_tick(&mut conn, &wss, at("2026-11-18T23:00"));
        assert_eq!(digests(), 0, "같은 슬롯");
        crate::automation::review_digest_tick(&mut conn, &wss, at("2026-11-19T09:01"));
        assert_eq!(digests(), 1);
        crate::automation::review_digest_tick(&mut conn, &wss, at("2026-11-19T12:00"));
        assert_eq!(digests(), 0, "같은 슬롯엔 한 번");
        let off = std::collections::BTreeMap::from([("brain_review_digest_at".to_string(), serde_json::json!(""))]);
        crate::repo::settings::set(&mut conn, &off).unwrap();
        crate::automation::review_digest_tick(&mut conn, &wss, at("2026-11-21T09:01"));
        assert_eq!(digests(), 0, "끔");
    }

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
        brain::disable(&conn, &ws).unwrap(); // 스위치(brain_on)가 꺼진 것이 "브레인 꺼짐"이다 — 줄 켜짐과 별개(Q11)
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
