// repo::web_search — 챗 웹 검색 어댑터(PLAN-2026-11-02 W7, GRILL Q1·Q16).
//
// 한 함수 `web_search(cfg, query)` 가 세 갈래를 가린다: 챗 프로바이더 자체 검색(별도 1회 호출,
// `ai::native_web_search`) · 사용자 키 API(Tavily·Brave·네이버 뉴스) · 없음. 어느 갈래를 쓸지는 순수 함수
// `resolve` 한 곳. 응답 해석은 전부 순수 파서(`parse_*`) — 단위 테스트가 고정 JSON 으로 못박는다.
// 키 API 호스트는 상수라 SSRF 면이 없다. 결과는 호출자(commands::pet 의 도구 루프)가 `<untrusted_data>` 로 감싼다.
use crate::error::{AppError, AppResult};
use crate::repo::ai::Provider;
use futures_util::StreamExt;
use serde_json::Value;

/// 결과 상한 — 모델 프롬프트에 실리는 양을 묶는다.
pub const MAX_RESULTS: usize = 8;
const SNIPPET_CHARS: usize = 300;
const TITLE_CHARS: usize = 200;
const KEY_API_TIMEOUT_SECS: u64 = 10;
/// 키 API 응답 본문 상한(스트리밍 중 강제).
const MAX_BODY_BYTES: usize = 1024 * 1024;

const TAVILY_URL: &str = "https://api.tavily.com/search";
const BRAVE_URL: &str = "https://api.search.brave.com/res/v1/web/search";
const NAVER_NEWS_URL: &str = "https://openapi.naver.com/v1/search/news.json";

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct WebResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
    pub published: Option<String>,
}

/// 설정 `web_search_creds` — 비어 있는 문자열은 없는 것으로 본다.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct WebCreds {
    pub tavily: Option<String>,
    pub brave: Option<String>,
    pub naver_id: Option<String>,
    pub naver_secret: Option<String>,
}

impl WebCreds {
    pub fn from_value(v: Option<&Value>) -> Self {
        let get = |k: &str| v.and_then(|o| o.get(k)).and_then(|s| s.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        WebCreds { tavily: get("tavily"), brave: get("brave"), naver_id: get("naver_id"), naver_secret: get("naver_secret") }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Backend {
    /// 챗 프로바이더 자체 검색(Claude·OpenAI·Gemini).
    Native,
    Tavily(String),
    Brave(String),
    Naver { id: String, secret: String },
    /// 웹을 쓰려는데 쓸 수 있는 갈래가 없다 → need_capability{search_unconfigured}.
    Unconfigured,
    /// 사용자가 웹 검색을 껐다 → need_capability{web_off}.
    Off,
}

impl Backend {
    pub fn label(&self) -> &'static str {
        match self {
            Backend::Native => "native",
            Backend::Tavily(_) => "tavily",
            Backend::Brave(_) => "brave",
            Backend::Naver { .. } => "naver",
            Backend::Unconfigured => "unconfigured",
            Backend::Off => "off",
        }
    }
    pub fn usable(&self) -> bool {
        !matches!(self, Backend::Unconfigured | Backend::Off)
    }
}

/// 자체 검색이 있는 챗 프로바이더. Minimax(Anthropic 호환)·OpenRouter·Ollama 는 없다고 본다.
fn has_native(p: &Provider) -> bool {
    matches!(p, Provider::Claude | Provider::OpenAI | Provider::Gemini)
}

fn key_backend(name: &str, c: &WebCreds) -> Option<Backend> {
    match name {
        "tavily" => c.tavily.clone().map(Backend::Tavily),
        "brave" => c.brave.clone().map(Backend::Brave),
        "naver" => match (&c.naver_id, &c.naver_secret) {
            (Some(id), Some(secret)) => Some(Backend::Naver { id: id.clone(), secret: secret.clone() }),
            _ => None,
        },
        _ => None,
    }
}

/// 어느 갈래로 검색할까 — 순수. `chat_provider` = 지금 챗 프로바이더(해석 실패·테스트 버튼이면 None).
/// auto → 자체 검색 → 키가 있는 첫 키 API(tavily → brave → naver) → Unconfigured. 고른 키 API → 키가 있으면 그것,
/// 없으면 Unconfigured(다른 갈래로 몰래 넘어가지 않는다). off → Off. 모르는 값은 auto.
pub fn resolve(provider_setting: &str, chat_provider: Option<&Provider>, creds: &WebCreds) -> Backend {
    match provider_setting {
        "off" => Backend::Off,
        name @ ("tavily" | "brave" | "naver") => key_backend(name, creds).unwrap_or(Backend::Unconfigured),
        _ => {
            if chat_provider.is_some_and(has_native) {
                return Backend::Native;
            }
            ["tavily", "brave", "naver"].iter().find_map(|n| key_backend(n, creds)).unwrap_or(Backend::Unconfigured)
        }
    }
}

/// 한 턴의 검색 설정 — 갈래 + (자체 검색일 때) 챗 프로바이더 연결.
#[derive(Debug, Clone)]
pub struct WebSearchCfg {
    pub backend: Backend,
    pub provider: Provider,
    pub endpoint: String,
    pub api_key: Option<String>,
    pub model: Option<String>,
    /// G3: 자체 검색(`Backend::Native`)은 챗 프로바이더로 노트 밖 질의를 보낸다 — 그 턴의 관문 증표가 있어야 부른다.
    /// 키 API 갈래(tavily·brave·naver)는 AI 호출이 아니라 None 이어도 된다.
    pub pass: Option<crate::repo::ai::gateway::Admitted>,
}

pub async fn web_search(cfg: &WebSearchCfg, query: &str) -> AppResult<Vec<WebResult>> {
    match &cfg.backend {
        Backend::Native => {
            let pass = cfg.pass.as_ref().ok_or_else(|| AppError::Validation("AI web search was not admitted by the gateway".to_string()))?;
            let raw = crate::repo::ai::native_web_search(
                pass,
                cfg.provider.clone(),
                cfg.endpoint.clone(),
                cfg.api_key.clone(),
                cfg.model.clone(),
                query.to_string(),
            )
            .await?;
            parse_native(&cfg.provider, &raw)
        }
        Backend::Tavily(key) => {
            let req = client()?
                .post(TAVILY_URL)
                .bearer_auth(key)
                .json(&serde_json::json!({ "query": query, "max_results": MAX_RESULTS }));
            parse_tavily(&send_capped(req, "tavily", &[key]).await?)
        }
        Backend::Brave(key) => {
            let count = MAX_RESULTS.to_string();
            let req = client()?
                .get(BRAVE_URL)
                .query(&[("q", query), ("count", count.as_str())])
                .header("Accept", "application/json")
                .header("X-Subscription-Token", key);
            parse_brave(&send_capped(req, "brave", &[key]).await?)
        }
        Backend::Naver { id, secret } => {
            let display = MAX_RESULTS.to_string();
            let req = client()?
                .get(NAVER_NEWS_URL)
                .query(&[("query", query), ("display", display.as_str())])
                .header("X-Naver-Client-Id", id)
                .header("X-Naver-Client-Secret", secret);
            parse_naver(&send_capped(req, "naver", &[id, secret]).await?)
        }
        Backend::Unconfigured => Err(AppError::Validation("web search is not configured".into())),
        Backend::Off => Err(AppError::Validation("web search is off".into())),
    }
}

/// 챗 도구 루프가 부르는 네트워크 두 가지 — 테스트가 가짜로 바꿔 끼운다(실 네트워크 없음).
/// `RealWeb` = 위 `web_search` + W6 리더(`web_reader::fetch_reader`, SSRF 가드).
#[allow(async_fn_in_trait)]
pub trait WebTools: Send + Sync {
    async fn search(&self, cfg: &WebSearchCfg, query: &str) -> AppResult<Vec<WebResult>>;
    async fn read(&self, url: &str) -> AppResult<crate::repo::web_reader::ReaderContent>;
}

pub struct RealWeb;

impl WebTools for RealWeb {
    async fn search(&self, cfg: &WebSearchCfg, query: &str) -> AppResult<Vec<WebResult>> {
        web_search(cfg, query).await
    }
    async fn read(&self, url: &str) -> AppResult<crate::repo::web_reader::ReaderContent> {
        crate::repo::web_reader::fetch_reader(url).await
    }
}

fn client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(KEY_API_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| AppError::Io(e.to_string()))
}

/// 키 문자열을 오류 문구에서 지운다 — mask_secrets 는 sk-·AIza 류만 안다(tvly-·Brave·네이버 키는 모른다).
fn scrub(msg: &str, secrets: &[&String]) -> String {
    let mut out = msg.to_string();
    for s in secrets {
        if !s.is_empty() {
            out = out.replace(s.as_str(), "***");
        }
    }
    out.chars().take(300).collect()
}

async fn send_capped(req: reqwest::RequestBuilder, label: &str, secrets: &[&String]) -> AppResult<String> {
    let resp = req.send().await.map_err(|e| AppError::Io(scrub(&format!("{label} request failed: {e}"), secrets)))?;
    let status = resp.status();
    let mut body: Vec<u8> = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| AppError::Io(scrub(&format!("{label} read failed: {e}"), secrets)))?;
        if body.len() + chunk.len() > MAX_BODY_BYTES {
            return Err(AppError::Io(format!("{label} response too large")));
        }
        body.extend_from_slice(&chunk);
    }
    let text = String::from_utf8_lossy(&body).into_owned();
    if !status.is_success() {
        let snippet = scrub(&text, secrets);
        let hint = if matches!(status.as_u16(), 401 | 403) { " — check the search API key" } else { "" };
        return Err(if status.as_u16() == 429 || status.is_server_error() {
            AppError::Io(format!("{label} search failed with status {status}: {snippet}"))
        } else {
            AppError::Validation(format!("{label} search failed with status {status}{hint}: {snippet}"))
        });
    }
    Ok(text)
}

// ── 순수 파서 ────────────────────────────────────────────────────────────────────────────

fn cap(s: &str, n: usize) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(n).collect()
}

/// 강조 태그(`<b>`·`<strong>`)·흔한 엔티티 제거 — 네이버·Brave 는 문자열 안에 태그를 싣는다.
/// web_reader::html_fragment_to_text 는 텍스트 노드 사이에 공백을 넣어 "환율</b>이" 가 "환율 이" 가 된다 — 그래서 따로.
fn plain(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    for c in s.chars() {
        match c {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    out.replace("&quot;", "\"").replace("&#39;", "'").replace("&apos;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&nbsp;", " ").replace("&amp;", "&")
}

fn is_http(url: &str) -> bool {
    url.starts_with("https://") || url.starts_with("http://")
}

/// 정리: http(s) 만, URL 중복 제거, 상한, 글자 캡. `joint` = 자체 검색의 요약 글 — 첫 결과의 스니펫이 비면 채운다.
fn finish(items: Vec<WebResult>, joint: &str) -> Vec<WebResult> {
    let mut out: Vec<WebResult> = Vec::new();
    for mut r in items {
        if !is_http(&r.url) || out.iter().any(|o| o.url == r.url) {
            continue;
        }
        r.title = cap(&r.title, TITLE_CHARS);
        if r.title.is_empty() {
            r.title = r.url.clone();
        }
        r.snippet = cap(&r.snippet, SNIPPET_CHARS);
        out.push(r);
        if out.len() >= MAX_RESULTS {
            break;
        }
    }
    // ponytail: 요약 글은 첫 결과에만 붙인다 — 결과마다 인용 구간이 오면 그걸 쓰고, 안 오면 이 한 줄이 전부다.
    if let Some(first) = out.first_mut() {
        if first.snippet.is_empty() {
            first.snippet = cap(joint, SNIPPET_CHARS);
        }
    }
    out
}

fn bad_json(label: &str) -> AppError {
    AppError::Io(format!("{label} search response is not JSON"))
}

fn str_of(v: &Value, k: &str) -> String {
    v.get(k).and_then(|s| s.as_str()).unwrap_or("").to_string()
}

fn opt_of(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(|s| s.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// Tavily `{results:[{title,url,content,published_date?}]}` (✅ 문서 기준).
pub fn parse_tavily(raw: &str) -> AppResult<Vec<WebResult>> {
    let v: Value = serde_json::from_str(raw).map_err(|_| bad_json("tavily"))?;
    let items = v["results"].as_array().cloned().unwrap_or_default();
    Ok(finish(
        items
            .iter()
            .map(|r| WebResult { title: str_of(r, "title"), url: str_of(r, "url"), snippet: str_of(r, "content"), published: opt_of(r, "published_date") })
            .collect(),
        "",
    ))
}

/// Brave `{web:{results:[{title,url,description,page_age?|age?}]}}` — 강조 태그 포함(✅ 문서 기준).
pub fn parse_brave(raw: &str) -> AppResult<Vec<WebResult>> {
    let v: Value = serde_json::from_str(raw).map_err(|_| bad_json("brave"))?;
    let items = v["web"]["results"].as_array().cloned().unwrap_or_default();
    Ok(finish(
        items
            .iter()
            .map(|r| WebResult {
                title: plain(&str_of(r, "title")),
                url: str_of(r, "url"),
                snippet: plain(&str_of(r, "description")),
                published: opt_of(r, "page_age").or_else(|| opt_of(r, "age")),
            })
            .collect(),
        "",
    ))
}

/// 네이버 뉴스 `{items:[{title,originallink,link,description,pubDate}]}` — `<b>`·엔티티 포함. 원문 링크 우선(✅ 문서 기준).
pub fn parse_naver(raw: &str) -> AppResult<Vec<WebResult>> {
    let v: Value = serde_json::from_str(raw).map_err(|_| bad_json("naver"))?;
    let items = v["items"].as_array().cloned().unwrap_or_default();
    Ok(finish(
        items
            .iter()
            .map(|r| WebResult {
                title: plain(&str_of(r, "title")),
                url: opt_of(r, "originallink").unwrap_or_else(|| str_of(r, "link")),
                snippet: plain(&str_of(r, "description")),
                published: opt_of(r, "pubDate"),
            })
            .collect(),
        "",
    ))
}

pub fn parse_native(provider: &Provider, raw: &str) -> AppResult<Vec<WebResult>> {
    let v: Value = serde_json::from_str(raw).map_err(|_| bad_json("native"))?;
    Ok(match provider {
        Provider::Claude => parse_claude_search(&v),
        Provider::OpenAI => parse_openai_search(&v),
        Provider::Gemini => parse_gemini_search(&v),
        _ => Vec::new(),
    })
}

/// Claude `content[]`: `web_search_tool_result{content:[web_search_result{url,title,page_age}]}` + `text` 블록
/// (`citations[].{url,cited_text}` 가 있으면 그 결과의 스니펫). ⚠️ 문서 기준 모양 — 실응답 미검증(W10).
fn parse_claude_search(v: &Value) -> Vec<WebResult> {
    let blocks = v["content"].as_array().cloned().unwrap_or_default();
    let mut items = Vec::new();
    let mut joint = String::new();
    let mut cited: Vec<(String, String)> = Vec::new();
    for b in &blocks {
        match b["type"].as_str() {
            Some("web_search_tool_result") => {
                for r in b["content"].as_array().into_iter().flatten() {
                    if r["type"].as_str() == Some("web_search_result") {
                        items.push(WebResult { title: str_of(r, "title"), url: str_of(r, "url"), snippet: String::new(), published: opt_of(r, "page_age") });
                    }
                }
            }
            Some("text") => {
                joint.push_str(b["text"].as_str().unwrap_or(""));
                for c in b["citations"].as_array().into_iter().flatten() {
                    cited.push((str_of(c, "url"), str_of(c, "cited_text")));
                }
            }
            _ => {}
        }
    }
    for it in items.iter_mut() {
        if let Some((_, t)) = cited.iter().find(|(u, t)| *u == it.url && !t.is_empty()) {
            it.snippet = t.clone();
        }
    }
    finish(items, &joint)
}

/// OpenAI Responses `output[]`: `message.content[].output_text{text, annotations:[url_citation{url,title}]}`.
/// ⚠️ 문서 기준 모양 — 실응답 미검증(W10).
fn parse_openai_search(v: &Value) -> Vec<WebResult> {
    let mut items = Vec::new();
    let mut joint = String::new();
    for out in v["output"].as_array().into_iter().flatten() {
        if out["type"].as_str() != Some("message") {
            continue;
        }
        for c in out["content"].as_array().into_iter().flatten() {
            if c["type"].as_str() != Some("output_text") {
                continue;
            }
            joint.push_str(c["text"].as_str().unwrap_or(""));
            for a in c["annotations"].as_array().into_iter().flatten() {
                if a["type"].as_str() == Some("url_citation") {
                    items.push(WebResult { title: str_of(a, "title"), url: str_of(a, "url"), snippet: String::new(), published: None });
                }
            }
        }
    }
    finish(items, &joint)
}

/// Gemini `candidates[0].groundingMetadata.groundingChunks[].web{uri,title}` + `groundingSupports[]{segment.text,
/// groundingChunkIndices}` 로 결과별 스니펫. ⚠️ `uri` 는 보통 `vertexaisearch…/grounding-api-redirect/…` 리디렉트
/// 링크다(원 주소가 아님) — 인용·web_read 허용 목록도 그 링크를 본다. 실응답 미검증(W10).
fn parse_gemini_search(v: &Value) -> Vec<WebResult> {
    let cand = &v["candidates"][0];
    let joint: String = cand["content"]["parts"].as_array().into_iter().flatten().filter_map(|p| p["text"].as_str()).collect();
    let meta = &cand["groundingMetadata"];
    let mut items: Vec<WebResult> = meta["groundingChunks"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|c| WebResult { title: str_of(&c["web"], "title"), url: str_of(&c["web"], "uri"), snippet: String::new(), published: None })
        .collect();
    for s in meta["groundingSupports"].as_array().into_iter().flatten() {
        let text = s["segment"]["text"].as_str().unwrap_or("");
        for i in s["groundingChunkIndices"].as_array().into_iter().flatten().filter_map(|i| i.as_u64()) {
            if let Some(it) = items.get_mut(i as usize) {
                if it.snippet.is_empty() {
                    it.snippet = text.to_string();
                }
            }
        }
    }
    finish(items, &joint)
}

// ── 턴 가드(유출 방지) ───────────────────────────────────────────────────────────────────

/// 검색어 정리: 한 줄·앞뒤 공백 제거·200자 상한. 빈 값이면 None.
pub fn clean_query(q: &str) -> Option<String> {
    let one: String = q.split_whitespace().collect::<Vec<_>>().join(" ");
    let one: String = one.chars().take(200).collect();
    if one.is_empty() { None } else { Some(one) }
}

/// 검색어에 `haystacks`(활성 노트 발췌·RAG 스니펫·도구가 읽은 노트 글)의 30자 이상 연속 구간이 들어 있는가.
/// 글자(char) 단위 창 — 한국어라 바이트로 자르면 안 된다. 공백 차이는 무시(둘 다 공백 하나로 접는다).
pub fn contains_note_run(query: &str, haystacks: &[String]) -> bool {
    const RUN: usize = 30;
    let fold = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let q: Vec<char> = fold(query).chars().collect();
    if q.len() < RUN {
        return false;
    }
    let hays: Vec<String> = haystacks.iter().map(|h| fold(h)).filter(|h| h.chars().count() >= RUN).collect();
    (0..=q.len() - RUN).any(|i| {
        let window: String = q[i..i + RUN].iter().collect();
        hays.iter().any(|h| h.contains(&window))
    })
}

/// web_read 허용 목록 비교용 정규화 — 파싱되는 http(s) 만, 프래그먼트 제거, 끝의 문장부호 제거.
pub fn normalize_url(raw: &str) -> Option<String> {
    let t = raw.trim().trim_end_matches(|c: char| ".,;:!?)]}>'\"」』”’".contains(c));
    let mut u = reqwest::Url::parse(t).ok()?;
    if !matches!(u.scheme(), "http" | "https") {
        return None;
    }
    u.set_fragment(None);
    Some(u.to_string())
}

/// 사용자가 직접 친 글에 든 URL(정규화) — 그 턴의 web_read 허용 목록 씨앗.
pub fn urls_in_text(text: &str) -> Vec<String> {
    text.split(|c: char| c.is_whitespace() || c == '<' || c == '(' || c == '[')
        .filter(|w| w.starts_with("http://") || w.starts_with("https://"))
        .filter_map(normalize_url)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn creds(t: Option<&str>, b: Option<&str>, n: Option<(&str, &str)>) -> WebCreds {
        WebCreds {
            tavily: t.map(Into::into),
            brave: b.map(Into::into),
            naver_id: n.map(|x| x.0.into()),
            naver_secret: n.map(|x| x.1.into()),
        }
    }

    #[test]
    fn resolve_prefers_native_then_first_key_and_never_switches_an_explicit_choice() {
        let none = WebCreds::default();
        let all = creds(Some("t"), Some("b"), Some(("i", "s")));
        assert_eq!(resolve("auto", Some(&Provider::Claude), &none), Backend::Native);
        assert_eq!(resolve("auto", Some(&Provider::OpenAI), &all), Backend::Native);
        assert_eq!(resolve("auto", Some(&Provider::Gemini), &none), Backend::Native);
        assert_eq!(resolve("auto", Some(&Provider::Ollama), &all), Backend::Tavily("t".into()));
        assert_eq!(resolve("auto", Some(&Provider::Minimax), &creds(None, Some("b"), None)), Backend::Brave("b".into()));
        assert_eq!(
            resolve("auto", Some(&Provider::OpenRouter), &creds(None, None, Some(("i", "s")))),
            Backend::Naver { id: "i".into(), secret: "s".into() }
        );
        assert_eq!(resolve("auto", None, &none), Backend::Unconfigured);
        assert_eq!(resolve("auto", Some(&Provider::Ollama), &none), Backend::Unconfigured);
        // 고른 키 API 는 그 키만 — 자체 검색이 있어도, 다른 키가 있어도 넘어가지 않는다.
        assert_eq!(resolve("brave", Some(&Provider::Claude), &all), Backend::Brave("b".into()));
        assert_eq!(resolve("brave", Some(&Provider::Claude), &creds(Some("t"), None, None)), Backend::Unconfigured);
        assert_eq!(resolve("naver", None, &creds(None, None, None)), Backend::Unconfigured);
        assert_eq!(resolve("off", Some(&Provider::Claude), &all), Backend::Off);
        assert_eq!(resolve("weird", Some(&Provider::Ollama), &creds(Some("t"), None, None)), Backend::Tavily("t".into()));
    }

    #[test]
    fn creds_ignore_blank_strings_and_naver_needs_both_halves() {
        let c = WebCreds::from_value(Some(&serde_json::json!({ "tavily": "  ", "brave": "b", "naver_id": "i" })));
        assert_eq!(c, WebCreds { tavily: None, brave: Some("b".into()), naver_id: Some("i".into()), naver_secret: None });
        assert_eq!(resolve("naver", None, &c), Backend::Unconfigured);
        assert_eq!(WebCreds::from_value(None), WebCreds::default());
    }

    #[test]
    fn tavily_parser_maps_results_and_caps() {
        let many: Vec<_> = (0..12).map(|i| serde_json::json!({ "title": format!("t{i}"), "url": format!("https://e.test/{i}"), "content": "x".repeat(500) })).collect();
        let raw = serde_json::json!({ "results": many }).to_string();
        let r = parse_tavily(&raw).unwrap();
        assert_eq!(r.len(), MAX_RESULTS);
        assert_eq!(r[0].snippet.chars().count(), SNIPPET_CHARS);
        let one = parse_tavily(r#"{"results":[{"title":"A","url":"https://a.test/x","content":"본문","published_date":"2026-11-01"},{"title":"dup","url":"https://a.test/x"},{"title":"bad","url":"javascript:alert(1)"}]}"#).unwrap();
        assert_eq!(one, vec![WebResult { title: "A".into(), url: "https://a.test/x".into(), snippet: "본문".into(), published: Some("2026-11-01".into()) }]);
        assert!(parse_tavily("not json").is_err());
    }

    #[test]
    fn brave_parser_strips_emphasis_tags() {
        let raw = r#"{"web":{"results":[{"title":"<strong>Rust</strong> 1.90","url":"https://b.test/r","description":"New <strong>release</strong> &amp; notes","page_age":"2026-10-30T00:00:00"}]}}"#;
        let r = parse_brave(raw).unwrap();
        assert_eq!(r[0].title, "Rust 1.90");
        assert_eq!(r[0].snippet, "New release & notes");
        assert_eq!(r[0].published.as_deref(), Some("2026-10-30T00:00:00"));
        assert!(parse_brave(r#"{"web":{}}"#).unwrap().is_empty());
    }

    #[test]
    fn naver_parser_prefers_originallink_and_strips_b_tags() {
        let raw = r#"{"items":[
            {"title":"<b>환율</b> 1,400원 &quot;돌파&quot;","originallink":"https://news.test/a","link":"https://n.news.naver.com/a","description":"오늘 <b>환율</b>이…","pubDate":"Mon, 02 Nov 2026 09:00:00 +0900"},
            {"title":"원문 없음","originallink":"","link":"https://n.news.naver.com/b","description":""}
        ]}"#;
        let r = parse_naver(raw).unwrap();
        assert_eq!(r[0].title, "환율 1,400원 \"돌파\"");
        assert_eq!(r[0].url, "https://news.test/a");
        assert_eq!(r[0].snippet, "오늘 환율이…");
        assert_eq!(r[0].published.as_deref(), Some("Mon, 02 Nov 2026 09:00:00 +0900"));
        assert_eq!(r[1].url, "https://n.news.naver.com/b");
    }

    #[test]
    fn claude_native_parser_reads_result_blocks_and_citations() {
        let raw = r#"{"content":[
            {"type":"server_tool_use","id":"s1","name":"web_search","input":{"query":"q"}},
            {"type":"web_search_tool_result","tool_use_id":"s1","content":[
                {"type":"web_search_result","url":"https://c.test/1","title":"One","page_age":"April 30, 2026"},
                {"type":"web_search_result","url":"https://c.test/2","title":"Two"}]},
            {"type":"text","text":"요약 글","citations":[{"type":"web_search_result_location","url":"https://c.test/2","title":"Two","cited_text":"인용 구간"}]}
        ],"stop_reason":"end_turn"}"#;
        let r = parse_native(&Provider::Claude, raw).unwrap();
        assert_eq!(r.len(), 2);
        assert_eq!((r[0].url.as_str(), r[0].snippet.as_str(), r[0].published.as_deref()), ("https://c.test/1", "요약 글", Some("April 30, 2026")));
        assert_eq!(r[1].snippet, "인용 구간");
    }

    #[test]
    fn openai_native_parser_reads_url_citations() {
        let raw = r#"{"output":[
            {"type":"web_search_call","id":"ws1","status":"completed"},
            {"type":"message","content":[{"type":"output_text","text":"정리한 글","annotations":[
                {"type":"url_citation","url":"https://o.test/a","title":"A","start_index":0,"end_index":3},
                {"type":"url_citation","url":"https://o.test/a","title":"A again"},
                {"type":"url_citation","url":"https://o.test/b","title":"B"}]}]}
        ]}"#;
        let r = parse_native(&Provider::OpenAI, raw).unwrap();
        assert_eq!(r.iter().map(|x| x.url.as_str()).collect::<Vec<_>>(), vec!["https://o.test/a", "https://o.test/b"]);
        assert_eq!(r[0].snippet, "정리한 글");
    }

    #[test]
    fn gemini_native_parser_reads_grounding_chunks_and_supports() {
        let raw = r#"{"candidates":[{"content":{"parts":[{"text":"답 "},{"text":"글"}]},"groundingMetadata":{
            "groundingChunks":[{"web":{"uri":"https://vertexaisearch.cloud.google.com/grounding-api-redirect/x","title":"g.test"}},{"web":{"uri":"https://g2.test","title":"G2"}}],
            "groundingSupports":[{"segment":{"text":"두 번째 근거"},"groundingChunkIndices":[1]}]}}]}"#;
        let r = parse_native(&Provider::Gemini, raw).unwrap();
        assert_eq!(r.len(), 2);
        assert_eq!(r[0].snippet, "답 글");
        assert_eq!(r[1].snippet, "두 번째 근거");
        assert!(parse_native(&Provider::Gemini, r#"{"candidates":[]}"#).unwrap().is_empty());
    }

    #[test]
    fn query_guard_finds_a_30_char_run_of_note_text_by_chars() {
        let note = "회의록: 3분기 매출은 지난 분기보다 12퍼센트 늘었고 신규 고객사는 넷이다. 비공개.".to_string();
        let leak = "3분기 매출은 지난 분기보다 12퍼센트 늘었고 신규 고객사는 넷이다";
        assert!(contains_note_run(leak, &[note.clone()]));
        assert!(contains_note_run(&format!("뉴스  {}", leak.replace(' ', "  ")), &[note.clone()]), "공백 차이는 무시");
        assert!(!contains_note_run("3분기 매출 뉴스", &[note.clone()]));
        assert!(!contains_note_run(leak, &[]));
        assert_eq!(clean_query("  오늘\n환율  "), Some("오늘 환율".into()));
        assert_eq!(clean_query("   "), None);
        assert_eq!(clean_query(&"가".repeat(300)).unwrap().chars().count(), 200);
    }

    #[test]
    fn url_normalization_and_user_text_extraction() {
        assert_eq!(normalize_url("https://a.test/x#frag"), Some("https://a.test/x".into()));
        assert_eq!(normalize_url("https://a.test/x)."), Some("https://a.test/x".into()));
        assert_eq!(normalize_url("file:///etc/passwd"), None);
        assert_eq!(normalize_url("javascript:alert(1)"), None);
        assert_eq!(
            urls_in_text("이거 읽어줘 https://a.test/x, 그리고 (https://b.test/y) 도"),
            vec!["https://a.test/x".to_string(), "https://b.test/y".to_string()]
        );
    }
}
