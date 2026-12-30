//! 해석 기록 — 사용자가 검사 질문에 답한 해석을 노트북이 기억한다(PLAN-2026-11-13 §5.2b).
//!
//! 저장소는 **사람이 보고 고칠 수 있는 노트**: 세컨드 브레인 묶음 폴더의 「해석 기록」(지침 노트 「위키 운영 지침」 옆, LLM 위키의 schema 자리).
//! 한 줄 = 해석 하나, 엄격한 꼴만 읽고 나머지 줄은 무시한다(사람이 메모를 섞어도 된다):
//!   `- 「정리해줘」 = 요약한다`      모호한 동사 낱말 → 카탈로그 동사(정규형)
//!   `- 「회의」 폴더 = 회의록`       없는 폴더 이름 → 있는 폴더
//! 코드 다듬기 층(`nl_autofix`)이 다음 카드부터 이 기록대로 읽고(같은 질문을 다시 하지 않음), 보존 검사도 기록된 짝을 "사용자가 한 말"로 친다.
//! 정확히 같은 낱말만 — 비슷한 말로 넓히지 않는다(넘겨짚기 금지). ponytail: 한국어 줄 꼴만, 둘 곳 기본값은 기억하지 않는다(맥락마다 달라 채우면 넘겨짚기).
use crate::error::{db as dberr, AppResult};
use crate::repo::settings;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;

pub const NOTE_TITLE: &str = "해석 기록";
const NOTE_HEAD: &str = "검사 질문에 답한 해석을 적어 둔 노트예요. 다음 액션부터 이 해석대로 읽어요 — 줄을 지우면 잊고, 고치면 바뀐 대로 읽어요.\n";

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Decisions {
    /// 모호한 동사 낱말 → 카탈로그 동사 id
    pub verbs: HashMap<String, String>,
    /// 없는 폴더 이름 → 있는 폴더 이름
    pub folders: HashMap<String, String>,
}

impl Decisions {
    /// 이 글 안에 기록된 낱말이 있고 그 짝이 `verb_id` 인가 — 보존 검사가 "사용자가 한 말"로 친다.
    pub fn said_verb(&self, text: &str, verb_id: &str) -> bool {
        self.verbs.iter().any(|(w, v)| v == verb_id && text.contains(w.as_str()))
    }
    pub fn said_folder(&self, text: &str, folder: &str) -> bool {
        self.folders.iter().any(|(w, f)| f == folder && text.contains(&format!("{w} 폴더")))
    }
}

/// 한 줄 읽기 — 꼴이 아니면 None.
fn parse_line(line: &str) -> Option<(bool, String, String)> {
    let rest = line.trim().strip_prefix("- ")?.strip_prefix('「')?;
    let (word, tail) = rest.split_once('」')?;
    let word = word.trim();
    if word.is_empty() {
        return None;
    }
    if let Some(target) = tail.strip_prefix(" 폴더 = ") {
        let t = target.trim();
        return (!t.is_empty()).then(|| (true, word.to_string(), t.to_string()));
    }
    let canonical = tail.strip_prefix(" = ")?.trim();
    let lex = crate::automation::nl_parser::lexicon("ko");
    let id = lex.verbs.iter().find(|(_, v)| v.canonical == canonical).map(|(id, _)| id.clone())?;
    Some((false, word.to_string(), id))
}

pub fn parse_body(body: &str) -> Decisions {
    let mut d = Decisions::default();
    for line in body.lines() {
        match parse_line(line) {
            Some((true, w, f)) => drop(d.folders.insert(w, f)),
            Some((false, w, v)) => drop(d.verbs.insert(w, v)),
            None => {}
        }
    }
    d
}

fn bundle_folder(conn: &Connection, ws: &str) -> Option<String> {
    settings::notebook_setting_raw(conn, ws, "brain_folder_id").ok().flatten().and_then(|v| v.as_str().map(str::to_string)).filter(|s| !s.is_empty())
}

fn note_of(conn: &Connection, ws: &str) -> AppResult<Option<(String, String)>> {
    let Some(folder) = bundle_folder(conn, ws) else { return Ok(None) };
    conn.query_row(
        "SELECT n.id, s.id FROM notes n JOIN sections s ON s.note_id=n.id
         WHERE n.folder_id=?1 AND n.title=?2 AND n.deleted_at IS NULL ORDER BY s.position LIMIT 1",
        params![folder, NOTE_TITLE],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
    .map_err(dberr)
}

/// 노트북의 해석 기록(노트가 없거나 세컨드 브레인이 꺼져 있으면 빈 기록).
pub fn load(conn: &Connection, ws: &str) -> AppResult<Decisions> {
    let Some((note, _)) = note_of(conn, ws)? else { return Ok(Decisions::default()) };
    let mut stmt = conn.prepare("SELECT body_md FROM sections WHERE note_id=?1 ORDER BY position").map_err(dberr)?;
    let bodies: Vec<String> = stmt.query_map([&note], |r| r.get(0)).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
    Ok(parse_body(&bodies.join("\n")))
}

/// 해석 한 줄을 붙인다(같은 낱말의 옛 줄은 바꾼다). 노트가 없으면 묶음 폴더에 만든다. 반환: 기록했는가.
pub fn record(conn: &mut Connection, ws: &str, folder_alias: bool, word: &str, target: &str, now: &str) -> AppResult<bool> {
    let Some(folder) = bundle_folder(conn, ws) else { return Ok(false) };
    let line = if folder_alias {
        format!("- 「{word}」 폴더 = {target}")
    } else {
        let lex = crate::automation::nl_parser::lexicon("ko");
        let Some(v) = lex.verbs.get(target) else { return Ok(false) };
        format!("- 「{word}」 = {}", v.canonical)
    };
    let existing = note_of(conn, ws)?;
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(dberr)?;
    let note_id = match existing {
        Some((note, sid)) => {
            let body: String = tx.query_row("SELECT body_md FROM sections WHERE id=?1", [&sid], |r| r.get(0)).map_err(dberr)?;
            let key = format!("- 「{word}」{}", if folder_alias { " 폴더 =" } else { " =" });
            let mut lines: Vec<String> = body.lines().filter(|l| !l.trim().starts_with(&key)).map(str::to_string).collect();
            lines.push(line);
            crate::repo::sections::write_body_tx(&tx, &note, &sid, &lines.join("\n"), now)?;
            note
        }
        None => crate::repo::ai::plan_apply::create_plan_note_tx(&tx, &folder, Some(NOTE_TITLE), &format!("{NOTE_HEAD}\n{line}"), now)?,
    };
    crate::repo::fts::fts_upsert(&tx, &note_id)?;
    tx.commit().map_err(dberr)?;
    Ok(true)
}

/// 질문에 답하기 전·후 줄에서 해석을 뽑는다 — Q-verb: 모호 낱말 → 고른 동사, Q-folder: 없는 폴더 이름 → 고른 폴더. 뽑을 게 없으면 None.
pub fn derive(kind: &str, before: &str, after: &str, folders: &[String], notes: &[String]) -> Option<(bool, String, String)> {
    use crate::automation::nl_parser::parse_line;
    let b = parse_line("step", before, folders, notes, "ko").step?;
    let a = parse_line("step", after, folders, notes, "ko").step?;
    match kind {
        "Q-verb" => {
            let word = b.ambiguous_verb.filter(|_| b.verb.is_none())?;
            Some((false, word, a.verb?.id))
        }
        "Q-folder" => {
            let name = b.unknown.iter().find_map(|u| u.split_once(" 폴더").map(|(n, _)| n.trim().to_string())).filter(|n| !n.is_empty())?;
            let to = a.subject.filter(|s| s.kind == "folder").and_then(|s| s.name)?;
            Some((true, name, to))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strict_lines_only_and_garbage_is_ignored() {
        let d = parse_body("머리말\n- 「정리해줘」 = 요약한다\n- 「회의」 폴더 = 회의록\n- 정리 = 요약\n- 「」 = 요약한다\n- 「고쳐」 = 없는동사\n아무 메모");
        assert_eq!(d.verbs.get("정리해줘").map(String::as_str), Some("summarize"));
        assert_eq!(d.folders.get("회의").map(String::as_str), Some("회의록"));
        assert_eq!(d.verbs.len(), 1, "꼴이 아닌 줄·없는 동사는 무시");
        assert!(d.said_verb("회의록 폴더에 새로 온 노트를 정리해줘", "summarize"));
        assert!(!d.said_verb("회의록 폴더를 정리해", "summarize"), "정확히 같은 낱말만");
    }

    #[test]
    fn derive_reads_the_answer_from_before_and_after_lines() {
        let f: Vec<String> = ["회의록", "기록"].map(String::from).to_vec();
        assert_eq!(
            derive("Q-verb", "회의록 폴더에 새로 온 노트를 정리해줘", "회의록 폴더에 새로 온 노트를 요약해 기록 폴더에 둔다", &f, &[]),
            Some((false, "정리해줘".into(), "summarize".into()))
        );
        assert_eq!(derive("Q-folder", "회의 폴더를 요약해 기록 폴더에 둔다", "회의록 폴더를 요약해 기록 폴더에 둔다", &f, &[]), Some((true, "회의".into(), "회의록".into())));
        assert_eq!(derive("Q-dest", "a", "b", &f, &[]), None, "둘 곳은 기억하지 않는다");
    }
}
