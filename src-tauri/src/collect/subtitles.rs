//! Manual YouTube RSS enrichment. The original note and collect_seen are never replaced.
use crate::error::{db as dberr, AppError, AppResult};
use crate::repo::{folders, fts, knowledge, notes, sections};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::Serialize;

pub(super) const NOTICE: &str = "- (건너뜀) 자막을 가져오지 못해 영상 설명으로 대신 저장했습니다";

pub(super) fn mark_failure(item: &mut super::CollectedItem, failure: Failure) {
    item.subtitle_failure = Some(failure);
    let budget = super::ITEM_BODY_MAX_CHARS - NOTICE.chars().count() - 2;
    item.body_md = item.body_md.trim().chars().take(budget).collect();
    if !item.body_md.is_empty() {
        item.body_md.push_str("\n\n");
    }
    item.body_md.push_str(NOTICE);
}

pub(super) fn defer(mut items: Vec<super::CollectedItem>) -> Vec<super::CollectedItem> {
    for item in &mut items {
        if item
            .source_url
            .as_deref()
            .is_some_and(super::is_youtube_url)
        {
            mark_failure(item, Failure::Temporary);
        }
    }
    items
}

#[derive(Debug, Clone, Copy)]
pub(crate) enum Failure {
    Unavailable,
    MissingTool,
    Temporary,
}

impl Failure {
    pub(super) fn classify(error: &AppError) -> Self {
        match error {
            AppError::Validation(s) if s == "no subtitles found for video" => Self::Unavailable,
            AppError::Io(s) if s.starts_with("yt-dlp is not installed") => Self::MissingTool,
            _ => Self::Temporary,
        }
    }

    pub(super) fn code(self) -> &'static str {
        match self {
            Self::Unavailable => "unavailable",
            Self::MissingTool => "missing_tool",
            Self::Temporary => "temporary",
        }
    }
}

fn valid_id(id: &str) -> bool {
    id.len() == 11
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

pub(super) fn video_id(url: &str) -> Option<String> {
    if !super::is_youtube_url(url) {
        return None;
    }
    let parsed = reqwest::Url::parse(url).ok()?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return None;
    }
    let id = if parsed.host_str()? == "youtu.be" {
        parsed.path().strip_prefix('/')?.to_owned()
    } else {
        let mut values = parsed.query_pairs().filter(|(k, _)| k == "v");
        let id = values.next()?.1.into_owned();
        if values.next().is_some() {
            return None;
        }
        id
    };
    valid_id(&id).then_some(id)
}

pub(super) fn record(
    tx: &Transaction<'_>,
    note: &str,
    source: &str,
    video: &str,
    failure: Failure,
) -> AppResult<()> {
    tx.execute(
        "INSERT OR IGNORE INTO collect_subtitles(note_id, automation_id, video_id, status) VALUES (?1, ?2, ?3, ?4)",
        params![note, source, video, failure.code()],
    ).map_err(dberr)?;
    Ok(())
}

/// Only exact legacy fallback footers backed by the same citation, feed and seen identity.
/// No network access and no changes to note content during migration.
pub(crate) fn backfill(tx: &Transaction<'_>) -> AppResult<()> {
    let mut stmt = tx
        .prepare(
            "SELECT DISTINCT n.id, a.id, c.resource FROM notes n
         JOIN automations a ON a.id=n.origin_source_id AND a.kind='fetch_rss'
         JOIN note_citations c ON c.note_id=n.id
         JOIN sections s ON s.note_id=n.id AND s.position=0
         WHERE n.collected_at IS NOT NULL AND instr(s.body_md, ?1)>0
           AND substr(s.body_md, -length(?1 || c.resource || ')')) = ?1 || c.resource || ')'
           AND (SELECT count(*) FROM note_citations WHERE note_id=n.id)=1",
        )
        .map_err(dberr)?;
    let mut rows = stmt
        .query([format!("{NOTICE}\n\n---\n[출처](")])
        .map_err(dberr)?;
    while let Some(row) = rows.next().map_err(dberr)? {
        let (note, source, url): (String, String, String) = (
            row.get(0).map_err(dberr)?,
            row.get(1).map_err(dberr)?,
            row.get(2).map_err(dberr)?,
        );
        let Some(video) = video_id(&url) else {
            continue;
        };
        if crate::repo::collect::is_seen(tx, &source, &format!("yt:video:{video}"))?
            || crate::repo::collect::is_seen(tx, &source, &url)?
        {
            record(tx, &note, &source, &video, Failure::Temporary)?;
        }
    }
    Ok(())
}

#[derive(Serialize)]
pub struct PendingSubtitle {
    pub note_id: String,
    pub title: String,
    pub video_id: String,
    pub status: String,
}

const TARGET: &str = "FROM collect_subtitles t
    JOIN notes n ON n.id=t.note_id AND n.origin_source_id=t.automation_id
    JOIN folders f ON f.id=n.folder_id
    JOIN automations a ON a.id=t.automation_id AND a.workspace_id=f.workspace_id AND a.kind='fetch_rss'
    WHERE f.workspace_id=?1 AND n.deleted_at IS NULL AND n.archived_at IS NULL AND n.content_locked=0";

pub(crate) fn pending(conn: &Connection, ws: &str) -> AppResult<Vec<PendingSubtitle>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT n.id, n.title, t.video_id, t.status {TARGET} AND t.status!='added' ORDER BY n.collected_at DESC"
    )).map_err(dberr)?;
    let rows = stmt
        .query_map([ws], |r| {
            Ok(PendingSubtitle {
                note_id: r.get(0)?,
                title: r.get(1)?,
                video_id: r.get(2)?,
                status: r.get(3)?,
            })
        })
        .map_err(dberr)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(dberr)
}

pub(crate) fn needs_retry(conn: &Connection, note: &str, video: &str) -> AppResult<bool> {
    if !valid_id(video) {
        return Err(AppError::Validation("invalid video id".into()));
    }
    let ws = folders::active_workspace_id(conn)?;
    conn.query_row(
        &format!("SELECT t.status!='added' {TARGET} AND n.id=?2 AND t.video_id=?3"),
        params![ws, note, video],
        |r| r.get(0),
    )
    .optional()
    .map_err(dberr)?
    .ok_or_else(|| AppError::Conflict("subtitle target no longer available".into()))
}

pub(crate) fn finish(
    conn: &mut Connection,
    note: &str,
    video: &str,
    result: AppResult<String>,
) -> AppResult<&'static str> {
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(dberr)?;
    // The user could switch notebooks, lock/delete the note, or finish another retry during fetch.
    if !needs_retry(&tx, note, video)? {
        return Ok("already_added");
    }
    let status = match result {
        Err(error) => Failure::classify(&error).code(),
        Ok(text) => {
            let body = crate::util::strip_invisible(&text);
            if body.trim().is_empty() {
                Failure::Unavailable.code()
            } else {
                sections::insert_section_tx(
                    &tx,
                    note,
                    Some("YouTube".into()),
                    body.chars().take(super::ITEM_BODY_MAX_CHARS).collect(),
                    "text".into(),
                    None,
                )?;
                notes::mark_tainted(&tx, note, "collected")?;
                knowledge::note_written(
                    &tx,
                    note,
                    knowledge::Writer::Process(knowledge::COLLECT),
                    &crate::util::now_iso(),
                )?;
                fts::fts_upsert(&tx, note)?;
                "added"
            }
        }
    };
    tx.execute(
        "UPDATE collect_subtitles SET status=?1 WHERE note_id=?2",
        params![status, note],
    )
    .map_err(dberr)?;
    tx.commit().map_err(dberr)?;
    Ok(status)
}
