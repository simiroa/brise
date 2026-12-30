// repo::transfer::import — 번들 가져오기(4개 독립 모드). R4에서 디렉터리 모듈로 분리:
// mod.rs(진입점 import_bundle + mode enum 파싱 + insert_all/copy_attachments 등 공유 glue),
// replace_merge.rs(replace+merge 알고리즘), add_notebook.rs(remap_bundle_ids 기반 신규 노트북
// 추가), hash_merge.rs(콘텐츠 해시 병합). 외부에는 기존과 동일하게 `import_bundle`/`ImportResult`
// 만 노출된다(transfer::mod.rs의 재수출 경로 불변).
use crate::db::{self, migrations};
use crate::error::{db as dberr, io, AppError, AppResult};
use crate::repo::fts;
use crate::util::{new_id, now_iso};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::Path;

use super::bundle::{
    AttachmentRow, Bundle, CalendarMarkHideRow, FolderRow, KvRow, NoteDateRow, NoteRegionRow, NoteRelatedExclusionRow, NoteRow, NoteTagRow,
    KnowledgeRows, NotebookContextRow, RoutineCompletionRow, SectionRoleRow, SectionRow, SourceRow, SpaceItemRow, SpaceRow, TagRow, TimelineRoutineRow,
    WorkspaceSettingRow,
};

mod add_notebook;
mod extras;
mod hash_merge;
mod replace_merge;

/// 번들의 노트별 자식 행을 note_id 기준으로 한 번만 묶어 둔다(원래 슬라이스·position 순서 유지).
/// 노트마다 전체 목록을 훑던 O(N²) 병합·추가 경로를 O(N) 으로 내린다.
pub(super) struct IndexedNoteChildren<'a> {
    sections: HashMap<&'a str, Vec<&'a SectionRow>>,
    sources: HashMap<&'a str, Vec<&'a SourceRow>>,
    attachments: HashMap<&'a str, Vec<&'a AttachmentRow>>,
    note_regions: HashMap<&'a str, Vec<&'a NoteRegionRow>>,
    note_dates: HashMap<&'a str, Vec<&'a NoteDateRow>>,
    note_tags: HashMap<&'a str, Vec<&'a NoteTagRow>>,
    routine_completions: HashMap<&'a str, Vec<&'a RoutineCompletionRow>>,
}

pub(super) fn group_by<'a, T>(rows: &'a [T], key: impl Fn(&T) -> &str) -> HashMap<&'a str, Vec<&'a T>> {
    let mut map: HashMap<&'a str, Vec<&'a T>> = HashMap::new();
    for r in rows {
        map.entry(key(r)).or_default().push(r);
    }
    map
}

fn slice_of<'m, 'a, T>(map: &'m HashMap<&'a str, Vec<&'a T>>, id: &str) -> &'m [&'a T] {
    map.get(id).map_or(&[], Vec::as_slice)
}

impl<'a> IndexedNoteChildren<'a> {
    pub(super) fn from_bundle(b: &'a Bundle) -> Self {
        Self::from_slices(
            &b.sections,
            &b.sources,
            &b.attachments,
            &b.note_regions,
            &b.note_dates,
            &b.note_tags,
            &b.routine_completions,
        )
    }

    pub(super) fn from_slices(
        sections: &'a [SectionRow],
        sources: &'a [SourceRow],
        attachments: &'a [AttachmentRow],
        note_regions: &'a [NoteRegionRow],
        note_dates: &'a [NoteDateRow],
        note_tags: &'a [NoteTagRow],
        routine_completions: &'a [RoutineCompletionRow],
    ) -> Self {
        Self {
            sections: group_by(sections, |r| r.note_id.as_str()),
            sources: group_by(sources, |r| r.note_id.as_str()),
            attachments: group_by(attachments, |r| r.note_id.as_str()),
            note_regions: group_by(note_regions, |r| r.note_id.as_str()),
            note_dates: group_by(note_dates, |r| r.note_id.as_str()),
            note_tags: group_by(note_tags, |r| r.note_id.as_str()),
            routine_completions: group_by(routine_completions, |r| r.note_id.as_str()),
        }
    }

    pub(super) fn sections(&self, note_id: &str) -> &[&'a SectionRow] {
        slice_of(&self.sections, note_id)
    }
    pub(super) fn sources(&self, note_id: &str) -> &[&'a SourceRow] {
        slice_of(&self.sources, note_id)
    }
    pub(super) fn attachments(&self, note_id: &str) -> &[&'a AttachmentRow] {
        slice_of(&self.attachments, note_id)
    }
    pub(super) fn note_regions(&self, note_id: &str) -> &[&'a NoteRegionRow] {
        slice_of(&self.note_regions, note_id)
    }
    pub(super) fn note_dates(&self, note_id: &str) -> &[&'a NoteDateRow] {
        slice_of(&self.note_dates, note_id)
    }
    pub(super) fn note_tags(&self, note_id: &str) -> &[&'a NoteTagRow] {
        slice_of(&self.note_tags, note_id)
    }
    pub(super) fn routine_completions(&self, note_id: &str) -> &[&'a RoutineCompletionRow] {
        slice_of(&self.routine_completions, note_id)
    }
}

#[derive(Debug, Serialize)]
pub struct ImportResult {
    pub imported_notes: i64,
    pub skipped: i64,
    /// `replace` 만 채운다 — 지우기 전에 찍은 안전 스냅샷(db::snapshot_backup) 경로.
    /// 설정 창이 복원·초기화와 같은 "스냅샷을 저장했습니다" 대화상자로 보여 준다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_path: Option<String>,
}

/// mode: &str 를 한 번만 파싱한 내부 enum — 외부 커맨드 시그니처(mode: &str)는 그대로 두고
/// (specs/commands 계약 불변), 진입점 안쪽에서만 stringly dispatch를 걷어낸다.
enum Mode {
    Merge,
    Replace,
    AddNotebook,
    HashMerge,
}

impl Mode {
    fn parse(s: &str) -> AppResult<Self> {
        match s {
            "merge" => Ok(Mode::Merge),
            "replace" => Ok(Mode::Replace),
            "add_notebook" => Ok(Mode::AddNotebook),
            "hash_merge" => Ok(Mode::HashMerge),
            _ => Err(AppError::Validation(format!("unknown mode: {s}"))),
        }
    }
}

/// Import a `brise-bundle.json` (+ sibling `attachments/`).
///
/// Modes:
/// - `merge` — keep existing rows; skip notes whose id already exists (legacy id-based).
/// - `replace` — wipe DB and rebuild from the bundle.
/// - `add_notebook` — remap **all** notebook/folder/note ids to new ids so the bundle lands as
///   one (or more) brand-new notebook(s) with zero collision risk. Same bundle twice = two
///   notebooks (integrity-first).
/// - `hash_merge` — merge into an existing notebook (`target_workspace_id`) by content hash
///   (title + ordered section bodies). Same hash → skip. Different hash → add as a new note
///   unless `update_existing` is true (then same-title notes are updated in place).
pub fn import_bundle(
    conn: &mut Connection,
    data_dir: &Path,
    bundle_path: &Path,
    mode: &str,
    target_workspace_id: Option<&str>,
    update_existing: bool,
) -> AppResult<ImportResult> {
    let parsed_mode = Mode::parse(mode)?;
    let raw = std::fs::read_to_string(bundle_path).map_err(io)?;
    let mut bundle: Bundle = serde_json::from_str(&raw)
        .map_err(|e| AppError::Validation(format!("bundle schema mismatch: {e}")))?;
    // 하위 폴더: 번들 안의 중첩 위반(부모 없음·깊이 2·다른 노트북·자기 자신)은 가져오기를 멈추지 않고 최상위로 들인다.
    let dropped = crate::repo::transfer::bundle::sanitize_nesting(&mut bundle.folders);
    if dropped > 0 {
        crate::diag::warn("import", "bundle_nesting_dropped", format!("{dropped} subfolder link(s) in the bundle were invalid — those folders were imported at top level"));
    }

    // 버전 게이트 — backup_restore(repo/transfer/backup.rs)와 동일 원칙: 번들이 이 앱보다 새
    // 스키마에서 만들어졌으면 fail-closed 거부한다. 반드시 mode 분기(merge/replace) 이전, 즉
    // replace 의 snapshot_backup/wipe 를 포함한 어떤 파괴적 단계보다도 먼저 — 그래야 거부된
    // import 가 기존 DB 를 조금도 건드리지 않는다. 같거나 오래된 버전은 허용(구버전 번들은
    // insert_all 이 현재 스키마 컬럼 그대로 넣고, 없는 신규 컬럼은 NoteRow 등의 #[serde(default)]
    // 가 메꾼다). 메시지는 프론트 Toast(components/Toast.tsx)가 지금 AppError.message 를 그대로
    // 보여주므로(번역 레이어 없음) 그 자체로 사람이 읽을 수 있게 쓴다 — i18n/{en,ko,fr}.json 의
    // settings.import_version_newer 에 번역문을 함께 남겨뒀다(DataManagementSection.tsx 가 이
    // 에러를 감지해 그 키로 옮겨붙이는 배선은 이 변경 범위 밖 — 그 파일은 다른 에이전트 소유).
    let cur = migrations::current_version(conn)?;
    if bundle.version > cur {
        return Err(AppError::Validation(format!(
            "This bundle requires a newer version of Brise (bundle schema {}, this app supports {}). Update Brise, then try importing again.",
            bundle.version, cur
        )));
    }
    for a in &bundle.attachments {
        if let Some(rel) = &a.rel_path {
            crate::repo::paths::safe_rel(rel)?;
        }
    }
    // Space image source_id is an attachments/-relative path. Fail-closed on escape
    // the same way note attachments do — a missing file is fine (broken-image
    // tombstone) but a path that walks out of attachments/ is not.
    for i in &bundle.space_items {
        if i.kind == "image" {
            if let Some(rel) = &i.source_id {
                crate::repo::paths::safe_rel(rel)?;
            }
        }
    }

    let bundle_dir = bundle_path.parent().unwrap_or(Path::new("."));
    let bundle_att = bundle_dir.join("attachments");
    let data_att = db::attachments_dir(data_dir);

    match parsed_mode {
        Mode::AddNotebook => add_notebook::import_add_notebook(conn, data_dir, &bundle, &bundle_att, &data_att),
        Mode::HashMerge => {
            let target = target_workspace_id.ok_or_else(|| {
                AppError::Validation(
                    "hash_merge requires target_workspace_id (the notebook to merge into)".into(),
                )
            })?;
            hash_merge::import_hash_merge(
                conn,
                data_dir,
                &bundle,
                &bundle_att,
                &data_att,
                target,
                update_existing,
            )
        }
        Mode::Replace => replace_merge::import_replace(conn, data_dir, &bundle, &bundle_att, &data_att),
        Mode::Merge => replace_merge::import_merge(conn, data_dir, bundle, &bundle_att, &data_att),
    }
}

// ── add_notebook / hash_merge 공용: 태그 이름-머지 (두 알고리즘 모두 사용) ─────────────
/// Resolve each bundle tag to an existing (name match, COLLATE NOCASE) or freshly-created id.
/// Returns map: bundle_tag_id → local_tag_id. Does **not** insert yet — caller inserts after
/// building the remapped bundle (so OR IGNORE / INSERT order stays under one transaction).
fn plan_tag_merge(
    tx: &rusqlite::Transaction,
    tags: &[TagRow],
) -> AppResult<HashMap<String, String>> {
    let mut tag_id_map: HashMap<String, String> = HashMap::new();
    // Within the bundle, collapse same-name tags onto the first id we saw.
    let mut name_to_local: HashMap<String, String> = HashMap::new();
    for t in tags {
        let key = t.name.to_lowercase();
        if let Some(local) = name_to_local.get(&key) {
            tag_id_map.insert(t.id.clone(), local.clone());
            continue;
        }
        let existing: Option<String> = tx
            .query_row(
                "SELECT id FROM tags WHERE name = ?1 COLLATE NOCASE",
                [&t.name],
                |r| r.get(0),
            )
            .optional()
            .map_err(dberr)?;
        let local_id = existing.unwrap_or_else(new_id);
        name_to_local.insert(key, local_id.clone());
        tag_id_map.insert(t.id.clone(), local_id);
    }
    Ok(tag_id_map)
}

fn insert_tags_from_map(
    tx: &rusqlite::Transaction,
    tags: &[TagRow],
    tag_id_map: &HashMap<String, String>,
) -> AppResult<()> {
    let mut seen: HashSet<String> = HashSet::new();
    for t in tags {
        let Some(local_id) = tag_id_map.get(&t.id) else {
            continue;
        };
        if !seen.insert(local_id.clone()) {
            continue;
        }
        // Skip if already present under that id (name-merge hit an existing row).
        let exists: bool = tx
            .query_row("SELECT 1 FROM tags WHERE id=?1", [local_id], |_| Ok(true))
            .ok()
            .unwrap_or(false);
        if exists {
            continue;
        }
        tx.execute(
            "INSERT OR IGNORE INTO tags(id, name) VALUES (?1,?2)",
            params![local_id, t.name],
        )
        .map_err(dberr)?;
    }
    Ok(())
}


/// add_notebook/hash_merge 의 첨부 복사를 DB 커밋 **전에** 끝내는 스테이징(10-23 감사 S-5). 복사는 실패 확률이 높은
/// IO 라, 예전처럼 커밋 뒤에 하면 디스크 부족 한 번에 행만 있고 파일은 없는 반쪽 가져오기가 남았다. 이 순서면 복사
/// 실패 시 트랜잭션이 함께 롤백된다. 실제 첨부 폴더의 형제에 두어 올리기(`publish`)는 같은 볼륨의 rename 이다.
/// ponytail: 복사 동안 쓰기 트랜잭션이 열려 있다. 대상 목록이 트랜잭션 안에서야 정해져서다. 별도 연결의 쓰기는
/// busy_timeout(5초)에 걸릴 수 있다 — 큰 가져오기에서 문제가 되면 대상 목록 계산을 트랜잭션 앞으로 뺀다.
pub(crate) struct StagedAttachments {
    dir: std::path::PathBuf,
    live: std::path::PathBuf,
    /// 커밋 뒤 올리기가 실패했으면 스테이징이 파일의 유일한 사본이라 지우지 않는다.
    keep: bool,
}

impl StagedAttachments {
    pub(crate) fn new(data_dir: &Path, data_att: &Path) -> AppResult<Self> {
        let name = format!("attachments.incoming-{}", new_id());
        let dir = super::swap::sibling_of(data_att, data_dir, &name);
        std::fs::create_dir_all(&dir).map_err(io)?;
        Ok(Self { dir, live: data_att.to_path_buf(), keep: false })
    }

    /// `from` 의 파일을 스테이징으로 복사한다. 원본과 최종 위치가 같은 파일(노트북 복제의 평평한 옛 경로)은 건너뛴다.
    pub(crate) fn stage(&self, pairs: &[(String, String)], from: &Path) -> AppResult<()> {
        let mut todo = Vec::with_capacity(pairs.len());
        for (src, dst) in pairs {
            let same = from.join(crate::repo::paths::safe_rel(src)?) == self.live.join(crate::repo::paths::safe_rel(dst)?);
            if !same {
                todo.push((src.clone(), dst.clone()));
            }
        }
        copy_attachments_remapped(&todo, from, &self.dir)
    }

    /// 커밋 뒤에 부른다. 스테이징의 파일을 실제 첨부 폴더로 옮긴다.
    pub(crate) fn publish(mut self) -> AppResult<()> {
        let result = (|| {
            let mut stack = vec![self.dir.clone()];
            while let Some(dir) = stack.pop() {
                for entry in std::fs::read_dir(&dir).map_err(io)? {
                    let path = entry.map_err(io)?.path();
                    if path.is_dir() {
                        stack.push(path);
                        continue;
                    }
                    let rel = path.strip_prefix(&self.dir).map_err(|e| AppError::Validation(e.to_string()))?;
                    let dest = self.live.join(rel);
                    if let Some(parent) = dest.parent() {
                        std::fs::create_dir_all(parent).map_err(io)?;
                    }
                    std::fs::rename(&path, &dest).map_err(io)?;
                }
            }
            Ok(())
        })();
        if let Err(e) = &result {
            self.keep = true;
            crate::diag::error("import", "attachment_publish_failed", format!("{e}"));
        }
        result
    }
}

impl Drop for StagedAttachments {
    fn drop(&mut self) {
        if !self.keep {
            if let Err(e) = std::fs::remove_dir_all(&self.dir) {
                crate::diag::warn("import", "attachment_staging_cleanup_failed", format!("{e}"));
            }
        }
    }
}

// ── replace_merge / add_notebook / hash_merge 공용 삽입 헬퍼 ──────────────────────
/// replace/merge 전용: 이 두 모드는 note id 를 그대로 보존하므로 rel_path 는 번들 안 경로와
/// 저장 대상 경로가 항상 동일하다. 실제 복사는 copy_attachments_remapped 로 위임.
pub(crate) fn copy_attachments(atts: &[AttachmentRow], from: &Path, to: &Path) -> AppResult<()> {
    let pairs: Vec<(String, String)> = atts
        .iter()
        .filter_map(|a| a.rel_path.clone().map(|rp| (rp.clone(), rp)))
        .collect();
    copy_attachments_remapped(&pairs, from, to)
}

/// add_notebook/hash_merge 전용: 이 두 모드는 가져온 노트에 새 note_id 를 발급하지만, 번들 안
/// 첨부 파일은 여전히 옛 note_id 로 된 디렉토리(`{old_note_id}/file.png`)에 있다. 소스 경로
/// (번들 기준, 옛 id)와 대상 경로(DB 에 실제로 쓰인 rel_path, 새 id)가 갈라지므로 쌍으로 받는다
/// — pairs 는 (원본 rel_path, remap_attachment_rel_path 를 거친 새 rel_path).
pub(crate) fn copy_attachments_remapped(
    pairs: &[(String, String)],
    from: &Path,
    to: &Path,
) -> AppResult<()> {
    for (src_rel, dst_rel) in pairs {
        let safe_src = crate::repo::paths::safe_rel(src_rel)?;
        let src = from.join(&safe_src);
        if src.exists() {
            let safe_dst = crate::repo::paths::safe_rel(dst_rel)?;
            let dst = to.join(&safe_dst);
            // 노트북 복제(duplicate_notebook)는 데이터 폴더가 곧 번들 폴더라, 노트 id 로 시작하지 않는
            // 예전 평평한 경로(`file.txt`)는 원본과 대상이 같은 파일이다 — 자기 자신 위로 복사하면
            // Windows 가 os error 32 로 막는다. 그 파일은 두 노트북이 함께 쓴다(ponytail: 한쪽이 지우면
            // 다른 쪽도 잃는다 — 평평한 경로는 옛 픽스처류라 드묾).
            if src == dst {
                continue;
            }
            if let Some(parent) = dst.parent() {
                std::fs::create_dir_all(parent).map_err(io)?;
            }
            std::fs::copy(&src, &dst).map_err(io)?;
        }
    }
    Ok(())
}

/// add_notebook/hash_merge 공유: 노트가 새 id 를 받을 때 첨부 rel_path 의 선두 세그먼트
/// (`{old_note_id}/...`)를 새 id 로 다시 쓴다. 첫 세그먼트가 old_note_id 와 다르면(맨 파일명만
/// 있는 예전 픽스처류 `file.txt`) 손대지 않고 그대로 둔다 — merge/replace 는 note id 를 보존해
/// 이 함수를 호출조차 하지 않는다.
pub(crate) fn copy_space_images(items: &[SpaceItemRow], from: &Path, to: &Path) -> AppResult<()> {
    copy_attachments_remapped(
        &crate::repo::canvas_page_image::identity_copy_pairs(items),
        from,
        to,
    )
}

/// Remap kind='note' via note ids and kind='image' via space ids. Unmapped keys stay
/// (tombstone card / broken image) — never drop the row.
pub(crate) fn remap_space_item_source_id(
    kind: &str,
    source_id: Option<String>,
    note_map: &HashMap<String, String>,
    space_map: &HashMap<String, String>,
) -> Option<String> {
    match kind {
        "note" => source_id.map(|sid| note_map.get(&sid).cloned().unwrap_or(sid)),
        "image" => source_id.map(|sid| crate::repo::canvas_page_image::remap_source_id(&sid, space_map)),
        _ => source_id,
    }
}

pub(crate) fn remap_attachment_rel_path(rel_path: &str, old_note_id: &str, new_note_id: &str) -> String {
    match rel_path.split_once('/') {
        Some((first, rest)) if first == old_note_id => format!("{new_note_id}/{rest}"),
        _ => rel_path.to_string(),
    }
}

/// kind='chart' 첨부의 url 은 `"<section_id>#<chart_id>"` 다(repo/attachments::add_chart_ref).
/// 가져오기가 섹션 id 를 새로 발급하면(add_notebook 의 section_map, hash_merge 의 새 노트 분기)
/// 앞부분도 같이 옮겨야 프리뷰가 "원본 없음"이 아니라 차트를 그린다. 맵에 없는 섹션(번들 밖)은
/// 그대로 둔다 — internal url 의 `note_map.get(u).unwrap_or(u)` 와 같은 규칙.
pub(crate) fn remap_chart_url(url: &str, section_map: &HashMap<String, String>) -> String {
    match url.split_once('#') {
        Some((sec, chart)) => match section_map.get(sec) {
            Some(new_sec) => format!("{new_sec}#{chart}"),
            None => url.to_string(),
        },
        None => url.to_string(),
    }
}

/// 본문 속 인라인 이미지 경로를 새 첨부 경로로 다시 쓴다. 에디터는 이미지를
/// `![alt]({note_id}/{stored_name}){width=…}`(옛 본문은 `<img data-rel-path="…">`)로 저장한다 — 첨부의
/// rel_path 를 **글자 그대로** 적는다(src/components/editor/imageExtension.ts). add_notebook 은 첨부
/// 행과 파일을 새 note_id 디렉토리로 옮기는데(remap_attachment_rel_path) 본문의 같은 문자열은 그대로
/// 두고 있었다: 복제본의 이미지는 **원본 노트의 파일**을 가리켜 원본을 비우는 순간 깨지고, 다른
/// 기기로 가져온 노트북은 그 디렉토리가 아예 없어 처음부터 깨진 이미지였다(2026-09-20, 스냅샷
/// 복제 검토 중 발견).
///
/// `rel_map` = 옛 rel_path → 새 rel_path, **이번 번들의 첨부 행에서만** 만든다. note_id 접두어를
/// 통째로 바꾸지 않고 rel_path 전체 문자열만 짚는 이유: stored_name 은 `{8자 id}-{정규화된 이름}`
/// 이라(attachments::normalize_stored_name — 공백·괄호 없음) 마크다운에서 인코딩 없이 그대로 나오고,
/// 실제로 옮겨진 파일만 정확히 고치므로 본문의 다른 글자를 건드릴 일이 없다.
fn is_ref_id_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'-' || b == b'_'
}

pub(crate) fn rewrite_attachment_rel_paths(text: &str, rel_map: &HashMap<String, String>) -> String {
    if rel_map.is_empty() || (!text.contains("att:") && !text.contains('/')) {
        return text.to_string();
    }
    // `<옛 노트 id>/<파일>` 은 앞뒤에 무엇이 붙어 있든(`=`·`|`·`&quot;`·`\\"`·`./`) 찾는다 — 구분 글자로 자르면 그런 자리의 그림이 조용히 끊긴다.
    // 폴더별로 묶어 두고 '/' 자리에서 그 폴더의 파일 이름만 대 본다(긴 이름 먼저) — 전체 첨부 수와 무관하다.
    let mut by_dir: HashMap<&str, Vec<(&str, &str)>> = HashMap::new();
    for (old, new) in rel_map {
        if let Some((dir, file)) = old.split_once('/') {
            by_dir.entry(dir).or_default().push((file, new));
        }
    }
    by_dir.values_mut().for_each(|v| v.sort_by_key(|(f, _)| std::cmp::Reverse(f.len())));
    let mut dir_lens: Vec<usize> = by_dir.keys().map(|d| d.len()).collect();
    dir_lens.sort_unstable();
    dir_lens.dedup();

    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut done = 0; // 여기까지 out 에 옮겼다
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i..].starts_with(b"att:") {
            let end = i + 4 + bytes[i + 4..].iter().take_while(|b| is_ref_id_byte(**b)).count();
            if let Some(new) = rel_map.get(&text[i..end]) {
                out.push_str(&text[done..i]);
                out.push_str(new);
                done = end;
            }
            i = end;
        } else if bytes[i] == b'/' {
            let hit = dir_lens.iter().rev().find_map(|&n| {
                let start = i.checked_sub(n).filter(|s| *s >= done)?;
                let rest = &text[i + 1..];
                let (file, new) = by_dir.get(text.get(start..i)?)?.iter().find(|(f, _)| rest.starts_with(f))?;
                Some((start, i + 1 + file.len(), *new))
            });
            if let Some((start, end, new)) = hit {
                out.push_str(&text[done..start]);
                out.push_str(new);
                done = end;
                i = end;
            } else {
                i += 1;
            }
        } else {
            i += 1;
        }
    }
    out.push_str(&text[done..]);
    out
}

#[cfg(test)]
mod rel_path_rewrite_tests {
    use super::*;

    #[test]
    fn finds_paths_whatever_surrounds_them_and_leaves_lookalikes() {
        let m: HashMap<String, String> = [("old-1/ab-사진.png", "new-1/ab-사진.png"), ("old-1/ab-사진.png.jpg", "new-1/ab-사진.png.jpg"), ("att:x1", "att:y1")]
            .into_iter()
            .map(|(a, b)| (a.to_string(), b.to_string()))
            .collect();
        for (a, z) in [("![가](", ")"), ("<img src=\"", "\">"), ("{\\\"rel\\\":\\\"", "\\\"}"), ("url(&quot;", "&quot;)"), ("src=", " alt"), ("한글", "|300"), ("./", "."), ("attachments/", "\n")] {
            assert_eq!(rewrite_attachment_rel_paths(&format!("{a}old-1/ab-사진.png{z}"), &m), format!("{a}new-1/ab-사진.png{z}"), "{a}…{z}");
        }
        assert_eq!(rewrite_attachment_rel_paths("(old-1/ab-사진.png.jpg)(old-1/ab-사진.png)", &m), "(new-1/ab-사진.png.jpg)(new-1/ab-사진.png)");
        assert_eq!(rewrite_attachment_rel_paths("att:x1 att:x12 old-1/다른.png a/b", &m), "att:y1 att:x12 old-1/다른.png a/b");
    }
}

/// `note://<old>` 위키링크를 새 id 로 다시 쓴다(자유 텍스트 안의 링크 문법 — 구조화 JSON 필드
/// remap 은 다른 문제라 extras.rs::remap_pet_message_meta_note_ids 가 따로 담당한다, 그쪽 주석
/// 참고). add_notebook::remap_bundle_ids 의 섹션 본문(body_md)과 extras::remap_notebook_extras 의
/// 펫 대화 원문(pet_messages.text) 이 공유한다 — 펫 채팅창은 TipTap 에디터가 아니라 일반 텍스트
/// 입력이라 앱이 note:// 링크를 직접 넣지는 않지만, 노트 본문에서 복사해 붙여넣으면 그대로
/// 들어올 수 있어 같은 규칙을 방어적으로 적용한다.
pub(crate) fn rewrite_note_links(text: &str, note_map: &HashMap<String, String>) -> String {
    if note_map.is_empty() || !text.contains("note://") {
        return text.to_string();
    }
    const PREFIX: &str = "note://";
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(pos) = rest.find(PREFIX) {
        out.push_str(&rest[..pos + PREFIX.len()]);
        let after = &rest[pos + PREFIX.len()..];
        let id_len = after.bytes().take_while(|&b| is_ref_id_byte(b)).count();
        let old = &after[..id_len];
        if let Some(new) = note_map.get(old) {
            out.push_str(new);
        } else {
            out.push_str(old);
        }
        rest = &after[id_len..];
    }
    out.push_str(rest);
    out
}

/// 가져오기가 노트·섹션 id 와 첨부 경로를 새로 발급할 때 **섹션 본문 속 참조를 옮기는 유일한 관문**
/// (add_notebook::remap_sections · hash_merge · extras 스냅샷이 모두 이 함수를 부른다).
/// 경로마다 따로 구현했더니 빠진 곳이 생겼다 — 관계도 JSON 의 `link.noteId`(복제본이 원본 노트북의
/// 노트를 열었다)와 hash_merge 의 `note://`(병합한 노트끼리의 링크가 전부 끊김).
///
/// - 관계도(`diagram`): JSON 의 `link.{noteId, sectionId, attachmentRel}` 을 각 맵으로. 파싱이
///   안 되면 글처럼 문자열 치환만 한다.
/// - 그 밖(글 등): `note://<id>` 와 인라인 이미지 경로.
///
/// 맵에 없는 참조(번들 밖)는 그대로 둔다 — remap_chart_url 과 같은 규칙.
pub(crate) fn rewrite_section_refs(
    kind: &str,
    body: &str,
    note_map: &HashMap<String, String>,
    section_map: &HashMap<String, String>,
    rel_map: &HashMap<String, String>,
) -> String {
    if kind == "diagram" {
        if let Ok(mut v) = serde_json::from_str::<serde_json::Value>(body) {
            if remap_diagram_links(&mut v, note_map, section_map, rel_map) {
                return serde_json::to_string(&v).unwrap_or_else(|_| body.to_string());
            }
            return body.to_string();
        }
    }
    rewrite_attachment_rel_paths(&rewrite_note_links(body, note_map), rel_map)
}

/// JSON 어디에 있든 `"link": {noteId…}` 객체를 찾아 고친다(노드 모양이 바뀌어도 따라간다). 바뀐 게 있으면 true.
fn remap_diagram_links(
    v: &mut serde_json::Value,
    note_map: &HashMap<String, String>,
    section_map: &HashMap<String, String>,
    rel_map: &HashMap<String, String>,
) -> bool {
    use serde_json::Value;
    let mut changed = false;
    match v {
        Value::Array(a) => {
            for x in a {
                changed |= remap_diagram_links(x, note_map, section_map, rel_map);
            }
        }
        Value::Object(o) => {
            for (k, x) in o.iter_mut() {
                if k == "link" {
                    if let Value::Object(l) = x {
                        for (field, map) in [("noteId", note_map), ("sectionId", section_map), ("attachmentRel", rel_map)] {
                            if let Some(Value::String(s)) = l.get_mut(field) {
                                if let Some(new) = map.get(s.as_str()) {
                                    *s = new.clone();
                                    changed = true;
                                }
                            }
                        }
                        continue;
                    }
                }
                changed |= remap_diagram_links(x, note_map, section_map, rel_map);
            }
        }
        _ => {}
    }
    changed
}

/// 가져오기 후 정합성 보정: `internal` 첨부는 url 컬럼에 대상 note id 를 담는데, 부분/단일
/// export 로 만든 번들은 그 대상 노트가 번들에 포함되지 않은 채로 internal 링크만 들어올 수
/// 있다. export-all 은 전체 노트를 포함하므로 안전하지만, 부분 번들을 그대로 삽입하면 가져온
/// DB 안에 죽은 note id 를 가리키는 internal 링크가 남는다 (notes::delete 의 동일 문제와
/// 대칭). 삽입이 끝난 뒤 같은 트랜잭션 안에서 한 번에 정리한다.
/// G2(docs/SYNC.md): notes::purge 의 dangling-internal 정리와 동일한 모양 — CASCADE 가 아니라
/// 명시적 삭제이므로 지워지는 각 첨부 행을 직접 tombstone 한다.
pub(crate) fn prune_dangling_internal(tx: &rusqlite::Transaction) -> AppResult<()> {
    let dangling_ids: Vec<String> = {
        let mut stmt = tx
            .prepare("SELECT id FROM attachments WHERE kind='internal' AND url NOT IN (SELECT id FROM notes)")
            .map_err(dberr)?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(dberr)?;
        rows.collect::<Result<_, _>>().map_err(dberr)?
    };
    tx.execute(
        "DELETE FROM attachments WHERE kind='internal' AND url NOT IN (SELECT id FROM notes)",
        [],
    )
    .map_err(dberr)?;
    for id in &dangling_ids {
        crate::repo::tombstone::record_tombstone(tx, "attachments", id)?;
    }
    Ok(())
}

/// G2(docs/SYNC.md) 예외: 이 함수는 의도적으로 tombstone 을 남기지 않는다 — bundle replace-import
/// (import_bundle mode="replace")에서 이 전체 삭제 직후 항상 insert_all(번들 재삽입)이 뒤따른다.
/// (db_reset 은 2026-10-26 부터 이 함수를 쓰지 않는다 — 빈 DB 로 통째 스왑, reset.rs. 결과는 같다:
/// 새 DB 의 deleted_rows 는 비어 있다.) 즉 이 함수는 "행 하나를
/// 지운다"가 아니라 "로컬 상태 전체를 다른 스냅샷으로 교체한다"는 의미라, 지워지는 개별 행마다
/// tombstone 을 남기면 오히려 왜곡된다(예: replace-import는 새 번들의 행 id 들을 곧바로 다시
/// 살려내므로 "삭제됐다"는 신호 자체가 거짓이 된다). 로컬 전체 교체는 Phase 2 동기화 설계
/// 시점에 별도 전략(예: 풀싱크 폴백)으로 다뤄야 한다.
///
/// 같은 이유로 기존 deleted_rows 도 함께 비운다 — 복원된 스냅샷이 새 진실인데 복원 이전의
/// tombstone 이 살아남으면, 백업 이후에 지웠던 행을 복원으로 되살렸을 때 Phase 2 LWW 가
/// "삭제가 더 최신"으로 판정해 복원한 행을 다시 지우는 버그가 된다.
/// 이 설치본의 비밀 설정(AI 키·키 보관함·동기화 토큰 등) 읽기. 번들/백업에는 비밀이 실리지 않으므로
/// (export::is_secret_setting_key) 전체 교체 뒤에는 이 값이 통째로 사라진다 — 교체 전에 읽어 두었다가
/// `restore_secret_settings` 로 되돌린다. wipe 자체는 비밀을 보존하지 않는다(호출자가 고른다 — db_reset 은 이월하지 않는다).
pub(crate) fn read_secret_settings(conn: &Connection) -> AppResult<Vec<(String, String)>> {
    let mut stmt = conn.prepare("SELECT key, value FROM settings").map_err(dberr)?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(dberr)?;
    let mut out = Vec::new();
    for row in rows {
        let (k, v) = row.map_err(dberr)?;
        if super::export::is_secret_setting_key(&k) {
            out.push((k, v));
        }
    }
    Ok(out)
}

pub(crate) fn restore_secret_settings(conn: &Connection, secrets: &[(String, String)]) -> AppResult<()> {
    for (k, v) in secrets {
        conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES (?1, ?2)", rusqlite::params![k, v])
            .map_err(dberr)?;
    }
    Ok(())
}

pub(crate) fn wipe(tx: &rusqlite::Transaction) -> AppResult<()> {
    fts::clear_all(tx)?;
    for sql in [
        "DELETE FROM deleted_rows",
        "DELETE FROM routine_completions",
        "DELETE FROM space_items",
        "DELETE FROM spaces",
        "DELETE FROM note_related_exclusions",
        "DELETE FROM note_regions",
        "DELETE FROM note_dates",
        "DELETE FROM note_tags",
        "DELETE FROM attachments",
        "DELETE FROM sources",
        "DELETE FROM sections",
        "DELETE FROM notes",
        "DELETE FROM tags",
        "DELETE FROM folders",
        "DELETE FROM workspace_regions",
        "DELETE FROM workspace_eras",
        "DELETE FROM workspace_statuses",
        "DELETE FROM workspace_settings",
        "DELETE FROM timeline_routines",
        "DELETE FROM calendar_mark_hides",
        "DELETE FROM calendar_marks",
        "DELETE FROM calendar_sources",
        "DELETE FROM workspaces",
        "DELETE FROM settings",
    ] {
        tx.execute(sql, []).map_err(dberr)?;
    }
    Ok(())
}

/// 노트북 복제(PLAN-2026-09-19-notebook-settings §3) — 노트·설정·반복 일정·표시일까지 통째로, 새 id 로.
/// "노트북 내보내기 → 새 노트북으로 가져오기" 를 파일 없이 한 번에 한다: 같은 dump_workspace 와
/// add_notebook 경로를 타므로 id 재매핑·첨부 경로 재매핑·태그 병합 규칙이 가져오기와 똑같다. 첨부 원본은
/// 데이터 폴더 자신이 번들 폴더 역할을 한다(내보내기가 같은 상대 경로로 복사하는 구조라 그대로 맞는다).
/// ponytail: 배경 이미지 파일은 복사하지 않는다(아이콘만 옮긴다) — 필요하면 workspace_bg/{id}/ 를 복사.
///
/// 2026-09-20 오너 결정("펫 대화·수집 소스도 복제에 포함해줘"): pet_sessions/pet_messages/
/// collect_sources/collect_seen 도 함께 옮긴다. 이 넷은 Bundle(파일 번들 포맷)에는 절대 안 싣는다
/// (extras.rs 헤더 참고 — 내보낸 파일이 다른 사람에게 AI 대화 이력을 몰래 나르면 안 된다) —
/// duplicate_notebook 이 파일을 거치지 않는 유일한 add_notebook 경로라, extras 를 따로 읽어
/// add_notebook 과 **같은 트랜잭션** 안에서 넣는다(import_add_notebook_with_extras).
pub fn duplicate_notebook(
    conn: &mut Connection,
    data_dir: &Path,
    workspace_id: &str,
    new_name: &str,
) -> AppResult<String> {
    let new_name = new_name.trim();
    if new_name.is_empty() {
        return Err(AppError::Validation("workspace name is empty".into()));
    }
    let mut bundle = super::export::dump_workspace(conn, workspace_id)?;
    if let Some(ws) = bundle.workspaces.first_mut() {
        ws.name = new_name.to_string();
    }
    let data_att = db::attachments_dir(data_dir);
    let extras = extras::dump_notebook_extras(conn, workspace_id)?;
    let (new_id, _result) = add_notebook::import_add_notebook_with_extras(conn, data_dir, &bundle, &data_att, &data_att, &extras)?;
    conn.execute(
        "UPDATE workspaces SET icon = (SELECT icon FROM workspaces WHERE id=?1) WHERE id=?2",
        params![workspace_id, new_id],
    )
    .map_err(dberr)?;
    // 사본은 원본 바로 아래(2026-11-30 오너) — 그냥 두면 position NULL 이라 맨 뒤로 간다. 순서를 한 번 매겨
    // 고정하므로, 아직 한 번도 안 옮긴 노트북들도 지금 보이는 순서 그대로 position 을 얻는다.
    let mut order: Vec<String> = conn
        .prepare(&format!("SELECT id FROM workspaces WHERE id != ?1 ORDER BY {}", crate::repo::workspaces::ORDER))
        .map_err(dberr)?
        .query_map([&new_id], |r| r.get(0))
        .map_err(dberr)?
        .collect::<Result<_, _>>()
        .map_err(dberr)?;
    let at = order.iter().position(|id| id == workspace_id).map_or(order.len(), |i| i + 1);
    order.insert(at, new_id.clone());
    crate::repo::workspaces::reorder(conn, &order)?;
    Ok(new_id)
}

pub(crate) fn insert_all(tx: &rusqlite::Transaction, b: &Bundle) -> AppResult<()> {
    for ws in &b.workspaces {
        tx.execute(
            "INSERT INTO workspaces(id, name, created_at) VALUES (?1,?2,?3)",
            params![ws.id, ws.name, ws.created_at],
        )
        .map_err(dberr)?;
    }
    for r in &b.workspace_regions {
        tx.execute(
            "INSERT INTO workspace_regions(id, workspace_id, name, position, created_at)
             VALUES (?1,?2,?3,?4,?5)",
            params![r.id, r.workspace_id, r.name, r.position, r.created_at],
        )
        .map_err(dberr)?;
    }
    for e in &b.workspace_eras {
        tx.execute(
            "INSERT INTO workspace_eras(id, workspace_id, name, from_year, to_year, position, created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![e.id, e.workspace_id, e.name, e.from_year, e.to_year, e.position, e.created_at],
        )
        .map_err(dberr)?;
    }
    for s in &b.workspace_statuses {
        tx.execute(
            "INSERT INTO workspace_statuses(id, workspace_id, name, position, created_at)
             VALUES (?1,?2,?3,?4,?5)",
            params![s.id, s.workspace_id, s.name, s.position, s.created_at],
        )
        .map_err(dberr)?;
    }
    let roles = roles_before(tx)?;
    for f in crate::repo::transfer::bundle::parents_first(&b.folders) {
        insert_folder(tx, f, false, &roles)?;
    }
    for t in &b.tags {
        tx.execute(
            "INSERT INTO tags(id, name) VALUES (?1,?2)",
            params![t.id, t.name],
        )
        .map_err(dberr)?;
    }
    for n in &b.notes {
        insert_note(tx, n)?;
    }
    for s in &b.sections {
        insert_section(tx, s)?;
    }
    for s in &b.sources {
        insert_source(tx, s)?;
    }
    for a in &b.attachments {
        insert_attachment(tx, a)?;
    }
    for r in &b.note_regions {
        insert_note_region(tx, r)?;
    }
    for d in &b.note_dates {
        insert_note_date(tx, d)?;
    }
    for nt in &b.note_tags {
        tx.execute(
            "INSERT INTO note_tags(note_id, tag_id, set_by) VALUES (?1,?2,'import')",
            params![nt.note_id, nt.tag_id],
        )
        .map_err(dberr)?;
    }
    for rc in &b.routine_completions {
        insert_routine_completion(tx, rc)?;
    }
    // note_related_exclusions references two notes (id_1, id_2) rather than being owned by one,
    // so — unlike sections/sources/attachments/note_regions above — it can't run until every note
    // in the bundle has been inserted (which just finished a few lines up).
    for x in &b.note_related_exclusions {
        insert_note_related_exclusion(tx, x)?;
    }
    insert_section_roles(tx, &b.section_roles, &|id| Some(id.to_string()))?;
    insert_knowledge(tx, &b.knowledge, &|id| Some(id.to_string()))?;
    insert_notebook_context(tx, &b.notebook_context, &|id| Some(id.to_string()))?;
    insert_habits(tx, &b.habits, &|id| Some(id.to_string()))?;
    for s in &b.spaces {
        insert_space(tx, s)?;
        tx.execute(
            "UPDATE workspaces SET space_bootstrapped = 1 WHERE id = ?1",
            [&s.workspace_id],
        )
        .map_err(dberr)?;
    }
    for i in &b.space_items {
        insert_space_item(tx, i)?;
    }
    for kv in &b.settings {
        // export.rs::dump() already excludes secret/device-local keys from a bundle it builds
        // itself (is_secret_setting_key/is_device_local_setting_key, export.rs line ~758) — but
        // import_bundle treats the bundle file as untrusted input (that's the whole reason for the
        // validate_setting() fail-closed check right below), so a hand-crafted bundle could still
        // carry ai_api_key/sync_token/device_id/sync_enabled/sync_port. backup.rs::backup_restore
        // already applies this same belt-and-suspenders filter for its own settings restore path
        // (backup.rs ~427); import_bundle didn't, even though it's reachable from the exact same
        // "someone hands me a file" trust boundary. Silently skip rather than fail-closed-reject
        // the whole import — a bundle carrying one of these keys is not itself malformed, it's
        // just a key this device must never adopt from an external source.
        if super::export::is_secret_setting_key(&kv.key) || super::export::is_device_local_setting_key(&kv.key) {
            continue;
        }
        // 노트북 키는 전역에 쓰지 않는다 — 아래 insert_notebook_settings 가 노트북 행으로 옮긴다.
        // 없어진 키(settings_schema::is_retired_setting_key)는 옛 번들에 실려 와도 버린다.
        if crate::repo::settings_schema::is_notebook_setting_key(&kv.key)
            || crate::repo::settings_schema::is_retired_setting_key(&kv.key)
        {
            continue;
        }
        // 모르는 키는 쓰지 않고 건너뛴다(다른 버전·옛 번들 호환). 아는 키의 규칙 위반은 아래에서 계속 전체 거부한다.
        if !crate::repo::settings_schema::is_known_setting_key(&kv.key) {
            crate::diag::warn("import", "unknown_setting_skipped", &kv.key);
            continue;
        }
        // 번들은 신뢰할 수 없다 — 설정 복원 시 settings_set 과 동일한 검증을 강제한다.
        // (미검증 복원은 dictation_model 경로이탈 등 임의 설정 주입 경로였다.) fail-closed:
        // 파싱 불가/규칙 위반이면 import 전체를 거부한다.
        let parsed: serde_json::Value = serde_json::from_str(&kv.value).map_err(|_| {
            crate::error::AppError::Validation(format!("invalid setting value for {}", kv.key))
        })?;
        crate::repo::settings_schema::validate_setting(&kv.key, &parsed)?;
        tx.execute(
            "INSERT INTO settings(key, value) VALUES (?1,?2)",
            params![kv.key, kv.value],
        )
        .map_err(dberr)?;
    }
    let ws_ids: Vec<String> = b.workspaces.iter().map(|w| w.id.clone()).collect();
    insert_notebook_settings(tx, &b.workspace_settings, &b.settings, &ws_ids)?;
    // replace 는 id 를 그대로 넣는다 — 포인터 값도 그대로.
    let same = |id: &str| Some(id.to_string());
    carry_brain_pointers(tx, &b.workspace_settings, &ws_ids, &same, &same, "brain_pointer_dropped")?;
    for r in &b.timeline_routines {
        insert_timeline_routine(tx, r)?;
    }
    insert_calendar(tx, &b.calendar_sources, &b.calendar_marks, &b.calendar_mark_hides, &ws_ids)?;
    Ok(())
}

/// 달력 표시일 세 테이블(replace·add_notebook 공용). 번들은 신뢰할 수 없다 — 이번 가져오기의 노트북
/// 밖을 가리키는 행은 건너뛰고(insert_notebook_settings 와 같은 이유), 표시일은 repo 와 같은 검증을
/// 거친다(깨진 줄은 건너뜀 — 외부 파일 한 줄 때문에 노트북 전체를 버리지 않는다).
pub(crate) fn insert_calendar(
    tx: &rusqlite::Transaction,
    sources: &[crate::models::CalendarSource],
    marks: &[crate::models::CalendarMark],
    hides: &[CalendarMarkHideRow],
    workspace_ids: &[String],
) -> AppResult<()> {
    use crate::repo::calendar_marks::{validate, MarkFields, MARK_COLUMNS, SOURCE_COLUMNS};
    let mut source_ids: std::collections::HashSet<&str> = std::collections::HashSet::new();
    for s in sources.iter().filter(|s| workspace_ids.contains(&s.workspace_id)) {
        tx.execute(
            &format!("INSERT INTO calendar_sources({SOURCE_COLUMNS}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)"),
            params![s.id, s.workspace_id, s.name, s.url, s.enabled as i64, s.color_hue, s.fetched_at, s.position, s.created_at, s.updated_at],
        )
        .map_err(dberr)?;
        source_ids.insert(s.id.as_str());
    }
    for m in marks.iter().filter(|m| workspace_ids.contains(&m.workspace_id)) {
        if let Some(src) = &m.source_id {
            if !source_ids.contains(src.as_str()) {
                continue;
            }
        }
        let f = MarkFields {
            title: m.title.clone(),
            year: m.year,
            month: m.month,
            day: m.day,
            repeat: m.repeat.clone(),
            lunar: m.lunar,
            day_off: m.day_off,
            color_hue: m.color_hue,
        };
        if validate(&f).is_err() {
            continue;
        }
        tx.execute(
            &format!("INSERT INTO calendar_marks({MARK_COLUMNS}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)"),
            params![m.id, m.workspace_id, m.source_id, m.uid, m.title.trim(), m.year, m.month, m.day, m.repeat, m.lunar as i64, m.day_off as i64, m.color_hue, m.created_at, m.updated_at],
        )
        .map_err(dberr)?;
    }
    for h in hides.iter().filter(|h| workspace_ids.contains(&h.workspace_id)) {
        if h.source != crate::repo::calendar_marks::BUILTIN_SOURCE && !source_ids.contains(h.source.as_str()) {
            continue;
        }
        tx.execute(
            "INSERT OR IGNORE INTO calendar_mark_hides(workspace_id, source, iso_day) VALUES (?1,?2,?3)",
            params![h.workspace_id, h.source, h.iso_day],
        )
        .map_err(dberr)?;
    }
    Ok(())
}

/// 번들의 노트북 설정을 넣는다(replace·add_notebook 공용, PLAN-2026-09-19-notebook-settings §5).
///
/// - `rows` 가 있으면 그것이 진실이다 — `workspace_ids`(이번에 넣는 노트북) 밖을 가리키는 행과
///   노트북 키가 아닌 행은 건너뛰고(손으로 만든 번들이 남의 노트북이나 전역
///   키를 노트북 행으로 밀어 넣지 못하게), 값은 settings_set 과 같은 검증을 fail-closed 로 거친다.
/// - `rows` 가 비었으면 V86 이전 번들이다: 그 번들의 전역 `settings` 에 실린 노트북 키를
///   `workspace_ids` 모든 노트북에 복사한다 — V86 마이그레이션이 기존 설치에 한 것과 같은 규칙.
pub(crate) fn insert_notebook_settings(
    tx: &rusqlite::Transaction,
    rows: &[WorkspaceSettingRow],
    legacy_global: &[KvRow],
    workspace_ids: &[String],
) -> AppResult<()> {
    let put = |ws: &str, key: &str, value: &str| -> AppResult<()> {
        if crate::repo::settings_schema::is_retired_setting_key(key) {
            return Ok(());
        }
        if !crate::repo::settings_schema::is_notebook_setting_key(key) {
            return Ok(());
        }
        // 기기 로컬 키(okf_mirror_path 등)는 손으로 만든 번들에 실려 와도 받지 않는다 — 전역 settings 루프와 같은 규칙.
        if super::export::is_device_local_setting_key(key) {
            return Ok(());
        }
        // 세컨드 브레인 포인터 세 키는 여기서 넣지 않는다 — 가리키는 폴더·노트가 아직 안 들어왔고(add_notebook 은 설정을 폴더보다 먼저
        // 넣는다) 경로마다 id 가 바뀌므로, 폴더·노트를 다 넣은 뒤 [`carry_brain_pointers`] 가 id 를 옮기고 검사해서 넣는다.
        if crate::repo::automation::is_wiki_pointer_key(key) {
            return Ok(());
        }
        // 모르는 키는 쓰지 않고 건너뛴다 — 아는 키의 규칙 위반만 fail-closed.
        if !crate::repo::settings_schema::is_known_setting_key(key) {
            crate::diag::warn("import", "unknown_setting_skipped", key);
            return Ok(());
        }
        let parsed: serde_json::Value = serde_json::from_str(value).map_err(|_| {
            crate::error::AppError::Validation(format!("invalid setting value for {key}"))
        })?;
        crate::repo::settings_schema::validate_setting(key, &parsed)?;
        tx.execute(
            "INSERT OR REPLACE INTO workspace_settings(workspace_id, key, value) VALUES (?1,?2,?3)",
            params![ws, key, value],
        )
        .map_err(dberr)?;
        Ok(())
    };
    if !rows.is_empty() {
        // 이번 가져오기가 만드는 노트북의 행만 받는다. add_notebook 의 id 재매핑은 번들에 없는
        // workspace_id 를 **그대로** 통과시키므로(map_or), 손으로 만든 번들이 이미 있는 내 노트북의 id 를
        // 적어 오면 INSERT OR REPLACE 가 그 노트북 설정을 조용히 덮어쓴다 — 여기서 막는다.
        for r in rows.iter().filter(|r| workspace_ids.contains(&r.workspace_id)) {
            if !crate::repo::settings_schema::is_notebook_setting_key(&r.key)
                && !crate::repo::settings_schema::is_retired_setting_key(&r.key)
                && !super::export::is_secret_setting_key(&r.key)
                && !super::export::is_device_local_setting_key(&r.key)
                && !crate::repo::settings_schema::is_known_setting_key(&r.key)
            {
                crate::diag::warn("import", "unknown_setting_skipped", &r.key);
                continue;
            }
            put(&r.workspace_id, &r.key, &r.value)?;
        }
    } else {
        for ws in workspace_ids {
            for kv in legacy_global {
                put(ws, &kv.key, &kv.value)?;
            }
        }
    }
    Ok(())
}

pub(crate) fn insert_timeline_routine(tx: &rusqlite::Transaction, r: &TimelineRoutineRow) -> AppResult<()> {
    tx.execute(
        &format!(
            "INSERT INTO timeline_routines({}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
            TimelineRoutineRow::COLUMNS
        ),
        params![
            r.id, r.workspace_id, r.title, r.weekday_mask, r.start_time, r.end_time, r.color_hue,
            r.skip_holidays, r.position, r.created_at, r.updated_at
        ],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 하위 폴더의 부모를 **지금 DB 기준으로** 확인한다 — 트리거 ②·③(부모는 최상위·같은 노트북)과 부모 행의 존재. 만족하면 그대로, 아니면 `None`(최상위)으로
/// 비우고 diag 에 남긴다. 가져오기는 중첩 위반으로 멈추지 않는다(hash_merge·replace_merge 가 들어오는 폴더를 로컬 폴더에 맞출 때 부모가 이미 하위 폴더이거나
/// 다른 노트북이면 트리거에 걸리기 때문). 폴더 이름·경로는 기록에 싣지 않는다(함정 11) — id 만.
/// `code` 는 경로마다 따로다(진단 기록은 같은 feature·code 를 한 항목으로 접으므로, 경로가 코드를 나눠야 어느 경로에서 끊겼는지 남는다).
/// 돌려주는 것: (실제 부모, 굳혀야 할 (검색, AI) 제외). 연결을 끊을 때는 그 부모의 유효 제외 표식을 돌려준다 — 호출자가 자기 행에 OR 로
/// 굳혀서, 최상위로 들어온 폴더가 부모에게서 물려받던 제외를 잃지 않게(역할 판정 `admit_role` 보다 먼저).
pub(crate) fn resolve_parent(tx: &rusqlite::Transaction, parent: Option<&str>, workspace_id: &str, folder_id: &str, code: &str) -> AppResult<(Option<String>, (bool, bool))> {
    let Some(p) = parent else { return Ok((None, (false, false))) };
    let row: Option<(String, Option<String>)> = tx
        .query_row("SELECT workspace_id, parent_id FROM folders WHERE id=?1", [p], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .map_err(dberr)?;
    match row {
        Some((ws, None)) if ws == workspace_id => Ok((Some(p.to_string()), (false, false))),
        _ => {
            crate::diag::warn(
                "import",
                code,
                format!("folder {folder_id}: parent {p} cannot hold subfolders in this notebook — imported at top level"),
            );
            let inherited = crate::repo::folders::effective_exclusions(tx, p)?.unwrap_or((false, false));
            Ok((None, inherited))
        }
    }
}

/// 가져오기 **전에** 이미 있던 (노트북, 역할) 쌍 — [`admit_role`] 이 "대상 노트북에 그 역할이 이미 있다"를 판정하는 기준.
/// 가져오는 중에 들어온 폴더는 세지 않는다: 한 노트북에 자료 역할 폴더가 여럿인 것은 정상이라(켜기가 수집 폴더마다 자료를 준다) 번들 안의 여럿은 그대로 받는다.
pub(crate) type RolesBefore = HashSet<(String, String)>;

pub(crate) fn roles_before(tx: &rusqlite::Transaction) -> AppResult<RolesBefore> {
    let mut stmt = tx.prepare("SELECT DISTINCT workspace_id, auto_role FROM folders WHERE auto_role IS NOT NULL").map_err(dberr)?;
    let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr);
    rows
}

/// 들어오는 폴더의 역할(`folders.auto_role`)을 대상 노트북에 맞춘다 — 받을 수 있으면 그대로, 아니면 `None`(역할 없는 폴더로 들인다)으로 비우고 diag 에 남긴다.
/// 가져오기는 역할 충돌로 멈추지 않는다([`resolve_parent`] 의 중첩 방침과 같다). 버리는 경우:
/// 잘못된 값(CHECK 위반) · AI 제외 폴더(**유효값** = 자기 칸(끊긴 부모에게서 굳힌 것 포함) OR 실제로 붙는 로컬 부모 `parent` 의 제외 — 제외 부모 아래의 역할 폴더는
/// 세컨드 브레인을 조용히 멈춘다, folders.rs `folder_ai_role` 검사와 같은 규칙) · 가져오기 전부터 그 노트북에 그 역할이 있음(병합 — 역할이
/// 두 벌이 되면 켜기·정돈이 엉뚱한 쪽을 고른다) · 위키가 이미 있음(노트북당 하나, 부분 UNIQUE `idx_folders_one_wiki` — 번들 안의 두 번째 위키도 여기서 걸린다).
pub(crate) fn admit_role(
    tx: &rusqlite::Transaction,
    before: &RolesBefore,
    role: Option<&str>,
    workspace_id: &str,
    folder_id: &str,
    ai_excluded: bool,
    parent: Option<&str>,
    code: &str,
) -> AppResult<Option<String>> {
    let Some(role) = role else { return Ok(None) };
    let ai_excluded = ai_excluded || match parent {
        Some(p) => crate::repo::ai::gate::is_ai_excluded(tx, p)?,
        None => false,
    };
    let why = if !crate::repo::folders::AUTO_ROLES.contains(&role) {
        Some("invalid role")
    } else if ai_excluded {
        Some("AI-excluded folder")
    } else if before.contains(&(workspace_id.to_string(), role.to_string())) {
        Some("notebook already has this role")
    } else if role == "wiki"
        && tx
            .query_row("SELECT 1 FROM folders WHERE workspace_id=?1 AND auto_role='wiki'", [workspace_id], |_| Ok(true))
            .optional()
            .map_err(dberr)?
            .is_some()
    {
        Some("notebook already has a wiki folder")
    } else {
        None
    };
    match why {
        None => Ok(Some(role.to_string())),
        Some(why) => {
            crate::diag::warn("import", code, format!("folder {folder_id}: role dropped ({why}) — imported as a plain folder"));
            Ok(None)
        }
    }
}

/// 세컨드 브레인 포인터 세 키(`automation::WIKI_POINTER_KEYS`)를 폴더·노트를 다 넣은 **뒤에** 옮긴다(2026-10-29 개정 — 전에는 비웠다).
/// `rows` 의 `workspace_id` 는 이번 가져오기의 노트북 id 로 이미 옮겨 둔 것이고, 값(번들의 id)은 `map_folder`/`map_note` 로 이 DB 의 id 가 된다
/// (replace·merge 는 id 그대로, add_notebook·hash_merge 는 새 id). 남기는 조건 — 가리키는 대상이 실제로 그 노트북에 들어왔고:
/// `wiki_folder_id` = 위키 역할 폴더 · `brain_folder_id` = 역할 없는 최상위 폴더(켜기의 `fit_bundle` 이 재사용하는 조건) · `wiki_index_note_id` = 휴지통 아닌 노트.
/// 그 노트북에 이미 비지 않은 포인터가 있으면(켜 둔 노트북에 병합) 그대로 둔다. 못 옮긴 포인터는 diag 에 남기고 버린다 — 켜기가 다시 만든다.
pub(crate) fn carry_brain_pointers(
    tx: &rusqlite::Transaction,
    rows: &[WorkspaceSettingRow],
    workspace_ids: &[String],
    map_folder: &dyn Fn(&str) -> Option<String>,
    map_note: &dyn Fn(&str) -> Option<String>,
    code: &str,
) -> AppResult<()> {
    for r in rows.iter().filter(|r| crate::repo::automation::is_wiki_pointer_key(&r.key) && workspace_ids.contains(&r.workspace_id)) {
        let old = serde_json::from_str::<serde_json::Value>(&r.value).ok().and_then(|v| v.as_str().map(str::to_string));
        let Some(old) = old.filter(|s| !s.is_empty()) else { continue };
        let ws = r.workspace_id.as_str();
        let has_live = tx
            .query_row(
                "SELECT 1 FROM workspace_settings WHERE workspace_id=?1 AND key=?2 AND COALESCE(json_extract(value,'$'),'') <> ''",
                params![ws, r.key],
                |_| Ok(true),
            )
            .optional()
            .map_err(dberr)?
            .is_some();
        if has_live {
            continue;
        }
        let (mapped, sql) = match r.key.as_str() {
            "wiki_folder_id" => (map_folder(&old), "SELECT 1 FROM folders WHERE id=?1 AND workspace_id=?2 AND auto_role='wiki'"),
            "brain_folder_id" => (map_folder(&old), "SELECT 1 FROM folders WHERE id=?1 AND workspace_id=?2 AND parent_id IS NULL AND auto_role IS NULL"),
            _ => (
                map_note(&old),
                "SELECT 1 FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1 AND f.workspace_id=?2 AND n.deleted_at IS NULL",
            ),
        };
        let target = match mapped {
            Some(id) if tx.query_row(sql, params![id, ws], |_| Ok(true)).optional().map_err(dberr)?.is_some() => id,
            _ => {
                crate::diag::warn("import", code, format!("notebook {ws}: {} not carried (target missing or not eligible)", r.key));
                continue;
            }
        };
        tx.execute(
            "INSERT OR REPLACE INTO workspace_settings(workspace_id, key, value) VALUES (?1,?2,?3)",
            params![ws, r.key, serde_json::Value::String(target).to_string()],
        )
        .map_err(dberr)?;
    }
    Ok(())
}

/// 번들 폴더 한 행을 id 그대로 넣는다. `or_ignore` = 같은 id 가 이미 있으면 건너뛴다(replace_merge 의 병합) — 이때 BEFORE INSERT 트리거는
/// `OR IGNORE` 보다 먼저 돌아 중첩 위반이면 문장을 끝내 버리므로, 이미 있는 id 는 여기서 먼저 걸러 트리거까지 가지 않게 한다.
pub(crate) fn insert_folder(tx: &rusqlite::Transaction, f: &FolderRow, or_ignore: bool, roles: &RolesBefore) -> AppResult<()> {
    if or_ignore {
        let exists: bool = tx
            .query_row("SELECT 1 FROM folders WHERE id=?1", [&f.id], |_| Ok(true))
            .optional()
            .map_err(dberr)?
            .unwrap_or(false);
        if exists {
            return Ok(());
        }
    }
    let code = if or_ignore { "merge_nesting_dropped" } else { "nesting_dropped" };
    let (parent, (inh_search, inh_ai)) = resolve_parent(tx, f.parent_id.as_deref(), &f.workspace_id, &f.id, code)?;
    let (search_excluded, ai_excluded) = (f.search_excluded || inh_search, f.ai_excluded || inh_ai);
    let role_code = if or_ignore { "merge_role_dropped" } else { "role_dropped" };
    let role = admit_role(tx, roles, f.auto_role.as_deref(), &f.workspace_id, &f.id, ai_excluded, parent.as_deref(), role_code)?;
    let verb = if or_ignore { "INSERT OR IGNORE" } else { "INSERT" };
    tx.execute(
        &format!(
            "{verb} INTO folders(id, workspace_id, name, position, is_open, created_at, color_hue, icon, rules, search_excluded, ai_excluded, parent_id, auto_role)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)"
        ),
        params![f.id, f.workspace_id, f.name, f.position, f.is_open, f.created_at, f.color_hue, f.icon, f.rules, search_excluded, ai_excluded, parent, role],
    )
    .map_err(dberr)?;
    Ok(())
}

pub(crate) fn insert_note(tx: &rusqlite::Transaction, n: &NoteRow) -> AppResult<()> {
    // archived_at (bundle.rs NoteRow 헤더 주석 참조): 이 컬럼이 INSERT 목록에 없으면 번들을 거친
    // 모든 노트가 항상 archived_at=NULL 로 착지해 아카이브 상태가 조용히 사라진다.
    tx.execute(
        "INSERT INTO notes(id, folder_id, title, year, is_favorite, exported_at, created_at, updated_at, region, status, month, day, remind, end_year, end_month, end_day, icon, lat, lng, start_time, end_time, remind_offset_min, rrule, archived_at, taint, content_locked, status_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,?26,?27)",
        params![n.id, n.folder_id, n.title, n.year, n.is_favorite, n.exported_at, n.created_at, n.updated_at, n.region, n.status, n.month, n.day, n.remind, n.end_year, n.end_month, n.end_day, n.icon, n.lat, n.lng, n.start_time, n.end_time, n.remind_offset_min, n.rrule, n.archived_at, n.taint, n.content_locked, n.status_at],
    )
    .map_err(dberr)?;
    // PLAN-2026-09-08-dates-rebuild.md W1: 가져오기도 노트 생성 경로다 — position=0 행을 함께
    // 심는다(note_dates 가 진실). 번들의 NoteRow.* 를 그대로 미러링한다.
    crate::repo::notes::dates::insert_primary_row(
        tx,
        &n.id,
        n.year,
        n.month,
        n.day,
        n.end_year,
        n.end_month,
        n.end_day,
        n.start_time.as_deref(),
        n.end_time.as_deref(),
        n.remind != 0,
        n.remind_offset_min,
        n.rrule.as_deref(),
        &n.created_at,
    )?;
    // 출처(0-A4): 번들이 들고 온 날짜·지역·상태 — 가져온 값이다(트리거가 'human' 으로 찍어 둔 것을 덮는다).
    crate::repo::provenance::stamp_all(tx, &n.id, crate::repo::provenance::SetBy::Import)?;
    Ok(())
}
pub(crate) fn insert_note_region(tx: &rusqlite::Transaction, r: &NoteRegionRow) -> AppResult<()> {
    tx.execute(
        "INSERT INTO note_regions(id, note_id, name, lat, lng, position, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)",
        params![r.id, r.note_id, r.name, r.lat, r.lng, r.position, r.created_at],
    )
    .map_err(dberr)?;
    Ok(())
}
/// PLAN-2026-09-08-dates-rebuild.md W3: 번들의 NoteDateRow 가 이제 트리플+position+시각/알림/반복
/// 전체를 싣는다. **옛 번들 호환**: `year` 가 없는 행(V70~V76 시절, `date`/`end_date` 문자열만
/// 있음)은 그 문자열을 풀어 트리플로 받는다 — 커스텀 Deserialize 없이 두 모양을 한 함수에서
/// 갈라 처리한다(bundle.rs::NoteDateRow 문서 참고). `position` 이 번들에 없으면(옛 개념이거나
/// 신규 병합 경로) 이 노트의 다음 빈 자리(next_position)에 순서대로 붙인다.
///
/// D1 부활(V85, PLAN-2026-09-18-nl-dates.md): `d.label` 을 그대로 싣는다 — V74~V84 번들(필드 없음)
/// 은 `#[serde(default)]` 로 이미 None 이라 자연히 라벨 없이 들어온다(옛 번들이 "사라뜨리던" 라벨이
/// 이제는 애초에 담겨 있지 않을 뿐 에러가 아니다). V85 이후 번들은 label 이 그대로 보존된다.
pub(crate) fn insert_note_date(tx: &rusqlite::Transaction, d: &NoteDateRow) -> AppResult<()> {
    let (year, month, day, end_year, end_month, end_day) = if let Some(year) = d.year {
        (year, d.month, d.day, d.end_year, d.end_month, d.end_day)
    } else if let Some(ref date) = d.date {
        let Some(start) = crate::repo::notes::dates::parse_date(date) else {
            // 손상된 번들 방어선 — date_add 관문을 이미 통과했을 값이지만, 손상됐으면 이 한 행만
            // 조용히 건너뛴다(패닉/import 전체 실패 대신).
            return Ok(());
        };
        let end = d.end_date.as_deref().and_then(crate::repo::notes::dates::parse_date);
        (
            start.y, Some(start.m as i64), Some(start.d as i64),
            end.map(|e| e.y), end.map(|e| e.m as i64), end.map(|e| e.d as i64),
        )
    } else {
        // year 도 date 도 없는 완전히 형태를 갖추지 못한 행 — 조용히 건너뛴다.
        return Ok(());
    };
    let position = match d.position {
        Some(p) => p,
        None => crate::repo::notes::dates::next_position(tx, &d.note_id)?,
    };
    tx.execute(
        "INSERT INTO note_dates(id, note_id, position, year, month, day, end_year, end_month, end_day, remind, created_at, start_time, end_time, remind_offset_min, rrule, label)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
        params![
            d.id, d.note_id, position, year, month, day, end_year, end_month, end_day,
            d.remind, d.created_at, d.start_time, d.end_time, d.remind_offset_min, d.rrule, d.label,
        ],
    )
    .map_err(dberr)?;
    Ok(())
}
/// OR IGNORE covers two cases at once: (1) the pair's PK already exists locally (idempotent
/// re-import, same as note_tags/workspace_regions above), and (2) either note_id doesn't exist in
/// this DB — a partial/folder-scoped bundle can carry a pair where only one side was in scope
/// (export.rs::dump_folder), and under `foreign_keys=ON` (db::mod.rs bootstrap) that's a
/// constraint violation SQLite treats like any other for ON CONFLICT, so it's silently dropped
/// rather than failing the whole import (same fail-safe philosophy as note_tags' orphan tag_id
/// fallback below).
pub(crate) fn insert_note_related_exclusion(
    tx: &rusqlite::Transaction,
    x: &NoteRelatedExclusionRow,
) -> AppResult<()> {
    tx.execute(
        "INSERT OR IGNORE INTO note_related_exclusions(id_1, id_2, created_at) VALUES (?1,?2,?3)",
        params![x.id_1, x.id_2, x.created_at],
    )
    .map_err(dberr)?;
    Ok(())
}
pub(crate) fn insert_section(tx: &rusqlite::Transaction, s: &SectionRow) -> AppResult<()> {
    tx.execute(
        "INSERT INTO sections(id, note_id, name, body_md, position, kind, ai_origin) VALUES (?1,?2,?3,?4,?5,?6,?7)",
        params![s.id, s.note_id, s.name, s.body_md, s.position, s.kind, s.ai_origin],
    )
    .map_err(dberr)?;
    Ok(())
}

/// 세컨드 브레인 섹션 역할을 넣는다(모든 가져오기 경로 공용). `map` = 번들 섹션 id → 이번에 들어간 로컬 섹션 id(없으면 건너뜀).
/// 자동화 id 는 그 섹션이 들어간 노트북의 첫 위키 가꾸기 단계다 — 없으면 기본 세트를 처음 한 번만 깐다(`seed_defaults`, 꺼진 채). 손으로 만든 번들의
/// 모르는 역할 키는 건너뛴다.
pub(crate) fn insert_section_roles(
    tx: &rusqlite::Transaction,
    roles: &[SectionRoleRow],
    map: &dyn Fn(&str) -> Option<String>,
) -> AppResult<()> {
    let mut tidy_of: HashMap<String, String> = HashMap::new();
    let now = now_iso();
    for r in roles {
        let Some(sid) = map(&r.section_id) else { continue };
        // 주인 NULL 키(지침 노트 이름표 — intro·act:*)는 자동화와 무관해 그대로 NULL 로 넣는다(기본 세트도 깔지 않는다). 모르는 키는 건너뛴다(rewrite·index 는 기기 로컬이라 번들에 없다).
        if r.role == "intro" || r.role.starts_with("act:") {
            tx.execute(
                "INSERT OR IGNORE INTO automation_section_roles(section_id, automation_id, role, user_released) VALUES (?1, NULL, ?2, ?3)",
                params![sid, r.role, r.user_released],
            )
            .map_err(dberr)?;
            continue;
        }
        if !matches!(r.role.as_str(), "summary" | "log") {
            continue;
        }
        let ws: Option<String> = tx
            .query_row(
                "SELECT f.workspace_id FROM sections s JOIN notes n ON n.id=s.note_id JOIN folders f ON f.id=n.folder_id WHERE s.id=?1",
                [&sid],
                |row| row.get(0),
            )
            .optional()
            .map_err(dberr)?;
        let Some(ws) = ws else { continue };
        let aid = match tidy_of.get(&ws) {
            Some(a) => a.clone(),
            None => {
                // 7차: 주제를 가꾸는 것은 위키 가꾸기 단계 — 없으면 기본 세트를 (처음 한 번만) 깐다. 지워서 없으면 역할을 달지 않는다
                // (위키 단계를 다시 만들면 부팅 수리 `wiki::adopt_orphan_topics` 가 단다).
                crate::repo::automation::def::seed_defaults(tx, &ws, &now)?;
                let Some(a) = crate::repo::automation::runs::state_of(tx, &ws, "wiki")?.map(|s| s.id) else { continue };
                tidy_of.insert(ws, a.clone());
                a
            }
        };
        let put = tx
            .execute(
                "INSERT OR IGNORE INTO automation_section_roles(section_id, automation_id, role, user_released) VALUES (?1,?2,?3,?4)",
                params![sid, aid, r.role, r.user_released],
            )
            .map_err(dberr)?;
        // 번들 섹션의 AI 출처는 보낸 쪽 단계 id 라 그대로 두면 받는 쪽 주인과 어긋나 요약이 영영 안 갱신된다 — 주인 표식으로 맞춘다(사람 글 = 출처 NULL 은 그대로).
        if put == 1 {
            tx.execute("UPDATE sections SET ai_origin=?1 WHERE id=?2 AND ai_origin LIKE 'automation:%'", params![format!("automation:{aid}"), sid]).map_err(dberr)?;
        }
    }
    Ok(())
}
/// 노트북 맥락(L4)을 넣는다 — 노트북 행을 넣은 뒤. `map` = 번들 노트북 id → 이 DB 노트북 id(없으면 버린다).
/// 받는 쪽 섹션이 비어 있을 때만 채운다 — 이미 쓴 맥락은 사람 글이라 로컬이 이긴다(carry_brain_pointers 와 같은 규칙).
pub(crate) fn insert_notebook_context(tx: &rusqlite::Transaction, rows: &[NotebookContextRow], map: &dyn Fn(&str) -> Option<String>) -> AppResult<()> {
    for r in rows {
        let Some(ws) = map(&r.workspace_id) else { continue };
        if tx.query_row("SELECT 1 FROM workspaces WHERE id=?1", [&ws], |_| Ok(())).optional().map_err(dberr)?.is_none() {
            continue;
        }
        if !matches!(r.section.as_str(), "me" | "standards" | "ongoing") {
            crate::diag::warn("import", "notebook_context_bad_section", r.section.chars().take(32).collect::<String>());
            continue;
        }
        tx.execute(
            "INSERT INTO notebook_context(workspace_id, section, body, updated_at) VALUES (?1,?2,?3,?4)
             ON CONFLICT(workspace_id, section) DO UPDATE SET body=excluded.body, updated_at=excluded.updated_at WHERE trim(notebook_context.body)=''",
            params![ws, r.section, r.body, r.updated_at],
        )
        .map_err(dberr)?;
    }
    Ok(())
}

/// 습관·D-day와 체크 이력을 넣는다 — 노트북 행을 넣은 뒤. `map` = 번들 노트북 id → 이 DB 노트북 id(없으면 버린다).
/// 같은 노트북에 같은 (제목, 종류, 기한)이 이미 있으면 그 습관에 합친다(체크는 (습관, 날) 유일 — 이미 있는 날이 이긴다), 그래서 다시 가져와도 불어나지 않는다.
/// 없으면 번들의 id 를 쓰되 다른 곳에서 이미 쓰는 id 면 새로 매긴다.
pub(crate) fn insert_habits(tx: &rusqlite::Transaction, rows: &super::bundle::HabitRows, map: &dyn Fn(&str) -> Option<String>) -> AppResult<()> {
    let mut id_map: std::collections::HashMap<&str, String> = std::collections::HashMap::new();
    for h in &rows.habits {
        let Some(ws) = map(&h.workspace_id) else { continue };
        if tx.query_row("SELECT 1 FROM workspaces WHERE id=?1", [&ws], |_| Ok(())).optional().map_err(dberr)?.is_none() {
            continue;
        }
        let same: Option<String> = tx
            .query_row(
                "SELECT id FROM habits WHERE workspace_id=?1 AND title=?2 AND kind=?3 AND ends_on IS ?4",
                params![ws, h.title, h.kind, h.ends_on],
                |r| r.get(0),
            )
            .optional()
            .map_err(dberr)?;
        if let Some(id) = same {
            id_map.insert(h.id.as_str(), id);
            continue;
        }
        let taken = tx.query_row("SELECT 1 FROM habits WHERE id=?1", [&h.id], |_| Ok(())).optional().map_err(dberr)?.is_some();
        let id = if taken { crate::util::new_id() } else { h.id.clone() };
        tx.execute(
            &format!("INSERT INTO habits({cols}, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22)", cols = crate::repo::habits::SELECT_COLUMNS),
            params![id, ws, h.title, h.icon, h.hue, h.weekday_mask, h.position, h.archived_at, h.created_at, h.time_of_day, h.target_per_week, h.ends_on, h.target_per_month, h.remind_at, h.kind, h.count_target, h.count_dir, h.count_unit, h.count_period, h.remind_days_before, h.starts_on, crate::util::now_iso()],
        )
        .map_err(dberr)?;
        id_map.insert(h.id.as_str(), id);
    }
    for c in &rows.checks {
        let Some(id) = id_map.get(c.habit_id.as_str()) else { continue };
        tx.execute(
            "INSERT OR IGNORE INTO habit_checks(habit_id, day, done_at, count, updated_at) VALUES (?1,?2,?3,?4,?3)",
            params![id, c.day, c.done_at, c.count],
        )
        .map_err(dberr)?;
    }
    for s in &rows.skips {
        let Some(id) = id_map.get(s.habit_id.as_str()) else { continue };
        tx.execute(
            "INSERT OR IGNORE INTO habit_skips(habit_id, day, created_at, updated_at) VALUES (?1,?2,?3,?3)",
            params![id, s.day, s.created_at],
        )
        .map_err(dberr)?;
    }
    Ok(())
}

/// 지식 봉투 세 표(K1)를 넣는다 — 노트를 다 넣은 **뒤에**. `map` = 번들 노트 id → 이 DB 노트 id(못 옮기면 그 행은 버린다).
/// 봉투: 받는 쪽에 이미 행이 있으면 더 새 `updated_at` 이 이긴다 · 대체한 노트가 안 들어왔으면 NULL · 확인: 같은 (노트, 확인자, 시각)은 한 번 ·
/// 출처: (노트, 열쇠) 유일 — `note://` 출처는 대상 노트 id 도 옮긴다(못 옮기면 버린다, 내부 링크 첨부와 같은 운명).
pub(crate) fn insert_knowledge(tx: &rusqlite::Transaction, k: &KnowledgeRows, map: &dyn Fn(&str) -> Option<String>) -> AppResult<()> {
    let live = |id: &str| -> AppResult<bool> {
        Ok(tx.query_row("SELECT 1 FROM notes WHERE id=?1", [id], |_| Ok(())).optional().map_err(dberr)?.is_some())
    };
    for r in &k.notes {
        let Some(nid) = map(&r.note_id).filter(|n| live(n).unwrap_or(false)) else { continue };
        let sup = match r.superseded_by.as_deref().and_then(|s| map(s)) {
            Some(s) if live(&s)? => Some(s),
            _ => None,
        };
        tx.execute(
            "INSERT INTO note_knowledge(note_id, kind_override, description, lifecycle, superseded_by, stale_after, generated_by, generated_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)
             ON CONFLICT(note_id) DO UPDATE SET kind_override=excluded.kind_override, description=excluded.description, lifecycle=excluded.lifecycle,
               superseded_by=excluded.superseded_by, stale_after=excluded.stale_after, generated_by=excluded.generated_by, generated_at=excluded.generated_at,
               updated_at=excluded.updated_at
             WHERE excluded.updated_at > note_knowledge.updated_at",
            params![nid, r.kind_override, r.description, r.lifecycle, sup, r.stale_after, r.generated_by, r.generated_at, r.updated_at],
        )
        .map_err(dberr)?;
    }
    let now = now_iso();
    for v in &k.verifications {
        let Some(nid) = map(&v.note_id).filter(|n| live(n).unwrap_or(false)) else { continue };
        tx.execute(
            "INSERT INTO note_verifications(id, note_id, verified_by, at, content_hash, updated_at)
             SELECT ?1,?2,?3,?4,?5,?6 WHERE NOT EXISTS (SELECT 1 FROM note_verifications WHERE note_id=?2 AND verified_by=?3 AND at=?4)",
            params![new_id(), nid, v.verified_by, v.at, v.content_hash, now],
        )
        .map_err(dberr)?;
    }
    for c in &k.citations {
        let Some(nid) = map(&c.note_id).filter(|n| live(n).unwrap_or(false)) else { continue };
        let (key, resource) = match c.resource.strip_prefix("note://") {
            Some(to) => match map(to) {
                Some(t) => (if c.key == to { t.clone() } else { c.key.clone() }, format!("note://{t}")),
                None => continue,
            },
            None => (c.key.clone(), c.resource.clone()),
        };
        tx.execute(
            "INSERT OR IGNORE INTO note_citations(id, note_id, key, resource, title, author, last_modified, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![new_id(), nid, key, resource, c.title, c.author, c.last_modified, c.created_at, now],
        )
        .map_err(dberr)?;
    }
    for a in &k.aliases {
        let Some(nid) = map(&a.topic_note_id).filter(|n| live(n).unwrap_or(false)) else { continue };
        tx.execute(
            "INSERT OR IGNORE INTO automation_topic_aliases(topic_note_id, alias, alias_key, created_at, updated_at) VALUES (?1,?2,?3,?4,?5)",
            params![nid, a.alias, a.alias_key, a.created_at, now],
        )
        .map_err(dberr)?;
    }
    Ok(())
}

pub(crate) fn insert_source(tx: &rusqlite::Transaction, s: &SourceRow) -> AppResult<()> {
    tx.execute(
        "INSERT INTO sources(id, note_id, name, ext, body, position, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)",
        params![s.id, s.note_id, s.name, s.ext, s.body, s.position, s.created_at],
    )
    .map_err(dberr)?;
    Ok(())
}
pub(crate) fn insert_attachment(tx: &rusqlite::Transaction, a: &AttachmentRow) -> AppResult<()> {
    // fail-closed: 번들의 link url 은 결국 opener 로 흘러가므로 http(s) 아닌 scheme 은 import 를 중단시킨다.
    // 두 삽입 루프(merge/replace)가 모두 이 단일 지점을 지난다.
    if a.kind == "link" {
        let ok = a
            .url
            .as_deref()
            .is_some_and(crate::repo::attachments::is_safe_link_url);
        if !ok {
            return Err(AppError::Validation(format!(
                "bundle has unsafe link attachment url: {:?}",
                a.url
            )));
        }
    }
    tx.execute(
        &format!(
            "INSERT INTO attachments({}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
            super::bundle::ATTACHMENT_COLS
        ),
        params![
            a.id,
            a.note_id,
            a.name,
            a.kind,
            a.rel_path,
            a.url,
            a.size_bytes,
            a.position,
            a.created_at,
            a.transcript,
            a.transcript_inserted,
            a.content_hash
        ],
    )
    .map_err(dberr)?;
    Ok(())
}
pub(crate) fn insert_routine_completion(
    tx: &rusqlite::Transaction,
    rc: &RoutineCompletionRow,
) -> AppResult<()> {
    tx.execute(
        "INSERT OR REPLACE INTO routine_completions(note_id, occur_on, done_at) VALUES (?1,?2,?3)",
        params![rc.note_id, rc.occur_on, rc.done_at],
    )
    .map_err(dberr)?;
    Ok(())
}
pub(crate) fn insert_space(tx: &rusqlite::Transaction, s: &SpaceRow) -> AppResult<()> {
    tx.execute(
        "INSERT INTO spaces(id, workspace_id, title, position, is_home, is_favorite, archived_at, default_style, last_viewport_x, last_viewport_y, last_viewport_zoom, home_viewport_x, home_viewport_y, home_viewport_zoom, layout_locked, created_at, updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)",
        params![s.id, s.workspace_id, s.title, s.position, s.is_home, s.is_favorite, s.archived_at, s.default_style, s.last_viewport_x, s.last_viewport_y, s.last_viewport_zoom, s.home_viewport_x, s.home_viewport_y, s.home_viewport_zoom, s.layout_locked, s.created_at, s.updated_at],
    )
    .map_err(dberr)?;
    Ok(())
}
pub(crate) fn insert_space_item(tx: &rusqlite::Transaction, i: &SpaceItemRow) -> AppResult<()> {
    tx.execute(
        "INSERT INTO space_items(id, space_id, kind, source_id, content, x, y, width, height, z_index, display_mode, style, locked, created_at, updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)",
        params![i.id, i.space_id, i.kind, i.source_id, i.content, i.x, i.y, i.width, i.height, i.z_index, i.display_mode, i.style, i.locked, i.created_at, i.updated_at],
    )
    .map_err(dberr)?;
    Ok(())
}

// add_notebook.rs 와 hash_merge.rs 테스트가 공유하는 시드 헬퍼 — 두 파일 모두 같은 '작은
// 노트북(태그/지역/첨부/연관노트 제외 포함)' 픽스처가 필요해 한 곳에 둔다(중복 방지).
#[cfg(test)]
pub(crate) mod test_support {
    use crate::util::{new_id, now_iso};
    use rusqlite::{params, Connection};

    pub(crate) fn seed_notebook_bundle_source(conn: &mut Connection) -> (String, String, String) {
        // Returns (workspace_id, folder_id, note_id) for a small notebook with tags, region,
        // attachment, related exclusion — enough to prove remap + roundtrip.
        let now = now_iso();
        let ws = new_id();
        let folder = new_id();
        let note_a = new_id();
        let note_b = new_id();
        let tag = new_id();
        let region = new_id();
        conn.execute(
            "INSERT INTO workspaces(id, name, created_at) VALUES (?1,'History Lab',?2)",
            params![ws, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO folders(id, workspace_id, name, position, is_open, created_at)
             VALUES (?1,?2,'Era',0,1,?3)",
            params![folder, ws, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO notes(id, folder_id, title, year, is_favorite, created_at, updated_at)
             VALUES (?1,?2,'Sejong',1443,0,?3,?3)",
            params![note_a, folder, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO notes(id, folder_id, title, year, is_favorite, created_at, updated_at)
             VALUES (?1,?2,'Partner',1443,0,?3,?3)",
            params![note_b, folder, now],
        )
        .unwrap();
        // PLAN-2026-09-08-dates-rebuild.md W1: 이 두 노트는 raw INSERT 로 만들어져 insert_note/
        // create_with_sections_with_hook(project_primary 를 갖춘 경로)를 거치지 않는다 — 이
        // 픽스처는 그 경로들이 항상 만드는 position=0 행을 스스로 심어 불변식을 지킨다.
        conn.execute(
            "INSERT INTO note_dates(id, note_id, position, year, remind, created_at) VALUES (?1,?2,0,1443,0,?3)",
            params![new_id(), note_a, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO note_dates(id, note_id, position, year, remind, created_at) VALUES (?1,?2,0,1443,0,?3)",
            params![new_id(), note_b, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO sections(id, note_id, name, body_md, position) VALUES (?1,?2,'Body','## Over\n\nbody',0)",
            params![new_id(), note_a],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO sections(id, note_id, name, body_md, position) VALUES (?1,?2,'Body','partner body',0)",
            params![new_id(), note_b],
        )
        .unwrap();
        conn.execute("INSERT INTO tags(id, name) VALUES (?1,'hangul')", [&tag])
            .unwrap();
        conn.execute(
            "INSERT INTO note_tags(note_id, tag_id, set_by) VALUES (?1,?2,'import')",
            params![note_a, tag],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO workspace_regions(id, workspace_id, name, position, created_at)
             VALUES (?1,?2,'Hanseong',0,?3)",
            params![region, ws, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO note_regions(id, note_id, name, lat, lng, position, created_at)
             VALUES (?1,?2,'Gyeongbok',37.5,127.0,0,?3)",
            params![new_id(), note_a, now],
        )
        .unwrap();
        // GRILL-2026-09-07 D2: note_dates (추가 날짜) — note_regions 와 같은 급의 사용자
        // 콘텐츠라 remap/merge 경로 모두 이걸 보존해야 한다. PLAN-2026-09-08-dates-rebuild.md W1:
        // position=1(관련 날짜, 대표는 위에서 이미 position=0 으로 심었다).
        conn.execute(
            "INSERT INTO note_dates(id, note_id, position, year, month, day, remind, created_at)
             VALUES (?1,?2,1,1446,9,1,0,?3)",
            params![new_id(), note_a, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO note_related_exclusions(id_1, id_2, created_at) VALUES (?1,?2,?3)",
            params![note_a, note_b, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO attachments(id, note_id, name, kind, rel_path, position, created_at)
             VALUES (?1,?2,'file.txt','doc','file.txt',0,?3)",
            params![new_id(), note_a, now],
        )
        .unwrap();
        (ws, folder, note_a)
    }

}

#[cfg(test)]
mod chart_url_tests {
    use super::remap_chart_url;
    use std::collections::HashMap;

    /// chart url 은 섹션 부분만 옮기고 차트 id 는 그대로, 맵에 없는 섹션·`#` 없는 url 은 그대로.
    #[test]
    fn remap_chart_url_moves_only_the_section_part() {
        let map: HashMap<String, String> = [("old-sec".to_string(), "new-sec".to_string())].into();
        assert_eq!(remap_chart_url("old-sec#c1", &map), "new-sec#c1");
        assert_eq!(remap_chart_url("other#c1", &map), "other#c1");
        assert_eq!(remap_chart_url("no-hash", &map), "no-hash");
    }
}

#[cfg(test)]
mod wiki_pointer_tests {
    use super::*;

    /// 노트북 설정 넣기는 세컨드 브레인 포인터를 넣지 않는다 — 폴더·노트가 들어온 뒤 carry_brain_pointers 가 id 를 옮겨 넣는다
    /// (2026-10-29 개정 전에는 아예 비웠다). 왕복은 transfer/brain_tests.rs.
    #[test]
    fn notebook_settings_leave_brain_pointers_to_carry_brain_pointers() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        conn.execute("INSERT INTO workspaces(id, name, created_at) VALUES ('wx','x','t')", []).unwrap();
        let row = |k: &str, v: &str| WorkspaceSettingRow { workspace_id: "wx".into(), key: k.into(), value: v.into() };
        let rows = vec![row("wiki_folder_id", "\"f\""), row("wiki_index_note_id", "\"n\""), row("brain_folder_id", "\"b\""), row("ui_lang", "\"fr\"")];
        let tx = conn.transaction().unwrap();
        insert_notebook_settings(&tx, &rows, &[], &["wx".to_string()]).unwrap();
        tx.commit().unwrap();
        let keys: Vec<String> = conn
            .prepare("SELECT key FROM workspace_settings WHERE workspace_id='wx' ORDER BY key")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(keys, vec!["ui_lang"]);
    }
}
