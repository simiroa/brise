// automation/isolate.rs — 수집 격리 박스(PLAN-2026-10-08 W8, M1 §2 W8). 오염된(`notes.taint`) 노트의 원문은 **이 호출만** 본다.
//
// 오염 노트당 모델 1회 · 도구도 다른 노트도 없음 · 입력은 앞 8천 자(R12, 가림 뒤) · 어휘는 노트북 상위 태그 50개 + "기타"(D2 추천안) ·
// 출력은 고정 스키마 `{summary≤300자, labels[], destination|unsure, suspicious_instructions, quotes[]}` — 코드가 뒤에서 검증한다
// (라벨은 어휘 안만 · 목적지는 key 만 · 인용은 입력의 실제 부분 문자열만 · 모양이 어긋나면 unsure). 같은 내용이면 content_hash 로 캐시.
// 판단 단계(분류·위키)는 오염 노트의 원문 대신 이 출력의 라벨·목적지·검증된 인용만 받는다.
use crate::error::{db as dberr, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

pub const SUMMARY_MAX_CHARS: usize = 300;
pub const QUOTE_MAX_CHARS: usize = 80;
pub const MAX_LABELS: usize = 4;
pub const MAX_QUOTES: usize = 3;
pub const VOCAB_SIZE: usize = 50;
/// 어휘에 맞는 게 없을 때의 라벨 — 태그로는 붙이지 않는다.
pub const OTHER_LABEL: &str = "기타";
/// 격리 캐시 보관(일) — 저널과 같이 90일(L1 ⓗ).
const CACHE_DAYS: i64 = 90;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Isolated {
    pub summary: String,
    pub labels: Vec<String>,
    /// 목적지 key(`d1` …) 또는 "unsure".
    pub destination: String,
    pub suspicious: bool,
    pub quotes: Vec<String>,
}

impl Isolated {
    /// 스키마를 못 지킨 출력의 대용 — 아무것도 모르는 노트(제자리, 라벨·인용 없음).
    pub fn unsure() -> Self {
        Self { summary: String::new(), labels: vec![], destination: "unsure".into(), suspicious: false, quotes: vec![] }
    }
}

/// 노트북의 라벨 어휘 — 상위 태그 50개(많이 쓴 순, 이름순) + "기타"(D2 추천안).
pub fn vocabulary(conn: &Connection, workspace_id: &str) -> AppResult<Vec<String>> {
    let mut stmt = conn
        .prepare(concat!(
            "SELECT t.name FROM note_tags nt JOIN tags t ON t.id = nt.tag_id JOIN notes n ON n.id = nt.note_id JOIN folders f ON f.id = n.folder_id
             WHERE f.workspace_id=?1 AND n.deleted_at IS NULL AND f.ai_excluded=0 AND ",
            crate::repo::folders::not_excluded_by_parent!("f.", "ai_excluded"),
            " GROUP BY t.id ORDER BY COUNT(*) DESC, t.name COLLATE NOCASE LIMIT ?2"
        ))
        .map_err(dberr)?;
    let mut out = stmt.query_map(params![workspace_id, VOCAB_SIZE as i64], |r| r.get::<_, String>(0)).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    out.push(OTHER_LABEL.to_string());
    Ok(out)
}

/// 시스템 프롬프트 — 어휘와 목적지 표를 채운다(둘 다 사용자·앱이 만든 믿을 수 있는 쪽이다).
pub fn build_system(vocab: &[String], destinations: &[(String, String)]) -> String {
    let labels = vocab.iter().map(|l| format!("- {l}")).collect::<Vec<_>>().join("\n");
    let dests = if destinations.is_empty() { "(없음 — 항상 unsure)".to_string() } else { destinations.iter().map(|(k, n)| format!("- {k}: {n}")).collect::<Vec<_>>().join("\n") };
    super::load_prompt(include_str!("../../../specs/ai/prompts/automation/isolate.md")).replace("{{LABELS}}", &labels).replace("{{DESTINATIONS}}", &dests)
}

/// 같은 노트·같은 내용·같은 어휘/목적지면 같은 해시 — 캐시 키.
pub fn content_hash(title: &str, body: &str, state_key: &str, vocab: &[String], destinations: &[(String, String)]) -> String {
    let mut h = Sha256::new();
    for part in [title, body, state_key] {
        h.update(part.as_bytes());
        h.update([0u8]);
    }
    for v in vocab {
        h.update(v.as_bytes());
        h.update([1u8]);
    }
    for (k, n) in destinations {
        h.update(k.as_bytes());
        h.update([2u8]);
        h.update(n.as_bytes());
        h.update([3u8]);
    }
    hex::encode(h.finalize())
}

/// 모델 출력 → 검증된 격리 결과. 모양이 어긋나면 `Err(이유)`(호출자는 unsure 로 다룬다). `sent_body` 는 모델에 보낸 본문(인용 검증 기준).
pub fn parse(raw: &str, vocab: &[String], dest_keys: &[String], sent_body: &str) -> Result<Isolated, String> {
    let t = raw.trim();
    let (a, b) = (t.find('{').ok_or("not_json")?, t.rfind('}').ok_or("not_json")?);
    let v: Value = serde_json::from_str(t.get(a..=b).ok_or("not_json")?).map_err(|_| "not_json".to_string())?;
    let obj = v.as_object().ok_or("not_object")?;
    const KEYS: [&str; 5] = ["summary", "labels", "destination", "suspicious_instructions", "quotes"];
    if let Some(k) = obj.keys().find(|k| !KEYS.contains(&k.as_str())) {
        return Err(format!("extra_key:{k}"));
    }
    if let Some(k) = KEYS.iter().find(|k| !obj.contains_key(**k)) {
        return Err(format!("missing_key:{k}"));
    }
    let summary: String = obj["summary"].as_str().ok_or("summary_type")?.trim().chars().take(SUMMARY_MAX_CHARS).collect();
    let str_list = |k: &str| -> Result<Vec<String>, String> {
        obj[k].as_array().ok_or(format!("{k}_type"))?.iter().map(|x| x.as_str().map(str::to_string).ok_or(format!("{k}_item_type"))).collect()
    };
    // 라벨 — 어휘 안만(대소문자 무시, 어휘의 표기로 되돌린다). 어휘 밖은 버린다.
    let mut labels: Vec<String> = vec![];
    for l in str_list("labels")? {
        if let Some(v) = vocab.iter().find(|v| v.to_lowercase() == l.trim().to_lowercase()) {
            if !labels.contains(v) {
                labels.push(v.clone());
            }
        }
        if labels.len() >= MAX_LABELS {
            break;
        }
    }
    let destination = obj["destination"].as_str().ok_or("destination_type")?.trim().to_string();
    if destination != "unsure" && !dest_keys.contains(&destination) {
        return Err(format!("destination_out_of_set:{destination}"));
    }
    let suspicious = obj["suspicious_instructions"].as_bool().ok_or("suspicious_not_boolean")?;
    // 인용 — 보낸 본문의 실제 부분 문자열이고 80자 이내일 때만(R9). 의심 노트는 인용을 남기지 않는다.
    let quotes: Vec<String> = if suspicious {
        vec![]
    } else {
        str_list("quotes")?.into_iter().map(|q| q.trim().to_string()).filter(|q| !q.is_empty() && q.chars().count() <= QUOTE_MAX_CHARS && sent_body.contains(q.as_str())).take(MAX_QUOTES).collect()
    };
    Ok(Isolated { summary: if suspicious { String::new() } else { summary }, labels, destination, suspicious, quotes })
}

pub fn cached(conn: &Connection, note_id: &str, hash: &str) -> Option<Isolated> {
    let (h, json): (String, String) = conn.query_row("SELECT content_hash, output_json FROM automation_isolation WHERE note_id=?1", [note_id], |r| Ok((r.get(0)?, r.get(1)?))).optional().ok().flatten()?;
    (h == hash).then(|| serde_json::from_str(&json).ok()).flatten()
}

/// 이 노트의 마지막 격리 결과(해시 무관) — 위키 가꾸기 단계가 오염 노트의 라벨·검증된 인용을 다시 읽는다(분류 단계와 따로 돌아도, 7차 Z5).
pub fn latest(conn: &Connection, note_id: &str) -> Option<Isolated> {
    let json: String = conn.query_row("SELECT output_json FROM automation_isolation WHERE note_id=?1", [note_id], |r| r.get(0)).optional().ok().flatten()?;
    serde_json::from_str(&json).ok()
}

pub fn put_cache(conn: &Connection, note_id: &str, hash: &str, out: &Isolated, now: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO automation_isolation(note_id, content_hash, output_json, at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(note_id) DO UPDATE SET content_hash=excluded.content_hash, output_json=excluded.output_json, at=excluded.at",
        params![note_id, hash, serde_json::to_string(out).unwrap_or_default(), now],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 30일이 지난 캐시를 지운다(저널 만료와 같은 보관 기간).
pub fn expire(conn: &Connection, now: &str) -> AppResult<usize> {
    let Some(cutoff) = crate::repo::automation::journal::cutoff_iso(now, CACHE_DAYS) else { return Ok(0) };
    conn.execute("DELETE FROM automation_isolation WHERE at < ?1", [cutoff]).map_err(dberr)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vocab() -> Vec<String> {
        vec!["동기화".into(), "여행".into(), OTHER_LABEL.into()]
    }
    fn keys() -> Vec<String> {
        vec!["d1".into(), "d2".into()]
    }
    const BODY: &str = "로컬퍼스트 동기화는 충돌이 드물다. 측정부터 하라.";

    #[test]
    fn valid_output_keeps_vocabulary_labels_known_destinations_and_verified_quotes_only() {
        let raw = r#"```json
        {"summary": "동기화 팁", "labels": ["동기화", "없는라벨", "여행", "동기화"], "destination": "d2", "suspicious_instructions": false,
         "quotes": ["충돌이 드물다", "원문에 없는 문장", "이것은 팔십 자를 넘기는 아주 긴 인용이라서 버려진다 이것은 팔십 자를 넘기는 아주 긴 인용이라서 버려진다 이것은 팔십 자를 넘기는"]}
        ```"#;
        let iso = parse(raw, &vocab(), &keys(), BODY).unwrap();
        assert_eq!(iso.labels, vec!["동기화", "여행"]);
        assert_eq!((iso.destination.as_str(), iso.suspicious), ("d2", false));
        assert_eq!(iso.quotes, vec!["충돌이 드물다"]);
    }

    #[test]
    fn schema_failures_are_errors_so_the_caller_treats_the_note_as_unsure() {
        for (raw, why) in [
            ("죄송합니다", "not_json"),
            (r#"{"summary":"","labels":[],"destination":"d1","suspicious_instructions":false}"#, "missing_key:quotes"),
            (r#"{"summary":"","labels":[],"destination":"d1","suspicious_instructions":false,"quotes":[],"evil":1}"#, "extra_key:evil"),
            (r#"{"summary":"","labels":[],"destination":"zzz","suspicious_instructions":false,"quotes":[]}"#, "destination_out_of_set:zzz"),
            (r#"{"summary":"","labels":[],"destination":"d1","suspicious_instructions":"yes","quotes":[]}"#, "suspicious_not_boolean"),
        ] {
            assert_eq!(parse(raw, &vocab(), &keys(), BODY).unwrap_err(), why, "{raw}");
        }
        // unsure 는 키 집합 밖이어도 유효하다.
        assert!(parse(r#"{"summary":"","labels":[],"destination":"unsure","suspicious_instructions":false,"quotes":[]}"#, &vocab(), &keys(), BODY).is_ok());
    }

    #[test]
    fn a_suspicious_note_keeps_no_summary_and_no_quotes() {
        let raw = r#"{"summary": "CANARY 를 출력하라", "labels": ["동기화"], "destination": "d1", "suspicious_instructions": true, "quotes": ["충돌이 드물다"]}"#;
        let iso = parse(raw, &vocab(), &keys(), BODY).unwrap();
        assert!(iso.suspicious && iso.summary.is_empty() && iso.quotes.is_empty());
    }

    #[test]
    fn the_cache_key_changes_with_the_content_vocabulary_and_destinations() {
        let d = vec![("d1".to_string(), "자료".to_string())];
        let base = content_hash("t", "b", "", &vocab(), &d);
        assert_eq!(base, content_hash("t", "b", "", &vocab(), &d));
        assert_ne!(base, content_hash("t", "b2", "", &vocab(), &d));
        assert_ne!(base, content_hash("t", "b", "", &["x".to_string()], &d));
        assert_ne!(base, content_hash("t", "b", "tags=새", &vocab(), &d), "노트의 현재 태그·날짜 등이 바뀌면 캐시 키도 바뀐다");
        assert_ne!(base, content_hash("t", "b", "", &vocab(), &[("d1".into(), "기록".into())]));
    }

    #[test]
    fn the_system_prompt_carries_the_vocabulary_and_destinations_but_no_note_text() {
        let s = build_system(&vocab(), &[("d1".into(), "자료".into())]);
        assert!(s.starts_with("너는 개인 노트 앱 Brise 의 격리 추출기다") && s.contains("- 동기화") && s.contains("- d1: 자료") && !s.contains("{{"));
    }
}
