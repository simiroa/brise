// repo/transfer/mirror.rs — OKF 내보내기·디스크 미러(PLAN-2026-11-02-knowledge-envelope K5, 장기 유지 L11 흡수).
//
// 렌더러는 하나(render.rs `render_okf` — MCP knowledge_get 과 같은 출력). 한 노트북을 폴더 트리로 쓴다:
//   <root>/index.md(okf_version 0.2 + 미러 안내 주석 + 최상위 폴더) · <root>/log.md(최근 30일) · <폴더>/index.md · <폴더>/<제목>-<id8>.md
//   <root>/.brise-mirror.json(노트 id → 상대 경로 — 지움·이름 바꿈·이동을 옛 파일 삭제로 반영) · <root>/_inbox/(놓기 폴더)
// 한 방향: 앱 → 디스크. 미러 파일을 바깥에서 고쳐도 앱은 읽지 않고 다음 쓰기에서 덮는다(루트 index.md 첫 줄 주석으로 알림).
// 놓기 폴더 `_inbox/*.md` 만 원천 노트로 들어온다 — knowledge_drop 과 같은 관문(okf::drop_note: 오염 표식·하루 상한), 처리한 파일은 `_inbox/imported/`.
// AI 제외 폴더(부모 상속 포함)는 언제나 뺀다 — 앱 밖 평문 사본에 싣지 않는다.
// 워커(`start`)는 변경 버스(events::subscribe)를 받아 3초 조용하면 바뀐 노트만, 노트로 좁힐 수 없는 변경(가져오기 등)이면 전체를 다시 쓴다.
use crate::error::{db as dberr, io, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

pub const MIRROR_PATH_KEY: &str = "okf_mirror_path";
const MANIFEST: &str = ".brise-mirror.json";
pub const INBOX_DIR: &str = "_inbox";
/// 놓기 폴더 파일 하나의 상한(바이트) — 넘으면 건너뛰고 진단.
const INBOX_MAX_BYTES: u64 = 512 * 1024;
/// 놓기 폴더로 들어온 노트의 생성자 이름(agent:mirror-inbox) — knowledge_drop 의 하루 상한도 이 이름 기준.
pub const INBOX_CLIENT: &str = "mirror-inbox";
const QUIET_SECS: u64 = 3;
const INBOX_SCAN_SECS: u64 = 30;

/// 노트북의 미러 경로. 비면 None.
pub fn mirror_config(conn: &Connection, ws: &str) -> AppResult<Option<PathBuf>> {
    let path = crate::repo::settings::notebook_setting_raw(conn, ws, MIRROR_PATH_KEY)?.and_then(|v| v.as_str().map(str::to_string)).filter(|s| !s.trim().is_empty());
    Ok(path.map(PathBuf::from))
}

fn excluded(conn: &Connection, folder_id: &str) -> bool {
    crate::repo::folders::effective_exclusions(conn, folder_id).ok().flatten().is_none_or(|(_, ai)| ai)
}

/// 폴더 id → 상대 디렉터리(부모/자기, slug). 1단 중첩.
fn folder_dirs(conn: &Connection, ws: &str) -> AppResult<BTreeMap<String, (String, String, Option<String>)>> {
    let mut stmt = conn.prepare("SELECT id, name, parent_id FROM folders WHERE workspace_id=?1 ORDER BY name, id").map_err(dberr)?;
    let rows: Vec<(String, String, Option<String>)> = stmt.query_map([ws], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
    let slug = |name: &str, id: &str| {
        let s = super::render::slugify(name);
        if s.is_empty() { id.chars().take(8).collect() } else { s }
    };
    let names: BTreeMap<String, String> = rows.iter().map(|(id, n, _)| (id.clone(), slug(n, id))).collect();
    let mut out = BTreeMap::new();
    for (id, name, parent) in &rows {
        let dir = match parent.as_ref().and_then(|p| names.get(p)) {
            Some(p) => format!("{p}/{}", names[id]),
            None => names[id].clone(),
        };
        out.insert(id.clone(), (dir, name.clone(), parent.clone()));
    }
    Ok(out)
}

fn note_rel(dir: &str, title: &str, id: &str) -> String {
    let s = super::render::slugify(title);
    let base = if s.is_empty() { "untitled".to_string() } else { s };
    format!("{dir}/{base}-{}.md", id.chars().take(8).collect::<String>())
}

fn read_manifest(root: &Path) -> BTreeMap<String, String> {
    std::fs::read_to_string(root.join(MANIFEST)).ok().and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok()).and_then(|v| serde_json::from_value(v["notes"].clone()).ok()).unwrap_or_default()
}

fn write_manifest(root: &Path, notes: &BTreeMap<String, String>) -> AppResult<()> {
    std::fs::write(root.join(MANIFEST), serde_json::json!({ "notes": notes }).to_string()).map_err(io)
}

/// 같으면 쓰지 않는다(미러를 git 으로 보는 사람에게 헛 diff 를 만들지 않게). 반환: 썼는가.
fn write_if_changed(path: &Path, body: &str) -> AppResult<bool> {
    if std::fs::read_to_string(path).ok().as_deref() == Some(body) {
        return Ok(false);
    }
    if let Some(p) = path.parent() {
        std::fs::create_dir_all(p).map_err(io)?;
    }
    std::fs::write(path, body).map_err(io)?;
    Ok(true)
}

fn quote(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into())
}

/// 미러에 실을 노트들(id, 제목, 폴더 id) — 휴지통·AI 제외 폴더 빼고.
fn live_notes(conn: &Connection, ws: &str) -> AppResult<Vec<(String, String, String)>> {
    let mut stmt = conn
        .prepare("SELECT n.id, n.title, n.folder_id FROM notes n JOIN folders f ON f.id=n.folder_id WHERE f.workspace_id=?1 AND n.deleted_at IS NULL ORDER BY n.id")
        .map_err(dberr)?;
    let rows: Vec<(String, String, String)> = stmt.query_map([ws], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map_err(dberr)?.collect::<Result<_, _>>().map_err(dberr)?;
    Ok(rows.into_iter().filter(|(_, _, f)| !excluded(conn, f)).collect())
}

/// 폴더 index.md 들과 루트 index.md·log.md — 노트가 바뀔 때마다 싸게 다시 만든다(같으면 안 쓴다).
fn write_indexes(conn: &Connection, ws: &str, root: &Path, notes: &[(String, String, String)], manifest: &BTreeMap<String, String>, now: &str) -> AppResult<()> {
    let dirs = folder_dirs(conn, ws)?;
    let visible = |f: &str| !excluded(conn, f);
    let ws_name: String = conn.query_row("SELECT name FROM workspaces WHERE id=?1", [ws], |r| r.get(0)).optional().map_err(dberr)?.unwrap_or_default();
    let mut top = format!(
        "---\nokf_version: \"0.2\"\ntitle: {}\ngenerated: {{ by: \"process:mirror\", at: {} }}\n---\n\n<!-- Brise 디스크 미러 — 여기서 고친 내용은 앱에 반영되지 않고 다음 쓰기에서 덮어씁니다. 새 메모는 {INBOX_DIR}/ 에 .md 로 넣으세요. -->\n\n",
        quote(&ws_name),
        quote(now)
    );
    for (id, (dir, name, parent)) in &dirs {
        if parent.is_none() && visible(id) {
            top.push_str(&format!("- [{name}/]({dir}/index.md)\n"));
        }
    }
    top.push_str("- [변경 기록](log.md)\n");
    write_if_changed(&root.join("index.md"), &top)?;
    for (id, (dir, name, _)) in dirs.iter().filter(|(id, _)| visible(id)) {
        let mut body = format!("---\ntitle: {}\n---\n\n", quote(name));
        for (cid, (cdir, cname, cparent)) in &dirs {
            if cparent.as_deref() == Some(id.as_str()) && visible(cid) {
                let rel = cdir.rsplit('/').next().unwrap_or(cdir);
                body.push_str(&format!("- [{cname}/]({rel}/index.md)\n"));
            }
        }
        for (nid, title, f) in notes.iter().filter(|(_, _, f)| f == id) {
            let _ = f;
            let Some(rel) = manifest.get(nid) else { continue };
            let file = rel.rsplit('/').next().unwrap_or(rel);
            let desc = crate::repo::knowledge::description_of(conn, nid)?.map(|d| format!(" — {d}")).unwrap_or_default();
            body.push_str(&format!("- [{}]({file}){desc}\n", title.replace(['[', ']'], " ")));
        }
        write_if_changed(&root.join(dir).join("index.md"), &body)?;
    }
    let since = crate::repo::automation::runs::parse_ts(now).map(|t| (t - chrono::Duration::days(30)).to_rfc3339()).unwrap_or_default();
    write_if_changed(&root.join("log.md"), &crate::repo::okf::log(conn, ws, &since, None)?)?;
    Ok(())
}

fn render_note(conn: &Connection, id: &str) -> AppResult<String> {
    super::render::render_okf(conn, &crate::repo::notes::note_detail(conn, id)?)
}

/// 노트북 전체를 다시 쓴다(첫 쓰기·대량 변경 뒤). 매니페스트에만 있고 이제 없는 파일은 지운다. 반환: 쓴 노트 파일 수.
pub fn write_all(conn: &Connection, ws: &str, root: &Path, now: &str) -> AppResult<usize> {
    std::fs::create_dir_all(root.join(INBOX_DIR)).map_err(io)?;
    let dirs = folder_dirs(conn, ws)?;
    let notes = live_notes(conn, ws)?;
    let old = read_manifest(root);
    let mut manifest = BTreeMap::new();
    let mut written = 0;
    for (id, title, folder) in &notes {
        let Some((dir, ..)) = dirs.get(folder) else { continue };
        let rel = note_rel(dir, title, id);
        if write_if_changed(&root.join(&rel), &render_note(conn, id)?)? {
            written += 1;
        }
        manifest.insert(id.clone(), rel);
    }
    for (id, rel) in &old {
        if manifest.get(id) != Some(rel) {
            let _ = std::fs::remove_file(root.join(rel));
        }
    }
    write_manifest(root, &manifest)?;
    write_indexes(conn, ws, root, &notes, &manifest, now)?;
    Ok(written)
}

/// 바뀐 노트만(3초 모아 쓰기). 지워졌거나 AI 제외로 빠진 노트는 파일을 지우고, 이름·폴더가 바뀌었으면 옛 파일을 지운다.
pub fn write_some(conn: &Connection, ws: &str, root: &Path, ids: &HashSet<String>, now: &str) -> AppResult<usize> {
    let mut manifest = read_manifest(root);
    if manifest.is_empty() {
        return write_all(conn, ws, root, now);
    }
    let dirs = folder_dirs(conn, ws)?;
    let notes = live_notes(conn, ws)?;
    let by_id: BTreeMap<&str, (&str, &str)> = notes.iter().map(|(i, t, f)| (i.as_str(), (t.as_str(), f.as_str()))).collect();
    let mut written = 0;
    for id in ids {
        let old = manifest.remove(id);
        match by_id.get(id.as_str()).and_then(|(t, f)| dirs.get(*f).map(|(d, ..)| note_rel(d, t, id))) {
            Some(rel) => {
                if old.as_ref().is_some_and(|o| o != &rel) {
                    let _ = std::fs::remove_file(root.join(old.as_ref().unwrap()));
                }
                if write_if_changed(&root.join(&rel), &render_note(conn, id)?)? {
                    written += 1;
                }
                manifest.insert(id.clone(), rel);
            }
            None => {
                if let Some(o) = old {
                    let _ = std::fs::remove_file(root.join(o));
                }
            }
        }
    }
    write_manifest(root, &manifest)?;
    write_indexes(conn, ws, root, &notes, &manifest, now)?;
    Ok(written)
}

/// 놓기 폴더 — `_inbox/*.md` 를 원천 노트로(knowledge_drop 과 같은 관문), 처리한 파일은 `_inbox/imported/`. 반환: 가져온 수.
pub fn scan_inbox(conn: &mut Connection, ws: &str, root: &Path, now: &str) -> AppResult<usize> {
    let inbox = root.join(INBOX_DIR);
    let Ok(entries) = std::fs::read_dir(&inbox) else { return Ok(0) };
    let mut n = 0;
    for e in entries.flatten() {
        let p = e.path();
        if !p.is_file() || p.extension().and_then(|x| x.to_str()).map(|x| x.eq_ignore_ascii_case("md")) != Some(true) {
            continue;
        }
        if e.metadata().map(|m| m.len()).unwrap_or(0) > INBOX_MAX_BYTES {
            crate::diag::warn("mirror", "inbox_too_large", format!("skipped a file over {INBOX_MAX_BYTES} bytes"));
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&p) else {
            crate::diag::warn("mirror", "inbox_read_failed", "not UTF-8 or unreadable");
            continue;
        };
        let title = p.file_stem().and_then(|s| s.to_str()).map(str::to_string);
        match crate::repo::okf::drop_note(conn, ws, INBOX_CLIENT, title.as_deref(), &text, now) {
            Ok(_) => {
                let done = inbox.join("imported");
                let moved = std::fs::create_dir_all(&done).and_then(|_| std::fs::rename(&p, done.join(e.file_name())));
                if let Err(err) = moved {
                    crate::diag::warn("mirror", "inbox_move_failed", err.kind().to_string());
                }
                n += 1;
            }
            Err(err) => {
                crate::diag::warn("mirror", "inbox_import_failed", err.code().to_string());
                break; // 상한 등 — 나머지는 다음 훑기에서
            }
        }
    }
    Ok(n)
}

/// 일회성 OKF 내보내기 — `dest/<노트북 slug>/` 에 미러와 같은 모양으로(AI 제외 폴더는 뺀다). 반환: 그 폴더.
pub fn export_okf(conn: &Connection, ws: &str, dest: &Path, now: &str) -> AppResult<PathBuf> {
    let name: String = conn.query_row("SELECT name FROM workspaces WHERE id=?1", [ws], |r| r.get(0)).map_err(dberr)?;
    let slug = super::render::slugify(&name);
    let root = dest.join(if slug.is_empty() { "brise-okf".to_string() } else { slug });
    write_all(conn, ws, &root, now)?;
    Ok(root)
}

/// 미러가 켜진 노트북들 — (id, 경로).
fn mirrored(conn: &Connection) -> Vec<(String, PathBuf)> {
    let ids: Vec<String> = conn.prepare("SELECT id FROM workspaces").and_then(|mut s| s.query_map([], |r| r.get(0)).map(|r| r.filter_map(Result::ok).collect())).unwrap_or_default();
    ids.into_iter().filter_map(|ws| mirror_config(conn, &ws).ok().flatten().map(|p| (ws, p))).collect()
}

fn ws_of_note(conn: &Connection, id: &str) -> Option<String> {
    conn.query_row("SELECT f.workspace_id FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1", params![id], |r| r.get(0)).ok()
}

fn flush(conn: &mut Connection, full: bool, ids: &HashSet<String>) {
    let now = crate::util::now_iso();
    for (ws, root) in mirrored(conn) {
        let mine: HashSet<String> = ids.iter().filter(|i| ws_of_note(conn, i).as_deref() == Some(ws.as_str()) || ws_of_note(conn, i).is_none()).cloned().collect();
        let r = if full { write_all(conn, &ws, &root, &now) } else if mine.is_empty() { continue } else { write_some(conn, &ws, &root, &mine, &now) };
        if let Err(e) = r {
            crate::diag::warn("mirror", "write_failed", e.code().to_string());
        }
    }
}

/// 미러 워커 — 앱 부팅 때 한 번(lib.rs setup). 자기 연결·자기 런타임(automation::start 와 같은 방식).
pub fn start(data_dir: PathBuf) {
    std::thread::spawn(move || {
        let mut conn = match crate::db::open(&crate::db::db_path(&data_dir)) {
            Ok(c) => c,
            Err(e) => {
                crate::diag::worker_stopped("mirror", &format!("failed to open background connection: {e}"));
                return;
            }
        };
        let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
            Ok(rt) => rt,
            Err(e) => {
                crate::diag::worker_stopped("mirror", &format!("failed to build tokio runtime: {e}"));
                return;
            }
        };
        rt.block_on(async move {
            let mut rx = crate::events::subscribe();
            let mut pending: HashSet<String> = HashSet::new();
            let mut full = true; // 부팅 직후 한 번 전체(꺼져 있던 사이의 변경)
            let mut last_inbox = std::time::Instant::now() - std::time::Duration::from_secs(INBOX_SCAN_SECS);
            loop {
                match tokio::time::timeout(std::time::Duration::from_secs(QUIET_SECS), rx.recv()).await {
                    Ok(Ok(msg)) => {
                        let v: serde_json::Value = serde_json::from_str(&msg).unwrap_or_default();
                        if v.get("event").and_then(|e| e.as_str()) != Some("remote-note-write") {
                            continue;
                        }
                        match v.get("note_id").and_then(|i| i.as_str()) {
                            Some(id) => {
                                pending.insert(id.to_string());
                            }
                            None => full = true, // 노트로 좁힐 수 없는 변경(가져오기·폴더) — 전체 다시 쓰기
                        }
                    }
                    Ok(Err(tokio::sync::broadcast::error::RecvError::Lagged(_))) => full = true,
                    Ok(Err(tokio::sync::broadcast::error::RecvError::Closed)) => break,
                    Err(_) => {
                        if full || !pending.is_empty() {
                            flush(&mut conn, full, &pending);
                            full = false;
                            pending.clear();
                        }
                        if last_inbox.elapsed().as_secs() >= INBOX_SCAN_SECS {
                            last_inbox = std::time::Instant::now();
                            let now = crate::util::now_iso();
                            for (ws, root) in mirrored(&conn) {
                                match scan_inbox(&mut conn, &ws, &root, &now) {
                                    Ok(n) if n > 0 => crate::events::publish(None, true),
                                    Ok(_) => {}
                                    Err(e) => crate::diag::warn("mirror", "inbox_scan_failed", e.code().to_string()),
                                }
                            }
                        }
                    }
                }
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 설정 키 왕복(함정 3 — allowlist arm 이 없으면 저장이 조용히 실패한다): 절대 경로·빈 문자열은 받고 상대 경로는 거부.
    #[test]
    fn mirror_setting_keys_round_trip_through_the_allowlist() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let abs = if cfg!(windows) { "D:\\mirror\\brise" } else { "/tmp/brise-mirror" };
        let mut e = std::collections::BTreeMap::new();
        e.insert(MIRROR_PATH_KEY.to_string(), serde_json::json!(abs));
        crate::repo::settings::set(&mut conn, &e).unwrap();
        let active = crate::repo::folders::active_workspace_id(&conn).unwrap();
        assert_eq!(mirror_config(&conn, &active).unwrap(), Some(PathBuf::from(abs)));
        assert!(crate::repo::settings_schema::validate_setting(MIRROR_PATH_KEY, &serde_json::json!("")).is_ok());
        assert!(crate::repo::settings_schema::validate_setting(MIRROR_PATH_KEY, &serde_json::json!("relative/dir")).is_err());
        let _ = ws;
    }

    #[test]
    fn mirror_writes_tree_reflects_rename_and_delete_and_imports_the_inbox_through_the_drop_gate() {
        let (mut conn, ws) = crate::automation::report::tests::setup();
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("mirror");
        let material = crate::repo::automation::brain::folder_with_role(&conn, &ws, "material").unwrap().unwrap();
        conn.execute("INSERT INTO folders(id, workspace_id, name, created_at, ai_excluded) VALUES ('f-x', ?1, '비공개', 'x', 1)", [&ws]).unwrap();
        let a = crate::repo::notes::create(&mut conn, &material, Some("첫 노트".into()), None).unwrap().note.id;
        let hidden = crate::repo::notes::create(&mut conn, "f-x", Some("비밀".into()), None).unwrap().note.id;
        let now = "2026-11-03T00:00:00Z";
        assert!(write_all(&conn, &ws, &root, now).unwrap() >= 1);
        let manifest = read_manifest(&root);
        let rel = manifest.get(&a).unwrap().clone();
        let text = std::fs::read_to_string(root.join(&rel)).unwrap();
        assert!(text.starts_with("---\ntype: ") && text.contains("title: \"첫 노트\""), "{text}");
        assert!(!manifest.contains_key(&hidden), "AI 제외 폴더 노트는 미러에 없다");
        assert!(std::fs::read_to_string(root.join("index.md")).unwrap().contains("okf_version: \"0.2\""));
        // 두 번째 쓰기 = 바뀐 것 없음.
        assert_eq!(write_all(&conn, &ws, &root, now).unwrap(), 0);
        // 바깥 편집은 앱에 반영되지 않고 다음 쓰기에서 덮인다.
        std::fs::write(root.join(&rel), "바깥에서 고침").unwrap();
        let before: String = conn.query_row("SELECT title FROM notes WHERE id=?1", [&a], |r| r.get(0)).unwrap();
        write_some(&conn, &ws, &root, &HashSet::from([a.clone()]), now).unwrap();
        assert!(std::fs::read_to_string(root.join(&rel)).unwrap().contains("title: \"첫 노트\""));
        assert_eq!(before, "첫 노트");
        // 이름 바꿈 → 옛 파일은 지워지고 새 파일.
        conn.execute("UPDATE notes SET title='새 이름' WHERE id=?1", [&a]).unwrap();
        write_some(&conn, &ws, &root, &HashSet::from([a.clone()]), now).unwrap();
        assert!(!root.join(&rel).exists());
        let rel2 = read_manifest(&root).get(&a).unwrap().clone();
        assert!(root.join(&rel2).exists());
        // 휴지통 → 파일 삭제.
        conn.execute("UPDATE notes SET deleted_at='x' WHERE id=?1", [&a]).unwrap();
        write_some(&conn, &ws, &root, &HashSet::from([a.clone()]), now).unwrap();
        assert!(!root.join(&rel2).exists());
        // 놓기 폴더 → 원천 노트 하나(agent:mirror-inbox, 오염 표식), 파일은 imported/ 로.
        std::fs::write(root.join(INBOX_DIR).join("바깥 메모.md"), "바깥에서 넣은 메모").unwrap();
        assert_eq!(scan_inbox(&mut conn, &ws, &root, now).unwrap(), 1);
        assert!(root.join(INBOX_DIR).join("imported").join("바깥 메모.md").exists());
        let (role, by): (Option<String>, String) = conn
            .query_row("SELECT f.auto_role, k.generated_by FROM notes n JOIN folders f ON f.id=n.folder_id JOIN note_knowledge k ON k.note_id=n.id WHERE n.title='바깥 메모'", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!((role.as_deref(), by.as_str()), (Some("source"), "agent:mirror-inbox"));
        assert_eq!(scan_inbox(&mut conn, &ws, &root, now).unwrap(), 0, "처리한 파일은 다시 안 읽는다");
    }
}
