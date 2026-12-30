// repo: doc_import::html_import — .html/.htm 가져오기 (PLAN-2026-12-19-qa2 지시서 C1)
//
// 글자는 **한 글자도 다시 쓰지 않는다**(서식이 흔들린다). `<img src>` 의 **값 범위만** 바꾼다.
//   · `data:image/(png|jpeg|gif|webp|avif);base64,…` → 풀어서 첨부로 저장 → `att:<id>`
//   · 같은 폴더 아래 상대 경로 그림 → 실제 경로를 풀어(canonicalize) HTML 폴더 안일 때만 첨부 → `att:<id>`
//   · 인터넷 그림(http·https·`//`) → **내려받지 않는다**. 그대로 두고 `image_remote` 로만 센다(정화 규칙이 막는다)
//   · 절대 경로 · `file:` · 네트워크 공유(`\\host`) · 폴더 밖(`..`/심볼릭 링크) · 못 찾은 그림 → 그대로 두고 `image_missing`
//   · 웹뷰가 못 그리는 형식 · 크기·개수 상한 → `image_format` · `image_limit`
// 스캐너는 주석 · `<script>` · `<style>` 안은 보지 않는다. CSS `url(data:…)` 은 범위 밖(그대로 둔다).
// 정화 규칙·샌드박스·CSP·허용 주소는 건드리지 않는다 — 이 모듈은 `src` 를 `att:` 로 바꿀 뿐이고 `att:` 해석은 기존 길이다.
use super::{DocImportDropped, ImageData, IMAGE_EXTS, MAX_DOC_FILE_BYTES, MAX_IMAGES, MAX_IMAGES_TOTAL_BYTES, MAX_IMAGE_BYTES};
use base64::Engine as _;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// `src` 값이 차지하는 바이트 범위와, 그 자리에 들어갈 그림(`images` 의 자리).
struct Rewrite {
    start: usize,
    end: usize,
    image: usize,
}

#[derive(serde::Serialize, Debug, Clone, PartialEq, Eq)]
pub struct FetchRemoteImagesOutput {
    pub body_md: String,
    pub updated_at: String,
    pub section_updated_at: String,
    pub downloaded: usize,
    pub failed: usize,
    pub blocked: usize,
    pub attachment_ids: Vec<String>,
}

/// 원격 그림 클릭 다운로드 상한(가져오기 자동 실행은 절대 하지 않는다).
const MAX_REMOTE_IMAGES: usize = 100;
const MAX_REMOTE_IMAGE_BYTES: usize = 16 * 1024 * 1024;
const MAX_REMOTE_TOTAL_BYTES: u64 = 64 * 1024 * 1024;
const REMOTE_TIMEOUT_SECS: u64 = 10;
const REMOTE_MAX_REDIRECTS: usize = 5;
const REMOTE_USER_AGENT: &str = "Brise-HtmlImageFetch/1.0";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FetchErr {
    Blocked,
    Failed,
}

pub(super) struct HtmlScan {
    text: String,
    pub(super) images: Vec<ImageData>,
    rewrites: Vec<Rewrite>,
    pub(super) dropped: Vec<DocImportDropped>,
}

fn apply_rewrites(text: &str, rewrites: &[Rewrite], ids: &[String]) -> String {
    let mut out = String::with_capacity(text.len() + rewrites.len() * 40);
    let mut at = 0;
    for r in rewrites {
        out.push_str(&text[at..r.start]);
        out.push_str("att:");
        out.push_str(&ids[r.image]);
        at = r.end;
    }
    out.push_str(&text[at..]);
    out
}

impl HtmlScan {
    /// 저장된 첨부 id(= `images` 와 같은 순서)로 `src` 값만 바꾼 본문.
    pub(super) fn apply(&self, ids: &[String]) -> String {
        apply_rewrites(&self.text, &self.rewrites, ids)
    }
}

#[derive(Default)]
struct Counts {
    remote: u32,
    missing: u32,
    format: u32,
    limit: u32,
}

struct Pool {
    images: Vec<ImageData>,
    total: u64,
    by_hash: HashMap<[u8; 32], usize>,
}

impl Pool {
    /// 같은 바이트는 한 장만 — 그림 번호. 상한을 넘으면 None(호출자가 `image_limit`).
    fn add(&mut self, name: String, bytes: Vec<u8>) -> Option<usize> {
        let hash: [u8; 32] = Sha256::digest(&bytes).into();
        if let Some(&i) = self.by_hash.get(&hash) {
            return Some(i);
        }
        if self.images.len() >= MAX_IMAGES || self.total + bytes.len() as u64 > MAX_IMAGES_TOTAL_BYTES {
            return None;
        }
        self.total += bytes.len() as u64;
        self.images.push(ImageData { name, bytes });
        self.by_hash.insert(hash, self.images.len() - 1);
        Some(self.images.len() - 1)
    }
}

pub(super) fn scan(path: &Path) -> crate::error::AppResult<HtmlScan> {
    let len = std::fs::metadata(path).map_err(crate::error::io)?.len();
    if len > MAX_DOC_FILE_BYTES {
        return Err(crate::error::AppError::Validation("html file is too large to import".into()));
    }
    // UTF-8 우선, 실패 시 CP949 — 지금까지의 HTML 읽기와 같다.
    let text = crate::repo::csv_import::read_text_with_fallback(path)?;
    let base = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| Path::new("."));
    let base_canon = std::fs::canonicalize(base).ok();
    Ok(scan_text(text, base_canon.as_deref()))
}

/// HTML 본문에서 주석·`<script>`·`<style>` 를 건너뛰고 `<img src>` 값의 바이트 범위를 모은다.
fn collect_img_src_ranges(text: &str) -> Vec<(usize, usize)> {
    let lower = text.to_ascii_lowercase(); // 바이트 위치가 text 와 같다
    let b = text.as_bytes();
    let lb = lower.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] != b'<' {
            i += 1;
            continue;
        }
        if lb[i..].starts_with(b"<!--") {
            i = find(lb, i + 4, b"-->").map_or(b.len(), |e| e + 3);
            continue;
        }
        let raw_end = [&b"<script"[..], &b"<style"[..]].iter().find(|t| lb[i..].starts_with(t)).map(|t| {
            let close: &[u8] = if t.len() == 7 { b"</script" } else { b"</style" };
            close
        });
        if let Some(close) = raw_end {
            i = find(lb, i + 1, close).unwrap_or(b.len());
            if i < b.len() {
                i += 1;
            }
            continue;
        }
        if lb[i..].starts_with(b"<img") && lb.get(i + 4).is_some_and(|c| c.is_ascii_whitespace() || *c == b'/' || *c == b'>') {
            let (end, src) = parse_img(b, i + 4);
            if let Some(range) = src {
                out.push(range);
            }
            i = end;
            continue;
        }
        i += 1;
    }
    out
}

fn scan_text(text: String, base_canon: Option<&Path>) -> HtmlScan {
    let mut pool = Pool { images: Vec::new(), total: 0, by_hash: HashMap::new() };
    let mut rewrites = Vec::new();
    let mut counts = Counts::default();
    let mut data_seq = 0usize;
    for (vs, ve) in collect_img_src_ranges(&text) {
        let value = &text[vs..ve];
        if let Some(image) = classify(value, base_canon, &mut pool, &mut data_seq, &mut counts) {
            rewrites.push(Rewrite { start: vs, end: ve, image });
        }
    }
    let mut dropped = Vec::new();
    for (kind, count) in [
        ("image_remote", counts.remote),
        ("image_missing", counts.missing),
        ("image_format", counts.format),
        ("image_limit", counts.limit),
    ] {
        if count > 0 {
            dropped.push(DocImportDropped { kind: kind.to_string(), count });
        }
    }
    HtmlScan { text, images: pool.images, rewrites, dropped }
}

fn find(hay: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    if from >= hay.len() {
        return None;
    }
    hay[from..].windows(needle.len()).position(|w| w == needle).map(|p| p + from)
}

/// `<img` 뒤에서 속성을 읽는다 — (태그 끝 위치, 첫 `src` 값의 바이트 범위). 따옴표 안의 `>` 는 끝이 아니다.
fn parse_img(b: &[u8], mut i: usize) -> (usize, Option<(usize, usize)>) {
    let mut src = None;
    loop {
        while i < b.len() && (b[i].is_ascii_whitespace() || b[i] == b'/') {
            i += 1;
        }
        if i >= b.len() {
            return (b.len(), src);
        }
        if b[i] == b'>' {
            return (i + 1, src);
        }
        let ns = i;
        while i < b.len() && !b[i].is_ascii_whitespace() && !matches!(b[i], b'=' | b'>' | b'/') {
            i += 1;
        }
        let name_is_src = b[ns..i].eq_ignore_ascii_case(b"src");
        let mut j = i;
        while j < b.len() && b[j].is_ascii_whitespace() {
            j += 1;
        }
        if j < b.len() && b[j] == b'=' {
            j += 1;
            while j < b.len() && b[j].is_ascii_whitespace() {
                j += 1;
            }
            let (vs, ve, next);
            if j < b.len() && (b[j] == b'"' || b[j] == b'\'') {
                let q = b[j];
                vs = j + 1;
                ve = b[vs..].iter().position(|c| *c == q).map_or(b.len(), |p| p + vs);
                next = (ve + 1).min(b.len());
            } else {
                vs = j;
                let mut e = j;
                while e < b.len() && !b[e].is_ascii_whitespace() && b[e] != b'>' {
                    e += 1;
                }
                ve = e;
                next = e;
            }
            if name_is_src && src.is_none() && ve > vs {
                src = Some((vs, ve));
            }
            i = next;
        } else if j == i && ns == i {
            i += 1; // 이름이 비었다 — 무한 루프 방지
        }
    }
}

const DATA_MIMES: [(&str, &str); 5] =
    [("png", "png"), ("jpeg", "jpg"), ("gif", "gif"), ("webp", "webp"), ("avif", "avif")];

/// `src` 값 하나 → 그림 번호(바꿀 때) 또는 None(그대로 두고 `counts` 에 센다).
fn classify(value: &str, base_canon: Option<&Path>, pool: &mut Pool, seq: &mut usize, c: &mut Counts) -> Option<usize> {
    let v = value.trim();
    let low = v.to_ascii_lowercase();
    if low.starts_with("data:") {
        let Some((meta, payload)) = v[5..].split_once(',') else {
            c.format += 1;
            return None;
        };
        let meta = meta.to_ascii_lowercase();
        let mut parts = meta.split(';');
        let mime = parts.next().unwrap_or("").trim().to_string();
        let is_b64 = parts.any(|p| p.trim() == "base64");
        let ext = mime.strip_prefix("image/").and_then(|m| DATA_MIMES.iter().find(|(k, _)| *k == m)).map(|(_, e)| *e);
        let Some(ext) = ext.filter(|_| is_b64) else {
            c.format += 1; // svg · 퍼센트 인코딩 data · 모르는 형식 — 그대로 둔다(정화가 판단)
            return None;
        };
        let payload: String = payload.chars().filter(|ch| !ch.is_ascii_whitespace()).collect();
        if (payload.len() as u64 / 4) * 3 > MAX_IMAGE_BYTES {
            c.limit += 1;
            return None;
        }
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(payload.trim_end_matches('=')).or_else(|_| {
            base64::engine::general_purpose::STANDARD_NO_PAD.decode(payload.trim_end_matches('='))
        }) else {
            c.format += 1;
            return None;
        };
        if bytes.is_empty() || bytes.len() as u64 > MAX_IMAGE_BYTES {
            c.limit += 1;
            return None;
        }
        let n = *seq + 1;
        let got = pool.add(format!("image{n}.{ext}"), bytes);
        if got.is_none() {
            c.limit += 1;
        } else {
            *seq += 1;
        }
        return got;
    }
    if low.starts_with("http://") || low.starts_with("https://") || low.starts_with("//") {
        c.remote += 1; // 내려받지 않는다
        return None;
    }
    let Some(file) = resolve_local(v, base_canon) else {
        c.missing += 1;
        return None;
    };
    let ext = file.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !IMAGE_EXTS.contains(&ext.as_str()) && ext != "avif" {
        c.format += 1;
        return None;
    }
    match std::fs::metadata(&file) {
        Ok(m) if m.is_file() && m.len() <= MAX_IMAGE_BYTES => {}
        Ok(m) if m.is_file() => {
            c.limit += 1;
            return None;
        }
        _ => {
            c.missing += 1;
            return None;
        }
    }
    let Ok(bytes) = std::fs::read(&file) else {
        c.missing += 1;
        return None;
    };
    let name = file.file_name().and_then(|n| n.to_str()).unwrap_or("image").to_string();
    let got = pool.add(name, bytes);
    if got.is_none() {
        c.limit += 1;
    }
    got
}

/// 상대 경로 → HTML 폴더 **안** 파일의 실제 경로. 절대 경로 · 스킴(`file:` `C:` …) · 네트워크 공유 · 폴더 밖이면 None.
fn resolve_local(src: &str, base_canon: Option<&Path>) -> Option<PathBuf> {
    let base = base_canon?;
    let s = src.split(['#', '?']).next().unwrap_or("").replace("&amp;", "&");
    let decoded = percent_decode(&s)?;
    // 디코드한 뒤에도 본다 — `%2F` `C%3A` 로 숨긴 절대 경로·드라이브 경로를 걸러낸다.
    if decoded.is_empty() || decoded.contains('\0') || decoded.contains(':') || decoded.starts_with(['/', '\\']) {
        return None;
    }
    let real = std::fs::canonicalize(base.join(&decoded)).ok()?;
    real.starts_with(base).then_some(real)
}

fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let h = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(h, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn normalize_remote_url(raw: &str) -> Option<String> {
    let s = raw.trim().replace("&amp;", "&");
    let low = s.to_ascii_lowercase();
    if low.starts_with("http://") || low.starts_with("https://") {
        Some(s)
    } else if s.starts_with("//") {
        Some(format!("https:{s}"))
    } else {
        None
    }
}

fn detect_image_ext(content_type: &str, bytes: &[u8]) -> Option<&'static str> {
    let ct = content_type.to_ascii_lowercase();
    if ct.contains("svg") || ct.contains("html") || ct.contains("xml") || ct.contains("javascript") {
        return None;
    }
    if bytes.starts_with(b"\x89PNG\r\n\x1A\n") {
        return Some("png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("jpg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let major = &bytes[8..12];
        if matches!(major, b"avif" | b"avis" | b"mif1") {
            return Some("avif");
        }
        let box_len = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
        let end = box_len.min(bytes.len());
        if end >= 20 {
            for brand in bytes[16..end].chunks_exact(4) {
                if matches!(brand, b"avif" | b"avis") {
                    return Some("avif");
                }
            }
        }
    }
    None
}

fn derive_remote_name(url: &str, ext: &str, seq: usize) -> String {
    let stem = reqwest::Url::parse(url)
        .ok()
        .and_then(|u| {
            u.path_segments()
                .and_then(|mut s| s.next_back().map(str::to_string))
        })
        .map(|seg| {
            let base = seg.rsplit_once('.').map_or(seg.as_str(), |(b, _)| b);
            base.chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                .take(40)
                .collect::<String>()
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("remote-image-{seq}"));
    format!("{stem}.{ext}")
}

async fn fetch_remote_bytes(initial_url: String) -> Result<(String, Vec<u8>), FetchErr> {
    use futures_util::StreamExt as _;
    use std::time::Duration;

    let mut current = reqwest::Url::parse(&initial_url).map_err(|_| FetchErr::Blocked)?;
    let mut hops = 0usize;

    let resp = loop {
        if !matches!(current.scheme(), "http" | "https") {
            return Err(FetchErr::Blocked);
        }
        let host = current.host_str().ok_or(FetchErr::Blocked)?.to_ascii_lowercase();
        let pinned = crate::repo::web_reader::guard_public_host(&current).await.map_err(|e| match e {
            crate::error::AppError::Validation(_) => FetchErr::Blocked,
            _ => FetchErr::Failed,
        })?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(REMOTE_TIMEOUT_SECS))
            .redirect(reqwest::redirect::Policy::none())
            .resolve(&host, pinned)
            .build()
            .map_err(|_| FetchErr::Failed)?;
        let resp = client
            .get(current.clone())
            .header("User-Agent", REMOTE_USER_AGENT)
            .header("Accept", "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.1")
            .send()
            .await
            .map_err(|_| FetchErr::Failed)?;
        if resp.status().is_redirection() {
            if hops >= REMOTE_MAX_REDIRECTS {
                return Err(FetchErr::Blocked);
            }
            let loc = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or(FetchErr::Failed)?;
            let next = current.join(loc).map_err(|_| FetchErr::Blocked)?;
            if !matches!(next.scheme(), "http" | "https") {
                return Err(FetchErr::Blocked);
            }
            current = next;
            hops += 1;
            continue;
        }
        break resp;
    };

    if !resp.status().is_success() {
        return Err(FetchErr::Failed);
    }
    if resp.content_length().is_some_and(|len| len > MAX_REMOTE_IMAGE_BYTES as u64) {
        return Err(FetchErr::Blocked);
    }
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let mut body = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| FetchErr::Failed)?;
        if body.len().saturating_add(chunk.len()) > MAX_REMOTE_IMAGE_BYTES {
            return Err(FetchErr::Blocked);
        }
        body.extend_from_slice(&chunk);
    }
    Ok((content_type, body))
}

/// 페이지 섹션의 외부 `<img src="http(s)://...">` 를 사용자가 눌렀을 때만 받아 첨부로 보관하고 `att:<id>` 로 바꾼다.
/// 반환: `(note_id, output)` — 커맨드 계층이 변경 통지를 보낼 때 `note_id` 를 쓴다.
pub async fn fetch_remote_images_for_section(
    db: std::sync::Arc<parking_lot::Mutex<rusqlite::Connection>>,
    data_dir: std::path::PathBuf,
    section_id: String,
    expected_updated_at: Option<String>,
) -> crate::error::AppResult<(String, FetchRemoteImagesOutput)> {
    fetch_remote_images_with(db, data_dir, section_id, expected_updated_at, fetch_remote_bytes).await
}

async fn fetch_remote_images_with<F, Fut>(
    db: std::sync::Arc<parking_lot::Mutex<rusqlite::Connection>>,
    data_dir: std::path::PathBuf,
    section_id: String,
    expected_updated_at: Option<String>,
    fetcher: F,
) -> crate::error::AppResult<(String, FetchRemoteImagesOutput)>
where
    F: Fn(String) -> Fut,
    Fut: std::future::Future<Output = Result<(String, Vec<u8>), FetchErr>>,
{
    use crate::error::{db as dberr, AppError};
    use crate::repo::{attachments, sections};
    use rusqlite::OptionalExtension as _;

    fn verify_section_mutable(
        conn: &rusqlite::Connection,
        section_id: &str,
        expected_ts: Option<&str>,
    ) -> crate::error::AppResult<()> {
        sections::ensure_section_unlocked(conn, section_id)?;
        let cur_ts: Option<Option<String>> = conn
            .query_row(
                "SELECT s.updated_at FROM sections s JOIN notes n ON n.id=s.note_id
                 WHERE s.id=?1 AND n.deleted_at IS NULL",
                [section_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(dberr)?;
        let Some(cur_ts) = cur_ts else {
            return Err(AppError::NotFound(format!("section not found: {section_id}")));
        };
        if cur_ts.as_deref() != expected_ts {
            return Err(AppError::Conflict(format!(
                "section changed: expected {:?}, got {:?}",
                expected_ts, cur_ts
            )));
        }
        Ok(())
    }

    let (note_id, body_md, snap_section_ts, snap_note_ts) = {
        let conn = db.lock();
        sections::ensure_section_unlocked(&conn, &section_id)?;
        let row: Option<(String, String, String, Option<String>, String)> = conn
            .query_row(
                "SELECT s.note_id, s.kind, s.body_md, s.updated_at, n.updated_at
                 FROM sections s JOIN notes n ON n.id=s.note_id
                 WHERE s.id=?1 AND n.deleted_at IS NULL",
                [&section_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()
            .map_err(dberr)?;
        let Some((note_id, kind, body_md, sec_ts, note_ts)) = row else {
            return Err(AppError::NotFound(format!("section not found: {section_id}")));
        };
        if !matches!(kind.as_str(), "page" | "slide") {
            return Err(AppError::Validation("section_not_html: only page sections support remote image download".into()));
        }
        if let Some(exp) = expected_updated_at.as_deref() {
            if sec_ts.as_deref().unwrap_or("") != exp {
                return Err(AppError::Conflict(format!(
                    "section changed: expected {exp}, got {}",
                    sec_ts.as_deref().unwrap_or("")
                )));
            }
        }
        (note_id, body_md, sec_ts, note_ts)
    };

    let targets: Vec<(usize, usize, String)> = collect_img_src_ranges(&body_md)
        .into_iter()
        .filter_map(|(vs, ve)| normalize_remote_url(&body_md[vs..ve]).map(|url| (vs, ve, url)))
        .collect();

    if targets.is_empty() {
        return Ok((
            note_id,
            FetchRemoteImagesOutput {
                body_md,
                updated_at: snap_note_ts,
                section_updated_at: snap_section_ts.unwrap_or_default(),
                downloaded: 0,
                failed: 0,
                blocked: 0,
                attachment_ids: Vec::new(),
            },
        ));
    }

    let mut unique_urls = Vec::<String>::new();
    let mut url_idx = HashMap::<String, usize>::new();
    for (_, _, url) in &targets {
        if !url_idx.contains_key(url) {
            url_idx.insert(url.clone(), unique_urls.len());
            unique_urls.push(url.clone());
        }
    }

    let mut pool = Pool { images: Vec::new(), total: 0, by_hash: HashMap::new() };
    let mut url_image = HashMap::<String, usize>::new();
    let mut failed = 0usize;
    let mut blocked = 0usize;
    let mut seq = 0usize;

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
    for (pos, url) in unique_urls.iter().enumerate() {
        if pos >= MAX_REMOTE_IMAGES || std::time::Instant::now() >= deadline {
            failed += 1;
            continue;
        }
        match fetcher(url.clone()).await {
            Ok((ct, bytes)) => {
                let Some(ext) = detect_image_ext(&ct, &bytes) else {
                    blocked += 1;
                    continue;
                };
                if bytes.is_empty() || bytes.len() > MAX_REMOTE_IMAGE_BYTES {
                    blocked += 1;
                    continue;
                }
                let hash: [u8; 32] = Sha256::digest(&bytes).into();
                if let Some(&i) = pool.by_hash.get(&hash) {
                    url_image.insert(url.clone(), i);
                    continue;
                }
                if pool.total + bytes.len() as u64 > MAX_REMOTE_TOTAL_BYTES || pool.images.len() >= MAX_REMOTE_IMAGES {
                    blocked += 1;
                    continue;
                }
                seq += 1;
                let name = derive_remote_name(url, ext, seq);
                pool.total += bytes.len() as u64;
                pool.images.push(ImageData { name, bytes });
                let idx = pool.images.len() - 1;
                pool.by_hash.insert(hash, idx);
                url_image.insert(url.clone(), idx);
            }
            Err(FetchErr::Blocked) => blocked += 1,
            Err(FetchErr::Failed) => failed += 1,
        }
    }

    let rewrites: Vec<Rewrite> = targets
        .iter()
        .filter_map(|(vs, ve, url)| url_image.get(url).map(|&image| Rewrite { start: *vs, end: *ve, image }))
        .collect();

    if rewrites.is_empty() {
        return Ok((
            note_id,
            FetchRemoteImagesOutput {
                body_md,
                updated_at: snap_note_ts,
                section_updated_at: snap_section_ts.unwrap_or_default(),
                downloaded: 0,
                failed,
                blocked,
                attachment_ids: Vec::new(),
            },
        ));
    }

    // 다운로드 도중 잠금·삭제·동시 편집이 일어났으면 첨부 파일을 디스크에 쓰기 전에 바로 거절한다.
    {
        let conn = db.lock();
        verify_section_mutable(&conn, &section_id, snap_section_ts.as_deref())?;
    }

    let db_save = std::sync::Arc::clone(&db);
    let data_save = data_dir.clone();
    let note_save = note_id.clone();
    let images = pool.images;
    let saved = tauri::async_runtime::spawn_blocking(move || super::save_images(&db_save, &data_save, &note_save, &images))
        .await
        .map_err(|e| AppError::Io(format!("remote image save worker failed: {e}")))??;
    let attachment_ids: Vec<String> = saved.iter().map(|a| a.id.clone()).collect();
    let new_body = apply_rewrites(&body_md, &rewrites, &attachment_ids);

    let write_res = {
        let mut conn = db.lock();
        verify_section_mutable(&conn, &section_id, snap_section_ts.as_deref()).and_then(|()| {
            let expected = snap_section_ts.as_deref().filter(|s| !s.is_empty());
            sections::update_checked(&mut conn, &section_id, None, Some(new_body.clone()), None, expected)
        })
    };
    let written = match write_res {
        Ok(w) => w,
        Err(e) => {
            let db_rb = std::sync::Arc::clone(&db);
            let data_rb = data_dir.clone();
            let ids_rb = attachment_ids.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                for id in ids_rb {
                    let mut conn = db_rb.lock();
                    if attachments::remove(&mut conn, &data_rb, &id).is_err() {
                        crate::diag::warn("html_import", "remote_rollback_failed", "could not remove attachment after section conflict");
                    }
                }
            })
            .await;
            return Err(e);
        }
    };

    super::spawn_thumbs(&data_dir, &saved);

    Ok((
        note_id,
        FetchRemoteImagesOutput {
            body_md: new_body,
            updated_at: written.updated_at,
            section_updated_at: written.section_updated_at,
            downloaded: rewrites.len(),
            failed,
            blocked,
            attachment_ids,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::super::hwpx::tests::png_bytes;
    use super::super::import;
    use crate::repo::attachments;
    use base64::Engine as _;
    use parking_lot::Mutex;
    use rusqlite::Connection;

    struct Env {
        _dir: tempfile::TempDir,
        db: Mutex<Connection>,
        data_dir: std::path::PathBuf,
        note_id: String,
    }

    fn env() -> Env {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::bootstrap(dir.path()).unwrap();
        let folder_id: String = conn.query_row("SELECT id FROM folders LIMIT 1", [], |r| r.get(0)).unwrap();
        let note_id = crate::repo::notes::create(&mut conn, &folder_id, None, None).unwrap().note.id;
        let data_dir = dir.path().to_path_buf();
        Env { _dir: dir, db: Mutex::new(conn), data_dir, note_id }
    }

    fn data_uri(bytes: &[u8]) -> String {
        format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
    }

    fn other_png() -> Vec<u8> {
        let mut b = png_bytes();
        b.push(7);
        b
    }

    fn run(env: &Env, file: &std::path::Path) -> super::super::DocImportHtmlOutput {
        import(&env.db, &env.data_dir, &env.note_id, &file.to_string_lossy()).unwrap()
    }

    fn kinds(out: &super::super::DocImportHtmlOutput) -> Vec<(String, u32)> {
        out.dropped.iter().map(|d| (d.kind.clone(), d.count)).collect()
    }

    #[test]
    fn data_images_become_attachments_and_duplicates_share_one() {
        let env = env();
        let site = tempfile::tempdir().unwrap();
        let a = data_uri(&png_bytes());
        let b = data_uri(&other_png());
        let html = format!("<p>가</p><img src=\"{a}\"><IMG alt='x' SRC='{b}'><img src=\"{a}\" width=3>");
        let f = site.path().join("보고서.html");
        std::fs::write(&f, &html).unwrap();
        let out = run(&env, &f);
        assert_eq!(out.image_count, 2, "{}", out.html);
        assert_eq!(attachments::load_for_note(&env.db.lock(), &env.note_id).unwrap().len(), 2);
        let (id_a, id_b) = (&out.attachment_ids[0], &out.attachment_ids[1]);
        assert_eq!(out.html, format!("<p>가</p><img src=\"att:{id_a}\"><IMG alt='x' SRC='att:{id_b}'><img src=\"att:{id_a}\" width=3>"));
        assert!(out.dropped.is_empty());
        assert_eq!(out.name, "보고서");
    }

    #[test]
    fn sibling_folder_image_is_attached_and_text_outside_src_is_untouched() {
        let env = env();
        let site = tempfile::tempdir().unwrap();
        std::fs::create_dir(site.path().join("보고서_files")).unwrap();
        std::fs::write(site.path().join("보고서_files").join("a b.png"), png_bytes()).unwrap();
        let html = "<!-- <img src=\"nope.png\"> --><script>var s='<img src=\"x.png\">'</script><p style=\"color:red\">글</p>\n<img src=\"%EB%B3%B4%EA%B3%A0%EC%84%9C_files/a%20b.png?v=1\" alt=\"가\">";
        let f = site.path().join("r.html");
        std::fs::write(&f, html).unwrap();
        let out = run(&env, &f);
        assert_eq!(out.image_count, 1);
        let id = &out.attachment_ids[0];
        assert!(out.html.starts_with("<!-- <img src=\"nope.png\"> --><script>var s='<img src=\"x.png\">'</script><p style=\"color:red\">글</p>\n"));
        assert!(out.html.ends_with(&format!("<img src=\"att:{id}\" alt=\"가\">")), "{}", out.html);
        assert!(out.dropped.is_empty());
    }

    #[test]
    fn paths_outside_the_html_folder_absolute_file_and_unc_are_refused() {
        let env = env();
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("밖.png"), png_bytes()).unwrap();
        let site = root.path().join("site");
        std::fs::create_dir(&site).unwrap();
        let abs = root.path().join("밖.png").to_string_lossy().replace('\\', "/");
        // Unix 의 abs 는 이미 `/` 로 시작한다 — 그대로 붙이면 `//…`(인터넷 그림)가 된다.
        let rooted = abs.trim_start_matches('/');
        let html = format!(
            "<img src=\"../밖.png\"><img src=\"%2e%2e/%EB%B0%96.png\"><img src=\"/{rooted}\"><img src=\"{abs}\"><img src=\"file:///{abs}\"><img src=\"\\\\server\\share\\a.png\"><img src=\"//server/share/a.png\"><img src=\"C%3A/x.png\"><img src=\"없음.png\">"
        );
        let f = site.join("p.html");
        std::fs::write(&f, &html).unwrap();
        let out = run(&env, &f);
        assert_eq!(out.image_count, 0, "{}", out.html);
        assert!(attachments::load_for_note(&env.db.lock(), &env.note_id).unwrap().is_empty());
        assert_eq!(out.html, html, "거부한 그림은 글자를 바꾸지 않는다");
        // `//server/...` 는 인터넷 그림 쪽으로 센다(내려받지 않는다), 나머지 8개는 못 찾은 그림.
        assert_eq!(kinds(&out), vec![("image_remote".to_string(), 1), ("image_missing".to_string(), 8)]);
    }

    #[cfg(unix)]
    #[test]
    fn symlink_pointing_outside_is_refused() {
        let env = env();
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("secret.png"), png_bytes()).unwrap();
        let site = root.path().join("site");
        std::fs::create_dir(&site).unwrap();
        std::os::unix::fs::symlink(root.path().join("secret.png"), site.join("l.png")).unwrap();
        let f = site.join("p.html");
        std::fs::write(&f, "<img src=\"l.png\">").unwrap();
        let out = run(&env, &f);
        assert_eq!(out.image_count, 0);
    }

    #[test]
    fn remote_images_are_counted_never_fetched() {
        let env = env();
        let site = tempfile::tempdir().unwrap();
        let html = "<img src=\"https://example.invalid/a.png\"><img src=\"HTTP://example.invalid/b.png\"><img src=\"//cdn.invalid/c.png\">";
        let f = site.path().join("p.html");
        std::fs::write(&f, html).unwrap();
        let out = run(&env, &f);
        assert_eq!(out.html, html);
        assert_eq!(kinds(&out), vec![("image_remote".to_string(), 3)]);
    }

    #[test]
    fn documents_without_images_come_back_byte_for_byte() {
        let env = env();
        let site = tempfile::tempdir().unwrap();
        let html = "<!doctype html><html><body style=\"x:y\"><p>글  <b>굵게</b></p>\r\n<svg><image href=\"a.png\"/></svg></body></html>";
        let f = site.path().join("p.htm");
        std::fs::write(&f, html).unwrap();
        let out = run(&env, &f);
        assert_eq!(out.html, html);
        assert_eq!(out.image_count, 0);
        assert!(out.dropped.is_empty());
    }

    #[test]
    fn cp949_files_are_read_and_images_still_extracted() {
        let env = env();
        let site = tempfile::tempdir().unwrap();
        let html = format!("<p>한글 보고서</p><img src=\"{}\">", data_uri(&png_bytes()));
        let (bytes, _, _) = encoding_rs::EUC_KR.encode(&html);
        let f = site.path().join("p.html");
        std::fs::write(&f, &*bytes).unwrap();
        let out = run(&env, &f);
        assert_eq!(out.image_count, 1);
        assert!(out.html.starts_with("<p>한글 보고서</p><img src=\"att:"), "{}", out.html);
    }

    #[test]
    fn unsupported_data_and_formats_are_counted_as_format() {
        let env = env();
        let site = tempfile::tempdir().unwrap();
        std::fs::write(site.path().join("a.tif"), b"x").unwrap();
        let html = "<img src=\"data:image/svg+xml;utf8,<svg/>\"><img src=\"a.tif\"><img src=\"data:image/png;base64,@@@\">";
        let f = site.path().join("p.html");
        std::fs::write(&f, html).unwrap();
        let out = run(&env, &f);
        assert_eq!(out.html, html);
        assert_eq!(kinds(&out), vec![("image_format".to_string(), 3)]);
    }

    #[test]
    fn detect_image_ext_accepts_safe_rasters_and_rejects_svg_or_html() {
        assert_eq!(super::detect_image_ext("image/png", &png_bytes()), Some("png"));
        assert_eq!(super::detect_image_ext("image/jpeg", &[0xFF, 0xD8, 0xFF, 0xE0]), Some("jpg"));
        assert_eq!(super::detect_image_ext("image/gif", b"GIF89a1234"), Some("gif"));
        assert_eq!(super::detect_image_ext("image/webp", b"RIFF1234WEBP"), Some("webp"));
        assert_eq!(super::detect_image_ext("image/avif", b"\x00\x00\x00\x18ftypavif\x00\x00\x00\x00"), Some("avif"));
        assert_eq!(super::detect_image_ext("image/svg+xml", b"<svg></svg>"), None);
        assert_eq!(super::detect_image_ext("text/html", &png_bytes()), None);
        assert_eq!(super::detect_image_ext("image/png", b"not an image"), None);
    }

    #[test]
    fn collect_img_src_ranges_ignores_comments_scripts_and_styles() {
        let html = "<!-- <img src=\"http://a.test/1.png\"> --><script>var x='<img src=\"http://a.test/2.png\">'</script><style>.x{content:'<img src=\"http://a.test/3.png\">'}</style><img src=\"https://ok.test/a.png\"><img src=\"//cdn.test/b.png\">";
        let got: Vec<&str> = super::collect_img_src_ranges(html).into_iter().map(|(s, e)| &html[s..e]).collect();
        assert_eq!(got, vec!["https://ok.test/a.png", "//cdn.test/b.png"]);
    }

    #[test]
    fn fetch_remote_images_blocks_internal_hosts_without_creating_attachments() {
        let env = env();
        let db = std::sync::Arc::new(Mutex::new(crate::db::bootstrap(env._dir.path()).unwrap()));
        let folder_id: String = db.lock().query_row("SELECT id FROM folders LIMIT 1", [], |r| r.get(0)).unwrap();
        let note_id = crate::repo::notes::create(&mut db.lock(), &folder_id, None, None).unwrap().note.id;
        let html = "<img src=\"http://127.0.0.1/a.png\"><img src=\"http://localhost/b.png\"><img src=\"http://169.254.169.254/c.png\">";
        let sec = crate::repo::sections::create_with_body_and_kind_and_origin(&mut db.lock(), &note_id, Some("p".into()), html.into(), Some("page".into()), None).unwrap();
        let (_, out) = tauri::async_runtime::block_on(super::fetch_remote_images_for_section(
            std::sync::Arc::clone(&db),
            env.data_dir.clone(),
            sec.id,
            None,
        ))
        .unwrap();
        assert_eq!(out.downloaded, 0);
        assert_eq!(out.blocked, 3);
        assert_eq!(out.body_md, html);
        assert!(attachments::load_for_note(&db.lock(), &note_id).unwrap().is_empty());
    }

    #[test]
    fn fetch_remote_images_dedups_rewrites_and_rolls_back_on_conflict() {
        let dir = tempfile::tempdir().unwrap();
        let db = std::sync::Arc::new(Mutex::new(crate::db::bootstrap(dir.path()).unwrap()));
        let folder_id: String = db.lock().query_row("SELECT id FROM folders LIMIT 1", [], |r| r.get(0)).unwrap();
        let note_id = crate::repo::notes::create(&mut db.lock(), &folder_id, None, None).unwrap().note.id;
        let html = "<img src=\"https://img.test/a.png\"><img src=\"https://img.test/a.png\"><img src=\"https://img.test/fail.png\"><img src=\"https://img.test/bad.svg\">";
        let sec = crate::repo::sections::create_with_body_and_kind_and_origin(&mut db.lock(), &note_id, Some("p".into()), html.into(), Some("page".into()), None).unwrap();

        let fetcher = |url: String| async move {
            match url.as_str() {
                "https://img.test/a.png" => Ok(("image/png".to_string(), png_bytes())),
                "https://img.test/bad.svg" => Ok(("image/svg+xml".to_string(), b"<svg/>".to_vec())),
                _ => Err(super::FetchErr::Failed),
            }
        };

        let (_, out) = tauri::async_runtime::block_on(super::fetch_remote_images_with(
            std::sync::Arc::clone(&db),
            dir.path().to_path_buf(),
            sec.id.clone(),
            sec.updated_at.clone(),
            fetcher,
        ))
        .unwrap();
        assert_eq!(out.downloaded, 2);
        assert_eq!(out.failed, 1);
        assert_eq!(out.blocked, 1);
        assert_eq!(out.attachment_ids.len(), 1);
        let id = &out.attachment_ids[0];
        assert_eq!(
            out.body_md,
            format!("<img src=\"att:{id}\"><img src=\"att:{id}\"><img src=\"https://img.test/fail.png\"><img src=\"https://img.test/bad.svg\">")
        );

        // 충돌 시 새로 저장한 첨부를 되돌린다.
        let html2 = "<img src=\"https://img.test/b.png\">";
        let sec2 = crate::repo::sections::create_with_body_and_kind_and_origin(&mut db.lock(), &note_id, Some("p2".into()), html2.into(), Some("page".into()), None).unwrap();
        let db_conflict = std::sync::Arc::clone(&db);
        let sid2 = sec2.id.clone();
        let conflict_fetcher = move |_url: String| {
            let db_conflict = std::sync::Arc::clone(&db_conflict);
            let sid2 = sid2.clone();
            async move {
                crate::repo::sections::update_checked(&mut db_conflict.lock(), &sid2, None, Some("<p>edited</p>".into()), None, None).unwrap();
                Ok(("image/png".to_string(), other_png()))
            }
        };
        let err = tauri::async_runtime::block_on(super::fetch_remote_images_with(
            std::sync::Arc::clone(&db),
            dir.path().to_path_buf(),
            sec2.id,
            sec2.updated_at,
            conflict_fetcher,
        ))
        .unwrap_err();
        assert!(matches!(err, crate::error::AppError::Conflict(_)));
        assert_eq!(attachments::load_for_note(&db.lock(), &note_id).unwrap().len(), 1, "충돌 시 새 첨부는 롤백");

        // 다운로드 도중 노트가 잠겨도(TOCTOU) 첨부를 저장하거나 본문을 덮지 않고 VALIDATION 으로 거절한다.
        let html3 = "<img src=\"https://img.test/c.png\">";
        let sec3 = crate::repo::sections::create_with_body_and_kind_and_origin(&mut db.lock(), &note_id, Some("p3".into()), html3.into(), Some("page".into()), None).unwrap();
        let db_lock_race = std::sync::Arc::clone(&db);
        let note_lock_race = note_id.clone();
        let lock_race_fetcher = move |_url: String| {
            let db_lock_race = std::sync::Arc::clone(&db_lock_race);
            let note_lock_race = note_lock_race.clone();
            async move {
                db_lock_race.lock().execute("UPDATE notes SET content_locked=1 WHERE id=?1", [&note_lock_race]).unwrap();
                Ok(("image/png".to_string(), other_png()))
            }
        };
        let err = tauri::async_runtime::block_on(super::fetch_remote_images_with(
            std::sync::Arc::clone(&db),
            dir.path().to_path_buf(),
            sec3.id.clone(),
            sec3.updated_at,
            lock_race_fetcher,
        ))
        .unwrap_err();
        assert!(matches!(err, crate::error::AppError::Validation(_)));
        assert_eq!(attachments::load_for_note(&db.lock(), &note_id).unwrap().len(), 1, "잠금 경합 시 첨부 미저장");

        // 내용 잠금 노트는 시작 단계에서 바로 VALIDATION.
        let err = tauri::async_runtime::block_on(super::fetch_remote_images_with(
            std::sync::Arc::clone(&db),
            dir.path().to_path_buf(),
            sec.id,
            None,
            fetcher,
        ))
        .unwrap_err();
        assert!(matches!(err, crate::error::AppError::Validation(_)));
    }
}
