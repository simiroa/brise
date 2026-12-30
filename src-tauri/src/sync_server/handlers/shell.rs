// 폰 앱(셸) 설치용 — GET /api/v1/shell/info · GET /api/v1/shell/brise.apk.
// APK 는 gradle 산출물이라 include_bytes! 로 박으면 APK 없는 모든 cargo build 가 깨진다 —
// 앱 리소스 폴더(`shell/brise-shell.apk` + `shell/shell.json`, scripts/build-shell.mjs 가 만든다)를
// 요청 때마다 런타임에 읽고, 없으면 available:false / 404 로 조용히 비활성화한다.
// 인증은 다른 /api/v1 경로와 같다(Bearer 또는 ?token= — 폰 브라우저는 헤더를 못 붙인다).
use super::auth::{authorized, unauthorized, TokenQuery};
use super::ServerState;
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub(crate) const APK_FILE: &str = "brise-shell.apk";
const META_FILE: &str = "shell.json";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct ShellMeta {
    pub version_code: u32,
    pub version_name: String,
    pub sha256: String,
    pub size_bytes: u64,
}

/// 리소스 폴더의 shell.json 을 읽고 APK 파일 크기와 맞는지까지 본다(빌드 중단으로 짝이 어긋난
/// 반쪽 산출물은 없는 것으로 친다). 없거나 깨지면 None.
pub(crate) fn read_shell_meta(dir: &Path) -> Option<ShellMeta> {
    let meta: ShellMeta = serde_json::from_slice(&std::fs::read(dir.join(META_FILE)).ok()?).ok()?;
    let len = std::fs::metadata(dir.join(APK_FILE)).ok()?.len();
    (len == meta.size_bytes).then_some(meta)
}

/// Tauri 리소스 폴더의 shell/ — AppHandle 없는 경로(통합 테스트)는 None.
pub(crate) fn shell_dir_of(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    app.path().resource_dir().ok().map(|d| d.join("shell"))
}

#[derive(Serialize)]
struct InfoBody {
    available: bool,
    #[serde(flatten)]
    meta: Option<ShellMeta>,
    /// 요청에 `X-Brise-Shell: <versionCode>` 가 있을 때만(옛 셸·브라우저는 필드 자체가 없다) — PC 번들이 더 새로우면 true.
    #[serde(skip_serializing_if = "Option::is_none")]
    update_available: Option<bool>,
}

/// 셸이 자기 versionCode 를 알리는 헤더. 값이 숫자가 아니면 없는 것으로 치고 진단에만 남긴다.
pub(crate) const SHELL_HEADER: &str = "x-brise-shell";

fn shell_version_of(headers: &HeaderMap) -> Option<u32> {
    let raw = headers.get(SHELL_HEADER)?;
    let v = raw.to_str().ok().and_then(|s| s.trim().parse::<u32>().ok());
    if v.is_none() {
        crate::diag::warn("shell", "bad_version_header", "X-Brise-Shell 값이 숫자가 아니에요");
    }
    v
}

pub(super) async fn shell_info(State(state): State<ServerState>, headers: HeaderMap, Query(q): Query<TokenQuery>) -> Response {
    if !authorized(&state, &headers, q.token.as_deref()) {
        return unauthorized();
    }
    let meta = state.shell_dir.as_deref().and_then(read_shell_meta);
    let update_available = shell_version_of(&headers).map(|v| meta.as_ref().is_some_and(|m| v < m.version_code));
    Json(InfoBody { available: meta.is_some(), meta, update_available }).into_response()
}

pub(super) async fn shell_apk(State(state): State<ServerState>, headers: HeaderMap, Query(q): Query<TokenQuery>) -> Response {
    if !authorized(&state, &headers, q.token.as_deref()) {
        return unauthorized();
    }
    let Some(dir) = state.shell_dir.clone() else {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    };
    let Some(meta) = read_shell_meta(&dir) else {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    };
    // 수 MB 라 통째로 읽는다. ponytail: 스트리밍이 필요한 크기(수십 MB↑)가 되면 attachment_file 처럼 ReaderStream.
    let Ok(bytes) = tokio::fs::read(dir.join(APK_FILE)).await else {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    };
    let safe: String = meta.version_name.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')).collect();
    (
        [
            (header::CONTENT_TYPE, "application/vnd.android.package-archive".to_string()),
            (header::CONTENT_DISPOSITION, format!("attachment; filename=\"brise-{safe}.apk\"")),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
        bytes,
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    fn state(token: &str, shell_dir: Option<PathBuf>) -> ServerState {
        ServerState {
            data_dir: PathBuf::from("."),
            token: token.to_string(),
            app_handle: None,
            shell_dir,
            sse_subscribers: std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            shutdown: tokio::sync::watch::channel(()).1,
            ai_rate_limiter: std::sync::Arc::new(super::super::AiRateLimiter::new()),
        }
    }
    fn bearer(tok: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert(header::AUTHORIZATION, format!("Bearer {tok}").parse().unwrap());
        h
    }
    async fn body_of(r: Response) -> Vec<u8> {
        axum::body::to_bytes(r.into_body(), usize::MAX).await.unwrap().to_vec()
    }
    fn put_resource(dir: &Path, apk: &[u8]) -> ShellMeta {
        let meta = ShellMeta {
            version_code: 7,
            version_name: "0.7-test".into(),
            sha256: hex::encode(Sha256::digest(apk)),
            size_bytes: apk.len() as u64,
        };
        std::fs::write(dir.join(APK_FILE), apk).unwrap();
        std::fs::write(dir.join(META_FILE), serde_json::to_vec(&meta).unwrap()).unwrap();
        meta
    }

    #[tokio::test]
    async fn shell_routes_reject_missing_token() {
        let tmp = tempfile::tempdir().unwrap();
        put_resource(tmp.path(), b"PK\x03\x04apk");
        let st = state("tok", Some(tmp.path().to_path_buf()));
        let r = shell_info(State(st.clone()), HeaderMap::new(), Query(TokenQuery { token: None })).await;
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
        let r = shell_apk(State(st), bearer("wrong"), Query(TokenQuery { token: None })).await;
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn shell_without_resource_is_unavailable_not_an_error() {
        let tmp = tempfile::tempdir().unwrap(); // 비어 있음
        for dir in [None, Some(tmp.path().to_path_buf())] {
            let st = state("tok", dir);
            let r = shell_info(State(st.clone()), bearer("tok"), Query(TokenQuery { token: None })).await;
            assert_eq!(r.status(), StatusCode::OK);
            let v: serde_json::Value = serde_json::from_slice(&body_of(r).await).unwrap();
            assert_eq!(v, serde_json::json!({ "available": false }));
            let r = shell_apk(State(st), bearer("tok"), Query(TokenQuery { token: None })).await;
            assert_eq!(r.status(), StatusCode::NOT_FOUND);
        }
    }

    #[tokio::test]
    async fn shell_serves_apk_bytes_headers_and_matching_sha256() {
        let tmp = tempfile::tempdir().unwrap();
        let apk: Vec<u8> = (0..4096u32).map(|i| (i % 251) as u8).collect();
        let meta = put_resource(tmp.path(), &apk);
        let st = state("tok", Some(tmp.path().to_path_buf()));

        let r = shell_info(State(st.clone()), bearer("tok"), Query(TokenQuery { token: None })).await;
        let v: serde_json::Value = serde_json::from_slice(&body_of(r).await).unwrap();
        assert_eq!(v["available"], true);
        assert_eq!(v["version_code"], 7);
        assert_eq!(v["version_name"], "0.7-test");
        assert_eq!(v["sha256"], meta.sha256);
        assert_eq!(v["size_bytes"], 4096);

        // ?token= 경로(폰 브라우저)도 같은 응답.
        let r = shell_apk(State(st), HeaderMap::new(), Query(TokenQuery { token: Some("tok".into()) })).await;
        assert_eq!(r.status(), StatusCode::OK);
        let h = r.headers().clone();
        assert_eq!(h[header::CONTENT_TYPE], "application/vnd.android.package-archive");
        assert_eq!(h[header::CONTENT_DISPOSITION], "attachment; filename=\"brise-0.7-test.apk\"");
        assert_eq!(h[header::CACHE_CONTROL], "no-store");
        let body = body_of(r).await;
        assert_eq!(body, apk);
        assert_eq!(hex::encode(Sha256::digest(&body)), meta.sha256);
    }

    #[tokio::test]
    async fn info_reports_update_available_only_when_shell_sends_its_version() {
        let tmp = tempfile::tempdir().unwrap();
        put_resource(tmp.path(), b"PKapk"); // version_code 7
        let st = state("tok", Some(tmp.path().to_path_buf()));
        let ask = |ver: Option<&str>| {
            let mut h = bearer("tok");
            if let Some(v) = ver { h.insert(SHELL_HEADER, v.parse().unwrap()); }
            shell_info(State(st.clone()), h, Query(TokenQuery { token: None }))
        };
        let upd = |r: Response| async move { serde_json::from_slice::<serde_json::Value>(&body_of(r).await).unwrap().get("update_available").cloned() };
        assert_eq!(upd(ask(None).await).await, None); // 옛 셸 — 필드 없음
        assert_eq!(upd(ask(Some("3")).await).await, Some(true.into()));
        assert_eq!(upd(ask(Some("7")).await).await, Some(false.into())); // 같은 버전
        assert_eq!(upd(ask(Some("9")).await).await, Some(false.into())); // 폰이 더 새로움
        assert_eq!(upd(ask(Some("abc")).await).await, None); // 깨진 값 = 헤더 없음
        // APK 없는 PC: 에러가 아니라 available:false, update_available:false
        let empty = tempfile::tempdir().unwrap();
        let st2 = state("tok", Some(empty.path().to_path_buf()));
        let mut h = bearer("tok");
        h.insert(SHELL_HEADER, "3".parse().unwrap());
        let r = shell_info(State(st2), h, Query(TokenQuery { token: None })).await;
        assert_eq!(serde_json::from_slice::<serde_json::Value>(&body_of(r).await).unwrap(), serde_json::json!({"available": false, "update_available": false}));
    }

    #[test]
    fn size_mismatch_counts_as_unavailable() {
        let tmp = tempfile::tempdir().unwrap();
        put_resource(tmp.path(), b"12345");
        std::fs::write(tmp.path().join(APK_FILE), b"123").unwrap();
        assert!(read_shell_meta(tmp.path()).is_none());
    }
}
