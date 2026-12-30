//! 유튜브 · 깃허브 링크 카드(Q6 W4) — 메타데이터 조회 · 검증 · 디스크 캐시.
//!
//! - 허용 도메인(유튜브 영상/쇼츠, 깃허브 저장소/이슈/PR)만 처리하고, 나머지는 `status="unsupported"`.
//! - 모든 원격 fetch 는 초기 요청과 리다이렉트 홉마다 호스트 화이트리스트 + `web_reader::guard_public_host`
//!   (내부/사설/루프백 IP 차단 및 소켓 주소 고정)를 거친다.
//! - 썸네일은 앱 데이터 폴더(`link_previews/`)에 파일로 받아두고 경로만 반환한다 — 웹뷰가 외부 이미지를
//!   직접 부르지 않으므로 CSP 를 넓히지 않는다.
//! - 오프라인·404·비공개·타임아웃 등 실패는 `AppError` 로 던지지 않고(토스트 금지) `status="failed"` 로
//!   돌리며 24시간 실패 캐시를 둔다.

use crate::db;
use crate::repo::web_reader::guard_public_host;
use crate::util::new_id;
use futures_util::StreamExt;
use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::future::Future;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const FETCH_TIMEOUT_SECS: u64 = 8;
const MAX_REDIRECTS: usize = 5;
const MAX_OEMBED_BYTES: usize = 256 * 1024; // 256 KiB
const MAX_HTML_BYTES: usize = 1024 * 1024; // 1 MiB
const MAX_IMAGE_BYTES: usize = 2 * 1024 * 1024; // 2 MiB
const FAIL_TTL_SECS: u64 = 24 * 3600;
const TITLE_MAX_CHARS: usize = 300;
const SITE_MAX_CHARS: usize = 80;
const USER_AGENT: &str = "Brise-LinkCard/1.0";

const GITHUB_RESERVED_FIRST: &[&str] = &[
    "about",
    "apps",
    "blog",
    "codespaces",
    "collections",
    "contact",
    "customer-stories",
    "enterprise",
    "events",
    "explore",
    "features",
    "issues",
    "join",
    "login",
    "marketplace",
    "new",
    "notifications",
    "organizations",
    "orgs",
    "password_reset",
    "pricing",
    "pulls",
    "readme",
    "search",
    "security",
    "sessions",
    "settings",
    "signup",
    "site",
    "sponsors",
    "topics",
    "trending",
    "users",
];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub struct LinkCardResult {
    pub status: String, // "ok" | "unsupported" | "failed"
    pub title: Option<String>,
    pub site_name: Option<String>,
    pub thumb_path: Option<String>,
    pub reason: Option<String>,
}

impl LinkCardResult {
    fn unsupported() -> Self {
        Self {
            status: "unsupported".to_string(),
            title: None,
            site_name: None,
            thumb_path: None,
            reason: Some("unsupported".to_string()),
        }
    }

    fn failed(reason: &str) -> Self {
        Self {
            status: "failed".to_string(),
            title: None,
            site_name: None,
            thumb_path: None,
            reason: Some(reason.to_string()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Target {
    YouTube { video_id: String, canonical_url: String },
    GitHub { canonical_url: String },
}

impl Target {
    pub(crate) fn canonical_url(&self) -> &str {
        match self {
            Target::YouTube { canonical_url, .. } | Target::GitHub { canonical_url } => canonical_url,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum CacheEntry {
    Ok {
        title: String,
        site_name: String,
        thumb_file: Option<String>,
        cached_at: u64,
    },
    Fail {
        failed_at: u64,
        reason: String,
    },
}

#[derive(Debug, Clone)]
struct FetchedCard {
    title: String,
    site_name: String,
    thumb: Option<(String, Vec<u8>)>, // (ext, bytes)
}

#[derive(Debug, Deserialize)]
struct YouTubeOEmbed {
    title: Option<String>,
    provider_name: Option<String>,
    thumbnail_url: Option<String>,
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn clean_text(raw: &str, max_chars: usize) -> String {
    let collapsed: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max_chars {
        return collapsed;
    }
    collapsed.chars().take(max_chars).collect()
}

fn is_valid_yt_id(id: &str) -> bool {
    (6..=20).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_valid_gh_owner(owner: &str) -> bool {
    (1..=39).contains(&owner.len())
        && !owner.starts_with('-')
        && !owner.ends_with('-')
        && owner
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn is_valid_gh_repo(repo: &str) -> bool {
    (1..=100).contains(&repo.len())
        && repo != "."
        && repo != ".."
        && repo
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn is_valid_gh_number(num: &str) -> bool {
    (1..=12).contains(&num.len()) && num.bytes().all(|b| b.is_ascii_digit())
}

pub(crate) fn parse_target(raw: &str) -> Option<Target> {
    let trimmed = raw.trim();
    let parsed = reqwest::Url::parse(trimmed).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    let segs: Vec<&str> = parsed
        .path_segments()?
        .filter(|s| !s.is_empty())
        .collect();

    if matches!(
        host.as_str(),
        "youtube.com"
            | "www.youtube.com"
            | "m.youtube.com"
            | "music.youtube.com"
            | "youtube-nocookie.com"
            | "www.youtube-nocookie.com"
    ) {
        if segs == ["watch"] {
            let id = parsed
                .query_pairs()
                .find_map(|(k, v)| (k == "v").then(|| v.into_owned()))?;
            if !is_valid_yt_id(&id) {
                return None;
            }
            let canonical_url = format!("https://www.youtube.com/watch?v={id}");
            return Some(Target::YouTube {
                video_id: id,
                canonical_url,
            });
        }
        if segs.len() == 2 && segs[0] == "shorts" && is_valid_yt_id(segs[1]) {
            let id = segs[1].to_string();
            let canonical_url = format!("https://www.youtube.com/watch?v={id}");
            return Some(Target::YouTube {
                video_id: id,
                canonical_url,
            });
        }
        return None;
    }

    if matches!(host.as_str(), "youtu.be" | "www.youtu.be") {
        if segs.len() == 1 && is_valid_yt_id(segs[0]) {
            let id = segs[0].to_string();
            let canonical_url = format!("https://www.youtube.com/watch?v={id}");
            return Some(Target::YouTube {
                video_id: id,
                canonical_url,
            });
        }
        return None;
    }

    if matches!(host.as_str(), "github.com" | "www.github.com") {
        if segs.len() != 2 && segs.len() != 4 {
            return None;
        }
        let owner = segs[0];
        let repo = segs[1];
        if GITHUB_RESERVED_FIRST.contains(&owner.to_ascii_lowercase().as_str()) {
            return None;
        }
        if !is_valid_gh_owner(owner) || !is_valid_gh_repo(repo) {
            return None;
        }
        if segs.len() == 2 {
            return Some(Target::GitHub {
                canonical_url: format!("https://github.com/{owner}/{repo}"),
            });
        }
        if matches!(segs[2], "issues" | "pull") && is_valid_gh_number(segs[3]) {
            return Some(Target::GitHub {
                canonical_url: format!("https://github.com/{owner}/{repo}/{}/{}", segs[2], segs[3]),
            });
        }
        return None;
    }

    None
}

fn cache_key(canonical_url: &str) -> String {
    let digest = Sha256::digest(canonical_url.as_bytes());
    let mut out = String::with_capacity(32);
    for b in &digest[..16] {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn is_safe_filename(name: &str) -> bool {
    !name.is_empty()
        && !name.contains(['/', '\\'])
        && !name.contains("..")
        && Path::new(name).file_name() == Some(std::ffi::OsStr::new(name))
}

fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_file_name(format!(
        "{}.tmp.{}",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("card"),
        new_id()
    ));
    std::fs::write(&tmp, bytes)?;
    if let Err(e) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(())
}

fn host_matches(host: &str, domain: &str) -> bool {
    host == domain || host.ends_with(&format!(".{domain}"))
}

fn is_youtube_meta_host(host: &str) -> bool {
    matches!(host, "youtube.com" | "www.youtube.com")
}

fn is_youtube_thumb_host(host: &str) -> bool {
    host == "img.youtube.com" || host_matches(host, "ytimg.com")
}

fn is_github_meta_host(host: &str) -> bool {
    matches!(host, "github.com" | "www.github.com")
}

fn is_github_thumb_host(host: &str) -> bool {
    host_matches(host, "githubassets.com") || host_matches(host, "githubusercontent.com")
}

fn contains_head_close_overlap(prev_len: usize, buf: &[u8]) -> bool {
    // 7바이트(`</head>`)가 청크 경계에 걸려도 잡히도록 이전 끝 6바이트부터 훑는다.
    let start = prev_len.saturating_sub(6);
    buf[start..].windows(7).any(|w| w.eq_ignore_ascii_case(b"</head>"))
}

async fn fetch_guarded<F>(
    initial_url: &str,
    allow_host: F,
    max_bytes: usize,
    stop_at_head_close: bool,
    accept: &str,
) -> Result<(reqwest::Url, String, Vec<u8>), &'static str>
where
    F: Fn(&str) -> bool,
{
    let mut current = reqwest::Url::parse(initial_url).map_err(|_| "invalid_url")?;
    let mut hops = 0;

    let (final_url, resp) = loop {
        if current.scheme() != "https" {
            return Err("disallowed_scheme");
        }
        let host = current
            .host_str()
            .ok_or("invalid_url")?
            .to_ascii_lowercase();
        if !allow_host(&host) {
            return Err("disallowed_host");
        }
        let pinned = guard_public_host(&current).await.map_err(|e| match e {
            crate::error::AppError::Validation(_) => "ssrf_blocked",
            _ => "dns_error",
        })?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(FETCH_TIMEOUT_SECS))
            .redirect(reqwest::redirect::Policy::none())
            .resolve(&host, pinned)
            .build()
            .map_err(|_| "client_build")?;

        let resp = client
            .get(current.clone())
            .header("User-Agent", USER_AGENT)
            .header("Accept", accept)
            .send()
            .await
            .map_err(|_| "network_error")?;

        if resp.status().is_redirection() {
            if hops >= MAX_REDIRECTS {
                return Err("too_many_redirects");
            }
            let location = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or("bad_redirect")?;
            let next = current.join(location).map_err(|_| "bad_redirect")?;
            if next.scheme() != "https" {
                return Err("disallowed_scheme");
            }
            current = next;
            hops += 1;
            continue;
        }
        break (current, resp);
    };

    if !resp.status().is_success() {
        return Err("http_status");
    }

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    let mut body: Vec<u8> = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| "read_error")?;
        let prev_len = body.len();
        if prev_len.saturating_add(chunk.len()) > max_bytes {
            return Err("too_large");
        }
        body.extend_from_slice(&chunk);
        if stop_at_head_close && contains_head_close_overlap(prev_len, &body) {
            break;
        }
    }

    Ok((final_url, content_type, body))
}

fn detect_image_ext(content_type: &str, bytes: &[u8]) -> Option<&'static str> {
    if content_type.contains("svg") || content_type.contains("text/html") {
        return None;
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("jpg");
    }
    if bytes.starts_with(b"\x89PNG\r\n\x1A\n") {
        return Some("png");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("gif");
    }
    None
}

fn parse_youtube_oembed(json_str: &str) -> Result<(String, String, Option<String>), &'static str> {
    let parsed: YouTubeOEmbed = serde_json::from_str(json_str).map_err(|_| "parse_oembed")?;
    let title = clean_text(parsed.title.as_deref().unwrap_or(""), TITLE_MAX_CHARS);
    if title.is_empty() {
        return Err("empty_title");
    }
    let site_raw = clean_text(parsed.provider_name.as_deref().unwrap_or(""), SITE_MAX_CHARS);
    let site_name = if site_raw.is_empty() {
        "YouTube".to_string()
    } else {
        site_raw
    };
    let thumb_url = parsed
        .thumbnail_url
        .map(|s| s.trim().to_string())
        .filter(|s| s.starts_with("https://"));
    Ok((title, site_name, thumb_url))
}

fn meta_content(doc: &Html, selector_str: &str) -> Option<String> {
    let sel = Selector::parse(selector_str).ok()?;
    for el in doc.select(&sel) {
        if let Some(val) = el.value().attr("content") {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn is_generic_github_title(lower: &str) -> bool {
    matches!(
        lower,
        "github"
            | "page not found"
            | "page not found · github"
            | "sign in to github"
            | "sign in to github · github"
    ) || lower.starts_with("page not found")
        || lower.starts_with("sign in to github")
}

fn parse_github_og(html: &str) -> Result<(String, String, Option<String>), &'static str> {
    let doc = Html::parse_document(html);
    let title_tag = Selector::parse("title")
        .ok()
        .and_then(|sel| doc.select(&sel).next())
        .map(|el| el.text().collect::<String>());

    let raw_title = meta_content(&doc, r#"meta[property="og:title"]"#)
        .or_else(|| meta_content(&doc, r#"meta[name="twitter:title"]"#))
        .or(title_tag)
        .ok_or("missing_title")?;

    let mut title = clean_text(&raw_title, TITLE_MAX_CHARS);
    if let Some(rest) = title.strip_prefix("GitHub - ") {
        let rest_trimmed = rest.trim();
        if !rest_trimmed.is_empty() {
            title = rest_trimmed.to_string();
        }
    }
    if title.is_empty() || is_generic_github_title(&title.to_ascii_lowercase()) {
        return Err("generic_title");
    }

    let site_raw = meta_content(&doc, r#"meta[property="og:site_name"]"#)
        .map(|s| clean_text(&s, SITE_MAX_CHARS))
        .unwrap_or_default();
    let site_name = if site_raw.is_empty() {
        "GitHub".to_string()
    } else {
        site_raw
    };

    let thumb_url = meta_content(&doc, r#"meta[property="og:image"]"#)
        .or_else(|| meta_content(&doc, r#"meta[name="twitter:image:src"]"#))
        .map(|s| s.trim().to_string())
        .filter(|s| s.starts_with("https://"));

    Ok((title, site_name, thumb_url))
}

async fn download_thumbnail<F>(thumb_url: Option<&str>, allow_host: F) -> Option<(String, Vec<u8>)>
where
    F: Fn(&str) -> bool,
{
    let url = thumb_url?;
    let (_, content_type, bytes) = fetch_guarded(
        url,
        allow_host,
        MAX_IMAGE_BYTES,
        false,
        "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5",
    )
    .await
    .ok()?;
    let ext = detect_image_ext(&content_type, &bytes)?;
    Some((ext.to_string(), bytes))
}

async fn fetch_live(target: Target) -> Result<FetchedCard, &'static str> {
    match target {
        Target::YouTube { canonical_url, .. } => {
            let mut oembed =
                reqwest::Url::parse("https://www.youtube.com/oembed").map_err(|_| "invalid_url")?;
            oembed
                .query_pairs_mut()
                .append_pair("url", &canonical_url)
                .append_pair("format", "json");
            let (_, content_type, bytes) = fetch_guarded(
                oembed.as_str(),
                is_youtube_meta_host,
                MAX_OEMBED_BYTES,
                false,
                "application/json",
            )
            .await?;
            if !content_type.is_empty() && !content_type.contains("json") {
                return Err("bad_content_type");
            }
            let text = std::str::from_utf8(&bytes).map_err(|_| "bad_utf8")?;
            let (title, site_name, thumb_url) = parse_youtube_oembed(text)?;
            let thumb = download_thumbnail(thumb_url.as_deref(), is_youtube_thumb_host).await;
            Ok(FetchedCard {
                title,
                site_name,
                thumb,
            })
        }
        Target::GitHub { canonical_url } => {
            let (final_url, content_type, bytes) = fetch_guarded(
                &canonical_url,
                is_github_meta_host,
                MAX_HTML_BYTES,
                true,
                "text/html,application/xhtml+xml",
            )
            .await?;
            if final_url.path().starts_with("/login")
                || final_url.path().starts_with("/sessions")
            {
                return Err("login_redirect");
            }
            if !content_type.is_empty()
                && !content_type.contains("text/html")
                && !content_type.contains("xhtml")
            {
                return Err("bad_content_type");
            }
            let html = String::from_utf8_lossy(&bytes);
            let (title, site_name, thumb_url) = parse_github_og(&html)?;
            let thumb = download_thumbnail(thumb_url.as_deref(), is_github_thumb_host).await;
            Ok(FetchedCard {
                title,
                site_name,
                thumb,
            })
        }
    }
}

async fn resolve_with<F, Fut>(
    data_dir: &Path,
    url: &str,
    now_secs: u64,
    fetcher: F,
) -> LinkCardResult
where
    F: FnOnce(Target) -> Fut,
    Fut: Future<Output = Result<FetchedCard, &'static str>>,
{
    let Some(target) = parse_target(url) else {
        return LinkCardResult::unsupported();
    };
    let dir = db::link_preview_dir(data_dir);
    let key = cache_key(target.canonical_url());
    let cache_path = dir.join(format!("{key}.json"));

    if let Ok(raw) = std::fs::read_to_string(&cache_path) {
        if let Ok(entry) = serde_json::from_str::<CacheEntry>(&raw) {
            match entry {
                CacheEntry::Ok {
                    title,
                    site_name,
                    thumb_file,
                    ..
                } => {
                    let thumb_path = thumb_file
                        .filter(|f| is_safe_filename(f))
                        .map(|f| dir.join(f))
                        .filter(|p| p.is_file())
                        .map(|p| p.to_string_lossy().into_owned());
                    return LinkCardResult {
                        status: "ok".to_string(),
                        title: Some(title),
                        site_name: Some(site_name),
                        thumb_path,
                        reason: None,
                    };
                }
                CacheEntry::Fail { failed_at, .. } => {
                    if now_secs.saturating_sub(failed_at) < FAIL_TTL_SECS {
                        return LinkCardResult::failed("cached_fail");
                    }
                }
            }
        }
    }

    match fetcher(target).await {
        Ok(card) => {
            let thumb_file = card.thumb.and_then(|(ext, bytes)| {
                let fname = format!("{key}.{ext}");
                let dest = dir.join(&fname);
                write_atomic(&dest, &bytes).ok().map(|_| fname)
            });
            let thumb_path = thumb_file
                .as_ref()
                .map(|f| dir.join(f).to_string_lossy().into_owned());
            let entry = CacheEntry::Ok {
                title: card.title.clone(),
                site_name: card.site_name.clone(),
                thumb_file,
                cached_at: now_secs,
            };
            if let Ok(json) = serde_json::to_vec(&entry) {
                let _ = write_atomic(&cache_path, &json);
            }
            LinkCardResult {
                status: "ok".to_string(),
                title: Some(card.title),
                site_name: Some(card.site_name),
                thumb_path,
                reason: None,
            }
        }
        Err(reason) => {
            let entry = CacheEntry::Fail {
                failed_at: now_secs,
                reason: reason.to_string(),
            };
            if let Ok(json) = serde_json::to_vec(&entry) {
                let _ = write_atomic(&cache_path, &json);
            }
            LinkCardResult::failed(reason)
        }
    }
}

pub async fn resolve(data_dir: &Path, url: &str) -> LinkCardResult {
    resolve_with(data_dir, url, now_unix_secs(), fetch_live).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    #[test]
    fn parse_target_accepts_youtube_variants_and_rejects_channels() {
        assert_eq!(
            parse_target("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s"),
            Some(Target::YouTube {
                video_id: "dQw4w9WgXcQ".to_string(),
                canonical_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ".to_string(),
            })
        );
        assert_eq!(
            parse_target("https://youtu.be/dQw4w9WgXcQ?si=abc"),
            Some(Target::YouTube {
                video_id: "dQw4w9WgXcQ".to_string(),
                canonical_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ".to_string(),
            })
        );
        assert_eq!(
            parse_target("https://www.youtube.com/shorts/dQw4w9WgXcQ/"),
            Some(Target::YouTube {
                video_id: "dQw4w9WgXcQ".to_string(),
                canonical_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ".to_string(),
            })
        );
        assert_eq!(parse_target("https://www.youtube.com/@tauri-apps"), None);
        assert_eq!(parse_target("https://evil.youtube.com.attacker.com/watch?v=dQw4w9WgXcQ"), None);
        assert_eq!(parse_target("https://www.youtube.com/watch?v=bad!"), None);
    }

    #[test]
    fn parse_target_accepts_github_repo_issue_pr_only() {
        assert_eq!(
            parse_target("https://github.com/tauri-apps/tauri"),
            Some(Target::GitHub {
                canonical_url: "https://github.com/tauri-apps/tauri".to_string(),
            })
        );
        assert_eq!(
            parse_target("https://github.com/tauri-apps/tauri/issues/42#issuecomment-1"),
            Some(Target::GitHub {
                canonical_url: "https://github.com/tauri-apps/tauri/issues/42".to_string(),
            })
        );
        assert_eq!(
            parse_target("https://github.com/tauri-apps/tauri/pull/999"),
            Some(Target::GitHub {
                canonical_url: "https://github.com/tauri-apps/tauri/pull/999".to_string(),
            })
        );
        assert_eq!(parse_target("https://github.com/settings/profile"), None);
        assert_eq!(parse_target("https://github.com/tauri-apps/tauri/tree/main"), None);
        assert_eq!(parse_target("https://gist.github.com/user/123"), None);
        assert_eq!(parse_target("ftp://github.com/tauri-apps/tauri"), None);
    }

    #[test]
    fn host_allowlists_and_image_magic_bytes_stay_strict() {
        assert!(is_youtube_meta_host("www.youtube.com"));
        assert!(!is_youtube_meta_host("evil.com"));
        assert!(is_youtube_thumb_host("i.ytimg.com"));
        assert!(is_youtube_thumb_host("img.youtube.com"));
        assert!(!is_youtube_thumb_host("ytimg.com.evil.org"));
        assert!(is_github_meta_host("github.com"));
        assert!(!is_github_meta_host("api.github.com"));
        assert!(is_github_thumb_host("opengraph.githubassets.com"));
        assert!(is_github_thumb_host("avatars.githubusercontent.com"));
        assert!(!is_github_thumb_host("githubusercontent.com.evil.org"));

        assert_eq!(detect_image_ext("image/jpeg", &[0xFF, 0xD8, 0xFF, 0xE0]), Some("jpg"));
        assert_eq!(detect_image_ext("image/png", b"\x89PNG\r\n\x1A\n..."), Some("png"));
        assert_eq!(detect_image_ext("image/webp", b"RIFF1234WEBP"), Some("webp"));
        assert_eq!(detect_image_ext("image/svg+xml", b"<svg/>"), None);
        assert_eq!(detect_image_ext("image/png", b"<html>not png</html>"), None);
    }

    #[test]
    fn parses_youtube_oembed_and_github_og() {
        let (title, site, thumb) = parse_youtube_oembed(
            r#"{"title":"  Hello   Video \n Title ","provider_name":"YouTube","thumbnail_url":"https://i.ytimg.com/vi/abc12345/hqdefault.jpg"}"#,
        )
        .unwrap();
        assert_eq!(title, "Hello Video Title");
        assert_eq!(site, "YouTube");
        assert_eq!(thumb.as_deref(), Some("https://i.ytimg.com/vi/abc12345/hqdefault.jpg"));

        let html = r#"<html><head>
            <meta property="og:title" content="GitHub - tauri-apps/tauri: Build smaller, faster, and more secure desktop applications">
            <meta property="og:site_name" content="GitHub">
            <meta property="og:image" content="https://opengraph.githubassets.com/123/tauri-apps/tauri">
        </head><body></body>"#;
        let (gh_title, gh_site, gh_thumb) = parse_github_og(html).unwrap();
        assert!(gh_title.starts_with("tauri-apps/tauri:"), "{gh_title}");
        assert_eq!(gh_site, "GitHub");
        assert!(gh_thumb.unwrap().contains("opengraph.githubassets.com"));

        let not_found = r#"<html><head><title>Page not found · GitHub</title></head></html>"#;
        assert_eq!(parse_github_og(not_found), Err("generic_title"));
    }

    #[tokio::test]
    async fn cache_persists_ok_and_respects_24h_failure_ttl() {
        let tmp = tempfile::tempdir().unwrap();
        let data_dir = tmp.path();
        let calls = Arc::new(AtomicUsize::new(0));

        // 1. 첫 성공: 디스크 캐시 + 썸네일 저장
        let calls1 = Arc::clone(&calls);
        let res1 = resolve_with(data_dir, "https://youtu.be/dQw4w9WgXcQ", 1_000, move |_| async move {
            calls1.fetch_add(1, Ordering::SeqCst);
            Ok(FetchedCard {
                title: "Never Gonna Give You Up".to_string(),
                site_name: "YouTube".to_string(),
                thumb: Some(("jpg".to_string(), vec![0xFF, 0xD8, 0xFF, 0xE0])),
            })
        })
        .await;
        assert_eq!(res1.status, "ok");
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        let saved_thumb = PathBuf::from(res1.thumb_path.as_ref().unwrap());
        assert!(saved_thumb.exists());

        // 2. 두 번째 조회(watch?v= 형태지만 같은 canonical): 네트워크 미호출 캐시 히트
        let calls2 = Arc::clone(&calls);
        let res2 = resolve_with(
            data_dir,
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            2_000,
            move |_| async move {
                calls2.fetch_add(1, Ordering::SeqCst);
                Err("should_not_run")
            },
        )
        .await;
        assert_eq!(res2, res1);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // 3. 썸네일 파일만 지워져도 메타 캐시는 살리고 thumb_path 만 None
        std::fs::remove_file(&saved_thumb).unwrap();
        let res3 = resolve_with(data_dir, "https://youtu.be/dQw4w9WgXcQ", 3_000, |_| async {
            Err("should_not_run")
        })
        .await;
        assert_eq!(res3.status, "ok");
        assert_eq!(res3.thumb_path, None);

        // 4. 실패 캐시: 24시간 이내에는 재시도 안 함, 24시간 뒤 재시도 허용
        let gh = "https://github.com/tauri-apps/private-missing";
        let fail_calls = Arc::new(AtomicUsize::new(0));
        let f1 = Arc::clone(&fail_calls);
        let r_fail = resolve_with(data_dir, gh, 10_000, move |_| async move {
            f1.fetch_add(1, Ordering::SeqCst);
            Err("http_status")
        })
        .await;
        assert_eq!(r_fail.status, "failed");
        assert_eq!(r_fail.reason.as_deref(), Some("http_status"));

        let f2 = Arc::clone(&fail_calls);
        let r_cached_fail = resolve_with(data_dir, gh, 10_000 + FAIL_TTL_SECS - 1, move |_| async move {
            f2.fetch_add(1, Ordering::SeqCst);
            Err("should_not_retry")
        })
        .await;
        assert_eq!(r_cached_fail.status, "failed");
        assert_eq!(r_cached_fail.reason.as_deref(), Some("cached_fail"));
        assert_eq!(fail_calls.load(Ordering::SeqCst), 1);

        let f3 = Arc::clone(&fail_calls);
        let r_retry = resolve_with(data_dir, gh, 10_000 + FAIL_TTL_SECS, move |_| async move {
            f3.fetch_add(1, Ordering::SeqCst);
            Ok(FetchedCard {
                title: "Recovered Repo".to_string(),
                site_name: "GitHub".to_string(),
                thumb: None,
            })
        })
        .await;
        assert_eq!(r_retry.status, "ok");
        assert_eq!(r_retry.title.as_deref(), Some("Recovered Repo"));
        assert_eq!(fail_calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn fetch_guarded_blocks_disallowed_and_loopback_hosts() {
        let disallowed = fetch_guarded(
            "https://example.com/",
            is_github_meta_host,
            1024,
            false,
            "text/html",
        )
        .await;
        assert_eq!(disallowed.unwrap_err(), "disallowed_host");

        let loopback = fetch_guarded(
            "https://127.0.0.1/",
            |_| true,
            1024,
            false,
            "text/html",
        )
        .await;
        assert_eq!(loopback.unwrap_err(), "ssrf_blocked");
    }
}
