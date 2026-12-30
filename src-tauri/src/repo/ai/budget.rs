//! AI 하루 호출 한도·장부의 단일 지점 — docs/PLAN-2026-11-14-ai-gateway.md §4 (W1).
//!
//! - 한도 = 기기 설정 `brain_daily_call_cap`(기본 `DEFAULT_BRAIN_CALL_CAP`). 읽는 곳은 `cap` 하나.
//! - 사용량 = `ai_usage` 의 `action_type='automation'` 합계(모든 노트북, 기기 합계). 읽는 곳은 `used_on`/`used_today` 하나.
//! - 쓰기 = `record` 하나. 실패는 호출을 막지 않고 항상 진단에 남긴다.
//! - 세는 기준: 전송기에 닿은 호출은 성공·실패 모두 센다(Q5) — 시간 초과도 원격 과금될 수 있어 한도 보호 쪽이 안전하다.
//!
//! `ai_usage_daily`(토큰·지연)는 `call_log::finish` 만 쓴다 — 여기서 건드리지 않는다.

use rusqlite::Connection;

use crate::error::{db as dberr, AppResult};

/// 기본 하루 한도. 프런트 `BRAIN_DEFAULTS.brain_daily_call_cap`(useBrain.ts)·`settings_schema` 기본값과 같아야 한다(테스트가 고정).
pub const DEFAULT_BRAIN_CALL_CAP: i64 = 200;

/// 하루 한도(설정 `brain_daily_call_cap`, 없거나 숫자가 아니면 기본값).
pub fn cap(conn: &Connection) -> AppResult<i64> {
    Ok(crate::repo::settings::get_all(conn)?.get("brain_daily_call_cap").and_then(|v| v.as_i64()).unwrap_or(DEFAULT_BRAIN_CALL_CAP))
}

/// `day`(로컬 `YYYY-MM-DD`)의 **이 기기 전체** 자동화 모델 호출 수. 상한 판정과 상태 줄이 같은 값을 본다.
pub fn used_on(conn: &Connection, day: &str) -> AppResult<i64> {
    conn.query_row("SELECT COALESCE(SUM(calls), 0) FROM ai_usage WHERE day=?1 AND action_type='automation'", [day], |r| r.get(0)).map_err(dberr)
}

/// 오늘(로컬일)의 `used_on`.
pub fn used_today(conn: &Connection) -> AppResult<i64> {
    used_on(conn, &crate::util::today_local_iso())
}

/// 호출 한 번을 장부에 센다(`action_type='automation'` — 한도가 세는 종류). 기록 실패는 `diag` 로만 남기고 호출자를 막지 않는다(함정 11).
pub fn record(conn: &Connection, workspace_id: &str, provider: &str, feature: &str) {
    record_as(conn, workspace_id, "automation", provider, feature);
}

/// `Budget::Count` 호출(챗·IPC 4종) — 한도에 들지 않는 종류(`chat`·`organize`·`translate`·`cleanup`·`generate`)로 센다.
pub fn record_as(conn: &Connection, workspace_id: &str, kind: &str, provider: &str, feature: &str) {
    if let Err(e) = super::history::record_usage(conn, workspace_id, kind, provider) {
        crate::diag::warn("ai_gateway", "usage_record_failed", format!("{feature}: {e}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mem() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::apply(&mut conn, &crate::db::migrations::migrations()).unwrap();
        crate::db::migrations::seed(&mut conn).unwrap();
        conn
    }

    #[test]
    fn counts_device_total_and_reads_cap() {
        let conn = mem();
        assert_eq!(cap(&conn).unwrap(), DEFAULT_BRAIN_CALL_CAP);
        assert_eq!(used_today(&conn).unwrap(), 0);
        let ws: String = conn.query_row("SELECT id FROM workspaces LIMIT 1", [], |r| r.get(0)).unwrap();
        record(&conn, &ws, "ollama", "t");
        record(&conn, &ws, "openai", "t");
        // 'organize' 같은 수기 행은 한도에 들지 않는다.
        super::super::history::record_usage(&conn, &ws, "organize", "ollama").unwrap();
        assert_eq!(used_today(&conn).unwrap(), 2, "프로바이더가 달라도 automation 행만 합산");
    }

    #[test]
    fn frontend_default_matches() {
        let ts = include_str!("../../../../src/components/settings/useBrain.ts");
        assert!(ts.contains(&format!("brain_daily_call_cap: {DEFAULT_BRAIN_CALL_CAP},")), "useBrain.ts BRAIN_DEFAULTS 와 Rust 기본 상한이 어긋남");
    }

    #[test]
    fn default_matches_settings_schema() {
        let conn = mem();
        let all = crate::repo::settings::get_all(&conn).unwrap();
        assert_eq!(all.get("brain_daily_call_cap").and_then(|v| v.as_i64()), Some(DEFAULT_BRAIN_CALL_CAP));
    }
}
