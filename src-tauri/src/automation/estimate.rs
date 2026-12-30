// automation/estimate.rs — 카드 하나를 "다음 한 번" 돌리면 무엇을 얼마나 건드리나(시안 J 바닥 비용 한 줄 · [미리 돌려보기]).
// 저장 0 · 모델 호출 0. 지금 정의(검사 전 편집 포함)를 읽는다 — 화면이 보고 있는 그것.
//
// 단계마다 대상 노트 수 · 모델 호출 수 · 토큰 추정. 노트 수는
//   · 앞 단계 결과를 받는 단계(input_source prev, 또는 범위가 빈 위키 단계) = 앞 단계 수
//   · 분류(tidy) = 원천 폴더의 지금 노트 전부(분류가 옮겨 내보내므로 늘 "새로 온" 것이다)
//   · 그 밖 = 범위 안 노트 중 이 단계가 아직 안 본 것(원장에 줄이 없는 것), `config.scope_mode = all` 이면 범위 전부
// 조건(scope.conds)은 세지 않는다 — 그래서 위로 어림한 값이다(화면은 "약").
// ponytail: 호출 수는 유형별 어림 — 묶음 10개당 1회(분류 — 원격 기준, 로컬 모델은 노트마다)·30개당 1회(태그), 노트마다 1회(요약·다시 쓰기), 주제 묶음 ≈ 노트 3개당 1회(위키). 토큰은 본문 글자/2 + 호출마다 프롬프트 2천.
//   실측 비율이 쌓이면(report.rs 의 위키 쓰기 실측처럼) 그 값으로 바꾼다.
use super::{roles, run};
use crate::error::{db as dberr, AppResult};
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::Value;

const PROMPT_TOKENS_PER_CALL: i64 = 2_000;
const WIKI_NOTES_PER_CLUSTER: i64 = 3;

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct StepEstimate {
    pub step_id: String,
    pub kind: String,
    pub notes: i64,
    pub calls: i64,
    pub tokens: i64,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct GroupEstimate {
    pub steps: Vec<StepEstimate>,
    pub notes: i64,
    pub calls: i64,
    pub tokens: i64,
}

fn obj(raw: &str) -> Value {
    serde_json::from_str::<Value>(raw).ok().filter(Value::is_object).unwrap_or_else(|| serde_json::json!({}))
}

/// 노트들의 본문 글자 수 합(노트마다 모델에 싣는 상한 `BODY_CAP` 까지).
fn body_chars(conn: &Connection, ids: &[String]) -> AppResult<i64> {
    let mut total = 0i64;
    let mut stmt = conn.prepare("SELECT COALESCE(SUM(LENGTH(body_md)), 0) FROM sections WHERE note_id=?1").map_err(dberr)?;
    for id in ids {
        let n: i64 = stmt.query_row([id], |r| r.get(0)).map_err(dberr)?;
        total += n.min(run::BODY_CAP as i64);
    }
    Ok(total)
}

fn ceil_div(a: i64, b: i64) -> i64 {
    if a <= 0 {
        0
    } else {
        (a + b - 1) / b
    }
}

pub fn group(conn: &Connection, gid: &str) -> AppResult<GroupEstimate> {
    let ws = crate::repo::automation::groups::group_ws(conn, gid)?;
    let rows: Vec<(String, String, String, String, String)> = {
        let mut stmt = conn.prepare("SELECT id, kind, scope_json, config_json, input_source FROM automations WHERE group_id=?1 ORDER BY step_no").map_err(dberr)?;
        let rows = stmt.query_map([gid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
        rows
    };
    let mut steps: Vec<StepEstimate> = Vec::with_capacity(rows.len());
    let mut prev: Option<(i64, i64)> = None; // (노트 수, 본문 글자)
    for (id, kind, scope_raw, config_raw, input) in rows {
        let scope = obj(&scope_raw);
        let config = obj(&config_raw);
        // 범위가 빈 위키 단계(기본 세트)는 엔진이 같은 실행에서 분류가 넘긴 노트를 받는다 — 앞 결과와 같다.
        let follows_prev = input == "prev" || (kind == "wiki" && roles::resolve_folders(conn, &ws, Some(&scope))?.is_empty());
        let (notes, chars) = match (follows_prev, prev) {
            (true, Some(p)) => p,
            _ => {
                let folders = roles::resolve_folders(conn, &ws, Some(&scope))?;
                let all = roles::scope_note_ids(conn, &ws, &folders, &roles::strs(scope.get("tags")))?;
                let ids: Vec<String> = if kind == "tidy" || config.get("scope_mode").and_then(Value::as_str) == Some("all") {
                    all
                } else {
                    let mut seen = conn.prepare("SELECT 1 FROM automation_ledger WHERE automation_id=?1 AND note_id=?2").map_err(dberr)?;
                    all.into_iter().filter(|n| !seen.exists(params![id, n]).unwrap_or(false)).collect()
                };
                (ids.len() as i64, body_chars(conn, &ids)?)
            }
        };
        let rides = matches!(kind.as_str(), "move" | "meta") && roles::rides_tidy(conn, &ws, &scope)?;
        let calls = match kind.as_str() {
            "tidy" => ceil_div(notes, run::CLASSIFY_PACK_NOTES as i64),
            "meta" if !rides => ceil_div(notes, run::BATCH_NOTES as i64),
            "summarize" | "rewrite" => notes,
            "wiki" => ceil_div(notes, WIKI_NOTES_PER_CLUSTER),
            _ => 0, // 옮기기·점검·보고서 = 코드만, 실린 역할 = 분류 호출에 실린다
        };
        let tokens = if calls == 0 { 0 } else { chars / 2 + calls * PROMPT_TOKENS_PER_CALL };
        prev = Some((notes, chars));
        steps.push(StepEstimate { step_id: id, kind, notes, calls, tokens });
    }
    let sum = |f: fn(&StepEstimate) -> i64| steps.iter().map(f).sum::<i64>();
    let (notes, calls, tokens) = (sum(|s| s.notes), sum(|s| s.calls), sum(|s| s.tokens));
    Ok(GroupEstimate { steps, notes, calls, tokens })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 기본 세트: 받은편지함에 노트 둘 → 분류 2개·1회, 위키 단계는 앞 결과 2개를 받아 1회, 점검·보고서는 호출 0. 저장·원장 0.
    #[test]
    fn default_set_estimate_counts_inbox_notes_and_chains_prev_without_writing() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let inbox = crate::repo::automation::brain::folder_with_role(&conn, &ws, "source").unwrap().unwrap();
        for t in ["회의 메모", "읽은 글"] {
            crate::repo::notes::create(&mut conn, &inbox, Some(t.into()), None).unwrap();
        }
        let gid: String = conn.query_row("SELECT group_id FROM automations WHERE workspace_id=?1 AND builtin_key='tidy'", [&ws], |r| r.get(0)).unwrap();
        let ledger_before: i64 = conn.query_row("SELECT COUNT(*) FROM automation_ledger", [], |r| r.get(0)).unwrap();
        let e = group(&conn, &gid).unwrap();
        let by = |k: &str| e.steps.iter().find(|s| s.kind == k).unwrap().clone();
        assert_eq!((by("tidy").notes, by("tidy").calls), (2, 1));
        assert_eq!(by("wiki").notes, 2, "앞 단계 결과를 받는다");
        assert_eq!(by("wiki").calls, 1);
        assert_eq!(by("lint").calls, 0, "점검은 코드만");
        assert!(e.tokens >= 2 * PROMPT_TOKENS_PER_CALL);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM automation_ledger", [], |r| r.get::<_, i64>(0)).unwrap(), ledger_before, "저장 0");
    }
}
