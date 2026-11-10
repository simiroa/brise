// automation/candidates.rs — "어느 주제 노트에 붙일까" 후보(PLAN-2026-10-08 W8 🔒 D1 추천안). 임베딩 없음.
// 라벨 겹침이 주 신호, 기존 검색이 보조(trigram FTS + **1~2자 LIKE 폴백** — `repo::search::search` 가 이미 둘 다 한다, F18).
// 오염 노트는 원문을 판단에 못 쓰므로 격리 출력의 라벨만으로 후보를 고른다 — 이 점수가 판단에 가는 유일한 "내용 신호"다.
use super::wiki::Topic;
use crate::error::{db as dberr, AppResult};
use crate::repo::search;
use rusqlite::Connection;
use std::collections::HashSet;

/// 이 점수 이상일 때만 후보로 인정한다 — 라벨 하나가 겹치면 2점, 검색 보조는 라벨당 1점.
pub const MIN_SCORE: i64 = 2;

#[derive(Debug, Clone, PartialEq)]
pub struct TopicCandidate {
    pub topic_id: String,
    pub title: String,
    pub score: i64,
}

/// 주제 노트가 가진 라벨 — 그 노트의 태그와, 기록이 인용한 원본 노트들의 태그.
fn topic_labels(conn: &Connection, t: &Topic) -> AppResult<HashSet<String>> {
    let mut ids: Vec<String> = t.log.iter().map(|l| l.source_id.clone()).collect();
    ids.push(t.id.clone());
    let mut out = HashSet::new();
    let mut stmt = conn.prepare("SELECT t.name FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.note_id=?1").map_err(dberr)?;
    for id in ids {
        for name in stmt.query_map([&id], |r| r.get::<_, String>(0)).map_err(dberr)?.filter_map(Result::ok) {
            out.insert(name.to_lowercase());
        }
    }
    Ok(out)
}

/// 라벨들에 대한 주제 후보 순위(점수 내림차순, 같으면 제목순). `MIN_SCORE` 미만은 뺀다. `기타` 라벨은 신호가 아니다.
pub fn rank_topics(conn: &Connection, workspace_id: &str, labels: &[String], topics: &[Topic]) -> AppResult<Vec<TopicCandidate>> {
    let labels: Vec<&String> = labels.iter().filter(|l| l.as_str() != super::isolate::OTHER_LABEL).collect();
    if labels.is_empty() || topics.is_empty() {
        return Ok(vec![]);
    }
    // 검색 보조: 라벨마다 한 번 — 어느 노트가 맞는지(주제 노트 본문에 그 라벨이 나오는지).
    let mut hits: Vec<HashSet<String>> = vec![];
    for l in &labels {
        let r = search::search(conn, l, None, None, Some(workspace_id.to_string()), Some(100))?;
        hits.push(r.results.into_iter().map(|n| n.id).collect());
    }
    let mut out = vec![];
    for t in topics {
        let have = topic_labels(conn, t)?;
        let overlap = labels.iter().filter(|l| have.contains(&l.to_lowercase())).count() as i64;
        let assist = hits.iter().filter(|h| h.contains(&t.id)).count() as i64;
        let score = overlap * 2 + assist;
        if score >= MIN_SCORE {
            out.push(TopicCandidate { topic_id: t.id.clone(), title: t.title.clone(), score });
        }
    }
    out.sort_by(|a, b| b.score.cmp(&a.score).then(a.title.cmp(&b.title)));
    Ok(out)
}
