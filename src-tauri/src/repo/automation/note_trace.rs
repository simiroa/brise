// repo/automation/note_trace.rs — 노트별 "왜" 이력(PLAN-2026-12-06-note-context §2.5 D1, 웨이브 1).
//
// 엔진이 노트를 조치·건너뛴 판정마다 **닫힌 집합 이유 코드**(`Reason`)를 한 줄 남긴다. 노트 본문·제목·경로는 절대 넣지 않는다
// (data 는 숫자·id 만). 기기 로컬 진단 표라 번들·동기화에 안 실린다(specs/db/schemas/note_trace.sql).
// `put` 은 best-effort — 실패해도 호출자를 막지 않고 진단에 남긴다(함정 11). 읽기(`list`)는 웨이브 2 의 읽기 전용 명령이 쓴다.
use crate::error::{db as dberr, AppResult};
use crate::repo::automation::journal::cutoff_iso;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

pub const RETENTION_DAYS: i64 = 90;
pub const MAX_PER_NOTE: i64 = 20;

/// 조치 종류 — 닫힌 집합은 아니지만(표시용 묶음) 아래 상수만 쓴다.
pub mod act {
    pub const MOVED: &str = "moved";
    pub const TAGGED: &str = "tagged";
    pub const META_SET: &str = "meta_set";
    pub const WIKI_SUMMARIZED: &str = "wiki_summarized";
    pub const CREATED: &str = "created";
    pub const REWRITTEN: &str = "rewritten";
    pub const SKIPPED: &str = "skipped";
    pub const DEFERRED: &str = "deferred";
    pub const FAILED: &str = "failed";
    pub const DISMISSED: &str = "dismissed";
    pub const BASELINE: &str = "baseline";
    pub const RELEASED: &str = "released";
    pub const MARKED: &str = "marked";
}

macro_rules! reasons {
    ($($v:ident => $s:literal),+ $(,)?) => {
        /// 판정 이유 코드 — 닫힌 집합. 새 코드는 여기에 한 줄 + (웨이브 2 의) i18n 문구.
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum Reason { $($v),+ }
        impl Reason {
            pub const ALL: &'static [Reason] = &[$(Reason::$v),+];
            pub fn as_str(self) -> &'static str { match self { $(Reason::$v => $s),+ } }
        }
    };
}

reasons! {
    AiClassified => "ai_classified",
    MatchedRule => "matched_rule",
    RoleMatched => "role_matched",
    RoleNoMatch => "role_no_match",
    RoleNotEligible => "role_not_eligible",
    RoleTrial => "role_trial",
    GradeReview => "grade_review",
    GradeCareful => "grade_careful",
    HumanMetaProtected => "human_meta_protected",
    FolderRole => "folder_role",
    StatusInvalid => "status_invalid",
    MoveRejected => "move_rejected",
    MetaRejected => "meta_rejected",
    CreateRejected => "create_rejected",
    InvalidOutput => "invalid_output",
    BadShape => "bad_shape",
    IsolateInvalid => "isolate_invalid",
    TaintedIsolated => "tainted_isolated",
    TaintedDerived => "tainted_derived",
    Failed3x => "failed_3x",
    DuplicateTwin => "duplicate_twin",
    TwinLeaderUnplaced => "twin_leader_unplaced",
    DecisionNote => "decision_note",
    EmptyBody => "empty_body",
    EmptyHold => "empty_hold",
    Unsettled => "unsettled",
    BatchCap => "batch_cap",
    DailyCap => "daily_cap",
    ScopeMismatch => "scope_mismatch",
    RuleBlocked => "rule_blocked",
    MissingInReply => "missing_in_reply",
    SeedHeld => "seed_held",
    Baseline => "baseline",
    BaselineCleared => "baseline_cleared",
    DefChanged => "def_changed",
    UserReleased => "user_released",
    WikiSummarized => "wiki_summarized",
    SummaryCreated => "summary_created",
    NlRewritten => "nl_rewritten",
    SourceDeleted => "source_deleted",
    SupersededBy => "superseded_by",
    ResortSeen => "resort_seen",
    GeoMiss => "geo_miss",
    NoDestinationKeptInbox => "no_destination_kept_inbox",
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct TraceRow {
    pub id: String,
    pub note_id: String,
    pub at: String,
    pub run_id: Option<String>,
    pub automation_id: Option<String>,
    pub action: String,
    pub reason: String,
    pub n: i64,
    pub data_json: Option<String>,
}

/// 한 줄 남긴다(best-effort). 그 노트의 **가장 최근 줄**이 같은 (automation_id, action, reason) 이면 새 줄 대신 `at`·`run_id` 를 갱신하고 n+1.
#[allow(clippy::too_many_arguments)]
pub fn put(conn: &Connection, note_id: &str, automation_id: Option<&str>, run_id: Option<&str>, action: &str, reason: Reason, data: Option<&Value>, now: &str) {
    if let Err(e) = try_put(conn, note_id, automation_id, run_id, action, reason, data, now) {
        crate::diag::warn("automation", "note_trace_put_failed", e.code());
    }
}

#[allow(clippy::too_many_arguments)]
fn try_put(conn: &Connection, note_id: &str, automation_id: Option<&str>, run_id: Option<&str>, action: &str, reason: Reason, data: Option<&Value>, now: &str) -> AppResult<()> {
    let data = data.map(|d| d.to_string());
    let last: Option<(String, bool)> = conn
        .query_row(
            "SELECT id, automation_id IS ?2 AND action=?3 AND reason=?4 FROM note_trace WHERE note_id=?1 ORDER BY at DESC, rowid DESC LIMIT 1",
            params![note_id, automation_id, action, reason.as_str()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(dberr)?;
    match last {
        Some((id, true)) => {
            conn.execute("UPDATE note_trace SET at=?2, run_id=?3, n=n+1, data_json=?4 WHERE id=?1", params![id, now, run_id, data]).map_err(dberr)?;
        }
        _ => {
            conn.execute(
                "INSERT INTO note_trace(id, note_id, at, run_id, automation_id, action, reason, data_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![crate::util::new_id(), note_id, now, run_id, automation_id, action, reason.as_str(), data],
            )
            .map_err(dberr)?;
        }
    }
    Ok(())
}

/// `put` 의 흔한 모양 — 엔진 지점(자동화·실행 id 가 있고 데이터는 없다)용.
pub fn mark(conn: &Connection, note_id: &str, automation_id: &str, run_id: &str, action: &str, reason: Reason, now: &str) {
    put(conn, note_id, Some(automation_id), Some(run_id).filter(|r| !r.is_empty()), action, reason, None, now);
}

/// 노트의 이력, 최근 순.
pub fn list(conn: &Connection, note_id: &str, limit: i64) -> AppResult<Vec<TraceRow>> {
    let mut st = conn
        .prepare("SELECT id, note_id, at, run_id, automation_id, action, reason, n, data_json FROM note_trace WHERE note_id=?1 ORDER BY at DESC, rowid DESC LIMIT ?2")
        .map_err(dberr)?;
    let rows = st
        .query_map(params![note_id, limit], |r| {
            Ok(TraceRow { id: r.get(0)?, note_id: r.get(1)?, at: r.get(2)?, run_id: r.get(3)?, automation_id: r.get(4)?, action: r.get(5)?, reason: r.get(6)?, n: r.get(7)?, data_json: r.get(8)? })
        })
        .map_err(dberr)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(dberr)?;
    Ok(rows)
}

/// 90일 넘은 줄 + 노트당 최근 20줄 밖. 하루 한 번(`automation::housekeeping`). 반환: 지운 줄 수.
/// ponytail: `at` 단독 색인이 없어 첫 DELETE 가 표를 훑는다 — 노트당 20줄 상한이라 표가 작다.
pub fn expire(conn: &Connection, now: &str) -> AppResult<usize> {
    let Some(cutoff) = cutoff_iso(now, RETENTION_DAYS) else { return Ok(0) };
    let old = conn.execute("DELETE FROM note_trace WHERE at < ?1", [cutoff]).map_err(dberr)?;
    let over = conn
        .execute(
            "DELETE FROM note_trace WHERE rowid IN (SELECT rowid FROM (SELECT rowid, ROW_NUMBER() OVER (PARTITION BY note_id ORDER BY at DESC, rowid DESC) rn FROM note_trace) WHERE rn > ?1)",
            [MAX_PER_NOTE],
        )
        .map_err(dberr)?;
    Ok(old + over)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn conn() -> (Connection, String) {
        let mut c = Connection::open_in_memory().unwrap();
        c.pragma_update(None, "foreign_keys", "ON").unwrap();
        crate::db::migrations::run(&mut c).unwrap();
        let ws = crate::repo::workspaces::create(&mut c, "노트북").unwrap().id;
        c.execute("INSERT INTO folders(id, workspace_id, name, position, created_at) VALUES ('f', ?1, 'f', 0, 'x')", [&ws]).unwrap();
        let id = crate::repo::notes::create(&mut c, "f", Some("t".into()), None).unwrap().note.id;
        (c, id)
    }

    #[test]
    fn reason_codes_unique_and_well_formed() {
        let mut seen = std::collections::HashSet::new();
        for r in Reason::ALL {
            let s = r.as_str();
            assert!(!s.is_empty() && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b':'), "{s}");
            assert!(seen.insert(s), "중복 {s}");
        }
        assert_eq!(seen.len(), Reason::ALL.len());
    }

    #[test]
    fn dedupes_repeats_and_counts() {
        let (c, n) = conn();
        put(&c, &n, Some("a"), Some("r1"), act::DEFERRED, Reason::BatchCap, None, "2026-12-01T00:00:00.000Z");
        put(&c, &n, Some("a"), Some("r2"), act::DEFERRED, Reason::BatchCap, Some(&json!({"cap": 5})), "2026-12-02T00:00:00.000Z");
        let rows = list(&c, &n, 10).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].n, rows[0].run_id.as_deref(), rows[0].at.as_str()), (2, Some("r2"), "2026-12-02T00:00:00.000Z"));
        // 다른 이유가 끼면 새 줄, 그 뒤 같은 이유가 다시 와도 직전 줄과 다르니 새 줄.
        put(&c, &n, Some("a"), Some("r3"), act::MOVED, Reason::AiClassified, None, "2026-12-03T00:00:00.000Z");
        put(&c, &n, Some("a"), Some("r4"), act::DEFERRED, Reason::BatchCap, None, "2026-12-04T00:00:00.000Z");
        let rows = list(&c, &n, 10).unwrap();
        assert_eq!(rows.iter().map(|r| (r.reason.as_str(), r.n)).collect::<Vec<_>>(), [("batch_cap", 1), ("ai_classified", 1), ("batch_cap", 2)]);
        // 다른 자동화는 같은 이유여도 별개 줄.
        put(&c, &n, Some("b"), None, act::DEFERRED, Reason::BatchCap, None, "2026-12-05T00:00:00.000Z");
        assert_eq!(list(&c, &n, 10).unwrap().len(), 4);
        assert_eq!(list(&c, &n, 2).unwrap().len(), 2);
    }

    #[test]
    fn expire_90_days_cap_20_and_cascade() {
        let (c, n) = conn();
        put(&c, &n, None, None, act::SKIPPED, Reason::EmptyBody, None, "2026-08-01T00:00:00.000Z");
        for i in 0..25 {
            // 번갈아 이유를 바꿔 dedupe 를 피한다.
            let r = if i % 2 == 0 { Reason::Unsettled } else { Reason::BatchCap };
            put(&c, &n, None, None, act::DEFERRED, r, None, &format!("2026-12-01T00:{:02}:00.000Z", i));
        }
        let now = "2026-12-07T00:00:00.000Z";
        assert_eq!(expire(&c, now).unwrap(), 1 + 5, "90일 넘은 1 + 상한 넘은 5");
        let rows = list(&c, &n, 100).unwrap();
        assert_eq!(rows.len(), 20);
        assert_eq!(rows[0].at, "2026-12-01T00:24:00.000Z");
        c.execute("DELETE FROM notes WHERE id=?1", [&n]).unwrap();
        assert!(list(&c, &n, 100).unwrap().is_empty(), "노트 삭제 시 CASCADE");
    }
}
