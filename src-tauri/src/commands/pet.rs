// 커맨드: pet (commands/pet.yaml) — 얇은 배선만. 대화 로직·프롬프트·영속은 repo::pet,
// HTTP 왕복은 repo::ai::TextTransport / VisionTransport 그대로.
//
// 락 수명 규칙: DB 락(parking_lot Mutex)을 await 너머로 들고 가지 않는다 —
// (1) 락 안에서 설정·히스토리·RAG 를 모아 오고 → 락 해제 → (2) 프로바이더 호출(await) →
// (3) 다시 락 잡고 액션 실행 + 턴 저장. ai_* 커맨드가 쓰는 것과 같은 패턴이다.
use crate::commands::AppState;
use crate::error::{AppError, AppResult};
use crate::repo::ai::{self, TextTransport, VisionTransport};
use crate::repo::pet::{self, PetChatResult, PetMessage};
use crate::repo::web_search::{self, WebTools};
use crate::repo::{folders, settings};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::time::Duration;
use tauri::{Emitter, Manager};

/// 펫 대화가 쓰는 설정 묶음 — 한 번의 락으로 전부 읽는다(commands::ai::ai_gate_and_key 와 같은 취지).
struct PetAiConfig {
    provider: String,
    endpoint: Option<String>,
    api_key: Option<String>,
    model: Option<String>,
    ai_enabled: bool,
    persona_preset: String,
    persona_prompt: String,
    user_name: String,
    chat_read_history: bool,
    chat_read_files: bool,
    /// W7 — `web_search_provider`·`web_search_creds`(비밀). 해석은 web_search::resolve.
    web_provider: String,
    web_creds: web_search::WebCreds,
    /// 저장된 `chat_write_enabled`(키 없음 = true). 루프의 쓰기 도구 제공 판정(W9)은 이것 AND 클라 allow_write.
    write_enabled: bool,
}

tokio::task_local! {
    /// 질문 답변 역할이 고른 프로필(역할 > 프리셋 > 기본) — 챗 한 턴 동안 `chat_ai_profile` 보다 앞선다. `with_role_profile` 로만 건다.
    static ROLE_PROFILE: Option<String>;
}

/// `fut`(같은 태스크 안의 챗 한 턴) 동안 챗 프로필을 `profile_id` 로 덮는다. None = 덮지 않음(챗 설정 그대로).
pub async fn with_role_profile<F: std::future::Future>(profile_id: Option<String>, fut: F) -> F::Output {
    ROLE_PROFILE.scope(profile_id, fut).await
}

/// 챗(사이드바 대화·답변 역할) 설정 — 프로필은 `chat_ai_profile`.
fn read_pet_config(conn: &rusqlite::Connection) -> AppResult<PetAiConfig> {
    read_pet_config_for(conn, "chat_ai_profile")
}

/// `profile_key` = 이 서비스의 프로필 설정 키(`chat_ai_profile` · `pet_ai_profile`).
/// 챗 자격 — 답변 역할이 덮은 프로필(`ROLE_PROFILE`)이 있으면 그것, 없으면 서비스 키(`chat_ai_profile`·`pet_ai_profile`).
fn pet_creds(s: &std::collections::BTreeMap<String, serde_json::Value>, profile_key: &str) -> ai::AiCreds {
    match ROLE_PROFILE.try_with(Clone::clone).ok().flatten() {
        Some(id) => ai::resolve_ai_creds(s, Some(&id)),
        None => ai::read_ai_creds_for(s, profile_key),
    }
}

/// 챗 한 턴·대화 요약·화면 요약의 실전송기를 만들 증표. 이 경로들은 판정(프라이버시)이 **안쪽**에 있고 거절도 안쪽이 기록한다
/// (실패 행·`disabled` 요약) — 그래서 전송기를 그 앞에서 만들어 넘기는 바깥(커맨드·답변 역할)이 **같은 자격·같은 판정·같은 feature
/// 이름**으로 증표를 얻는다(거절 진단은 이름이 같아 한 번만 남는다). 증표가 없으면 `None` 전송기 — 두 판정이 어긋나도 보내지 않는 쪽으로만 틀린다.
pub(crate) fn service_pass(conn: &rusqlite::Connection, profile_key: &str, feature: &'static str) -> Option<ai::gateway::Admitted> {
    let c = pet_creds(&settings::get_all(conn).ok()?, profile_key);
    let (provider, endpoint) = ai::resolve_provider_and_endpoint(&c.provider, c.endpoint.clone()).ok()?;
    // 챗·펫은 활성 노트북에서 돈다 — 그 노트북 값을 관문이 직접 읽는다(G1).
    let ws = pet::active_workspace(conn).ok()?;
    // 증표에 그 프로필(대체 모델·호출 기록의 프로필 id)을 싣는다(PLAN-2026-11-20 W2).
    // 한도에 걸리면 `None` — 안쪽 판정(챗 한 턴·대화 요약·화면 요약)이 같은 한도로 먼저 거절 문구를 낸다.
    ai::gateway::Gateway::check_privacy_in(feature, conn, &ws, &provider, &endpoint).ok()?.for_profile(feature, conn, &c).ok()
}

/// 챗 한 턴의 장부 자리(Q1: `ai_usage.action_type='chat'`, `Budget::Count` — 한도 없음): 활성 노트북 + 해석된 챗 프로바이더.
pub(crate) fn chat_ledger(conn: &rusqlite::Connection) -> (String, String) {
    chat_ledger_for(conn, "chat_ai_profile")
}

/// `chat_ledger` 의 서비스 키 판 — 화면 요약은 `pet_ai_profile` 의 프로바이더로 센다.
fn chat_ledger_for(conn: &rusqlite::Connection, profile_key: &str) -> (String, String) {
    let ws = pet::active_workspace(conn).unwrap_or_default();
    let provider = settings::get_all(conn).ok().map(|s| pet_creds(&s, profile_key).provider.trim().to_lowercase()).unwrap_or_default();
    (ws, provider)
}

fn read_pet_config_for(conn: &rusqlite::Connection, profile_key: &str) -> AppResult<PetAiConfig> {
    // 설정 조회 오류는 ai::read_ai_creds 와 달리 여기서 전파한다(커맨드 계약).
    let s = settings::get_all(conn)?;
    let creds = pet_creds(&s, profile_key);
    let str_of = |k: &str| s.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let user_name = str_of("user_name");
    Ok(PetAiConfig {
        provider: creds.provider,
        endpoint: creds.endpoint,
        api_key: creds.api_key,
        model: creds.model,
        ai_enabled: creds.ai_enabled,
        persona_preset: {
            let p = str_of("pet_persona_preset");
            if p.is_empty() { "secretary".to_string() } else { p }
        },
        persona_prompt: str_of("pet_persona_prompt"),
        user_name,
        chat_read_history: s.get("chat_read_history").and_then(|v| v.as_bool()).unwrap_or(true),
        chat_read_files: s.get("chat_read_files").and_then(|v| v.as_bool()).unwrap_or(true),
        web_provider: str_of("web_search_provider"),
        web_creds: web_search::WebCreds::from_value(s.get("web_search_creds")),
        write_enabled: chat_write_enabled(&s),
    })
}

/// 비서/펫 노트 쓰기 게이트. 키 없음 = true (현재 fail-open). 클라 allow_write 와 AND.
fn chat_write_enabled(s: &std::collections::BTreeMap<String, serde_json::Value>) -> bool {
    s.get("chat_write_enabled").and_then(|v| v.as_bool()).unwrap_or(true)
}

/// 이미지가 있으면 비전을 한 번 시도하고, 모델/프로바이더가 거절하면 텍스트로 강등한다.
/// 채팅을 이미지 때문에 끊지 않는 것이 목적 — 실패 이유는 vision_status 로 남긴다.
/// 텍스트 호출은 `send_text_schema`(Ollama = `PetAction` 스키마 구조화 출력, W5) — 다른 프로바이더·가짜는 send_text 와 같다.
pub(crate) async fn send_pet_prompt<T: TextTransport, V: VisionTransport>(
    text: &T,
    vision: &V,
    provider: ai::Provider,
    endpoint: String,
    api_key: Option<String>,
    model: Option<String>,
    system_prompt: String,
    user_text: String,
    image: Option<(String, String)>,
) -> AppResult<(String, Option<String>)> {
    if let Some((image_base64, mime)) = image {
        let with_image = format!(
            "{user_text}\n\n[첨부 이미지] 이번 메시지에 이미지 1장이 붙어 있다. 이미지 내용도 참고해서 답한다."
        );
        match vision
            .send_vision(
                provider.clone(),
                endpoint.clone(),
                api_key.clone(),
                model.clone(),
                system_prompt.clone(),
                with_image,
                image_base64,
                mime,
            )
            .await
        {
            Ok(raw) => return Ok((raw, Some("used".to_string()))),
            // 사용자가 [중단]했으면 텍스트로 다시 나가지 않는다(강등은 모델 거절용).
            Err(AppError::Io(msg)) if msg == ai::CALL_CANCELLED => return Err(AppError::Io(msg)),
            Err(_) => {
                let fallback = format!(
                    "{user_text}\n\n[첨부 이미지] 이미지가 첨부됐지만 이 모델은 이미지를 읽지 못한다. 텍스트만으로 답한다."
                );
                let raw = text
                    .send_text_schema(provider, endpoint, api_key, model, system_prompt, fallback, pet::action_schema())
                    .await?;
                return Ok((raw, Some("fallback_text".to_string())));
            }
        }
    }
    let raw = text
        .send_text_schema(provider, endpoint, api_key, model, system_prompt, user_text, pet::action_schema())
        .await?;
    Ok((raw, None))
}

/// (1b) 질문 검색 RAG + 오늘 일정 + 프롬프트 합성 — 읽기만 한다(`AppState::with_read` 로 부른다).
/// 세 번째 값은 시스템 프롬프트에 **실제로 넣은** 근거 노트다 — `show_evidence` 턴이면 그대로
/// 카드(`result.hits`)가 된다(다시 검색하지 않는다). `chat_read_files` 가 꺼져 있으면 늘 비어 있다.
fn compose_chat_prompts(
    conn: &rusqlite::Connection,
    cfg: &PetAiConfig,
    workspace_id: &str,
    message: &str,
    active_note: Option<&pet::ActiveNoteContext>,
    history: &[pet::PetMessage],
) -> (String, String, Vec<pet::PetSearchHit>) {
    let empty_hits = Vec::new();
    let hits = if cfg.chat_read_files {
        pet::rag_hits(conn, workspace_id, pet::rag_query(message), 4)
    } else {
        empty_hits
    };
    // 활성 노트는 프런트가 보낸다 — AI 제외 폴더의 노트면 서버가 버린다(id 없는 발췌는 판정할 수 없으니 fail-closed).
    let effective_active_note = if cfg.chat_read_files {
        active_note.filter(|n| !n.id.trim().is_empty() && !pet::tools::ai_excluded_note(conn, workspace_id, &n.id))
    } else {
        None
    };
    let (ty, tm, td) = crate::util::today_ymd_local();
    let due = if cfg.chat_read_files {
        let today = crate::repo::dashboard::dateord::NaiveYmd { y: ty, m: tm as u32, d: td as u32 };
        // rag_hits 와 같은 자세 — 일정 조회 실패가 대화 전체를 막으면 안 된다. 이 기능이
        // 붙기 전엔 pet_chat 이 스케줄 테이블을 전혀 안 봤으므로, 여기서 `?` 로 전파하면
        // DB 사정으로 이 조회만 실패해도 챗 자체가 죽는 회귀가 된다.
        match crate::repo::schedule::due_today(conn, workspace_id, today) {
            Ok(mut items) => {
                items.retain(|it| !pet::tools::ai_excluded_note(conn, workspace_id, &it.note_id));
                items
            }
            Err(e) => {
                crate::diag::warn("pet", "due_today_failed", format!("{e}"));
                Vec::new()
            }
        }
    } else {
        Vec::new()
    };
    let persona = pet::persona_prompt(&cfg.persona_preset, &cfg.persona_prompt);
    // 근거·활성 노트의 신뢰·출처 한 줄 — 활성 노트도 id 로 서버가 계산한다(발췌는 프런트가 보낸 글).
    let briefs = pet::evidence_briefs(conn, &hits, effective_active_note.map(|n| n.id.as_str()));
    let mut system_prompt = pet::compose_system_prompt_with_briefs(
        &persona,
        &hits,
        effective_active_note,
        Some(&cfg.user_name),
        // 노트북 맥락(L4) — 챗의 노트북 id 로 읽는다(설정 판독기의 "활성 노트북"이 아니라). 세컨드 브레인 켜짐과 무관.
        crate::repo::notebook_context::prompt_block(conn, workspace_id).as_deref(),
        (ty, tm, td),
        &due,
        &briefs,
    );
    // 근거 노트가 사는 폴더의 지침(L3) — 정돈과 같은 상한.
    pet::append_evidence_rules(conn, &hits, &mut system_prompt);
    (system_prompt, pet::compose_user_text(history, message), hits)
}

/// `show_evidence` 를 받기 전의 시그니처 — 근거 카드 없이 한 턴(`show_evidence = false`).
/// 통합 테스트(`tests/automation_corpus.rs`)가 이 모양으로 부른다.
pub async fn pet_chat_inner<T: TextTransport, V: VisionTransport>(
    message: String,
    display_text: Option<String>,
    active_note_id: Option<String>,
    active_note_title: Option<String>,
    active_note_excerpt: Option<String>,
    image_base64: Option<String>,
    image_mime: Option<String>,
    allow_write: bool,
    state: &AppState,
    text: &T,
    vision: &V,
) -> AppResult<PetChatResult> {
    pet_chat_turn(
        message,
        display_text,
        None,
        active_note_id,
        active_note_title,
        active_note_excerpt,
        image_base64,
        image_mime,
        allow_write,
        false,
        None,
        None,
        false,
        false,
        state,
        text,
        vision,
        &web_search::RealWeb,
    )
    .await
}

/// 한 턴. `show_evidence` 면 `answer` 응답에 프롬프트에 넣은 근거 노트를 `hits` 로 실어 보낸다 —
/// 카드가 "모델이 실제로 본 근거"가 되고, 어시스턴트 행 meta 로 저장돼 다시 열어도 남는다.
#[allow(clippy::too_many_arguments)]
pub async fn pet_chat_turn<T: TextTransport, V: VisionTransport, W: WebTools>(
    message: String,
    display_text: Option<String>,
    context: Option<String>,
    active_note_id: Option<String>,
    active_note_title: Option<String>,
    active_note_excerpt: Option<String>,
    image_base64: Option<String>,
    image_mime: Option<String>,
    allow_write: bool,
    show_evidence: bool,
    fail_text: Option<String>,
    request_id: Option<String>,
    allow_model_knowledge: bool,
    allow_web: bool,
    state: &AppState,
    text: &T,
    vision: &V,
    web: &W,
) -> AppResult<PetChatResult> {
    let message = message.trim().to_string();
    if message.is_empty() {
        return Err(AppError::Validation("pet message is empty".to_string()));
    }
    let message: String = message.chars().take(pet::PET_MESSAGE_CHAR_CAP).collect();
    let active_note = pet::ActiveNoteContext::from_parts(
        active_note_id,
        active_note_title,
        active_note_excerpt,
    );
    let (prepared_image, image_prep_failed) = match image_base64.as_deref() {
        Some(raw) if !raw.trim().is_empty() => match pet::prepare_chat_vision_image(
            raw,
            image_mime.as_deref().unwrap_or(""),
        ) {
            Ok(img) => (Some(img), false),
            Err(_) => (None, true),
        },
        _ => (None, false),
    };

    // (1a) 락 안: 설정 + 히스토리 + **사용자 행 저장** + 프로바이더 해석 + 프라이버시 게이트.
    // session_id: 이 턴이 **시작한** 세션. 응답 대기 중에 새 세션이 열려도(트레이·펫 "새 세션 열기",
    // 사이드바 "새 세션", 폰의 세션 열기·전환) 답은 여기로 간다 — 완료 시점의 라이브가 아니다.
    // 사용자 행을 시작 시점에 쓰므로 그 세션은 더는 비어 있지 않다: 새 세션 열기는 그것을 보관하고,
    // 폰의 세션 열기(open_session)는 "빈 라이브 버리기"에 걸지 않는다. 히스토리는 저장 **전에** 읽는다
    // (이번 메시지가 프롬프트에 두 번 들어가지 않게).
    let (workspace_id, session_id, user_created_at, cfg, history, resolved, _turn) = {
        let conn = state.db.lock();
        let cfg = read_pet_config(&conn)?;
        let workspace_id = pet::active_workspace(&conn)?;
        // C2: 이 노트북의 챗 턴이 이미 돌고 있으면 거부 — 사용자 행을 쓰기 **전에**(섞인 행이 남지 않게).
        let turn = ChatTurnGuard::acquire(&workspace_id)
            .ok_or_else(|| AppError::Conflict(format!("{CHAT_BUSY}: a chat turn is already running for this notebook")))?;
        let session_id = pet::ensure_live_session(&conn, &workspace_id)?;
        let history = if cfg.chat_read_history {
            pet::recent_messages(&conn, &workspace_id, pet::PET_CONTEXT_TURNS)?
        } else {
            Vec::new()
        };
        let user_meta = pet::user_message_meta(display_text.as_deref(), context.as_deref());
        let user = pet::append_message_to(
            &conn,
            &workspace_id,
            &session_id,
            "user",
            &message,
            user_meta.as_deref(),
        )?;
        // ai_* 커맨드와 같은 판정 — 로컬 ollama 는 동의 없이도, 그 외는 ai_enabled 필수.
        // 거부도 실패 행으로 남긴다(아래 outcome) — 사용자 행은 이미 있다.
        let resolved = ai::resolve_provider_and_endpoint(&cfg.provider, cfg.endpoint.clone())
            .and_then(|(provider, endpoint)| {
                // G1: 이 턴의 노트북 값을 관문이 직접 읽는다. 증표는 G3 — 자체 웹 검색(`native_web_search`)도 이 증표로만 부른다.
                if let Ok(pass) = ai::gateway::Gateway::check_privacy_in("chat:turn", &conn, &workspace_id, &provider, &endpoint) {
                    // 프로필 하루 한도(PLAN-2026-11-20 W2) — 챗·답변 역할(`ROLE_PROFILE`)도 관문과 같은 축. 거절은 실패 행으로,
                    // 문구는 `profile_cap_reached:` 접두사(프런트의 [다른 프로필로 다시] 실패 줄이 알아본다).
                    let creds = pet_creds(&settings::get_all(&conn)?, "chat_ai_profile");
                    ai::gateway::Gateway::check_profile_cap("chat:turn", &conn, &creds).map_err(|r| r.into_app_error(ai::gateway::Surface::Interactive))?;
                    Ok((provider, endpoint, pass))
                } else {
                    Err(AppError::Validation(
                        "cloud AI requires ai_enabled (Settings > AI)".to_string(),
                    ))
                }
            });
        (workspace_id, session_id, user.created_at, cfg, history, resolved, turn)
    };
    // 다른 창(펫 말풍선·폰)이 대기 중에도 질문을 본다. 보낸 창은 대기 중이라 이 이벤트를 무시한다.
    emit_pet_chat_updated("append");

    // W3 단계 이벤트(`chat-step`)는 호출자가 request_id 를 줬을 때만. 읽기 도구 루프의 취소·턴 예산은
    // 호출 컨텍스트(call_log::with_call_ctx)의 request_id 로 건다 — pet_chat 이 늘 채운다.
    let rid = request_id.as_deref();
    let cancel_rid = ai::call_log::current_request_id();
    // 예산·단계는 프로바이더별(GRILL Q8). 프로바이더 해석이 실패한 턴은 루프에 닿지 않는다 — 값은 아무거나.
    let (budget, max_steps) = turn_limits(resolved.as_ref().map(|(p, _, _)| p).unwrap_or(&ai::Provider::Ollama));
    let mut lp = ToolLoop {
        state,
        workspace_id: &workspace_id,
        read_files: cfg.chat_read_files,
        rid,
        cancel_rid: cancel_rid.as_deref(),
        deadline: tokio::time::Instant::now() + budget,
        max_steps,
        steps: 0,
        at: "searching",
        read_notes: Vec::new(),
        views: Vec::new(),
        web: None,
        web_results: Vec::new(),
        // W9 — 쓰기 도구는 클라 allow_write AND 저장된 chat_write_enabled 일 때만(예약 실행 W8 은 allow_write=false 로 부른다).
        writes: allow_write && cfg.write_enabled,
        active_note_id: active_note.as_ref().map(|n| n.id.clone()),
        planned: Vec::new(),
        read_collected: false,
        read_own_data: false,
        ref_from_web: false,
        reminder: Default::default(),
    };
    let outcome: AppResult<PetChatResult> = async {
        let (provider, endpoint, pass) = resolved?;
        emit_chat_step(rid, "searching", None, None);

        // (1b) 쓰기 락 밖(읽기 연결): 질문 검색 RAG + 오늘 일정 + 프롬프트 합성. 질문 검색은 10만 노트에서
        // 수백 ms 걸릴 수 있어, 전역 `db` 잠금을 쥐면 그동안 자동 저장·다른 커맨드가 멈춘다. 읽기 연결은
        // 마지막으로 커밋된 상태를 본다 — 예전에 잠금 안에서 읽던 것과 같은 신선도. 읽기 연결이 없으면
        // (테스트·인메모리 DB) `with_read` 가 `db` 로 폴백한다.
        let (mut system_prompt, mut user_text, rag_hits) = state.with_read(|conn| {
            compose_chat_prompts(conn, &cfg, &workspace_id, &message, active_note.as_ref(), &history)
        });
        // W8 — 사용자가 얹은 앱의 것(칩의 ref)을 지금 값으로. 도구 결과와 같은 경계·제외 규칙, 유출 가드와 근거에도 같이 센다.
        let refs = state.with_read(|conn| pet::context_refs::resolve(conn, &workspace_id, cfg.chat_read_files, context.as_deref()));
        lp.ref_from_web = refs.iter().any(|b| b.from_web);
        for b in &refs {
            user_text.push_str(&b.text);
            for n in &b.notes {
                if !lp.read_notes.iter().any(|h| h.note_id == n.note_id) {
                    lp.read_notes.push(n.clone());
                }
            }
        }
        if allow_model_knowledge {
            system_prompt.push_str(&format!("

{}", pet::STALE_KNOWLEDGE_RULE));
        }
        // W7 — 웹은 사용자가 **그 턴에** 요청했을 때만(GRILL §3-4). 갈래가 없거나 꺼져 있으면 모델을 부르지 않고 기능 안내.
        let web_blocked: Option<&'static str> = if allow_web {
            let backend = web_search::resolve(&cfg.web_provider, Some(&provider), &cfg.web_creds);
            if backend.usable() {
                system_prompt.push_str(&format!("\n\n{}", pet::WEB_TURN_RULE));
                // 유출 가드의 건초더미 — 활성 노트 발췌(제외 판정 전 원본, 더 엄격) + RAG 스니펫. 도구가 읽은 글은 run_tool 이 더한다.
                let mut guard: Vec<String> = rag_hits.iter().map(|h| h.snippet.clone()).collect();
                if let Some(n) = active_note.as_ref() {
                    guard.push(n.excerpt.clone());
                }
                guard.extend(refs.iter().map(|b| b.text.clone()));
                lp.web = Some(WebTurn {
                    cfg: web_search::WebSearchCfg {
                        backend,
                        provider: provider.clone(),
                        endpoint: endpoint.clone(),
                        api_key: cfg.api_key.clone(),
                        model: cfg.model.clone(),
                        pass: Some(pass.clone()),
                    },
                    guard,
                    allowed_urls: web_search::urls_in_text(&message),
                });
                None
            } else if backend == web_search::Backend::Off {
                Some("web_off")
            } else {
                Some("search_unconfigured")
            }
        } else {
            None
        };

        let custom_persona = cfg.persona_preset == "custom" && !cfg.persona_prompt.trim().is_empty();
        let fresh_ok = allow_model_knowledge || lp.web.is_some();
        lp.reminder = [lp.read_files, false].map(|tools| pet::format_reminder(pet::rag_query(&message), custom_persona, fresh_ok, tools));

        // (2) 락 밖: 프로바이더 왕복 + 읽기 도구 루프(W4·W5). 두 드라이버 — 원격 계열은 네이티브 도구 호출,
        // Ollama·네이티브 미지원 모델은 JSON 액션(use_tool). 도구 실행·단계 이벤트·근거·뷰·상한은 둘 다
        // `ToolLoop` 하나를 지나고, 결과는 같은 `PetAction` 이 된다 — 아래(기능 안내 폴백·칩·근거)는 한 경로.
        // 쓰기는 루프 안에 없다 — 마지막 액션의 칩/제안으로만(execute_action_prepared).
        // ponytail: 이미지가 있는 턴은 JSON/비전 경로만 — 네이티브 도구 + 이미지 파트가 필요해지면 tool_payload 에 이미지를 싣는다.
        let (mut action, mut vision_status) = if let Some(kind) = web_blocked {
            crate::diag::warn("pet", "web_unavailable", kind);
            (pet::PetAction { action: "need_capability".into(), kind: Some(kind.into()), ..Default::default() }, None)
        } else {
            let native = if prepared_image.is_none() && !matches!(provider, ai::Provider::Ollama) {
                // Box::pin: 두 드라이버를 그대로 품으면 pet_chat 퓨처가 커져 디스패처(sync_server) 스레드 스택이 넘친다(디버그 빌드 실측).
                Box::pin(native_driver(&mut lp, text, web, &provider, &endpoint, &cfg, &system_prompt, &mut user_text)).await?
            } else {
                None
            };
            match native {
                Some(a) => (a, None),
                None => Box::pin(json_driver(&mut lp, text, vision, web, &provider, &endpoint, &cfg, &system_prompt, &mut user_text, prepared_image)).await?,
            }
        };
        let read_notes = std::mem::take(&mut lp.read_notes);
        // 웹 결과도 근거다(W7) — 웹에서 찾아 답한 신선도 질문은 기능 안내로 바뀌지 않는다.
        let web_grounds = std::mem::take(&mut lp.web_results);
        let mut web_sources: Vec<pet::PetWebSource> = Vec::new();
        for r in &web_grounds {
            if web_sources.len() >= pet::PET_META_WEB_SOURCES_CAP {
                break;
            }
            if !r.url.is_empty() && !web_sources.iter().any(|w| w.url == r.url) {
                web_sources.push(pet::PetWebSource { title: r.title.chars().take(pet::PET_META_TITLE_CHARS).collect(), url: r.url.clone() });
            }
        }
        let views = std::mem::take(&mut lp.views);
        // W9 — 쌓인 쓰기. 이 턴에 바깥 글(웹 결과·수집 노트)을 읽었으면 전부 from_web(모달 배지·기본 체크 해제) — 인젝션이 쓰기를 고를 수 있었다.
        let mut planned = std::mem::take(&mut lp.planned);
        // 바깥 글은 웹 결과·collected_recent 말고도 RAG·search_notes·note_get·열린 노트로 들어온다 — 그중 오염 표식(notes.taint: 수집·파생)이 있으면 같다.
        // C3: 바깥 글을 읽었는지는 쓰기 제안 유무와 따로 계산한다 — 노트·섹션 칩(create_note/create_section)도 같은 배지를 받는다.
        // 이 턴이 직접 읽은 것(read_web) 또는 대화 기록으로 다시 들어온 앞선 바깥 글 답 — 판정은 이 한 자리.
        let read_web = !web_grounds.is_empty() || lp.read_collected || lp.ref_from_web || {
                let mut ids: Vec<&str> = rag_hits.iter().chain(read_notes.iter()).map(|h| h.note_id.as_str()).collect();
                if let Some(n) = active_note.as_ref() {
                    ids.push(n.id.as_str());
                }
                state.with_read(|conn| {
                    ids.iter().any(|id| {
                        conn.query_row("SELECT taint IS NOT NULL FROM notes WHERE id=?1", [id], |r| r.get::<_, bool>(0)).unwrap_or(false)
                    })
                })
            };
        let from_web = read_web || pet::context_refs::history_from_web(&history);
        if image_prep_failed && vision_status.is_none() {
            vision_status = Some("fallback_text".to_string());
        }

        // 기능 안내 코드 폴백(GRILL Q11) — 모델이 신선도 질문에 근거 없이 answer/create_* 를 냈으면 지어낸 답이다.
        // ponytail: "근거 0개" = RAG·도구 근거 0. 엉뚱한 RAG 적중 하나가 안내를 막는다 — W10 평가표로 조인다.
        let wrote_without_grounds = matches!(action.action.as_str(), "answer" | "create_note" | "create_section");
        if !allow_model_knowledge
            && wrote_without_grounds
            && pet::freshness_request(&message)
            && rag_hits.is_empty()
            && read_notes.is_empty()
            && web_grounds.is_empty()
            // 노트 id 가 없는 결과(습관·빈 일정·태그 수)도 근거다 — 단, 자기 데이터를 물은 말일 때만.
            && !(lp.read_own_data && pet::own_data_request(&message))
        {
            crate::diag::warn("pet", "capability_fallback", action.action.clone());
            action = pet::PetAction {
                action: "need_capability".into(),
                kind: Some("realtime".into()),
                ..Default::default()
            };
        }

        // W9 — 쓰기를 쌓은 턴이 create_section/create_note 로 끝나면 그것도 계획에 접는다(승인 자리를 하나로). 단독이면 예전 칩 그대로.
        if !planned.is_empty() && planned.len() < pet::writes::PLANNED_WRITES_CAP && matches!(action.action.as_str(), "create_section" | "create_note") {
            let active_id = lp.active_note_id.clone().filter(|_| action.action == "create_section");
            let (tool, args) = match &active_id {
                Some(id) => ("section_create", serde_json::json!({ "note_id": id, "title": action.title, "body": action.text })),
                None => ("note_create", serde_json::json!({ "title": action.title, "body": action.text })),
            };
            match state.with_read(|conn| pet::writes::plan(conn, &workspace_id, None, tool, &args)) {
                Ok(w) => {
                    planned.push(w);
                    action = pet::PetAction { action: "answer".into(), text: pet::writes_planned_text(&cfg.persona_preset).into(), ..Default::default() };
                }
                Err(_) => {
                    crate::diag::warn("pet", "write_fold_failed", tool);
                    // 본문 없는 만들기 — 쌓인 제안은 그대로 있으니 그것을 안내한다(빈 본문 실패 문구로 덮지 않는다).
                    if action.text.trim().is_empty() {
                        action = pet::PetAction { action: "answer".into(), text: pet::writes_planned_text(&cfg.persona_preset).into(), ..Default::default() };
                    }
                }
            }
        }
        for w in planned.iter_mut() {
            w.from_web = from_web;
        }

        // (3a) 쓰기 락 밖: `search` 액션의 근거 노트 검색 — (1b)와 같은 이유·같은 읽기 연결.
        let search_hits = state.with_read(|conn| pet::action_search_hits(conn, &workspace_id, &action));

        // (3) 다시 락: 액션 실행 + 턴 저장. 이미지 바이트는 넣지 않는다.
        // 쓰기 게이트는 이 락의 설정 값을 클라 플래그와 AND — 저장된 false 는 클라가 못 덮는다
        // (사이드바·펫 창·HTTP 가 같은 pet_chat_turn 을 탐).
        let mut conn = state.db.lock();
        // 마지막 응답이 도착하는 순간에 [중단]이 눌렸으면 저장도 액션 실행도 하지 않는다 — 저장 지점 한 곳에서 막으므로
        // 다시 불러와도 멈춘 답이 되살아나지 않는다(사용자 행만 남는다).
        lp.check_cancel()?;
        let stored_write = chat_write_enabled(&settings::get_all(&conn)?);
        let mut result = pet::execute_action_prepared(
            &mut conn,
            &workspace_id,
            &action,
            &cfg.persona_preset,
            pet::ExecuteActionOpts {
                allow_write: allow_write && stored_write,
                has_active_note: active_note.is_some(),
            },
            search_hits,
        )?;
        result.vision_status = vision_status;
        if result.action != "need_capability" {
            result.web_sources = web_sources;
            result.planned_writes = planned;
            // C3: 바깥 글을 읽은 턴이 만든 노트·섹션 칩 — 인젝션이 고른 내용일 수 있다(쓰기 제안의 from_web 과 같은 판정).
            // 그냥 답에도 남긴다(W9) — 그 답의 줄을 다음 질문에 얹으면 물려받아야 한다. 배지는 여전히 노트·섹션 칩에만 그린다.
            if from_web {
                result.from_web = Some(true);
                result.from_web_inherited = !read_web;
            }
        }
        // 기능 안내 턴은 근거 없는 답을 대신한 것이다 — 읽은 값을 붙여 보이지 않는다.
        if result.action != "need_capability" {
            result.views = views.into_iter().map(|(_, v)| v).collect();
        }
        // 다음 질문 한 줄(W13) — 바깥 글을 읽은 턴(물려받은 것 포함)은 버린다: 웹 글이 고른 문장이 빈 입력창에 떠 Tab·Enter 로 나가지 않게.
        if !from_web && matches!(result.action.as_str(), "answer" | "create_section") {
            result.next = action.next.clone();
        }
        if allow_model_knowledge && matches!(result.action.as_str(), "answer" | "create_section") {
            // create_note 도 execute_action_prepared 가 create_section 으로 옮긴다.
            result.stale_knowledge = Some(true);
        }
        // 근거 카드: 프롬프트에 넣은 노트(rag_hits) + 도구 루프가 실제로 읽은 노트. `search` 액션은 자기
        // hits 를 이미 채웠고, `chat_read_files` 가 꺼져 있으면 둘 다 비어 있다 — 그래도 조건에 명시해 둔다.
        // create_section(= create_note 포함)의 근거는 show_evidence 와 무관하게 늘 채운다 — 섹션 출처 줄의 재료다(프런트 withSourceLine).
        // 답변 카드는 show_evidence 를 따르되, 노트를 가리키는 답(노트·비교 블록)은 늘 — 없으면 그 카드가 노트로 풀리지 않는다(W8).
        if cfg.chat_read_files && matches!(result.action.as_str(), "create_section" | "answer") {
            let mut hits = rag_hits;
            for n in read_notes {
                if !hits.iter().any(|h| h.note_id == n.note_id) {
                    hits.push(n);
                }
            }
            if !show_evidence && result.action == "answer" {
                hits = pet::pointed_notes(&result.reply, hits);
            }
            hits.truncate(pet::PET_META_HITS_CAP);
            result.hits = hits;
        }
        let assistant_meta = pet::assistant_message_meta(&result);
        result.user_created_at = Some(user_created_at.clone());
        // 시작 세션이 그새 사라졌으면 그건 대화 지우기(사용자가 직접 지움) 또는 보관 상한 정리다 —
        // 사용자 행이 있어 open_session 의 "빈 라이브 버리기"엔 걸리지 않는다. 지운 대화를 되살리거나
        // 지금 라이브(엉뚱한 대화)에 섞지 않고 답만 돌려준다.
        if pet::session_exists(&conn, &workspace_id, &session_id)? {
            let assistant = pet::append_message_to(
                &conn,
                &workspace_id,
                &session_id,
                "assistant",
                &result.reply,
                assistant_meta.as_deref(),
            )?;
            result.assistant_created_at = Some(assistant.created_at);
        } else {
            crate::diag::warn("pet", "chat_session_gone", String::new());
        }
        drop(conn);

        if let Some(ref note_id) = result.note_id {
            crate::events::publish(Some(note_id), true);
        }
        if result.action == "create_section" {
            emit_chat_step(rid, "section_ready", None, None);
        }
        Ok(result)
    }
    .await;

    // 실패 기록은 여기 한 곳(예전 프런트 pet_chat_record_failure 를 흡수) — 사용자 행은 이미 있으므로
    // 실패 표시 어시스턴트 행만, 시작 세션에. 세션이 사라졌으면 위와 같은 이유로 남기지 않는다.
    // [중단]한 턴은 실패가 아니다 — 실패 행을 남기지 않는다(사용자 행만 남고, 프런트가 "멈췄어요" 한 줄을 그린다).
    let cancelled = matches!(&outcome, Err(AppError::Io(m)) if m == ai::CALL_CANCELLED);
    if outcome.is_err() && !cancelled {
        let fail: String = fail_text
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(PET_FAIL_TEXT_FALLBACK)
            .chars()
            .take(pet::PET_MESSAGE_CHAR_CAP)
            .collect();
        let conn = state.db.lock();
        let recorded = pet::session_exists(&conn, &workspace_id, &session_id).and_then(|exists| {
            if !exists {
                crate::diag::warn("pet", "chat_session_gone", "failure".to_string());
                return Ok(());
            }
            let meta = pet::failed_assistant_meta();
            pet::append_message_to(&conn, &workspace_id, &session_id, "assistant", &fail, Some(&meta))
                .map(|_| ())
        });
        if let Err(e) = recorded {
            crate::diag::warn("pet", "chat_failure_record_failed", format!("{}", e.code()));
        }
    }
    // 단계 이벤트 닫기(실패 행까지 저장한 뒤): 성공 → done, 실패 → failed{failed_step}.
    // 취소면 아무것도 내지 않는다 — [중단]한 프런트가 이미 그 줄을 닫았다.
    match &outcome {
        Ok(_) => emit_chat_step(rid, "done", None, None),
        Err(AppError::Io(msg)) if msg == ai::CALL_CANCELLED => {}
        Err(_) => emit_chat_step(rid, "failed", None, Some(lp.at)),
    }
    outcome
}

/// 한 턴의 도구 단계 수·시간 예산(GRILL Q8) — 로컬 Ollama 45s·3단계, 원격 90s·6단계. 코드 상수, 설정 없음.
pub(crate) fn turn_limits(provider: &ai::Provider) -> (Duration, u32) {
    match provider {
        ai::Provider::Ollama => (Duration::from_secs(45), 3),
        _ => (Duration::from_secs(90), 6),
    }
}

/// 도구 루프 상태 — JSON·네이티브 두 드라이버가 같이 쓰는 **한 관문**(GRILL §3-5). 도구 집행(`tools::run` 의
/// 허용 판정)·단계 이벤트·근거 노트·보기 칩·진단·상한·취소가 전부 여기를 지난다.
struct ToolLoop<'a> {
    state: &'a AppState,
    workspace_id: &'a str,
    read_files: bool,
    rid: Option<&'a str>,
    cancel_rid: Option<&'a str>,
    deadline: tokio::time::Instant,
    max_steps: u32,
    steps: u32,
    /// 실패 이벤트의 `failed_step` — 마지막으로 들어간 단계.
    at: &'static str,
    read_notes: Vec<pet::PetSearchHit>,
    /// 보기 칩 재료(W4) — (도구+인자 키, 뷰). 같은 호출은 마지막 것만 남긴다.
    views: Vec<(String, pet::PetChatView)>,
    /// W7 — 이 턴에 웹이 허락됐으면 Some(갈래·유출 가드·web_read 허용 URL). None 이면 웹 도구는 tools::run 이 거부한다.
    web: Option<WebTurn>,
    /// 이 턴에 실제로 받아 온 웹 결과(검색 결과 + 읽은 페이지) — W1 근거 판정에 들어간다.
    web_results: Vec<web_search::WebResult>,
    /// W9 — 이 턴에 쓰기 도구를 내놓는가(클라 allow_write AND chat_write_enabled). false 면 쓰기 이름은 tools::run 이 거부한다.
    writes: bool,
    /// section_create·schedule_add 의 note_id 생략 대상.
    active_note_id: Option<String>,
    /// 쌓인 쓰기(실행 안 됨, ≤ PLANNED_WRITES_CAP).
    planned: Vec<pet::writes::PlannedWrite>,
    /// collected_recent 를 읽었다 — 수집 글은 바깥 글이라 쓰기 제안에 from_web 을 단다.
    read_collected: bool,
    /// 이 턴에 성공한 앱 데이터 도구(`pet::is_own_data_tool`)가 있다 — 기능 안내 폴백의 근거 판정.
    read_own_data: bool,
    /// 사용자가 얹은 자료(칩의 ref) 중 바깥 글에서 온 것이 있다 — 앞 웹 답의 줄·제안(context_refs).
    ref_from_web: bool,
    /// 양식 끝말(chat-answer-ui W5) — 두 드라이버가 요청의 실제 끝에 붙인다. 앞 = 도구를 부를 수 있는 호출, 뒤 = 상한 호출.
    reminder: [String; 2],
}

/// 웹이 허락된 턴의 상태(W7).
struct WebTurn {
    cfg: web_search::WebSearchCfg,
    /// 검색어 유출 가드 — 이 글들의 30자 연속 구간이 검색어에 있으면 거부한다.
    guard: Vec<String>,
    /// web_read 허용 URL(정규화) = 사용자가 친 글의 URL + 이 턴 web_search 결과의 URL.
    allowed_urls: Vec<String>,
}

impl ToolLoop<'_> {
    fn check_cancel(&self) -> AppResult<()> {
        if self.cancel_rid.is_some_and(ai::call_log::request_cancelled) {
            return Err(AppError::Io(ai::CALL_CANCELLED.to_string()));
        }
        Ok(())
    }

    fn at_cap(&self) -> bool {
        self.steps >= self.max_steps
    }

    fn cap(&self, why: &str) {
        emit_chat_step(self.rid, "cap", None, None);
        crate::diag::warn("pet", "tool_loop_cap", why);
        log_chat_signal(self.state, "loop_cap");
    }

    /// 프로바이더 호출 하나. 첫 호출은 예전 그대로(트랜스포트 자체 상한 — 텍스트 45s·비전 75s). 턴 예산은
    /// 도구를 읽은 뒤의 호출에만 건다: 이미 넘었으면 호출을 시작하지 않고, 진행 중에 넘으면 정상 취소 경로로
    /// 끊는다. None = 시간 상한. "writing" 은 단계가 바뀔 때만 낸다(네이티브 → JSON 강등이 두 번 내지 않게).
    async fn send<T>(&mut self, call: impl std::future::Future<Output = AppResult<T>>) -> Option<AppResult<T>> {
        if self.at != "writing" {
            self.at = "writing";
            emit_chat_step(self.rid, "writing", None, None);
        }
        if self.steps == 0 {
            Some(call.await)
        } else if tokio::time::Instant::now() >= self.deadline {
            drop(call);
            None
        } else {
            within_turn(call, self.deadline, self.cancel_rid).await
        }
    }

    /// `use_tool` 하나를 집행하고 다음 호출에 실을 결과 블록(`<untrusted_data>` 울타리)을 돌려준다.
    /// 웹 도구(W7)는 이 턴에 웹이 허락됐을 때만 여기서 가로챈다 — 아니면 tools::run 이 모르는 도구로 거부한다.
    async fn run_tool<W: WebTools>(&mut self, action: &pet::PetAction, web: &W) -> AppResult<String> {
        self.check_cancel()?;
        self.steps += 1;
        self.at = "read";
        let tool_name: String = action.name.as_deref().unwrap_or("").chars().take(64).collect();
        let is_web = self.web.is_some() && pet::tools::WEB_TOOLS.iter().any(|(n, _, _)| *n == tool_name);
        let ran = if self.writes && pet::writes::is_write_tool(&tool_name) {
            // W9 — 실행하지 않고 쌓는다. 검증은 실제 커맨드와 같은 규칙(무효면 모델에게 실패, 쌓지 않음).
            if self.planned.len() >= pet::writes::PLANNED_WRITES_CAP {
                pet::tools::ToolOutcome::Failed(format!("planned write cap ({}) reached — finish with answer", pet::writes::PLANNED_WRITES_CAP))
            } else {
                match self.state.with_read(|conn| pet::writes::plan_action(conn, self.workspace_id, self.active_note_id.as_deref(), action)) {
                    Ok(w) => {
                        let text = format!("queued for user approval ({}): {} — 아직 실행되지 않았다. 다 쌓았으면 answer 로 무엇을 제안했는지 짧게 끝낸다.", self.planned.len() + 1, w.summary);
                        self.planned.push(w);
                        pet::tools::ToolOutcome::Read { text, notes: Vec::new(), data: None }
                    }
                    Err(reason) => pet::tools::ToolOutcome::Failed(reason),
                }
            }
        } else if is_web {
            Box::pin(self.run_web(&tool_name, action, web)).await
        } else {
            self.state.with_read(|conn| pet::tools::run(conn, self.workspace_id, self.read_files, action))
        };
        // 도구가 읽은 노트 글도 검색어 유출 가드에 넣는다(note_get 은 본문 전체를 돌려준다).
        if let (Some(w), false, pet::tools::ToolOutcome::Read { text, .. }) = (self.web.as_mut(), is_web, &ran) {
            w.guard.push(text.clone());
        }
        // "read" 단계 이벤트 — 실제로 한 일(도구 이름·검색어·읽은 노트 제목)을 싣는다. 노트 본문은 싣지 않는다.
        emit_chat_step_with(self.rid, "read", Some(self.steps), None, Some(read_step_detail(&tool_name, action, &ran)));
        match &ran {
            // 이름만 남긴다 — 인자(쓰기 도구면 본문일 수 있다)는 진단에 넣지 않는다.
            pet::tools::ToolOutcome::Refused => crate::diag::warn("pet", "tool_refused", &tool_name),
            pet::tools::ToolOutcome::Failed(_) => {
                crate::diag::warn("pet", "tool_failed", &tool_name);
                log_chat_signal(self.state, "tool_fail");
            }
            pet::tools::ToolOutcome::Read { notes, data, .. } => {
                if tool_name == "collected_recent" {
                    self.read_collected = true;
                }
                self.read_own_data |= pet::is_own_data_tool(&tool_name);
                for n in notes {
                    if !self.read_notes.iter().any(|h| h.note_id == n.note_id) {
                        self.read_notes.push(n.clone());
                    }
                }
                if let Some(data) = data {
                    let key = format!("{tool_name}|{}", action.args.as_ref().map(|a| a.to_string()).unwrap_or_default());
                    self.views.retain(|(k, _)| *k != key);
                    self.views.push((key, pet::PetChatView { tool: tool_name.clone(), data: data.clone() }));
                }
            }
        }
        Ok(pet::tools::result_block(self.steps, &tool_name, &ran))
    }
}

impl ToolLoop<'_> {
    /// 웹 도구 하나(W7) — 네트워크라 턴 예산(`deadline`) 안에서만, DB 락 없이. 유출 가드:
    /// 검색어 = 한 줄·200자, 노트 글 30자 구간 포함이면 거부 / web_read = 이 턴의 검색 결과·사용자 글의 URL 만.
    async fn run_web<W: WebTools>(&mut self, name: &str, action: &pet::PetAction, web: &W) -> pet::tools::ToolOutcome {
        use pet::tools::ToolOutcome;
        let deadline = self.deadline;
        let Some(turn) = self.web.as_mut() else { return ToolOutcome::Refused };
        let arg = |k: &str| action.args.as_ref().and_then(|a| a.get(k)).and_then(|v| v.as_str()).unwrap_or("").to_string();
        match name {
            "web_search" => {
                let Some(query) = web_search::clean_query(&arg("query")) else {
                    return ToolOutcome::Failed("args.query is required".into());
                };
                if web_search::contains_note_run(&query, &turn.guard) {
                    // 검색어는 남기지 않는다(노트 글이 들어 있다) — 길이만.
                    crate::diag::warn("pet", "web_query_contains_note_text", format!("len {}", query.chars().count()));
                    return ToolOutcome::Failed("query_contains_note_text".into());
                }
                let found = match tokio::time::timeout_at(deadline, web.search(&turn.cfg, &query)).await {
                    Err(_) => return ToolOutcome::Failed("time".into()),
                    Ok(Err(e)) => {
                        crate::diag::warn("pet", "web_search_failed", format!("{}: {}", turn.cfg.backend.label(), e.code()));
                        return ToolOutcome::Failed(e.code().to_string());
                    }
                    Ok(Ok(r)) => r,
                };
                let mut text = String::new();
                for r in &found {
                    text.push_str(&format!("- [{}]({})", r.title, r.url));
                    if let Some(p) = r.published.as_deref() {
                        text.push_str(&format!(" ({p})"));
                    }
                    if !r.snippet.is_empty() {
                        text.push_str(&format!(" — {}", r.snippet));
                    }
                    text.push('\n');
                    if let Some(u) = web_search::normalize_url(&r.url) {
                        turn.allowed_urls.push(u);
                    }
                }
                if text.is_empty() {
                    text.push_str("(웹 검색 결과 없음)");
                }
                self.web_results.extend(found);
                ToolOutcome::Read { text, notes: Vec::new(), data: None }
            }
            "web_read" => {
                let listed = web_search::normalize_url(&arg("url")).filter(|u| turn.allowed_urls.contains(u));
                let Some(url) = listed else {
                    // URL 은 남기지 않는다(검색어처럼 노트 글이 실릴 수 있다).
                    crate::diag::warn("pet", "web_read_unlisted_url", "");
                    return ToolOutcome::Refused;
                };
                match tokio::time::timeout_at(deadline, web.read(&url)).await {
                    Err(_) => ToolOutcome::Failed("time".into()),
                    Ok(Err(e)) => {
                        crate::diag::warn("pet", "web_read_failed", e.code());
                        ToolOutcome::Failed(e.code().to_string())
                    }
                    Ok(Ok(page)) => {
                        let title = page.title.clone().unwrap_or_else(|| url.clone());
                        let text = format!("제목: {title}\nURL: {url}\n{}", page.text);
                        self.web_results.push(web_search::WebResult { title, url, snippet: String::new(), published: None });
                        ToolOutcome::Read { text, notes: Vec::new(), data: None }
                    }
                }
            }
            _ => ToolOutcome::Refused,
        }
    }
}

/// 시간 상한 — 읽은 것을 근거로 고정 문구 답.
fn cap_answer() -> pet::PetAction {
    pet::PetAction { action: "answer".into(), text: PET_CAP_TEXT.into(), ..Default::default() }
}

/// 상한 뒤에도 도구를 달라면 실행하지 않고 답으로 닫는다 — use_tool 은 execute_action 에 닿지 않는다.
fn close_at_cap(mut action: pet::PetAction) -> pet::PetAction {
    action.action = "answer".into();
    action.name = None;
    action.args = None;
    if action.text.trim().is_empty() {
        action.text = PET_CAP_TEXT.into();
    }
    action
}

/// 네이티브 도구 호출 → `PetAction`. 최종·작성 도구는 `{"action": name, ...args}` 를 parse_action 에 그대로
/// 넣어 JSON 경로와 같은 정규화(plan_kind·kind·도구 인자 제거)를 받는다. 그 밖의 이름은 use_tool — 쓰기·모르는
/// 도구는 `tools::run` 이 거부한다.
fn native_call_action(name: &str, args: &serde_json::Value) -> pet::PetAction {
    if pet::tools::FINAL_TOOLS.contains(&name) {
        let mut obj = args.as_object().cloned().unwrap_or_default();
        obj.insert("action".into(), name.into());
        // 본문을 body·content 로 낸 만들기 도구 — parse_action 이 args 에서 글만 살린다.
        obj.insert("args".into(), args.clone());
        let raw = serde_json::Value::Object(obj).to_string();
        let mut a = pet::parse_action(&raw);
        // 빈 answer 면 parse_action 이 원문(여기선 JSON)으로 text 를 메운다 — 그건 답이 아니다.
        if a.text == raw {
            a.text.clear();
        }
        // 빈 answer{} — 빈 말풍선 대신 고정 문구(실패는 숨기지 않는다, 함정 11).
        if a.action == "answer" && a.text.trim().is_empty() {
            crate::diag::warn("pet", "native_empty_answer", name);
            a.text = PET_EMPTY_ANSWER_TEXT.into();
        }
        return a;
    }
    pet::PetAction {
        action: "use_tool".into(),
        name: Some(name.chars().take(64).collect()),
        args: Some(args.clone()),
        ..Default::default()
    }
}

/// 네이티브 경로 상한 지시 — 마지막 도구 결과 뒤에 붙는다(역할 교대가 깨지지 않게 따로 user 메시지를 만들지 않는다).
const NATIVE_CAP_NOTE: &str =
    "\n\n[도구 상한] 더는 읽기 도구를 쓸 수 없다. 지금까지의 [도구 결과]로 여기까지 찾은 것을 answer 도구로 답한다.";

/// 원격 계열 드라이버(W5) — 네이티브 도구 호출. `Ok(None)` = 이 프로바이더/모델은 네이티브 도구를 안 한다 →
/// 호출자가 JSON 드라이버로 이어 간다(`user_text` 에 지금까지의 결과 블록을 같이 쌓아 두므로 이어 쓸 수 있다).
#[allow(clippy::too_many_arguments)]
async fn native_driver<T: TextTransport, W: WebTools>(
    lp: &mut ToolLoop<'_>,
    text: &T,
    web: &W,
    provider: &ai::Provider,
    endpoint: &str,
    cfg: &PetAiConfig,
    system_prompt: &str,
    user_text: &mut String,
) -> AppResult<Option<pet::PetAction>> {
    let sys = format!("{system_prompt}{}{}", pet::tools::native_prompt_block(lp.max_steps), lp.reminder[0]);
    // ponytail: 상한 호출에도 같은 도구 목록 — 기록에 tool_use 가 있는데 정의가 빠지면 거부하는 API 가 있다. 상한 뒤 읽기 요청은 close_at_cap.
    let mut tools = pet::tools::native_defs(lp.read_files);
    if lp.web.is_some() {
        tools.extend(pet::tools::web_native_defs());
    }
    if lp.writes {
        tools.extend(pet::writes::native_defs());
    }
    let mut msgs = vec![ai::ToolChatMsg::User(user_text.clone())];
    loop {
        lp.check_cancel()?;
        let last = lp.at_cap();
        if last {
            lp.cap("steps");
        }
        let call = text.send_tool_turn(
            provider.clone(),
            endpoint.to_string(),
            cfg.api_key.clone(),
            cfg.model.clone(),
            sys.clone(),
            msgs.clone(),
            tools.clone(),
        );
        let Some(sent) = lp.send(call).await else {
            lp.cap("time");
            return Ok(Some(cap_answer()));
        };
        let Some(turn) = sent? else {
            return Ok(None);
        };
        let (action, echo) = match turn {
            // 글 응답 — 평문이면 answer, 계약 JSON 이면 그 액션(parse_action 한 곳).
            ai::ToolTurn::Final(t) => (pet::parse_action(&t), ai::ToolChatMsg::Assistant(t)),
            ai::ToolTurn::Call { id, name, args, raw } => {
                (native_call_action(&name, &args), ai::ToolChatMsg::Call { id, name, args, raw })
            }
        };
        if action.action != "use_tool" {
            return Ok(Some(action));
        }
        if last {
            return Ok(Some(close_at_cap(action)));
        }
        let block = lp.run_tool(&action, web).await?;
        user_text.push_str(&block);
        let content = if lp.at_cap() { format!("{block}{NATIVE_CAP_NOTE}") } else { block };
        match echo {
            ai::ToolChatMsg::Call { ref id, ref name, .. } => {
                let result = ai::ToolChatMsg::Result { id: id.clone(), name: name.clone(), content };
                msgs.push(echo);
                msgs.push(result);
            }
            // 글로 낸 use_tool(JSON) — 결과는 다음 user 메시지로.
            _ => {
                msgs.push(echo);
                msgs.push(ai::ToolChatMsg::User(content));
            }
        }
    }
}

/// JSON 액션 드라이버(W4 그대로) — Ollama·네이티브 미지원·이미지 턴. 모델이 `use_tool` JSON 을 내면 결과를
/// 다음 호출의 user 텍스트에 붙인다. 이미지는 첫 호출에만 — 비전을 쓸 수 없으면 텍스트로 강등한다.
/// ponytail: 도구 단계 뒤 호출엔 이미지를 다시 싣지 않는다 — 필요해지면 image 를 clone 해 매번 싣는다.
#[allow(clippy::too_many_arguments)]
async fn json_driver<T: TextTransport, V: VisionTransport, W: WebTools>(
    lp: &mut ToolLoop<'_>,
    text: &T,
    vision: &V,
    web: &W,
    provider: &ai::Provider,
    endpoint: &str,
    cfg: &PetAiConfig,
    system_prompt: &str,
    user_text: &mut String,
    mut image: Option<(String, String)>,
) -> AppResult<(pet::PetAction, Option<String>)> {
    let mut with_tools = format!("{system_prompt}{}", pet::tools::prompt_block(lp.read_files, lp.max_steps));
    if lp.web.is_some() {
        with_tools.push_str(&pet::tools::web_prompt_block());
    }
    if lp.writes {
        with_tools.push_str(&pet::writes::prompt_block());
    }
    let mut vision_status: Option<String> = None;
    loop {
        lp.check_cancel()?;
        let last = lp.at_cap();
        if last {
            // 단계 상한 — 도구 없이 "여기까지 찾은 것"으로 한 번 더 묻는다.
            lp.cap("steps");
            user_text.push_str(TOOL_CAP_NOTE);
        }
        let call = send_pet_prompt(
            text,
            vision,
            provider.clone(),
            endpoint.to_string(),
            cfg.api_key.clone(),
            cfg.model.clone(),
            if last { system_prompt.to_string() } else { with_tools.clone() },
            // 양식 끝말은 요청의 실제 끝에 — 도구 결과가 쌓여도 늘 마지막이고, `user_text` 자체엔 남기지 않는다.
            format!("{user_text}{}", lp.reminder[usize::from(last)]),
            image.take(),
        );
        let Some(sent) = lp.send(call).await else {
            lp.cap("time");
            return Ok((cap_answer(), vision_status));
        };
        let (raw, vs) = sent?;
        if vision_status.is_none() {
            vision_status = vs;
        }
        let action = pet::parse_action(&raw);
        if action.action != "use_tool" {
            return Ok((action, vision_status));
        }
        if last {
            return Ok((close_at_cap(action), vision_status));
        }
        let block = lp.run_tool(&action, web).await?;
        user_text.push_str(&block);
    }
}

/// 읽기 루프 신호(W7) — 종류만 개선 로그에. 로그 실패는 채팅을 막지 않는다.
fn log_chat_signal(state: &AppState, kind: &str) {
    let conn = state.db.lock();
    let logged = crate::repo::folders::active_workspace_id(&conn)
        .and_then(|ws| crate::repo::automation::chat_signals::log_in(&conn, &ws, kind, None, &[], None, &crate::util::now_iso()));
    if let Err(e) = logged {
        crate::diag::warn("pet", "chat_signal_log_failed", format!("{kind}: {}", e.code()));
    }
}

/// 클라가 실패 문구(`fail_text`)를 안 보냈을 때만 — 데스크톱·폰·말풍선은 모두 i18n 문구를 보낸다.
const PET_FAIL_TEXT_FALLBACK: &str = "(no reply)";

/// 단계·시간 상한에서 모델 답이 없을 때의 고정 답. 프런트는 `cap` 단계로 상한 도달을 따로 표시한다.
const PET_CAP_TEXT: &str = "시간 안에 다 살펴보지 못했어요. 여기까지 찾은 것을 근거로 남겨 둘게요.";
/// 네이티브 경로에서 모델이 글 없는 answer{} 를 냈을 때.
const PET_EMPTY_ANSWER_TEXT: &str = "답을 만들지 못했어요. 한 번 더 물어봐 주세요.";
/// 단계 상한 뒤 마지막 호출에 붙이는 지시.
const TOOL_CAP_NOTE: &str =
    "\n\n[도구 상한] 더는 도구를 쓸 수 없다. 지금까지의 [도구 결과]로 여기까지 찾은 것을 답한다(use_tool 금지).";

const CHAT_STEP_EVENT: &str = "chat-step";

/// "read" 단계의 상세 — `{tool, query?, notes?:[{id,title}], ok}`. 검색어는 80자, 노트는 6개·제목 60자까지. 본문 없음.
fn read_step_detail(tool: &str, action: &pet::PetAction, ran: &pet::tools::ToolOutcome) -> serde_json::Value {
    let mut d = serde_json::json!({ "tool": tool, "ok": matches!(ran, pet::tools::ToolOutcome::Read { .. }) });
    if tool == "search_notes" || tool == "web_search" {
        if let Some(q) = action.args.as_ref().and_then(|a| a.get("query")).and_then(|v| v.as_str()) {
            d["query"] = q.trim().chars().take(80).collect::<String>().into();
        }
    }
    if let pet::tools::ToolOutcome::Read { notes, .. } = ran {
        let list: Vec<serde_json::Value> = notes
            .iter()
            .take(6)
            .map(|n| serde_json::json!({ "id": n.note_id, "title": n.title.chars().take(60).collect::<String>() }))
            .collect();
        if !list.is_empty() {
            d["notes"] = list.into();
        }
    }
    d
}

/// W3 단계 이벤트 `chat-step { request_id, step, n?, failed_step? }` — pet-chat-updated 와 같은 전역 버스
/// (데스크톱 웹뷰 + 폰 SSE). request_id 가 없으면 내지 않는다(누구의 턴인지 가를 수 없다).
fn emit_chat_step(request_id: Option<&str>, step: &str, n: Option<u32>, failed_step: Option<&str>) {
    emit_chat_step_with(request_id, step, n, failed_step, None);
}

fn emit_chat_step_with(request_id: Option<&str>, step: &str, n: Option<u32>, failed_step: Option<&str>, detail: Option<serde_json::Value>) {
    let Some(rid) = request_id else { return };
    let mut payload = serde_json::json!({ "request_id": rid, "step": step });
    if let Some(d) = detail {
        payload["detail"] = d;
    }
    if let Some(n) = n {
        payload["n"] = n.into();
    }
    if let Some(f) = failed_step {
        payload["failed_step"] = f.into();
    }
    crate::events::publish_event(CHAT_STEP_EVENT, payload);
}

/// 프로바이더 호출 하나를 턴 예산 안에서. 예산이 먼저 끝나면 None.
/// future 를 그냥 drop 하지 않는다 — call_log 항목이 "진행 중"으로 남으므로, request_id 로 취소 신호를
/// 보내 트랜스포트가 정상 취소 경로(finish "cancelled")로 끝나게 한 뒤 기다린다.
async fn within_turn<T>(
    fut: impl std::future::Future<Output = AppResult<T>>,
    deadline: tokio::time::Instant,
    cancel_rid: Option<&str>,
) -> Option<AppResult<T>> {
    tokio::pin!(fut);
    tokio::select! {
        biased;
        r = &mut fut => Some(r),
        _ = tokio::time::sleep_until(deadline) => {
            if let Some(rid) = cancel_rid {
                // abort(기억 안 함) — 사용자 취소로 기억하면 저장 지점이 상한 답까지 버린다.
                ai::call_log::abort_by_request_id(rid);
                let _ = fut.await;
            }
            // ponytail: 호출 컨텍스트가 없으면(테스트) future 를 drop 한다 — 실 트랜스포트는 늘 pet_chat 의 컨텍스트 안.
            None
        }
    }
}

// ── W9 쓰기 묶음 적용·되돌리기(PLAN-2026-11-02, GRILL Q2) ─────────────────────────────────────────────

/// 되돌리기 토큰(= plan_apply 실행 id·저널 run_id) 접두 — chat_plan_undo 가 이것만 받는다(자동화 실행을 이 IPC 로 되돌리지 못하게).
const CHAT_PLAN_PREFIX: &str = "chat-plan:";

#[derive(Debug, Clone, Deserialize)]
pub struct ChatPlanItem {
    pub tool: String,
    #[serde(default)]
    pub args: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChatPlanApplyResult {
    pub applied: usize,
    pub undo_token: String,
    /// 바뀐 곳(chat-answer-ui W3) — 프런트가 노트를 열고 섹션 탭을 빛낸다. 습관 체크는 노트가 없어 빠진다.
    pub targets: Vec<ChatTarget>,
    /// 섹션 고치기 한 건이면 적용 뒤 그 섹션의 토큰(W9) — 카드가 "적용 안 함" 덩어리를 지금 본문과 견줘도 되는지 본다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub section_updated_at: Option<String>,
    /// 쓰기 전에 남긴 노트 스냅샷 수(30분 작업 캐시 — 되돌리기를 대신하지 않는다).
    pub snapshots: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ChatTarget {
    pub note_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub section_id: Option<String>,
}

/// 사용자가 승인한 챗 쓰기(칩 1건·묶음 모달의 체크된 것)를 차례로 적용한다 — 쓰기는 `plan_apply` 한 관문(영수증·저널·활동·이벤트).
// sync-ok: 노트 몇 개의 짧은 트랜잭션들 — 모델·네트워크 없음. 사용자가 누르는 일회성 행동
#[tauri::command(rename_all = "snake_case")]
pub fn chat_plan_apply(state: tauri::State<'_, AppState>, items: Vec<ChatPlanItem>, write_id: Option<String>, hunks: Option<Vec<bool>>) -> AppResult<ChatPlanApplyResult> {
    let mut conn = state.db.lock();
    chat_plan_apply_recorded(&mut conn, &state.data_dir, items, write_id.as_deref(), hunks.as_deref())
}

/// C1: 이 제안이 이미 적용됐으면(메시지 meta 의 기록 — 앱을 다시 켜도 남는다) 다시 쓰지 않고, 적용하면 기록한다.
/// `hunks` = 섹션 고치기에서 고른 덩어리(W9, 화면 순서) — 기록만 한다. 합친 본문은 `items` 의 body 로 오고, base 는 토큰·해시가 지킨다.
pub fn chat_plan_apply_recorded(conn: &mut rusqlite::Connection, data_dir: &std::path::Path, items: Vec<ChatPlanItem>, write_id: Option<&str>, hunks: Option<&[bool]>) -> AppResult<ChatPlanApplyResult> {
    if let Some(id) = write_id {
        if writes_applied(conn, id)?.is_some() {
            return Err(AppError::Conflict(format!("{CHAT_WRITES_ALREADY_APPLIED}: this suggestion was already applied")));
        }
    }
    let res = chat_plan_apply_inner(conn, data_dir, items)?;
    if let Some(id) = write_id {
        if let Err(e) = set_writes_applied(conn, id, Some((&res, hunks.filter(|h| h.len() <= 400)))) {
            crate::diag::warn("chat", "writes_applied_record_failed", e.code()); // 적용은 끝났다 — 기록만 못 남김(세션 기록은 프런트가 가진다)
        }
    }
    Ok(res)
}

/// C2: 노트북 하나의 챗 턴은 한 번에 하나 — 사이드바·펫·폰·예약 답변이 같은 세션에 섞이지 않게 **진행 중이면 거부**한다
/// (줄 세우면 앞 턴 결과를 모른 채 질문이 쌓인다). 가드가 떨어지면(턴 끝·오류·취소) 풀린다.
const CHAT_BUSY: &str = "chat_busy";
struct ChatTurnGuard(String);

impl ChatTurnGuard {
    fn running() -> &'static parking_lot::Mutex<std::collections::HashSet<String>> {
        static RUNNING: std::sync::OnceLock<parking_lot::Mutex<std::collections::HashSet<String>>> = std::sync::OnceLock::new();
        RUNNING.get_or_init(Default::default)
    }
    fn acquire(workspace_id: &str) -> Option<Self> {
        Self::running().lock().insert(workspace_id.to_string()).then(|| Self(workspace_id.to_string()))
    }
}

impl Drop for ChatTurnGuard {
    fn drop(&mut self) {
        Self::running().lock().remove(&self.0);
    }
}

/// C1: 쓰기 제안 적용 기록은 그 제안이 든 챗 메시지의 meta(`writes_applied: {applied, undo_token}`)에 — 메모리 Map(세션 한정)이 아니라.
/// 제안 id(`PlannedWrite.id`, 새 id)는 그 메시지 meta 의 `planned_writes` 에만 있으므로 그걸로 찾는다.
const CHAT_WRITES_ALREADY_APPLIED: &str = "chat_writes_already_applied";

fn writes_applied(conn: &rusqlite::Connection, write_id: &str) -> AppResult<Option<serde_json::Value>> {
    Ok(pet::writes::writes_message(conn, write_id, None)?.and_then(|(_, m)| m.get("writes_applied").cloned()))
}

/// `Some` = 적용 기록, `None` = 지움(되돌림). 제안이 든 메시지가 없으면(지운 세션) 할 일 없음.
fn set_writes_applied(conn: &rusqlite::Connection, write_id: &str, applied: Option<(&ChatPlanApplyResult, Option<&[bool]>)>) -> AppResult<()> {
    let Some((id, mut meta)) = pet::writes::writes_message(conn, write_id, None)? else { return Ok(()) };
    match applied {
        Some((r, hunks)) => {
            let mut rec = serde_json::json!({ "applied": r.applied, "undo_token": r.undo_token });
            if let Some(h) = hunks {
                rec["hunks"] = serde_json::json!(h);
                rec["section_updated_at"] = serde_json::json!(r.section_updated_at);
            }
            meta.insert("writes_applied".into(), rec)
        }
        None => meta.remove("writes_applied"),
    };
    conn.execute("UPDATE pet_messages SET meta=?1 WHERE id=?2", rusqlite::params![serde_json::Value::Object(meta).to_string(), id]).map_err(crate::error::db)?;
    Ok(())
}

/// 본체. 클라이언트의 tool·args 는 신뢰 경계 — 루프와 **같은** `writes::plan` 으로 다시 검증·정규화한 뒤에만 쓴다.
/// 한 항목이라도 실패하면 이미 적용한 것을 저널로 역순 되돌리고(함정 9), 이 실행이 만든 노트는 영구 삭제한다
/// (사용자가 적용된 모습을 본 적 없는 노트를 휴지통에 남기지 않는다). 각 항목은 자기 트랜잭션 — 묶음 원자성은 이 롤백이 진다.
pub fn chat_plan_apply_inner(conn: &mut rusqlite::Connection, data_dir: &std::path::Path, items: Vec<ChatPlanItem>) -> AppResult<ChatPlanApplyResult> {
    use crate::repo::ai::plan_apply::{apply_actions, Actor, AiPlanActionStatus, AiPlanScope};
    if items.is_empty() || items.len() > pet::writes::PLANNED_WRITES_CAP {
        return Err(AppError::Validation(format!("chat_plan_apply: 1..={} items", pet::writes::PLANNED_WRITES_CAP)));
    }
    if !chat_write_enabled(&settings::get_all(conn)?) {
        return Err(AppError::Validation("chat writes are turned off (Settings > AI chat)".to_string()));
    }
    let ws = pet::active_workspace(conn)?;
    let mut planned = Vec::with_capacity(items.len());
    for (i, it) in items.iter().enumerate() {
        planned.push(pet::writes::plan(conn, &ws, None, &it.tool, &it.args).map_err(|e| AppError::Validation(format!("item {}: {e}", i + 1)))?);
    }
    let inbox = if planned.iter().any(|w| w.tool == "note_create") { Some(folders::ensure_inbox_folder_id(conn, &ws)?) } else { None };
    let snapshots = snapshot_before_writes(conn, &planned);
    let exec = format!("{CHAT_PLAN_PREFIX}{}", crate::util::new_id());
    let now = crate::util::now_iso;
    let mut created: Vec<String> = Vec::new();
    // 습관 체크는 저널이 아니라 직접 쓴다 — (habit_id, day, 이전 체크 여부)를 모아 롤백·되돌리기 토큰에 쓴다. 저널에 쌓은 항목 수도 센다.
    let mut habit_rev: Vec<(String, String, i64)> = Vec::new();
    let mut journaled = 0usize;
    let mut targets: Vec<ChatTarget> = Vec::new();
    for (i, w) in planned.iter().enumerate() {
        if w.tool == "habit_check" {
            match pet::writes::apply_habit_check(conn, w) {
                Ok(rev) => habit_rev.push(rev),
                Err(e) => {
                    let clean = chat_plan_rollback(conn, data_dir, &exec, journaled, &habit_rev, &created);
                    crate::diag::warn("chat", "plan_apply_failed", format!("{}: {}", w.tool, e.code()));
                    return Err(plan_apply_error(i, &w.tool, e, clean));
                }
            }
            continue;
        }
        let action = pet::writes::to_action(w, format!("w{i}"), inbox.as_deref().unwrap_or(""));
        let note_ids: Vec<String> = action.payload.note_id.iter().cloned().collect();
        let touched_section = action.payload.section_id.clone();
        let is_create = w.tool == "note_create";
        let applied = AiPlanScope::hydrate(conn, &note_ids, inbox.iter().cloned().collect())
            .and_then(|scope| apply_actions(conn, &ws, &scope, &exec, vec![action], &Actor::AiPlan, &now))
            .and_then(|res| match res.into_iter().next() {
                Some(r) if r.status != AiPlanActionStatus::Failed => Ok(r.note_id),
                Some(r) => Err(AppError::Validation(r.error.unwrap_or_else(|| "write failed".to_string()))),
                None => Err(AppError::Db("chat_plan_apply: no result".to_string())),
            });
        match applied {
            Ok(note_id) => {
                journaled += 1;
                if let Some(n) = note_id.clone().or_else(|| note_ids.first().cloned()) {
                    // 새 섹션은 맨 뒤에 붙는다(append_text_tx) — 그 노트의 마지막 섹션이 방금 것.
                    let section_id = if w.tool == "section_create" {
                        conn.query_row("SELECT id FROM sections WHERE note_id=?1 ORDER BY position DESC LIMIT 1", [&n], |r| r.get(0)).ok()
                    } else {
                        touched_section
                    };
                    targets.push(ChatTarget { note_id: n, section_id });
                }
                if is_create {
                    created.extend(note_id);
                }
            }
            Err(e) => {
                let clean = chat_plan_rollback(conn, data_dir, &exec, journaled, &habit_rev, &created);
                crate::diag::warn("chat", "plan_apply_failed", format!("{}: {}", w.tool, e.code()));
                return Err(plan_apply_error(i, &w.tool, e, clean));
            }
        }
    }
    // 되돌리기 토큰 = 저널 실행 id + (습관이 있으면) `~habit:day:이전 횟수(체크형 0|1),…` — chat_plan_undo 가 둘 다 되돌린다.
    let undo_token = if habit_rev.is_empty() {
        exec
    } else {
        let revs: Vec<String> = habit_rev.iter().map(|(h, d, p)| format!("{h}:{d}:{p}")).collect();
        format!("{exec}~{}", revs.join(","))
    };
    let section_updated_at = match (planned.as_slice(), targets.first().and_then(|t| t.section_id.as_ref())) {
        ([w], Some(id)) if w.tool == "section_update" => conn.query_row("SELECT updated_at FROM sections WHERE id=?1", [id], |r| r.get(0)).ok().flatten(),
        _ => None,
    };
    Ok(ChatPlanApplyResult { applied: planned.len(), undo_token, targets, section_updated_at, snapshots })
}

/// 본문을 바꾸는 쓰기 앞에 그 노트의 스냅샷을 남긴다(chat-answer-ui W9) — 스냅샷 창에서도 되돌릴 수 있게. 노트마다 한 번.
/// 못 남겨도 쓰기는 간다(되돌리기는 저널이 진다). 상태·링크·날짜는 스냅샷에 안 담기니 남기지 않는다.
fn snapshot_before_writes(conn: &mut rusqlite::Connection, planned: &[pet::writes::PlannedWrite]) -> usize {
    let mut seen: Vec<&str> = Vec::new();
    for w in planned.iter().filter(|w| matches!(w.tool.as_str(), "section_create" | "section_update" | "todo_toggle")) {
        if let Some(id) = w.note_id.as_deref().filter(|id| !seen.contains(id)) {
            seen.push(id);
        }
    }
    let mut n = 0;
    for id in seen {
        match crate::repo::snapshots::capture(conn, id) {
            Ok(_) => n += 1,
            Err(e) => crate::diag::warn("chat", "plan_snapshot_failed", e.code()),
        }
    }
    n
}

/// 프런트(`errorText`·`applyChatWrites`)가 알아보는 충돌 표시 — 그 사이 섹션이 바뀌어 거절됨. 되돌리기까지 끝난 때만.
const CHAT_SECTION_CHANGED: &str = "chat_section_changed";

/// 적용 실패 오류. C5: 되돌리기까지 실패했으면(일부가 남았다) 사용자에게 알린다 — 진단 로그에만 남으면 노트에 반쯤 적용된 채로 모른다.
fn plan_apply_error(i: usize, tool: &str, e: AppError, clean: bool) -> AppError {
    if clean {
        // apply_actions 는 오류를 글로 돌려준다 — 토큰 충돌(sections.rs "section changed since read")만 알아본다(테스트가 실제 경로로 지킨다).
        if tool == "section_update" && e.to_string().contains("section changed since read") {
            return AppError::Conflict(format!("{CHAT_SECTION_CHANGED}: item {}", i + 1));
        }
        return AppError::Validation(format!("item {} ({tool}): {e}", i + 1));
    }
    crate::diag::notify_user("chat", "chat_plan_rollback_incomplete", &[("item", (i + 1).to_string())]);
    AppError::Validation(format!("item {} ({tool}): {e} — some earlier changes could not be rolled back; check the affected notes", i + 1))
}

/// 묶음 적용 실패 — 이미 쓴 것을 되돌린다: 저널 항목(있을 때만 — 없으면 undo 가 NOT_FOUND)·만든 노트 영구 삭제·습관 체크 원상.
/// 반환: 전부 되돌렸는가(C5 — 아니면 호출부가 사용자에게 알린다).
fn chat_plan_rollback(conn: &mut rusqlite::Connection, data_dir: &std::path::Path, exec: &str, journaled: usize, habit_rev: &[(String, String, i64)], created: &[String]) -> bool {
    if journaled == 0 && habit_rev.is_empty() {
        return true;
    }
    let mut clean = true;
    if journaled > 0 {
        if let Err(re) = crate::repo::automation::journal::undo(conn, exec, None, &crate::util::now_iso()) {
            crate::diag::error("chat", "plan_rollback_failed", format!("{}", re.code()));
            clean = false;
        }
        for id in created {
            if let Err(pe) = crate::repo::notes::purge(conn, data_dir, id) {
                crate::diag::warn("chat", "plan_rollback_purge_failed", pe.code());
                clean = false;
            }
        }
    }
    for (h, d, prev) in habit_rev {
        if let Err(e) = crate::repo::habits::restore_day(conn, h, d, *prev) {
            crate::diag::warn("chat", "plan_rollback_habit_failed", e.code());
            clean = false;
        }
    }
    crate::events::publish(None, false);
    clean
}

/// 묶음 되돌리기 — 저널 역순(그 뒤 사람이 고친 것은 건너뛰고 보고). 만든 노트는 휴지통으로.
// sync-ok: 저널 몇 줄 되돌리기 — 모델·네트워크 없음
#[tauri::command(rename_all = "snake_case")]
pub fn chat_plan_undo(state: tauri::State<'_, AppState>, undo_token: String, write_id: Option<String>) -> AppResult<crate::repo::automation::journal::UndoReport> {
    let mut conn = state.db.lock();
    let report = chat_plan_undo_inner(&mut conn, &undo_token)?;
    // C1: 되돌렸으면 메시지 meta 의 적용 기록도 지운다 — 다시 적용할 수 있게.
    if let Some(id) = write_id.as_deref() {
        if let Err(e) = set_writes_applied(&conn, id, None) {
            crate::diag::warn("chat", "writes_applied_record_failed", e.code());
        }
    }
    Ok(report)
}

pub fn chat_plan_undo_inner(conn: &mut rusqlite::Connection, undo_token: &str) -> AppResult<crate::repo::automation::journal::UndoReport> {
    if !undo_token.starts_with(CHAT_PLAN_PREFIX) {
        return Err(AppError::Validation("chat_plan_undo: not a chat plan token".to_string()));
    }
    // `실행id~habit:day:이전,…` — 습관 부분은 저널에 없다(apply 가 토큰에 실었다). 저널이 비어 있어도 습관만으로 이루어진 묶음이면 정상.
    let (exec, habits) = match undo_token.split_once('~') {
        Some((e, h)) => (e, Some(h)),
        None => (undo_token, None),
    };
    let mut report = match crate::repo::automation::journal::undo(conn, exec, None, &crate::util::now_iso()) {
        Ok(r) => r,
        Err(AppError::NotFound(_)) if habits.is_some() => crate::repo::automation::journal::UndoReport::default(),
        Err(e) => return Err(e),
    };
    for rev in habits.into_iter().flat_map(|h| h.split(',')) {
        let mut p = rev.splitn(3, ':');
        if let (Some(h), Some(d), Some(prev)) = (p.next(), p.next(), p.next()) {
            // 이전 횟수 정수(옛 토큰의 0|1 도 그대로 읽힌다 — 체크형은 0|1 이 곧 횟수).
            match crate::repo::habits::restore_day(conn, h, d, prev.parse::<i64>().unwrap_or(0)) {
                Ok(_) => report.undone += 1,
                Err(e) => crate::diag::warn("chat", "plan_undo_habit_failed", e.code()),
            }
        }
    }
    crate::events::publish(None, false);
    Ok(report)
}

const PET_CHAT_UPDATED_EVENT: &str = "pet-chat-updated";

/// 전역 이벤트 버스(crate::events)로 낸다 — AppHandle 인자를 받지 않는다. 폰(/api/v1/invoke →
/// dispatch.gen.rs)은 제네릭 런타임 AppHandle<R> 만 들고 있어 Wry 전용 `tauri::AppHandle` 파라미터를
/// 받는 커맨드를 부를 수 없고(2026-10-06 채팅 원격 개방), 버스는 데스크톱 웹뷰 emit 과 SSE 를
/// 한 번에 처리한다. mock 런타임 테스트에선 APP 핸들이 없어 SSE 버스로만 나간다(패닉 없음).
fn emit_pet_chat_updated(reason: &str) {
    crate::events::publish_event(PET_CHAT_UPDATED_EVENT, serde_json::json!({ "reason": reason }));
}

#[tauri::command(rename_all = "snake_case")]
pub async fn pet_chat(
    message: String,
    active_note_id: Option<String>,
    active_note_title: Option<String>,
    active_note_excerpt: Option<String>,
    image_base64: Option<String>,
    image_mime: Option<String>,
    display_text: Option<String>,
    context: Option<String>,
    allow_write: Option<bool>,
    show_evidence: Option<bool>,
    fail_text: Option<String>,
    allow_model_knowledge: Option<bool>,
    allow_web: Option<bool>,
    request_id: Option<String>,
    profile_id: Option<String>,
    state: tauri::State<'_, AppState>,
) -> AppResult<PetChatResult> {
    // 이 턴만 쓰는 프로필(PLAN-2026-11-20 W2 — 한도 실패 줄의 [다른 프로필로 다시]). 저장하지 않는다.
    // 답변 역할과 같은 덮기(`ROLE_PROFILE`)라 턴 안의 모든 자격 해석(증표·안쪽 판정·장부·한도)이 같은 프로필을 본다.
    with_role_profile(turn_profile_override(profile_id), async move {
        // I5(WI 잔여 항목): 이 배경 경로도 이제 call_log 호출 컨텍스트를 채운다 — 아래 어디에도
        // tokio::spawn 이 없어(pet_chat_turn → send_pet_prompt → transport 호출까지 같은 태스크) ai_*
        // 커맨드들과 같은 방식으로 감쌀 수 있다. op 는 "chat"(commands/ai.rs의 organize/translate 류와
        // 구분) — 이미지가 실려 vision 으로 강등되는 경우까지 포함해 이 커맨드 자체는 "채팅" 행동이다.
        let ctx = ai::call_log::CallCtx {
            op: Some("chat".to_string()),
            caller: Some("pet_chat".to_string()),
            note_id: active_note_id.clone(),
            // 프런트가 만든 id 를 그대로 — [중단]의 ai_cancel_call{request_id} 가 이 턴의 호출 전부를 끊는다.
            // 없으면(옛 클라) 내부 id: 45s 턴 예산이 진행 중 호출을 정상 취소 경로로 끊는 데 쓴다.
            request_id: Some(request_id.clone().unwrap_or_else(|| uuid::Uuid::new_v4().to_string())),
        };
        let pass = service_pass(&state.db.lock(), "chat_ai_profile", "chat:turn");
        let (ws, provider) = chat_ledger(&state.db.lock());
        let text = pass.as_ref().map(|p| p.text_db(&state.db, ai::gateway::Deadline::Interactive));
        // 챗 호출은 장부에 `chat` 으로 센다(Q1) — 한도는 걸지 않는다(사용자가 직접 치는 대화 + turn_limits).
        let text = ai::gateway::Counted::new(&text, &state.db, ws, provider, "chat", "chat:turn");
        let result = ai::call_log::with_call_ctx(
            ctx,
            pet_chat_turn(
                message,
                display_text,
            context,
                active_note_id,
                active_note_title,
                active_note_excerpt,
                image_base64,
                image_mime,
                allow_write.unwrap_or(true),
                show_evidence.unwrap_or(false),
                fail_text,
                request_id,
                allow_model_knowledge.unwrap_or(false),
                allow_web.unwrap_or(false),
                &state,
                // 폴백 모델은 ai_* 커맨드와 같은 경로(관문 증표)로 읽는다 — 펫만 다른 규칙을 갖지 않는다.
                &text,
                &pass.as_ref().map(|p| p.vision_db(&state.db)),
                &web_search::RealWeb,
            ),
        )
        .await;
        let result = match result {
            Ok(r) => r,
            Err(e) => {
                // 폰(원격) 채팅은 콘솔이 없어 실패 원인을 볼 곳이 진단 싱크뿐이다. code(VALIDATION=프라이버시
                // 게이트·빈 입력, IO=프로바이더/네트워크/타임아웃)와 프로바이더가 준 상태 문구만 남긴다 —
                // 노트 본문·프롬프트는 이 메시지에 들어가지 않는다(앞 160자로 캡).
                let msg: String = e.to_string().chars().take(160).collect();
                crate::diag::warn("pet", "chat_failed", format!("{}: {msg}", e.code()));
                // pet_chat_turn 이 실패 행을 시작 세션에 남겼다 — 다른 창도 다시 읽게.
                emit_pet_chat_updated("append");
                return Err(e);
            }
        };
        emit_pet_chat_updated("append");
        Ok(result)
    })
    .await
}

/// `pet_chat` 의 한 턴 프로필 덮기 값. 빈 값 = 덮지 않음(`chat_ai_profile`). 모르는 id 는 해석기가 기본으로 폴백 + diag(`resolve_ai_creds`).
/// 원격(폰) 호출은 덮지 않는다 — 어느 AI(키·비용)로 보낼지를 원격이 고르면 안 된다(`chat_ai_profile` 이 원격 차단인 것과 같은 급).
fn turn_profile_override(profile_id: Option<String>) -> Option<String> {
    if crate::events::is_remote_call() {
        return None;
    }
    profile_id.map(|p| p.trim().to_string()).filter(|p| !p.is_empty())
}

#[derive(Serialize)]
pub struct PetChatHistoryResult {
    pub messages: Vec<PetMessage>,
}

#[tauri::command(rename_all = "snake_case")]
pub fn pet_chat_history(
    limit: Option<usize>,
    state: tauri::State<'_, AppState>,
) -> AppResult<PetChatHistoryResult> {
    let conn = state.db.lock();
    let ws = pet::active_workspace(&conn)?;
    let messages = pet::recent_messages(&conn, &ws, limit.unwrap_or(30).min(200))?;
    Ok(PetChatHistoryResult { messages })
}

#[derive(Serialize)]
pub struct PetChatClearResult {
    pub cleared: usize,
}

#[tauri::command(rename_all = "snake_case")]
pub fn pet_chat_clear(
    state: tauri::State<'_, AppState>,
) -> AppResult<PetChatClearResult> {
    let conn = state.db.lock();
    let ws = pet::active_workspace(&conn)?;
    let cleared = pet::clear_messages(&conn, &ws)?;
    drop(conn);
    emit_pet_chat_updated("clear");
    Ok(PetChatClearResult { cleared })
}

// ── 세션 보관·불러오기 (사이드바 도구 메뉴). 펫 창 allowlist 밖. ──

#[derive(Serialize)]
pub struct PetSessionListResult {
    pub sessions: Vec<pet::PetSessionSummary>,
}

#[tauri::command(rename_all = "snake_case")]
pub fn pet_session_list(state: tauri::State<'_, AppState>) -> AppResult<PetSessionListResult> {
    let conn = state.db.lock();
    let ws = pet::active_workspace(&conn)?;
    let sessions = pet::list_sessions(&conn, &ws)?;
    Ok(PetSessionListResult { sessions })
}

#[derive(Serialize)]
pub struct PetSessionSearchResult {
    pub hits: Vec<pet::PetSessionHit>,
}

/// 대화 기록 검색 — 활성 노트북의 `pet_messages` 본문을 세션별로 묶어 돌려준다.
// sync-ok: 읽기 전용 LIKE 한 번(일치 줄은 최근 800개까지)
#[tauri::command(rename_all = "snake_case")]
pub fn pet_session_search(state: tauri::State<'_, AppState>, query: String) -> AppResult<PetSessionSearchResult> {
    // 쓰기 락(db)을 쥐지 않는다 — 본문 LIKE 스캔이 길어져도 저장·편집이 기다리지 않게 읽기 연결로.
    state.with_read(|conn| {
        let ws = pet::active_workspace(conn)?;
        Ok(PetSessionSearchResult { hits: pet::search_sessions(conn, &ws, &query)? })
    })
}

#[derive(Serialize)]
pub struct PetRecentQuestionsResult {
    pub questions: Vec<String>,
}

/// 입력창 문장 제안(W11) — 활성 노트북에서 내가 친 지난 질문. 읽기 연결, 모델 호출 없음.
// sync-ok: 읽기 전용 조회 한 번(최근 600행)
#[tauri::command(rename_all = "snake_case")]
pub fn pet_recent_questions(state: tauri::State<'_, AppState>, limit: Option<usize>) -> AppResult<PetRecentQuestionsResult> {
    state.with_read(|conn| {
        let ws = pet::active_workspace(conn)?;
        Ok(PetRecentQuestionsResult { questions: pet::recent_questions(conn, &ws, limit.unwrap_or(50).min(100))? })
    })
}

#[derive(Serialize)]
pub struct PetSessionNewResult {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub archived_id: Option<String>,
    pub messages: Vec<PetMessage>,
}

/// 사이드바 챗 도구 메뉴 "새 세션"과 트레이/펫 메뉴 "새 세션 열기"(tray.rs)가 같이 부른다.
#[tauri::command(rename_all = "snake_case")]
pub fn pet_session_new(
    state: tauri::State<'_, AppState>,
) -> AppResult<PetSessionNewResult> {
    let conn = state.db.lock();
    let ws = pet::active_workspace(&conn)?;
    let (session_id, archived_id) = pet::new_session(&conn, &ws)?;
    drop(conn);
    emit_pet_chat_updated("session");
    Ok(PetSessionNewResult {
        session_id,
        archived_id,
        messages: Vec::new(),
    })
}

#[derive(Serialize)]
pub struct PetSessionDeleteResult {
    /// 지운 게 지금 대화(라이브)였는지 — 그러면 화면의 대화도 비워야 한다.
    pub was_live: bool,
}

/// 세션 기록의 휴지통 — 세션을 메시지째 지운다(되돌릴 수 없다. UI 가 확인 한 번을 받는다).
// sync-ok: 세션 한 개와 그 메시지 DELETE
#[tauri::command(rename_all = "snake_case")]
pub fn pet_session_delete(state: tauri::State<'_, AppState>, session_id: String) -> AppResult<PetSessionDeleteResult> {
    let session_id = session_id.trim().to_string();
    if session_id.is_empty() {
        return Err(AppError::Validation("session_id is empty".to_string()));
    }
    let conn = state.db.lock();
    let ws = pet::active_workspace(&conn)?;
    let was_live = pet::delete_session(&conn, &ws, &session_id)?;
    drop(conn);
    emit_pet_chat_updated("session");
    Ok(PetSessionDeleteResult { was_live })
}

#[derive(Serialize)]
pub struct PetSessionOpenResult {
    pub session_id: String,
    pub messages: Vec<PetMessage>,
}

#[tauri::command(rename_all = "snake_case")]
pub fn pet_session_open(
    session_id: String,
    state: tauri::State<'_, AppState>,
) -> AppResult<PetSessionOpenResult> {
    let session_id = session_id.trim().to_string();
    if session_id.is_empty() {
        return Err(AppError::Validation("session_id is empty".to_string()));
    }
    let conn = state.db.lock();
    let ws = pet::active_workspace(&conn)?;
    let session_id = pet::open_session(&conn, &ws, &session_id)?;
    let messages = pet::recent_messages(&conn, &ws, 200)?;
    drop(conn);
    emit_pet_chat_updated("session");
    Ok(PetSessionOpenResult {
        session_id,
        messages,
    })
}

// ── T3 rewind / delete (사이드바 버블 툴바). pet_chat 인자(T4)와 별개 표면. ──

#[derive(Serialize)]
pub struct PetChatRewindResult {
    pub truncated: usize,
    pub messages: Vec<PetMessage>,
}

#[tauri::command(rename_all = "snake_case")]
pub fn pet_chat_rewind(
    created_at: String,
    state: tauri::State<'_, AppState>,
) -> AppResult<PetChatRewindResult> {
    let created_at = created_at.trim().to_string();
    if created_at.is_empty() {
        return Err(AppError::Validation("created_at is empty".to_string()));
    }
    let conn = state.db.lock();
    let ws = pet::active_workspace(&conn)?;
    let truncated = pet::rewind_messages(&conn, &ws, &created_at)?;
    let messages = pet::recent_messages(&conn, &ws, 200)?;
    drop(conn);
    emit_pet_chat_updated("rewind");
    Ok(PetChatRewindResult {
        truncated,
        messages,
    })
}

#[derive(Serialize)]
pub struct PetChatDeleteResult {
    pub deleted: usize,
    pub messages: Vec<PetMessage>,
}

#[tauri::command(rename_all = "snake_case")]
pub fn pet_chat_delete(
    created_at: String,
    role: String,
    state: tauri::State<'_, AppState>,
) -> AppResult<PetChatDeleteResult> {
    let created_at = created_at.trim().to_string();
    if created_at.is_empty() {
        return Err(AppError::Validation("created_at is empty".to_string()));
    }
    if role != "user" && role != "assistant" {
        return Err(AppError::Validation(
            "role must be user or assistant".to_string(),
        ));
    }
    let conn = state.db.lock();
    let ws = pet::active_workspace(&conn)?;
    let deleted = pet::delete_message_turn(&conn, &ws, &created_at, &role)?;
    let messages = pet::recent_messages(&conn, &ws, 200)?;
    drop(conn);
    emit_pet_chat_updated("delete");
    Ok(PetChatDeleteResult { deleted, messages })
}

/// 만들기 카드의 본문을 넣었다(`note_id`) / 되돌렸다(`note_id` 생략) — 그 답의 meta 에 남긴다(`pet::set_section_done`).
// sync-ok: 한 행 읽고 한 행 UPDATE(모델·네트워크·큰 쿼리 없음)
#[tauri::command(rename_all = "snake_case")]
pub fn pet_chat_section_mark(
    state: tauri::State<'_, AppState>,
    created_at: String,
    note_id: Option<String>,
    section_id: Option<String>,
    new_note: Option<bool>,
) -> AppResult<PetChatSectionMarkResult> {
    let done = note_id.map(|n| serde_json::json!({ "note_id": n, "section_id": section_id.unwrap_or_default(), "new_note": new_note.unwrap_or(false) }));
    let conn = state.db.lock();
    let ws = pet::active_workspace(&conn)?;
    Ok(PetChatSectionMarkResult { marked: pet::set_section_done(&conn, &ws, created_at.trim(), done)? })
}

#[derive(Serialize)]
pub struct PetChatSectionMarkResult {
    pub marked: bool,
}

/// 사이드바 챗 드롭 — 첨부 테이블에 쓰지 않고 미리보기/추출만. 추출기는
/// repo::extraction::extract_markdown 을 감싼다.
const CHAT_ATTACH_EXCERPT_CHARS: usize = 4000;

#[derive(Debug, Serialize)]
pub struct PetChatReadAttachResult {
    pub kind: String,
    pub name: String,
    pub mime: Option<String>,
    pub base64: Option<String>,
    pub excerpt: Option<String>,
}

fn chat_image_mime_for_ext(ext: &str) -> Option<&'static str> {
    match ext {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

fn chat_attach_name(path: &std::path::Path) -> String {
    path.file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("file")
        .to_string()
}

fn chat_attach_ext(path: &std::path::Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default()
}

#[tauri::command(rename_all = "snake_case")]
pub fn pet_chat_read_attach(path: String) -> AppResult<PetChatReadAttachResult> {
    let p = std::path::Path::new(&path);
    if !p.is_file() {
        return Err(AppError::Validation("file not found".to_string()));
    }
    let name = chat_attach_name(p);
    let ext = chat_attach_ext(p);

    if let Some(mime) = chat_image_mime_for_ext(&ext) {
        let bytes = std::fs::read(p).map_err(crate::error::io)?;
        if bytes.is_empty() {
            return Err(AppError::Validation("image is empty".to_string()));
        }
        if bytes.len() > pet::PET_CHAT_IMAGE_BYTES_CAP {
            return Err(AppError::Validation("chat image exceeds 8MB".to_string()));
        }
        use base64::Engine as _;
        return Ok(PetChatReadAttachResult {
            kind: "image".into(),
            name,
            mime: Some(mime.into()),
            base64: Some(base64::engine::general_purpose::STANDARD.encode(bytes)),
            excerpt: None,
        });
    }

    if matches!(ext.as_str(), "pdf" | "docx" | "txt" | "md" | "pptx") {
        // 어차피 CHAT_ATTACH_EXCERPT_CHARS 로 다시 줄이는 발췌라 1MB 절단 여부는 의미가 없다.
        let excerpt = crate::repo::extraction::extract_markdown(&path)
            .ok()
            .map(|(s, _truncated)| s.chars().take(CHAT_ATTACH_EXCERPT_CHARS).collect());
        return Ok(PetChatReadAttachResult {
            kind: "doc".into(),
            name,
            mime: None,
            base64: None,
            excerpt,
        });
    }

    Ok(PetChatReadAttachResult {
        kind: "file".into(),
        name,
        mime: None,
        base64: None,
        excerpt: None,
    })
}

#[derive(Serialize)]
pub struct PetNoteCreateResult {
    pub note_id: String,
    pub title: String,
}

/// AI 를 타지 않는 직접 저장("메모로 저장" 버튼 · 받아쓰기 메모) — 오프라인에서도 동작한다.
#[tauri::command(rename_all = "snake_case")]
pub fn pet_note_create(
    text: String,
    title: Option<String>,
    folder_id: Option<String>,
    status: Option<String>,
    state: tauri::State<'_, AppState>,
) -> AppResult<PetNoteCreateResult> {
    let mut conn = state.db.lock();
    let ws = pet::active_workspace(&conn)?;
    let (note_id, title) = pet::create_note_with_status(&mut conn, &ws, folder_id.as_deref(), title.as_deref(), &text, status)?;
    drop(conn);
    crate::events::publish(Some(&note_id), true);
    Ok(PetNoteCreateResult { note_id, title })
}

#[derive(Debug, Clone, Serialize)]
pub struct PetConversationSaveResult {
    pub note_id: String,
    pub title: String,
}

/// 대화 저장 전용 입력 경계. `PetMessage`는 history 응답에도 쓰이는 공개 모델이라 그대로
/// 커맨드 입력으로 재사용하면 알 수 없는 필드가 조용히 섞인다. 로컬 창이라도 IPC 경계에서는
/// 입력 shape를 고정하고, 저장 직전에 role/text/timestamp를 검증한다.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PetConversationMessageInput {
    role: String,
    text: String,
    #[serde(default)]
    created_at: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
struct PetConversationSummaryEnvelope {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    summary: String,
}

/// 모델 응답은 구조화 JSON을 우선 사용하되, 작은 로컬 모델이 평문을 반환해도 내용을 버리지
/// 않는다. 빈 응답만 저장 전에 거부한다.
fn parse_conversation_summary(raw: &str) -> AppResult<(Option<String>, String)> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err(AppError::Validation("AI conversation summary is empty".to_string()));
    }
    if let Ok(parsed) = ai::extract_json::<PetConversationSummaryEnvelope>(raw) {
        let summary = parsed.summary.trim();
        if summary.is_empty() {
            return Err(AppError::Validation("AI conversation summary is empty".to_string()));
        }
        if summary.chars().count() > pet::PET_CONVERSATION_SUMMARY_CHAR_CAP {
            return Err(AppError::Validation(format!(
                "AI conversation summary exceeds {} characters",
                pet::PET_CONVERSATION_SUMMARY_CHAR_CAP
            )));
        }
        return Ok((
            parsed
                .title
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_string),
            summary.to_string(),
        ));
    }
    if raw.chars().count() > pet::PET_CONVERSATION_SUMMARY_CHAR_CAP {
        return Err(AppError::Validation(format!(
            "AI conversation summary exceeds {} characters",
            pet::PET_CONVERSATION_SUMMARY_CHAR_CAP
        )));
    }
    Ok((None, raw.to_string()))
}

/// 대화 종료 후 호출하는 저장 경로. AI 요약이 성공한 뒤에만 노트 저장을 시작하므로, provider
/// 오류나 빈 응답으로 반쪽짜리 노트가 생기지 않는다. DB 락은 provider 왕복을 가로질러 잡지 않는다.
pub async fn pet_conversation_save_inner<T: TextTransport>(
    messages: Vec<PetMessage>,
    title: Option<String>,
    state: &AppState,
    transport: &T,
) -> AppResult<PetConversationSaveResult> {
    let summary_prompt = pet::conversation_summary_prompt(&messages)?;
    let (workspace_id, cfg, provider, endpoint) = {
        let conn = state.db.lock();
        let cfg = read_pet_config(&conn)?;
        let (provider, endpoint) = ai::resolve_provider_and_endpoint(&cfg.provider, cfg.endpoint.clone())?;
        let workspace_id = pet::active_workspace(&conn)?;
        if ai::gateway::Gateway::check_privacy_in("chat:save_summary", &conn, &workspace_id, &provider, &endpoint).is_err() {
            return Err(AppError::Validation(
                "cloud AI requires ai_enabled (Settings > AI)".to_string(),
            ));
        }
        // 프로필 하루 한도(W2) — 챗 한 턴과 같은 축·같은 문구(`profile_cap_reached:`).
        let creds = pet_creds(&settings::get_all(&conn)?, "chat_ai_profile");
        ai::gateway::Gateway::check_profile_cap("chat:save_summary", &conn, &creds).map_err(|r| r.into_app_error(ai::gateway::Surface::Interactive))?;
        (workspace_id, cfg, provider, endpoint)
    };

    let raw_summary = transport
        .send_text(
            provider,
            endpoint,
            cfg.api_key,
            cfg.model,
            pet::PET_CONVERSATION_SUMMARY_SYSTEM_PROMPT.to_string(),
            summary_prompt.clone(),
        )
        .await?;
    let (ai_title, summary) = parse_conversation_summary(&raw_summary)?;
    let title = title
        .or(ai_title)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    let mut conn = state.db.lock();
    // 원문은 <untrusted_data>로 감싼 prompt라 history에는 저장하지 않는다. 노트와 감사 로그는
    // 같은 커밋 직전 hook에서 기록되므로 감사 로그 실패도 빈 노트를 남기지 않는다.
    let history_input = ai::summarize_prompt_for_history(&summary_prompt);
    let (note_id, title) = pet::save_conversation_with_history(
        &mut conn,
        &workspace_id,
        title.as_deref(),
        &messages,
        &summary,
        Some(&history_input),
    )?;
    drop(conn);
    crate::events::publish(Some(&note_id), true);
    Ok(PetConversationSaveResult { note_id, title })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn pet_conversation_save(
    messages: Vec<PetConversationMessageInput>,
    title: Option<String>,
    state: tauri::State<'_, AppState>,
) -> AppResult<PetConversationSaveResult> {
    let messages = messages
        .into_iter()
        .map(|message| PetMessage {
            role: message.role,
            text: message.text,
            created_at: message.created_at,
            meta: None,
        })
        .collect();
    let ctx = ai::call_log::CallCtx {
        op: Some("chat".to_string()),
        caller: Some("pet_conversation_save".to_string()),
        note_id: None,
        request_id: None,
    };
    // 잠금 임시값이 await 를 넘지 않게 먼저 묶는다(Send).
    let pass = service_pass(&state.db.lock(), "chat_ai_profile", "chat:save_summary");
    let (ws, provider) = chat_ledger(&state.db.lock());
    let real = pass.map(|p| p.text_db(&state.db, ai::gateway::Deadline::Interactive));
    // 대화 요약 저장도 챗 호출 — 장부에 `chat` 으로 센다(Q1, 한도 없음).
    let transport = ai::gateway::Counted::new(&real, &state.db, ws, provider, "chat", "chat:save_summary");
    ai::call_log::with_call_ctx(
        ctx,
        pet_conversation_save_inner(
            messages,
            title,
            &state,
            &transport,
        ),
    )
    .await
}

#[derive(Serialize)]
pub struct PetOpenMainResult {
    pub ok: bool,
}

// ── async 인 이유 (AppHangB1, 2026-08-05) ────────────────────────────────────
// Windows 에서 웹뷰 창을 **동기 커맨드 안에서** 만들거나 조작하면 메인(UI) 스레드가 데드락한다
// (wry #583 — Tauri 문서가 "창을 만드는 커맨드는 async 로"라고 명시). 동기 커맨드는 WebView2
// 의 IPC 콜백, 즉 UI 스레드에서 인라인 실행되는데, 창 생성/getter 는 이벤트 루프 디스패치를
// 기다리므로 자기 자신을 기다리는 꼴이 된다. 트레이 토글은 이벤트 루프 안에서 직접 돌아
// 멀쩡했고(W6부터), W7-h 가 추가한 설정 토글·말풍선 커맨드들이 지뢰였다 — W8-d 타이틀바
// 토글이 처음으로 밟아 앱 전체가 행으로 죽었다(이벤트 로그 AppHangB1, 강제 종료 0xcfffffff).
// 규칙: 창을 만들거나(ensure/destroy/open_bubble) 창 getter(outer_position 등)를 부르는
// 커맨드는 전부 async. 순수 DB/상태 커맨드(pet_set_position, pet_bubble_state, 에셋 계열)는
// 그대로 동기다.

/// 트레이 "열기"와 같은 경로(tray::show_and_focus) + note_id 가 있으면 메인 창에 알린다.
/// 펫 창은 별 웹뷰라 메인 앱의 스토어에 직접 닿을 수 없다 — 이벤트가 유일한 경로다.
#[tauri::command(rename_all = "snake_case")]
pub async fn pet_open_main(note_id: Option<String>, app: tauri::AppHandle) -> AppResult<PetOpenMainResult> {
    crate::tray::show_and_focus(&app, crate::tray::RevealVia::Pet);
    if let Some(id) = note_id {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.emit("pet-open-note", serde_json::json!({ "note_id": id }));
        }
    }
    Ok(PetOpenMainResult { ok: true })
}

#[derive(Serialize)]
pub struct PetCloseResult {
    pub closed: bool,
}

/// 펫 창의 우클릭 "펫 끄기" — W8-g: 마스터(pet_enabled)가 아니라 표시/숨김(pet_visible)만
/// 끈다(tray::set_pet_visible). 펫 쪽에서 하는 액션은 "지금 눈앞에서 치워라"이지 "기능을
/// 완전히 꺼라"가 아니다 — 마스터까지 꺼버리면 타이틀바 버튼(및 트레이 항목)이 통째로
/// 사라져서, 오너가 켜고 싶어도 Settings > 펫 을 다시 열어야만 되돌릴 수 있다(원 신고 증상과
/// 같은 함정). Settings > 펫에서 끄는 것만 마스터를 건드린다(pet_set_enabled).
#[tauri::command(rename_all = "snake_case")]
pub async fn pet_close(app: tauri::AppHandle) -> AppResult<PetCloseResult> {
    crate::tray::set_pet_visible(&app, false);
    Ok(PetCloseResult { closed: true })
}

/// 펫 우클릭 = 트레이 우클릭(오너 2026-10-16: "정확히 같은 내용을 상속"). 항목 목록은
/// tray::build_tray_menu 하나뿐이고, 여기서는 그 메뉴를 펫 창 위에 네이티브로 띄운다 — 클릭은
/// 트레이 아이콘의 on_menu_event 가 그대로 받는다(Tauri 의 메뉴 이벤트는 전역). 펫 웹뷰에 두 번째
/// 목록을 두지 않는다. async: 창 조작(wry #583, 위 "async 인 이유").
#[tauri::command(rename_all = "snake_case")]
pub async fn pet_menu_popup(window: tauri::Window, app: tauri::AppHandle) -> AppResult<PetOkResult> {
    crate::tray::popup_menu_on(&app, &window).map_err(|e| AppError::Io(e.to_string()))?;
    Ok(PetOkResult { ok: true })
}

#[derive(Serialize)]
pub struct PetThemeResult {
    pub theme: String,
    pub accent: String,
    pub font_scale: f64,
    /// 우클릭 메뉴에 "화면 저장"을 노출할지(capture_screenshot_enabled, 시드 없음 = OFF).
    /// 펫 창은 settings_get_all 이 금지돼 있어(pet_window.rs) 이 좁은 읽기에 얹는다 —
    /// PetBubbleApp.tsx 가 남겨 둔 "pet_theme 에 설정 한 칸을 더하는 것이 업그레이드 경로"
    /// 그대로다. 실효 게이트는 여기가 아니라 pet_screenshot_capture 안(Rust 강제, Q7).
    pub capture_screenshot: bool,
    pub surface_style: String,
    pub sheet_alpha: f64,
    pub ai_enabled: bool,
    /// W18 B2: 더블클릭 반응 설정. `settings_get_all` 이 펫 창에서 금지돼 값을 못 읽던 사고
    /// (AUDIT-2026-08-22-debris.md §1.1)의 수정 — 저장값 그대로 내려주고, 구값(search/open_note)
    /// 흡수는 프런트(PetApp.tsx)의 정규화에서 한다.
    pub pet_dblclick_action: String,
    /// F-P01 비서/펫 노트 쓰기 게이트. 펫 창은 settings_get_all 이 금지돼 이 좁은 읽기에 얹는다.
    /// 실효 게이트는 pet_chat_turn 의 클라 플래그 AND (키 없음 = true).
    pub chat_write_enabled: bool,
}

/// W8-h: 펫 창의 테마 상속. settings_get_all 이 펫 창에서 금지돼 있어(pet_window.rs 헤더) 필요한
/// 세 값만 좁게 노출한다. 순수 DB 읽기라 동기(async 규칙은 창을 만들거나 창 getter 를 부르는
/// 커맨드에만 적용된다 — 위 "async 인 이유" 참고). DB 값은 settings_schema::validate_setting 이
/// 쓰기 시점에 이미 검증하므로(theme∈{dark,light}, accent hex, font_scale 0.85~1.35) 여기서는
/// 그대로 신뢰하고, 시드 이전/누락 값에만 기본값으로 폴백한다.
#[tauri::command(rename_all = "snake_case")]
pub fn pet_theme(state: tauri::State<'_, AppState>) -> AppResult<PetThemeResult> {
    let conn = state.db.lock();
    let s = settings::get_all(&conn)?;
    Ok(PetThemeResult {
        theme: s.get("theme").and_then(|v| v.as_str()).unwrap_or("dark").to_string(),
        accent: s.get("accent").and_then(|v| v.as_str()).unwrap_or("#aabbcb").to_string(),
        font_scale: s.get("font_scale").and_then(|v| v.as_f64()).unwrap_or(1.0),
        capture_screenshot: capture_screenshot_enabled(&s),
        surface_style: match s.get("surface_style").and_then(|v| v.as_str()) {
            Some("acrylic") | Some("mica") => "acrylic".into(),
            _ => "flat".into(),
        },
        sheet_alpha: s
            .get("sheet_alpha")
            .and_then(|v| v.as_f64())
            .or_else(|| s.get("mica_alpha").and_then(|v| v.as_f64()))
            .unwrap_or(0.85),
        ai_enabled: match s.get("ai_enabled") {
            Some(v) if v.as_bool() == Some(true) => true,
            Some(v) if v.as_str() == Some("true") || v.as_str() == Some("1") => true,
            _ => false,
        },
        pet_dblclick_action: s
            .get("pet_dblclick_action")
            .and_then(|v| v.as_str())
            .unwrap_or("new_note")
            .to_string(),
        chat_write_enabled: chat_write_enabled(&s),
    })
}

/// AI 챗을 쓸 수 있는지 — pet_chat_turn (1a)와 **같은 판정**(같은 자격 읽기 → 프로바이더 해석 →
/// privacy_gate_ok). 로컬 ollama 는 동의 없이도 열린다. 트레이/펫 메뉴 "새 세션 열기" 노출에 쓴다.
pub(crate) fn chat_available(s: &std::collections::BTreeMap<String, serde_json::Value>) -> bool {
    let c = ai::read_ai_creds_for(s, "chat_ai_profile");
    matches!(
        ai::resolve_provider_and_endpoint(&c.provider, c.endpoint),
        Ok((p, e)) if ai::gateway::Gateway::probe_privacy("chat:available", &p, &e, c.ai_enabled)
    )
}

// ── 화면 저장 (docs/PLAN-2026-08-09-pet-capture.md Phase 1) ──────────────────

/// `capture_screenshot_enabled` — "0"/"1" 문자열, 시드 없음 = OFF(pet_enabled 와 같은 관례,
/// settings_schema.rs 참고). 신규 수집 채널은 기본 전부 OFF(Q7).
pub(crate) fn capture_screenshot_enabled(s: &std::collections::BTreeMap<String, serde_json::Value>) -> bool {
    s.get("capture_screenshot_enabled").and_then(|v| v.as_str()) == Some("1")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PetScreenshotAiSummaryStatus {
    Generated,
    /// AI privacy gate was closed, so no screenshot bytes left this device.
    Disabled,
    /// The image could not be prepared, the provider rejected it, or no usable text came back.
    UnsupportedOrFailed,
    /// The shared vision operation deadline elapsed; the image remains available for saving.
    Timeout,
}

impl PetScreenshotAiSummaryStatus {
    fn audit_value(self) -> &'static str {
        match self {
            Self::Generated => "generated",
            Self::Disabled => "disabled",
            Self::UnsupportedOrFailed => "unsupported_or_failed",
            Self::Timeout => "timeout",
        }
    }
}

/// Converts the optional image-summary step into the command's stable public contract. `Ok(None)`
/// is reserved for the closed privacy gate; every other absence has a concrete failure status.
/// The raw provider error is deliberately not returned or persisted because it can contain
/// provider response fragments. The captured image is independent of this outcome.
fn screenshot_ai_summary_outcome(
    result: AppResult<Option<String>>,
) -> (String, PetScreenshotAiSummaryStatus) {
    match result {
        Ok(Some(summary)) if !summary.trim().is_empty() => {
            (summary.trim().to_string(), PetScreenshotAiSummaryStatus::Generated)
        }
        Ok(None) => (String::new(), PetScreenshotAiSummaryStatus::Disabled),
        Ok(Some(_)) => (String::new(), PetScreenshotAiSummaryStatus::UnsupportedOrFailed),
        // 리터럴을 여기 복제하지 않는다 — 판정 기준은 그 에러를 만드는 쪽의 상수 하나다.
        Err(AppError::Io(message)) if message == ai::DEADLINE_EXCEEDED => {
            (String::new(), PetScreenshotAiSummaryStatus::Timeout)
        }
        Err(_) => (String::new(), PetScreenshotAiSummaryStatus::UnsupportedOrFailed),
    }
}

/// Audit fields intentionally accept only non-sensitive metadata. Keeping this construction at
/// a narrow seam prevents a later caller from accidentally logging a window title, screenshot,
/// or model summary while adding observability.
fn screenshot_ai_audit_fields(
    external_attempted: bool,
    status: PetScreenshotAiSummaryStatus,
) -> (String, String) {
    (
        format!("[screen capture vision; external_attempted={external_attempted}]"),
        format!("[screen capture vision status={}]", status.audit_value()),
    )
}

#[derive(Serialize)]
pub struct PetScreenshotCaptureResult {
    /// 캡처한 창 제목 — 카드 문구와 노트 본문의 출처 줄에 쓴다.
    pub title: String,
    /// 첨부 파일명(screenshot-YYYYMMDD-HHMMSS.png).
    pub name: String,
    /// PNG 원본 base64 — 호출자가 attachment_add_bytes 로 그대로 넘긴다.
    pub data_base64: String,
    /// 비전 요약. 비어 있으면 `ai_summary_status`가 정확한 이유를 제공한다.
    pub summary: String,
    /// 선택적 비전 요약의 결과. 캡처·저장 가능 여부와는 독립적이다.
    pub ai_summary_status: PetScreenshotAiSummaryStatus,
}

/// 캡처(+폴더 저장, tray::capture_to_folder)가 끝난 PNG 에 선택적 비전 요약을 붙인다 —
/// 펫 카드 경로만 탄다. 트레이 직행 경로(펫 없음)는 폴더 저장으로 끝난다.
pub async fn pet_screenshot_capture_inner<T: ai::VisionTransport>(
    state: &AppState,
    transport: &T,
    capture: crate::repo::screenshot::Capture,
    name: String,
) -> AppResult<PetScreenshotCaptureResult> {
    use base64::Engine as _;

    let (cfg, workspace_id, admitted, cap_refused) = {
        let conn = state.db.lock();
        let cfg = read_pet_config_for(&conn, "pet_ai_profile")?;
        let ws = folders::active_workspace_id(&conn).ok();
        // G1: 활성 노트북 값을 관문이 직접 읽는다(노트북을 못 읽으면 닫힘).
        let admitted = ws.as_deref().is_some_and(|ws| {
            ai::resolve_provider_and_endpoint(&cfg.provider, cfg.endpoint.clone())
                .is_ok_and(|(p, e)| ai::gateway::Gateway::check_privacy_in("chat:capture_vision", &conn, ws, &p, &e).is_ok())
        });
        // 프로필 하루 한도(W2) — 화면 요약은 선택 단계라 캡처는 그대로 저장하고 요약만 실패 상태로(`profile_cap_reached:` 문구).
        let cap_refused = settings::get_all(&conn)
            .ok()
            .and_then(|s| ai::gateway::Gateway::check_profile_cap("chat:capture_vision", &conn, &pet_creds(&s, "pet_ai_profile")).err())
            .map(|r| r.into_app_error(ai::gateway::Surface::Interactive));
        (cfg, ws, admitted, cap_refused)
    };

    let b64 = base64::engine::general_purpose::STANDARD;
    let data_base64 = b64.encode(&capture.png);

    // 비전 요약은 선택 단계다. 게이트가 닫히면 `disabled`로, 그 밖의 준비/프로바이더 오류는
    // 구체적인 실패 상태로 돌리되 이미 확보한 PNG의 저장 경로는 막지 않는다.
    let (summary_result, external_attempted) = match ai::resolve_provider_and_endpoint(&cfg.provider, cfg.endpoint.clone()) {
        Ok(_) if !admitted => (Ok(None), false),
        Ok(_) if cap_refused.is_some() => (Err(cap_refused.unwrap()), false),
        Ok((provider, endpoint)) => match crate::repo::screenshot::vision_image(&capture.png) {
            Ok(small) => (
                ai::describe_image_inner(
                    b64.encode(&small),
                    crate::repo::screenshot::VISION_MIME.to_string(),
                    capture.title.clone(),
                    provider,
                    endpoint,
                    cfg.api_key.clone(),
                    cfg.model.clone(),
                    cfg.ai_enabled,
                    transport,
                )
                .await
                .map(Some),
                true,
            ),
            Err(error) => (Err(error), false),
        },
        Err(error) => (Err(error), false),
    };
    let (summary, ai_summary_status) = screenshot_ai_summary_outcome(summary_result);

    // 캡처 화면·창 제목·요약 원문은 민감할 수 있어 history에는 절대 넣지 않는다. 외부 전송의
    // 시도 여부와 결과만 남긴다. history 실패는 선택적 요약 때문에 캡처 저장을 막지 않는다.
    if let Some(ws) = workspace_id {
        let conn = state.db.lock();
        let (input, result) = screenshot_ai_audit_fields(external_attempted, ai_summary_status);
        let _ = ai::record_history(&conn, &ws, None, "pet_screenshot", Some(&input), &result);
    }

    Ok(PetScreenshotCaptureResult {
        title: capture.title,
        name,
        data_base64,
        summary,
        ai_summary_status,
    })
}

/// "화면 저장"(펫이 떠 있을 때의 카드 경로) — **메인 창이 부른다**(pet_bubble_clip 과 같은 이유:
/// 저장·검색 경로가 전부 PET_ALLOWED_COMMANDS 밖이라 다리가 대행한다,
/// src/plugins/pet/bridge/petScreenshotBridge.ts). 게이트·캡처·폴더 저장은 트레이 직행 경로와
/// 같은 tray::capture_to_folder 한 곳이다 — 카드에서 고르기 전에도 파일은 이미 폴더에 있다.
#[tauri::command(rename_all = "snake_case")]
pub async fn pet_screenshot_capture(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> AppResult<PetScreenshotCaptureResult> {
    let (capture, name) = crate::tray::capture_to_folder(&app).await?;
    let ctx = ai::call_log::CallCtx {
        op: Some("vision".to_string()),
        caller: Some("pet_screenshot_capture".to_string()),
        note_id: None,
        request_id: None,
    };
    let pass = service_pass(&state.db.lock(), "pet_ai_profile", "chat:capture_vision");
    let (ws, provider) = chat_ledger_for(&state.db.lock(), "pet_ai_profile");
    let real = pass.map(|p| p.vision_db(&state.db));
    // 화면 요약도 펫 표면의 AI 호출 — 장부에 `chat` 으로 센다(한도 없음).
    let vision = ai::gateway::Counted::new(&real, &state.db, ws, provider, "chat", "chat:capture_vision");
    ai::call_log::with_call_ctx(
        ctx,
        pet_screenshot_capture_inner(
            &state,
            &vision,
            capture,
            name,
        ),
    )
    .await
}

/// 펫 없는 트레이 경로의 노트 본문 — 요약 단계가 없으므로 `petScreenshotBridge.ts::screenshotBody`
/// 가 요약 없이(`generated`, 빈 요약) 만드는 출처 한 줄과 **같은 문자열**이다. "AI 요약 꺼짐" 같은
/// 사유를 붙이지 않는다 — 이 경로는 요약을 시도조차 하지 않는다(오너 2026-10-16). 문구를 바꾸면 둘 다.
pub(crate) fn screenshot_note_body(title: &str) -> String {
    let title = if title.is_empty() { "제목 없는 창" } else { title };
    format!("화면 캡처: {title}")
}

/// 펫 창이 없을 때의 "화면 저장"(tray::run_capture) — 캡처·폴더 저장 직후 인박스 노트를 확인 없이
/// 만든다(오너 2026-10-16). **AI 비전 요약은 돌리지 않는다**(오너 2026-10-16 — 이미지가 외부로 나가는
/// 경로는 펫 카드 하나뿐). 저장·첨부는 카드 경로가 부르는 **같은 커맨드**(pet_note_create →
/// attachment_add_bytes)를 그대로 탄다. 파일은 그 전에 이미 폴더에 있다.
/// 반환 = 만든 노트 id. 첨부만 실패하면 노트는 남기고 에러를 돌려준다(카드 경로와 같은 분리).
pub async fn capture_to_inbox(app: &tauri::AppHandle) -> AppResult<String> {
    use base64::Engine as _;
    use tauri::Manager as _;
    let state = app
        .try_state::<AppState>()
        .ok_or_else(|| AppError::Io("app state not ready".to_string()))?;
    let (capture, name) = crate::tray::capture_to_folder(app).await?;
    let body = screenshot_note_body(&capture.title);
    let title = Some(capture.title.clone()).filter(|t| !t.is_empty());
    let created = pet_note_create(body, title, None, None, state.clone())?;
    // ponytail: base64 왕복은 attachment_add_bytes 를 그대로 쓰려는 값 — 캡처 1장이라 무시할 비용.
    let data = base64::engine::general_purpose::STANDARD.encode(&capture.png);
    // 트레이 경로라 호출 창이 없다 — 라벨 없이(출처 모름) 알린다.
    crate::commands::attachments::attachment_add_bytes_in(state, None, created.note_id.clone(), name, data).await?;
    Ok(created.note_id)
}

// ── 창 (W7-h 창 분리) ────────────────────────────────────────────────────────
// 캐릭터 창은 고정 크기이고, 말풍선/채팅은 별도 창이다. 배치는 전부 Rust 가 한다 —
// 웹뷰에서는 모니터 작업영역을 볼 수 없고, 그게 예전 "화면 밖으로 펼쳐짐"의 직접 원인이었다.
// 자세한 이유는 pet_window.rs 헤더 주석.

#[derive(Serialize)]
pub struct PetOkResult {
    pub ok: bool,
}

/// 설정 화면의 펫 마스터 온오프(W8-g: "펫 사용"). 트레이 항목의 존재 자체와 타이틀바 버튼의
/// 렌더 여부가 이 값에 물려 있다(tray::set_pet_enabled → reconcile이 트레이 메뉴를 다시
/// 짠다). 별도 메커니즘을 만들면 트레이/타이틀바가 실제 상태와 어긋난다(pet_close 와 같은
/// 이유). 표시/숨기기(pet_visible)는 건드리지 않는다 — 타이틀바 버튼·트레이 항목 전용
/// pet_set_visible.
#[tauri::command(rename_all = "snake_case")]
pub async fn pet_set_enabled(enabled: bool, app: tauri::AppHandle) -> AppResult<PetOkResult> {
    crate::tray::set_pet_enabled(&app, enabled);
    Ok(PetOkResult { ok: true })
}

/// 타이틀바(App.tsx, Pin 옆)의 펫 표시/숨기기(W8-g). 트레이 "펫 표시/숨기기"와 **같은**
/// 경로(tray::set_pet_visible)를 지난다 — 마스터는 건드리지 않는다. 펫 창을 만들거나
/// 파괴하므로(AppHangB1) async.
#[tauri::command(rename_all = "snake_case")]
pub async fn pet_set_visible(visible: bool, app: tauri::AppHandle) -> AppResult<PetOkResult> {
    crate::tray::set_pet_visible(&app, visible);
    Ok(PetOkResult { ok: true })
}

/// 펫 창이 드래그로 옮겨진 뒤 좌표를 영속한다. settings_set 대신 전용 커맨드를 두는 이유는
/// 보안이다 — 펫 창의 커맨드 allowlist(pet_window::PET_ALLOWED_COMMANDS)에서 범용
/// settings_set 을 빼려면, 펫이 실제로 필요한 쓰기만 좁은 표면으로 노출해야 한다.
/// 좌표 영속 한 지점 — 드래그 저장(pet_set_position)과 기본 위치 복귀(pet_position_reset)가
/// 같은 두 키를 쓴다.
fn persist_position(conn: &mut rusqlite::Connection, x: i64, y: i64) -> AppResult<()> {
    let mut entries = std::collections::BTreeMap::new();
    entries.insert("pet_pos_x".to_string(), serde_json::json!(x));
    entries.insert("pet_pos_y".to_string(), serde_json::json!(y));
    settings::set(conn, &entries).map(|_| ())
}

/// 창을 실제로 그 좌표로 옮긴다(떠 있을 때만). 설정의 위치 선택기가 누르는 즉시 펫이 가야
/// 하고, 드래그 저장 경로에서는 이미 그 자리라 멱등한 no-op 이다.
fn move_pet_window(app: &tauri::AppHandle, x: i64, y: i64) {
    if let Some(win) = app.get_webview_window(crate::pet_window::PET_LABEL) {
        let _ = win.set_position(tauri::LogicalPosition::new(x as f64, y as f64));
    }
}

/// 창을 옮기므로(AppHangB1 규칙) async 다.
#[tauri::command(rename_all = "snake_case")]
pub async fn pet_set_position(
    x: i64,
    y: i64,
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> AppResult<PetOkResult> {
    {
        let mut conn = state.db.lock();
        persist_position(&mut conn, x, y)?;
    }
    move_pet_window(&app, x, y);
    Ok(PetOkResult { ok: true })
}

#[derive(Serialize)]
pub struct PetPositionResetResult {
    pub x: i64,
    pub y: i64,
}

/// P7 "기본 위치로" — 기본 위치 규칙은 Rust 한 곳(pet_window::default_position)에만 있다.
#[tauri::command(rename_all = "snake_case")]
pub async fn pet_position_reset(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> AppResult<PetPositionResetResult> {
    let (fx, fy) = crate::pet_window::default_position(&app);
    let (x, y) = (fx.round() as i64, fy.round() as i64);
    {
        let mut conn = state.db.lock();
        persist_position(&mut conn, x, y)?;
    }
    move_pet_window(&app, x, y);
    Ok(PetPositionResetResult { x, y })
}

#[derive(Serialize)]
pub struct PetBubbleToggleResult {
    pub open: bool,
}

/// 펫을 클릭했을 때의 채팅 토글. 열림 여부의 진실은 Rust 쪽 창 존재 여부다(프런트에 플래그를
/// 두면 말풍선이 스스로 닫혔을 때 어긋난다).
#[tauri::command(rename_all = "snake_case")]
pub async fn pet_bubble_toggle(app: tauri::AppHandle) -> AppResult<PetBubbleToggleResult> {
    let open = crate::pet_window::toggle_chat(&app)
        .map_err(|e| AppError::Io(e.to_string()))?;
    Ok(PetBubbleToggleResult { open })
}

#[derive(Serialize)]
pub struct PetBubbleNoticeResult {
    pub shown: bool,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn pet_bubble_notice(
    text: String,
    note_id: Option<String>,
    app: tauri::AppHandle,
) -> AppResult<PetBubbleNoticeResult> {
    let shown = crate::pet_window::show_notice(&app, text, note_id)
        .map_err(|e| AppError::Io(e.to_string()))?;
    Ok(PetBubbleNoticeResult { shown })
}

/// 클립보드 저장 확인 카드를 말풍선에 띄운다(Q9). `payload` 는 카드가 그대로 렌더할 JSON
/// (src/lib/petClipboardBridge.ts ClipCardPayload) — 펫 창이 아니라 **메인 창**이 부른다:
/// 라우팅(link_preview / search_notes)은 펫 allowlist 밖이라 메인 창이 대행하고, 그 결과를
/// 이 커맨드로 펫에게 돌려주는 구조다. 그래서 PET_ALLOWED_COMMANDS 에는 넣지 않는다.
#[tauri::command(rename_all = "snake_case")]
pub async fn pet_bubble_clip(payload: String, app: tauri::AppHandle) -> AppResult<PetOkResult> {
    crate::pet_window::show_clip(&app, payload).map_err(|e| AppError::Io(e.to_string()))?;
    Ok(PetOkResult { ok: true })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn pet_bubble_close(app: tauri::AppHandle) -> AppResult<PetOkResult> {
    crate::pet_window::close_bubble(&app);
    Ok(PetOkResult { ok: true })
}

#[derive(Serialize)]
pub struct PetBubbleStateResult {
    pub mode: String,
    pub text: String,
    pub note_id: Option<String>,
    /// "briefing" = 습관 알림의 "브리핑 열기" 버튼(GRILL-2026-11-03 리뷰 6).
    pub action: Option<String>,
}

/// 말풍선 창이 마운트 직후 자기 내용을 가져간다(URL 로 텍스트를 실어 보내면 이스케이프 문제).
#[tauri::command(rename_all = "snake_case")]
pub fn pet_bubble_state() -> AppResult<PetBubbleStateResult> {
    let p = crate::pet_window::bubble_payload().unwrap_or_default();
    Ok(PetBubbleStateResult { mode: p.mode, text: p.text, note_id: p.note_id, action: p.action })
}

/// 알림 말풍선이 자기 내용 높이를 재서 알려온다 — 창을 그 높이로 맞추고 다시 배치한다.
/// 예전에는 CSS `max-height: 84px; overflow: hidden` 이라 긴 알림이 조용히 잘렸다.
#[tauri::command(rename_all = "snake_case")]
pub async fn pet_bubble_resize(height: f64, app: tauri::AppHandle) -> AppResult<PetOkResult> {
    crate::pet_window::resize_bubble(&app, height);
    Ok(PetOkResult { ok: true })
}

// ── 에셋 ─────────────────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct PetAssetsListResult {
    pub items: Vec<pet::PetAsset>,
}

#[tauri::command(rename_all = "snake_case")]
pub fn pet_assets_list(state: tauri::State<'_, AppState>) -> AppResult<PetAssetsListResult> {
    let conn = state.db.lock();
    Ok(PetAssetsListResult { items: pet::list_assets(&conn, &state.data_dir)? })
}

/// 설정 화면의 드래그앤드롭이 넘겨주는 OS 경로를 받아 앱 데이터 폴더로 **복사**한다.
/// cycle_ms: PNG 스프라이트 시트 재생 속도(ms) — 그 외 형식엔 repo::pet::set_asset 이 무시한다.
#[tauri::command(rename_all = "snake_case")]
pub fn pet_asset_set(
    mood: String,
    path: String,
    frames: Option<u32>,
    cycle_ms: Option<u32>,
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> AppResult<PetOkResult> {
    {
        let mut conn = state.db.lock();
        pet::set_asset(
            &mut conn,
            &state.data_dir,
            &mood,
            std::path::Path::new(&path),
            frames,
            cycle_ms,
        )?;
    }
    // 펫 창뿐 아니라 설정(main) 창의 PetSprite 미리보기도 이 이벤트를 듣는다 — 전체 브로드캐스트.
    let _ = app.emit("pet-assets-changed", ());
    Ok(PetOkResult { ok: true })
}

/// 등록 전 미리보기 — 저장은 하지 않고 pet_asset_set 과 같은 검증(형식/2MB)만 거쳐 데이터 URL로
/// 돌려준다. 설정 화면이 프레임 수·재생 속도를 확정하기 전에 실제로 움직이는 모습을 보여준다.
#[tauri::command(rename_all = "snake_case")]
pub fn pet_asset_preview(path: String) -> AppResult<pet::PetAssetPreview> {
    pet::preview_asset(std::path::Path::new(&path))
}

#[tauri::command(rename_all = "snake_case")]
pub fn pet_asset_clear(
    mood: String,
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> AppResult<PetOkResult> {
    {
        let mut conn = state.db.lock();
        pet::clear_asset(&mut conn, &state.data_dir, &mood)?;
    }
    // 위 pet_asset_set 과 동일 — 펫 창 + 설정 창 둘 다 갱신해야 한다.
    let _ = app.emit("pet-assets-changed", ());
    Ok(PetOkResult { ok: true })
}

// ── Codex v2 펫 패키지 ───────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct PetPackagesListResult {
    pub items: Vec<pet::PetPackage>,
}

/// 목록 조회는 (1) DB 락 안에서 선택된 id만 꺼내고 → 락 해제 → (2) 디렉토리 스캔+헤더 검사를
/// spawn_blocking 워커에서 한다. 예전엔 동기 커맨드가 db.lock()을 쥔 채 설치 패키지 전부의
/// 아틀라스를 풀 디코드했다 — 그 동안 메인 창의 다른 DB 커맨드가 전부 막혔다(attachment_add_file
/// 의 썸네일 사고와 같은 패턴, commands/pet.rs 헤더 규칙 참고).
#[tauri::command(rename_all = "snake_case")]
pub async fn pet_packages_list(state: tauri::State<'_, AppState>) -> AppResult<PetPackagesListResult> {
    let selected = {
        let conn = state.db.lock();
        pet::selected_package_id(&conn)?
    };
    let data_dir = state.data_dir.clone();
    let items = tauri::async_runtime::spawn_blocking(move || pet::list_packages_fs(&data_dir, selected.as_deref()))
        .await
        .map_err(|e| AppError::Io(format!("pet packages list worker join error: {e}")))??;
    Ok(PetPackagesListResult { items })
}

#[derive(Serialize)]
pub struct PetPackageAssetResult {
    pub data_url: String,
}

/// 위와 같은 두 단계 패턴 — DB 락은 id 해석에만, 파일 읽기+base64 인코딩은 spawn_blocking.
#[tauri::command(rename_all = "snake_case")]
pub async fn pet_package_asset(
    id: Option<String>,
    preview: Option<bool>,
    state: tauri::State<'_, AppState>,
) -> AppResult<PetPackageAssetResult> {
    let id = {
        let conn = state.db.lock();
        pet::resolve_package_id(&conn, id.as_deref())?
    };
    let data_dir = state.data_dir.clone();
    let preview = preview.unwrap_or(false);
    let data_url = tauri::async_runtime::spawn_blocking(move || {
        pet::read_package_asset_fs(&data_dir, &id, preview)
    })
    .await
    .map_err(|e| AppError::Io(format!("pet package asset worker join error: {e}")))??;
    Ok(PetPackageAssetResult { data_url })
}

/// P2: 입력은 pet.json 파일 · 폴더 · zip · 단일 이미지. 방언은 repo 가 판정한다.
#[tauri::command(rename_all = "snake_case")]
pub fn pet_package_install(
    path: String,
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> AppResult<PetOkResult> {
    {
        let mut conn = state.db.lock();
        pet::install_from_path(&mut conn, &state.data_dir, std::path::Path::new(&path))?;
    }
    let _ = app.emit("pet-packages-changed", ());
    Ok(PetOkResult { ok: true })
}

async fn download_pet_package(mut current: reqwest::Url, dest: &std::path::Path) -> AppResult<()> {
    const FETCH_TIMEOUT_SECS: u64 = 30;
    let mut hops = 0;
    let resp = loop {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(FETCH_TIMEOUT_SECS))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| AppError::Io(e.to_string()))?;
        let resp = client
            .get(current.clone())
            .header("User-Agent", "Brise/1.0")
            .send()
            .await
            .map_err(|e| AppError::Io(format!("pet package download failed: {e}")))?;
        if resp.status().is_redirection() {
            if hops >= pet::PET_URL_MAX_REDIRECTS {
                return Err(AppError::Io("too many redirects".to_string()));
            }
            let location = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| AppError::Io("redirect without a valid Location header".to_string()))?;
            let next = current
                .join(location)
                .map_err(|e| AppError::Io(format!("bad redirect target: {e}")))?;
            if !matches!(next.scheme(), "http" | "https") {
                return Err(AppError::Validation("pet_install:bad_url".into()));
            }
            current = next;
            hops += 1;
            continue;
        }
        break resp;
    };
    if !resp.status().is_success() {
        return Err(AppError::Io(format!("pet package http {}", resp.status())));
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(crate::error::io)?;
    }
    let mut file = std::fs::File::create(dest).map_err(crate::error::io)?;
    let mut written: u64 = 0;
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| AppError::Io(format!("pet package read failed: {e}")))?;
        written = written.saturating_add(chunk.len() as u64);
        if written > pet::PET_URL_MAX_BYTES {
            drop(file);
            let _ = std::fs::remove_file(dest);
            return Err(AppError::Validation("pet_install:too_large".into()));
        }
        file.write_all(&chunk).map_err(crate::error::io)?;
    }
    Ok(())
}

/// 카탈로그 zip URL 설치. http(s) 만. 펫 창 allowlist 밖.
#[tauri::command(rename_all = "snake_case")]
pub async fn pet_package_install_url(
    url: String,
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> AppResult<PetOkResult> {
    let parsed = pet::parse_pet_install_url(&url)?;
    let dest_name = pet::download_file_name_for_url(&parsed);
    let dest = state.data_dir.join(".pet_import").join(dest_name);
    download_pet_package(parsed, &dest).await?;
    let install_path = dest.clone();
    let data_dir = state.data_dir.clone();
    let result = {
        let mut conn = state.db.lock();
        pet::install_from_path(&mut conn, &data_dir, &install_path)
    };
    let _ = std::fs::remove_file(&dest);
    result?;
    let _ = app.emit("pet-packages-changed", ());
    Ok(PetOkResult { ok: true })
}

#[derive(Serialize)]
pub struct PetPackagesImportResult {
    pub installed: Vec<String>,
    pub failed: Vec<pet::PetInstallFailure>,
}

/// `%USERPROFILE%/.codex/pets` (또는 CODEX_HOME / HOME) 하위 폴더를 일괄 설치.
#[tauri::command(rename_all = "snake_case")]
pub fn pet_packages_import_codex(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> AppResult<PetPackagesImportResult> {
    let pets_root = pet::default_codex_pets_dir().ok_or_else(|| {
        AppError::Io("codex pets directory not found".to_string())
    })?;
    let result = {
        let mut conn = state.db.lock();
        pet::import_codex_pets(&mut conn, &state.data_dir, &pets_root)?
    };
    let _ = app.emit("pet-packages-changed", ());
    Ok(PetPackagesImportResult {
        installed: result.installed,
        failed: result.failed,
    })
}

/// P4: 패키지 폴더 삭제. 선택 중이던 것이면 선택도 비운다(repo).
#[tauri::command(rename_all = "snake_case")]
pub fn pet_package_remove(
    id: String,
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> AppResult<PetOkResult> {
    {
        let mut conn = state.db.lock();
        pet::remove_package(&mut conn, &state.data_dir, &id)?;
    }
    let _ = app.emit("pet-packages-changed", ());
    Ok(PetOkResult { ok: true })
}

#[tauri::command(rename_all = "snake_case")]
pub fn pet_package_select(
    id: String,
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> AppResult<PetOkResult> {
    {
        let mut conn = state.db.lock();
        pet::select_package(&mut conn, &state.data_dir, &id)?;
    }
    let _ = app.emit("pet-packages-changed", ());
    Ok(PetOkResult { ok: true })
}

// W10: 시나리오 목록(specs/chat-scenarios) 실행기 — 결정적 층(게이트) + 실모델 층(#[ignore], npm run eval:chat).
#[cfg(test)]
#[path = "pet_chat_scenarios.rs"]
pub(crate) mod chat_scenarios;

#[cfg(test)]
mod tests {
    use super::*;

    // 펫 없는 트레이 화면 저장의 노트 본문 — petScreenshotBridge.test.ts 의 screenshotBody 기대값과 같은 문자열.
    #[test]
    fn screenshot_note_body_matches_card_path() {
        // = screenshotBody("메모장", "") / screenshotBody("", "") (요약 없음, 사유 없음)
        assert_eq!(screenshot_note_body("메모장"), "화면 캡처: 메모장");
        assert_eq!(screenshot_note_body(""), "화면 캡처: 제목 없는 창");
    }
    use std::collections::BTreeMap;
    use std::sync::{atomic::{AtomicUsize, Ordering}, Arc};

    struct SummaryTransport {
        response: Option<String>,
        calls: Arc<AtomicUsize>,
    }

    impl SummaryTransport {
        fn json(response: &str) -> Self {
            Self { response: Some(response.to_string()), calls: Arc::new(AtomicUsize::new(0)) }
        }

        fn failing() -> Self {
            Self { response: None, calls: Arc::new(AtomicUsize::new(0)) }
        }
    }

    impl TextTransport for SummaryTransport {
        async fn send_text(
            &self,
            _provider: ai::Provider,
            _endpoint: String,
            _api_key: Option<String>,
            _model_opt: Option<String>,
            _system_prompt: String,
            _user_text: String,
        ) -> AppResult<String> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.response
                .clone()
                .ok_or_else(|| AppError::Io("summary transport failed".to_string()))
        }
    }

    fn sample_conversation() -> Vec<PetMessage> {
        vec![
            PetMessage {
                role: "user".into(),
                text: "이번 주말에 부산에 갈까?".into(),
                created_at: "2026-08-08T09:00:00Z".into(),
                meta: None,
            },
            PetMessage {
                role: "assistant".into(),
                text: "좋아요. 교통편부터 비교해 보죠.".into(),
                created_at: "2026-08-08T09:00:02Z".into(),
                meta: None,
            },
        ]
    }

    #[test]
    fn chat_write_enabled_is_true_when_missing_and_respects_false() {
        let empty = BTreeMap::new();
        assert!(chat_write_enabled(&empty));
        let mut off = BTreeMap::new();
        off.insert("chat_write_enabled".to_string(), serde_json::json!(false));
        assert!(!chat_write_enabled(&off));
        let mut on = BTreeMap::new();
        on.insert("chat_write_enabled".to_string(), serde_json::json!(true));
        assert!(chat_write_enabled(&on));
    }

    /// read_pet_config 의 폴백 규칙만 떼어 본다 — 빈 문자열(마이그레이션 시드 기본값)이
    /// "미설정"으로 취급되지 않으면 프로바이더가 빈 Authorization 헤더로 401 을 맞는다
    /// (commands::ai::pick_api_key 와 같은 함정).
    #[test]
    fn blank_settings_fall_back_instead_of_being_sent_as_empty_strings() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::bootstrap(dir.path()).unwrap();
        let cfg = read_pet_config(&conn).unwrap();
        assert_eq!(cfg.provider, "ollama", "시드 기본 provider");
        assert_eq!(cfg.endpoint, None, "빈 endpoint 는 미지정");
        assert_eq!(cfg.api_key, None);
        assert_eq!(cfg.model, None);
        assert!(!cfg.ai_enabled);
        assert_eq!(cfg.persona_preset, "secretary", "저장된 적 없으면 담백형");

        let mut entries = BTreeMap::new();
        entries.insert("pet_persona_preset".to_string(), serde_json::json!("friend"));
        entries.insert("ai_model".to_string(), serde_json::json!("llama3.2"));
        crate::repo::settings::set(&mut conn, &entries).unwrap();
        let cfg = read_pet_config(&conn).unwrap();
        assert_eq!(cfg.persona_preset, "friend");
        assert_eq!(cfg.model.as_deref(), Some("llama3.2"));
    }

    #[test]
    fn empty_structured_summary_is_not_saved_as_raw_json() {
        let err = parse_conversation_summary(r#"{"title":"제목","summary":"   "}"#)
            .expect_err("empty structured summary must be rejected");
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[test]
    fn pet_chat_read_attach_txt_excerpt() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.txt");
        std::fs::write(&path, "hello attach").unwrap();
        let res = pet_chat_read_attach(path.to_string_lossy().into()).unwrap();
        assert_eq!(res.kind, "doc");
        assert_eq!(res.name, "note.txt");
        assert_eq!(res.excerpt.as_deref(), Some("hello attach"));
        assert!(res.base64.is_none());
    }

    #[test]
    fn pet_chat_read_attach_png_base64() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pic.png");
        std::fs::write(&path, [0x89, b'P', b'N', b'G', 0, 1, 2, 3]).unwrap();
        let res = pet_chat_read_attach(path.to_string_lossy().into()).unwrap();
        assert_eq!(res.kind, "image");
        assert_eq!(res.mime.as_deref(), Some("image/png"));
        assert_eq!(res.name, "pic.png");
        assert!(res.base64.as_ref().is_some_and(|b| !b.is_empty()));
    }

    #[test]
    fn pet_chat_read_attach_unknown_is_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.zip");
        std::fs::write(&path, [0u8; 8]).unwrap();
        let res = pet_chat_read_attach(path.to_string_lossy().into()).unwrap();
        assert_eq!(res.kind, "file");
        assert_eq!(res.name, "a.zip");
        assert!(res.excerpt.is_none());
        assert!(res.base64.is_none());
    }

    #[test]
    fn pet_chat_read_attach_missing_file() {
        let err = pet_chat_read_attach("/no/such/brise-chat-attach.txt".into()).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[test]
    fn screenshot_summary_status_preserves_why_the_optional_ai_step_was_absent() {
        assert_eq!(
            screenshot_ai_summary_outcome(Ok(None)),
            (String::new(), PetScreenshotAiSummaryStatus::Disabled),
        );
        assert_eq!(
            screenshot_ai_summary_outcome(Ok(Some("  회의 일정  ".to_string()))),
            ("회의 일정".to_string(), PetScreenshotAiSummaryStatus::Generated),
        );
        assert_eq!(
            screenshot_ai_summary_outcome(Err(AppError::Io(ai::DEADLINE_EXCEEDED.to_string()))),
            (String::new(), PetScreenshotAiSummaryStatus::Timeout),
        );
        assert_eq!(
            screenshot_ai_summary_outcome(Err(AppError::Validation("model cannot accept images".to_string()))),
            (String::new(), PetScreenshotAiSummaryStatus::UnsupportedOrFailed),
        );
    }

    #[test]
    fn screenshot_ai_audit_contains_only_attempt_and_status_metadata() {
        let (input, result) = screenshot_ai_audit_fields(true, PetScreenshotAiSummaryStatus::Timeout);

        assert_eq!(input, "[screen capture vision; external_attempted=true]");
        assert_eq!(result, "[screen capture vision status=timeout]");
    }

    #[tokio::test]
    async fn conversation_save_summarizes_then_persists_note_and_audit_history() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::bootstrap(dir.path()).unwrap();
        let state = AppState::new(conn, dir.path().to_path_buf());
        let transport = SummaryTransport::json(
            r#"{"title":"부산 주말 여행","summary":"부산 여행을 검토하고 교통편을 비교하기로 했다."}"#,
        );
        let result = pet_conversation_save_inner(
            sample_conversation(),
            None,
            &state,
            &transport,
        )
        .await
        .unwrap();
        assert_eq!(result.title, "부산 주말 여행");
        assert_eq!(transport.calls.load(Ordering::SeqCst), 1);

        let conn = state.db.lock();
        let section_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM sections WHERE note_id=?1", [&result.note_id], |r| r.get(0))
            .unwrap();
        assert_eq!(section_count, 2);
        let (action, note_id, prompt): (String, Option<String>, String) = conn
            .query_row(
                "SELECT action_type, note_id, prompt_or_input FROM ai_history ORDER BY created_at DESC LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(action, "pet_conversation_summary");
        assert_eq!(note_id.as_deref(), Some(result.note_id.as_str()));
        assert!(!prompt.contains("부산에 갈까"), "원문은 audit prompt에 저장하지 않는다");
    }

    #[tokio::test]
    async fn conversation_summary_failure_does_not_create_a_partial_note() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::bootstrap(dir.path()).unwrap();
        let state = AppState::new(conn, dir.path().to_path_buf());
        let transport = SummaryTransport::failing();
        let before: i64 = state
            .db
            .lock()
            .query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))
            .unwrap();
        let result = pet_conversation_save_inner(sample_conversation(), None, &state, &transport).await;
        assert!(result.is_err());
        assert_eq!(transport.calls.load(Ordering::SeqCst), 1);
        let conn = state.db.lock();
        let after: i64 = conn.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0)).unwrap();
        let history: i64 = conn.query_row("SELECT COUNT(*) FROM ai_history", [], |r| r.get(0)).unwrap();
        assert_eq!(before, after);
        assert_eq!(history, 0);
    }

    #[tokio::test]
    async fn audit_failure_rolls_back_the_conversation_note() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::bootstrap(dir.path()).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER fail_pet_conversation_audit
             BEFORE INSERT ON ai_history WHEN NEW.action_type='pet_conversation_summary'
             BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END;",
        )
        .unwrap();
        let state = AppState::new(conn, dir.path().to_path_buf());
        let transport = SummaryTransport::json(
            r#"{"title":"부산 주말 여행","summary":"교통편을 비교한다."}"#,
        );
        let before: i64 = state
            .db
            .lock()
            .query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))
            .unwrap();
        let result = pet_conversation_save_inner(sample_conversation(), None, &state, &transport).await;
        assert!(result.is_err());
        let conn = state.db.lock();
        let after: i64 = conn.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0)).unwrap();
        assert_eq!(before, after, "감사 로그 실패 시 노트도 rollback되어야 한다");
    }

    struct CountingText {
        calls: Arc<AtomicUsize>,
        reply: String,
    }
    impl TextTransport for CountingText {
        async fn send_text(
            &self,
            _provider: ai::Provider,
            _endpoint: String,
            _api_key: Option<String>,
            _model_opt: Option<String>,
            _system_prompt: String,
            _user_text: String,
        ) -> AppResult<String> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            Ok(self.reply.clone())
        }
    }
    struct CountingVision {
        calls: Arc<AtomicUsize>,
        ok: bool,
    }
    impl VisionTransport for CountingVision {
        async fn send_vision(
            &self,
            _provider: ai::Provider,
            _endpoint: String,
            _api_key: Option<String>,
            _model_opt: Option<String>,
            _system_prompt: String,
            _user_text: String,
            _image_base64: String,
            _mime: String,
        ) -> AppResult<String> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if self.ok {
                Ok(r#"{"action":"answer","text":"사진 봤어요"}"#.to_string())
            } else {
                Err(AppError::Io("model cannot accept images".to_string()))
            }
        }
    }

    #[tokio::test]
    async fn send_pet_prompt_falls_back_to_text_when_vision_fails() {
        let text = CountingText { calls: Arc::new(AtomicUsize::new(0)), reply: "텍스트만".into() };
        let vision = CountingVision { calls: Arc::new(AtomicUsize::new(0)), ok: false };
        let (raw, status) = send_pet_prompt(
            &text,
            &vision,
            ai::Provider::Ollama,
            "http://localhost:11434".into(),
            None,
            None,
            "sys".into(),
            "안녕".into(),
            Some(("AAAA".into(), "image/jpeg".into())),
        )
        .await
        .unwrap();
        assert_eq!(raw, "텍스트만");
        assert_eq!(status.as_deref(), Some("fallback_text"));
        assert_eq!(vision.calls.load(Ordering::SeqCst), 1);
        assert_eq!(text.calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn send_pet_prompt_uses_vision_when_it_works_and_skips_it_without_an_image() {
        let text = CountingText { calls: Arc::new(AtomicUsize::new(0)), reply: "텍스트".into() };
        let vision = CountingVision { calls: Arc::new(AtomicUsize::new(0)), ok: true };
        let (raw, status) = send_pet_prompt(
            &text,
            &vision,
            ai::Provider::Ollama,
            "http://localhost:11434".into(),
            None,
            None,
            "sys".into(),
            "안녕".into(),
            Some(("AAAA".into(), "image/jpeg".into())),
        )
        .await
        .unwrap();
        assert!(raw.contains("사진 봤어요"));
        assert_eq!(status.as_deref(), Some("used"));
        assert_eq!(vision.calls.load(Ordering::SeqCst), 1);
        assert_eq!(text.calls.load(Ordering::SeqCst), 0);

        let (raw2, status2) = send_pet_prompt(
            &text,
            &vision,
            ai::Provider::Ollama,
            "http://localhost:11434".into(),
            None,
            None,
            "sys".into(),
            "안녕".into(),
            None,
        )
        .await
        .unwrap();
        assert_eq!(raw2, "텍스트");
        assert_eq!(status2, None);
        assert_eq!(text.calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn pet_chat_inner_returns_persisted_message_timestamps() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::bootstrap(dir.path()).unwrap();
        let state = AppState::new(conn, dir.path().to_path_buf());
        let text = CountingText {
            calls: Arc::new(AtomicUsize::new(0)),
            reply: r#"{"action":"answer","text":"안녕"}"#.into(),
        };
        let vision = CountingVision {
            calls: Arc::new(AtomicUsize::new(0)),
            ok: false,
        };
        let result = pet_chat_inner(
            "하이".into(),
            None,
            None,
            None,
            None,
            None,
            None,
            true,
            &state,
            &text,
            &vision,
        )
        .await
        .unwrap();
        let user_at = result.user_created_at.expect("user_created_at");
        let assistant_at = result.assistant_created_at.expect("assistant_created_at");
        assert!(!user_at.is_empty());
        assert!(!assistant_at.is_empty());
        let conn = state.db.lock();
        let ws = pet::active_workspace(&conn).unwrap();
        let messages = pet::recent_messages(&conn, &ws, 10).unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].role, "user");
        assert_eq!(messages[0].created_at, user_at);
        assert_eq!(messages[0].meta, None);
        assert_eq!(messages[1].role, "assistant");
        assert_eq!(messages[1].created_at, assistant_at);
        assert_eq!(messages[1].meta, None, "plain answer stores no meta");
    }

    /// 응답 대기 중(프로바이더 왕복 한가운데) 다른 경로가 새 세션을 연다 — 트레이/펫 "새 세션 열기"·
    /// 사이드바·폰과 같은 pet::new_session.
    struct NewSessionMidway<'a> {
        state: &'a AppState,
    }
    impl TextTransport for NewSessionMidway<'_> {
        async fn send_text(
            &self,
            _provider: ai::Provider,
            _endpoint: String,
            _api_key: Option<String>,
            _model_opt: Option<String>,
            _system_prompt: String,
            _user_text: String,
        ) -> AppResult<String> {
            let conn = self.state.db.lock();
            let ws = pet::active_workspace(&conn).unwrap();
            pet::new_session(&conn, &ws).unwrap();
            Ok(r#"{"action":"answer","text":"늦은 답"}"#.into())
        }
    }

    #[tokio::test]
    async fn late_reply_goes_to_the_session_it_started_in_not_the_new_live() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::bootstrap(dir.path()).unwrap();
        let state = AppState::new(conn, dir.path().to_path_buf());
        let session_a = {
            let conn = state.db.lock();
            let ws = pet::active_workspace(&conn).unwrap();
            // 비어 있지 않아야 new_session 이 A 를 보관한다.
            pet::append_message(&conn, &ws, "user", "이전 질문", None).unwrap();
            pet::ensure_live_session(&conn, &ws).unwrap()
        };
        let vision = CountingVision { calls: Arc::new(AtomicUsize::new(0)), ok: false };
        let result = pet_chat_inner(
            "새 질문".into(),
            None,
            None,
            None,
            None,
            None,
            None,
            true,
            &state,
            &NewSessionMidway { state: &state },
            &vision,
        )
        .await
        .unwrap();
        assert_eq!(result.reply, "늦은 답");

        let conn = state.db.lock();
        let ws = pet::active_workspace(&conn).unwrap();
        let live_b = pet::ensure_live_session(&conn, &ws).unwrap();
        assert_ne!(live_b, session_a, "새 세션이 열렸어야 한다");
        assert!(pet::recent_messages(&conn, &ws, 10).unwrap().is_empty(), "새 라이브 B 는 비어 있어야 한다");
        let texts: Vec<String> = conn
            .prepare("SELECT text FROM pet_messages WHERE session_id = ?1 ORDER BY created_at, rowid")
            .unwrap()
            .query_map([&session_a], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(texts, vec!["이전 질문", "새 질문", "늦은 답"], "턴 전체가 시작 세션 A 에");
        let count: i64 = conn
            .query_row("SELECT message_count FROM pet_sessions WHERE id = ?1", [&session_a], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 3, "보관된 A 의 개수도 갱신");
    }

    /// 왕복 한가운데 임의 DB 조작(`during`)을 하고 `reply`(None = 프로바이더 오류)를 돌려준다.
    struct Midway<'a, F: Fn(&rusqlite::Connection, &str, &str) + Send + Sync> {
        state: &'a AppState,
        during: F,
        reply: Option<&'static str>,
    }
    impl<F: Fn(&rusqlite::Connection, &str, &str) + Send + Sync> TextTransport for Midway<'_, F> {
        async fn send_text(
            &self,
            _provider: ai::Provider,
            _endpoint: String,
            _api_key: Option<String>,
            _model_opt: Option<String>,
            _system_prompt: String,
            user_text: String,
        ) -> AppResult<String> {
            {
                let conn = self.state.db.lock();
                let ws = pet::active_workspace(&conn).unwrap();
                (self.during)(&conn, &ws, &user_text);
            }
            match self.reply {
                Some(r) => Ok(r.to_string()),
                None => Err(AppError::Io("provider down".to_string())),
            }
        }
    }

    fn session_rows(conn: &rusqlite::Connection, session_id: &str) -> Vec<(String, String, Option<String>)> {
        conn.prepare("SELECT role, text, meta FROM pet_messages WHERE session_id = ?1 ORDER BY created_at, rowid")
            .unwrap()
            .query_map([session_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }

    async fn midway_turn<F: Fn(&rusqlite::Connection, &str, &str) + Send + Sync>(
        state: &AppState,
        during: F,
        reply: Option<&'static str>,
    ) -> AppResult<PetChatResult> {
        let vision = CountingVision { calls: Arc::new(AtomicUsize::new(0)), ok: false };
        pet_chat_turn(
            "새 질문".into(),
            None,
        None, None, None, None, None, None,
            true,
            false,
            Some("실패했어요".into()),
            None,
            false,
            false,
            state,
            &Midway { state, during, reply },
            &vision,
            &web_search::RealWeb,
        )
        .await
    }

    /// PLAN-2026-11-20 W2: `pet_chat` 의 한 턴 프로필 덮기(`profile_id`) — `chat_ai_profile` 보다 우선하고, 한도도 **덮은 프로필**로 본다. 저장 안 함.
    #[tokio::test]
    async fn turn_profile_override_wins_over_chat_ai_profile_and_is_capped_on_its_own_axis() {
        assert_eq!(turn_profile_override(Some("  ".into())), None, "빈 값 = 덮지 않음");
        assert_eq!(turn_profile_override(Some(" work ".into())).as_deref(), Some("work"));
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(crate::db::bootstrap(dir.path()).unwrap(), dir.path().to_path_buf());
        {
            let mut conn = state.db.lock();
            let entries = [
                ("ai_profiles", serde_json::json!([
                    { "id": "work", "name": "업무", "provider": "ollama", "endpoint": "", "api_key": "", "model": "", "daily_call_cap": 1 },
                    { "id": "spare", "name": "여분", "provider": "ollama", "endpoint": "", "api_key": "", "model": "" }
                ])),
                ("chat_ai_profile", serde_json::json!("spare")),
            ]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect();
            crate::repo::settings::set(&mut conn, &entries).unwrap();
            let d = ai::usage::UsageDelta { day: ai::usage::local_day(), feature: "chat".into(), tier: "T2", calls: 1, ..Default::default() };
            ai::usage::upsert_profile_daily(&conn, "work", &d).unwrap();
        }
        // 덮지 않으면 chat_ai_profile(spare, 한도 없음) — 통과.
        assert!(midway_turn(&state, |_, _, _| {}, Some("답")).await.is_ok());
        // 덮은 프로필(work, 1/1)의 한도로 거절 — chat_ai_profile 이 아니라 덮은 쪽을 본다.
        let err = with_role_profile(turn_profile_override(Some("work".into())), midway_turn(&state, |_, _, _| {}, Some("답"))).await.err().expect("work 한도");
        assert!(ai::gateway::is_profile_cap(&err), "{err:?}");
        assert!(err.to_string().contains("'work'"), "{err}");
        // 덮기는 저장되지 않는다.
        let saved = crate::repo::settings::get_all(&state.db.lock()).unwrap().get("chat_ai_profile").cloned();
        assert_eq!(saved, Some(serde_json::json!("spare")));
    }

    fn live_id(state: &AppState) -> String {
        let conn = state.db.lock();
        let ws = pet::active_workspace(&conn).unwrap();
        pet::ensure_live_session(&conn, &ws).unwrap()
    }

    #[tokio::test]
    async fn user_row_is_saved_before_the_provider_round_trip_and_not_sent_twice() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(crate::db::bootstrap(dir.path()).unwrap(), dir.path().to_path_buf());
        let a = live_id(&state);
        let a2 = a.clone();
        let result = midway_turn(
            &state,
            move |conn, _ws, user_text| {
                let rows = session_rows(conn, &a2);
                assert_eq!(rows.len(), 1, "왕복 전에 사용자 행이 이미 있어야 한다");
                assert_eq!((rows[0].0.as_str(), rows[0].1.as_str()), ("user", "새 질문"));
                assert_eq!(user_text.matches("새 질문").count(), 1, "히스토리는 저장 전에 읽는다");
            },
            Some(r#"{"action":"answer","text":"답"}"#),
        )
        .await
        .unwrap();
        let conn = state.db.lock();
        let rows = session_rows(&conn, &a);
        assert_eq!(rows.iter().map(|r| r.1.as_str()).collect::<Vec<_>>(), vec!["새 질문", "답"]);
        let msgs = pet::recent_messages(&conn, &pet::active_workspace(&conn).unwrap(), 10).unwrap();
        assert_eq!(result.user_created_at.as_deref(), Some(msgs[0].created_at.as_str()));
        assert_eq!(result.assistant_created_at.as_deref(), Some(msgs[1].created_at.as_str()));
        let count: i64 = conn
            .query_row("SELECT message_count FROM pet_sessions WHERE id = ?1", [&a], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 2);
    }

    #[tokio::test]
    async fn new_session_during_wait_archives_the_start_session_with_its_user_row() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(crate::db::bootstrap(dir.path()).unwrap(), dir.path().to_path_buf());
        let a = live_id(&state); // 비어 있던 라이브 — 사용자 행이 시작 시 들어가 보관 대상이 된다.
        midway_turn(
            &state,
            |conn, ws, _| {
                let (_, archived) = pet::new_session(conn, ws).unwrap();
                assert!(archived.is_some(), "시작 세션은 비어 있지 않아 보관돼야 한다");
            },
            Some(r#"{"action":"answer","text":"늦은 답"}"#),
        )
        .await
        .unwrap();
        let conn = state.db.lock();
        let (title, closed): (String, Option<String>) = conn
            .query_row("SELECT title, closed_at FROM pet_sessions WHERE id = ?1", [&a], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert!(closed.is_some());
        assert_eq!(title, "새 질문", "보관 제목 = 첫 사용자 줄");
        assert_eq!(session_rows(&conn, &a).len(), 2);
        assert_ne!(pet::ensure_live_session(&conn, &pet::active_workspace(&conn).unwrap()).unwrap(), a);
    }

    #[tokio::test]
    async fn open_session_during_wait_does_not_delete_the_start_session() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(crate::db::bootstrap(dir.path()).unwrap(), dir.path().to_path_buf());
        // 보관된 세션 C 하나 + 빈 라이브 A.
        let c = {
            let conn = state.db.lock();
            let ws = pet::active_workspace(&conn).unwrap();
            pet::append_message(&conn, &ws, "user", "옛 대화", None).unwrap();
            pet::new_session(&conn, &ws).unwrap().1.unwrap()
        };
        let a = live_id(&state);
        let c2 = c.clone();
        midway_turn(
            &state,
            move |conn, ws, _| {
                pet::open_session(conn, ws, &c2).unwrap();
            },
            Some(r#"{"action":"answer","text":"늦은 답"}"#),
        )
        .await
        .unwrap();
        let conn = state.db.lock();
        assert!(pet::session_exists(&conn, &pet::active_workspace(&conn).unwrap(), &a).unwrap());
        assert_eq!(
            session_rows(&conn, &a).iter().map(|r| r.1.as_str()).collect::<Vec<_>>(),
            vec!["새 질문", "늦은 답"]
        );
        assert_eq!(live_id_conn(&conn), c);
    }

    fn live_id_conn(conn: &rusqlite::Connection) -> String {
        pet::ensure_live_session(conn, &pet::active_workspace(conn).unwrap()).unwrap()
    }

    #[tokio::test]
    async fn failure_lands_in_the_start_session_without_a_duplicate_user_row() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(crate::db::bootstrap(dir.path()).unwrap(), dir.path().to_path_buf());
        let a = live_id(&state);
        let err = midway_turn(
            &state,
            |conn, ws, _| {
                pet::new_session(conn, ws).unwrap();
            },
            None,
        )
        .await
        .unwrap_err();
        assert!(matches!(err, AppError::Io(_)));
        let conn = state.db.lock();
        let rows = session_rows(&conn, &a);
        assert_eq!(rows.len(), 2, "user 1 + 실패 행 1 — 사용자 행 중복 없음");
        assert_eq!((rows[0].0.as_str(), rows[0].1.as_str()), ("user", "새 질문"));
        assert_eq!((rows[1].0.as_str(), rows[1].1.as_str()), ("assistant", "실패했어요"));
        let meta: serde_json::Value = serde_json::from_str(rows[1].2.as_deref().unwrap()).unwrap();
        assert_eq!(meta["failed"], true);
        assert!(session_rows(&conn, &live_id_conn(&conn)).is_empty(), "새 라이브에는 아무것도 없다");
    }

    #[tokio::test]
    async fn privacy_gate_refusal_is_recorded_as_a_failed_turn() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::bootstrap(dir.path()).unwrap();
        let mut entries = BTreeMap::new();
        entries.insert("ai_provider".to_string(), serde_json::json!("openai"));
        crate::repo::settings::set(&mut conn, &entries).unwrap();
        let state = AppState::new(conn, dir.path().to_path_buf());
        let a = live_id(&state);
        let err = midway_turn(&state, |_, _, _| panic!("게이트가 막으면 왕복이 없어야 한다"), None)
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        let conn = state.db.lock();
        let rows = session_rows(&conn, &a);
        assert_eq!(rows.iter().map(|r| r.1.as_str()).collect::<Vec<_>>(), vec!["새 질문", "실패했어요"]);
    }

    #[tokio::test]
    async fn clear_during_wait_drops_the_reply_instead_of_resurrecting_the_thread() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(crate::db::bootstrap(dir.path()).unwrap(), dir.path().to_path_buf());
        let result = midway_turn(
            &state,
            |conn, ws, _| {
                pet::clear_messages(conn, ws).unwrap();
            },
            Some(r#"{"action":"answer","text":"늦은 답"}"#),
        )
        .await
        .unwrap();
        assert_eq!(result.reply, "늦은 답");
        assert!(result.assistant_created_at.is_none());
        let n: i64 = state.db.lock().query_row("SELECT COUNT(*) FROM pet_messages", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0, "사용자가 지운 대화를 되살리지 않는다");
    }

    #[test]
    fn chat_available_uses_the_chat_privacy_gate() {
        let s = |pairs: &[(&str, serde_json::Value)]| -> BTreeMap<String, serde_json::Value> {
            pairs.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()
        };
        // 기본값 = 로컬 ollama — 동의(ai_enabled) 없이도 챗이 열린다.
        assert!(chat_available(&s(&[])));
        // 클라우드는 ai_enabled 필수.
        assert!(!chat_available(&s(&[("ai_provider", serde_json::json!("openai"))])));
        assert!(chat_available(&s(&[
            ("ai_provider", serde_json::json!("openai")),
            ("ai_enabled", serde_json::json!(true)),
        ])));
        // 원격 ollama 엔드포인트도 동의 없이는 막힌다.
        assert!(!chat_available(&s(&[("ai_endpoint", serde_json::json!("https://ollama.example.com"))])));
    }

    #[tokio::test]
    async fn pet_chat_inner_persists_display_text_and_result_meta() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::bootstrap(dir.path()).unwrap();
        let state = AppState::new(conn, dir.path().to_path_buf());
        let text = CountingText {
            calls: Arc::new(AtomicUsize::new(0)),
            reply: r#"{"action":"create_note","text":"우유","title":"장보기"}"#.into(),
        };
        let vision = CountingVision {
            calls: Arc::new(AtomicUsize::new(0)),
            ok: false,
        };
        let result = pet_chat_inner(
            "적어 둬".into(),
            Some("  메모  ".into()),
            None,
            None,
            None,
            None,
            None,
            true,
            &state,
            &text,
            &vision,
        )
        .await
        .unwrap();
        assert_eq!(result.action, "create_section", "create_note 도 칩으로만 저장한다");
        let conn = state.db.lock();
        let ws = pet::active_workspace(&conn).unwrap();
        let messages = pet::recent_messages(&conn, &ws, 10).unwrap();
        assert_eq!(messages.len(), 2);
        let user_meta: serde_json::Value =
            serde_json::from_str(messages[0].meta.as_deref().unwrap()).unwrap();
        assert_eq!(user_meta["display_text"], "메모");
        let asst_meta: serde_json::Value =
            serde_json::from_str(messages[1].meta.as_deref().unwrap()).unwrap();
        assert!(result.note_id.is_none(), "칩을 누르기 전엔 노트가 없다");
        assert_eq!(asst_meta["section_title"], "장보기");
        assert!(asst_meta.get("failed").is_none());
    }

    #[tokio::test]
    async fn pet_chat_inner_and_write_gate_blocks_when_setting_off() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::bootstrap(dir.path()).unwrap();
        let mut entries = BTreeMap::new();
        entries.insert("chat_write_enabled".to_string(), serde_json::json!(false));
        crate::repo::settings::set(&mut conn, &entries).unwrap();
        let state = AppState::new(conn, dir.path().to_path_buf());
        let text = CountingText {
            calls: Arc::new(AtomicUsize::new(0)),
            reply: r#"{"action":"create_note","text":"권한 없이 메모","title":"메모"}"#.into(),
        };
        let vision = CountingVision {
            calls: Arc::new(AtomicUsize::new(0)),
            ok: false,
        };
        let before: i64 = state
            .db
            .lock()
            .query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))
            .unwrap();
        let result = pet_chat_inner(
            "적어 둬".into(),
            None,
            None,
            None,
            None,
            None,
            None,
            true,
            &state,
            &text,
            &vision,
        )
        .await
        .unwrap();
        assert_eq!(result.action, "create_section");
        assert!(result.note_id.is_none());
        let after: i64 = state
            .db
            .lock()
            .query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))
            .unwrap();
        assert_eq!(before, after, "stored chat_write_enabled=false must block create_note even when the client sends allow_write=true");
    }

    /// P7: 위치 영속 왕복 — pet_position_reset 이 default_position 결과를 넘기는 그 경로다
    /// (default_position 자체는 살아 있는 AppHandle/모니터가 필요해 여기서 부르지 않는다).
    #[test]
    fn position_round_trips_through_settings() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::bootstrap(dir.path()).unwrap();
        persist_position(&mut conn, 1744, 884).unwrap();
        let s = settings::get_all(&conn).unwrap();
        assert_eq!(s.get("pet_pos_x").and_then(|v| v.as_i64()), Some(1744));
        assert_eq!(s.get("pet_pos_y").and_then(|v| v.as_i64()), Some(884));
        persist_position(&mut conn, -1900, -40).unwrap();
        let s = settings::get_all(&conn).unwrap();
        assert_eq!(s.get("pet_pos_x").and_then(|v| v.as_i64()), Some(-1900), "보조 모니터 음수 좌표");
    }

    // ── 읽기 연결(HANDOFF-2026-10-08 Wave A): 채팅 검색·프롬프트 합성은 전역 `db` 잠금 밖에서 ──

    struct CapturingText {
        reply: String,
        system_prompts: Arc<parking_lot::Mutex<Vec<String>>>,
    }
    impl TextTransport for CapturingText {
        async fn send_text(
            &self,
            _provider: ai::Provider,
            _endpoint: String,
            _api_key: Option<String>,
            _model_opt: Option<String>,
            system_prompt: String,
            _user_text: String,
        ) -> AppResult<String> {
            self.system_prompts.lock().push(system_prompt);
            Ok(self.reply.clone())
        }
    }

    /// 파일 DB + 근거가 될 노트 한 개("부산 여행 계획").
    fn file_db_with_note(dir: &std::path::Path) -> (rusqlite::Connection, String) {
        let mut conn = crate::db::bootstrap(dir).unwrap();
        let ws = pet::active_workspace(&conn).unwrap();
        pet::create_inbox_note(&mut conn, &ws, None, Some("부산 여행 계획"), "해운대에서 부산 여행 일정을 정리했다").unwrap();
        (conn, ws)
    }

    #[test]
    fn chat_retrieval_runs_while_write_lock_is_held() {
        let dir = tempfile::tempdir().unwrap();
        let (conn, ws) = file_db_with_note(dir.path());
        let state = AppState::new_with_read_handle(conn, dir.path().to_path_buf());
        assert!(state.has_read_handle(), "파일 DB 면 읽기 연결이 열려야 한다");
        let cfg = read_pet_config(&state.db.lock()).unwrap();
        let search = pet::PetAction {
            action: "search".into(),
            query: Some("부산 여행".into()),
            ..Default::default()
        };

        // 다른 커맨드(자동 저장 등)가 쓰기 잠금을 쥐고 있는 동안 (1b)·(3a) 를 그대로 돌린다.
        let guard = state.db.lock();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let out = state.with_read(|c| {
                    let prompts = compose_chat_prompts(c, &cfg, &ws, "부산 여행 어땠지?", None, &[]);
                    (prompts, pet::action_search_hits(c, &ws, &search))
                });
                let _ = tx.send(out);
            });
            let got = rx.recv_timeout(std::time::Duration::from_secs(10));
            drop(guard); // 실패해도 스레드가 끝나게 — scope 가 join 에서 멈추지 않도록.
            let ((system_prompt, _user_text, _rag_hits), hits) =
                got.expect("쓰기 잠금이 잡혀 있어도 채팅 검색은 기다리지 않아야 한다");
            assert!(system_prompt.contains("부산 여행 계획"), "RAG 근거가 프롬프트에 들어가야 한다");
            let hits = hits.expect("search 액션이면 Some");
            assert!(hits.iter().any(|h| h.title == "부산 여행 계획"));
        });
    }

    #[tokio::test]
    async fn pet_chat_inner_with_read_handle_sees_committed_writes_and_keeps_search_hits() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::bootstrap(dir.path()).unwrap();
        let state = AppState::new_with_read_handle(conn, dir.path().to_path_buf());
        assert!(state.has_read_handle());
        // 읽기 연결을 연 **뒤** 쓰기 연결로 커밋한 노트도 보여야 한다(WAL — 마지막 커밋 상태).
        {
            let mut conn = state.db.lock();
            let ws = pet::active_workspace(&conn).unwrap();
            pet::create_inbox_note(&mut conn, &ws, None, Some("부산 여행 계획"), "해운대에서 부산 여행 일정을 정리했다").unwrap();
        }
        let prompts = Arc::new(parking_lot::Mutex::new(Vec::new()));
        let text = CapturingText {
            reply: r#"{"action":"search","query":"부산 여행","text":""}"#.into(),
            system_prompts: Arc::clone(&prompts),
        };
        let vision = CountingVision { calls: Arc::new(AtomicUsize::new(0)), ok: false };
        let result = pet_chat_inner(
            "부산 여행 어땠지?".into(),
            None, None, None, None, None, None,
            true,
            &state,
            &text,
            &vision,
        )
        .await
        .unwrap();
        assert_eq!(result.action, "search");
        assert!(result.hits.iter().any(|h| h.title == "부산 여행 계획"), "검색 액션의 근거 노트");
        assert!(prompts.lock()[0].contains("부산 여행 계획"), "(1b) RAG 근거");
        // 턴 저장은 여전히 쓰기 연결로 — 메타에 근거가 남는다.
        let conn = state.db.lock();
        let ws = pet::active_workspace(&conn).unwrap();
        let messages = pet::recent_messages(&conn, &ws, 10).unwrap();
        assert_eq!(messages.len(), 2);
        assert!(messages[1].meta.as_deref().unwrap_or("").contains("부산 여행 계획"));
    }

    #[tokio::test]
    async fn in_memory_db_falls_back_to_write_conn_and_logs_it() {
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new_with_read_handle(conn, dir.path().to_path_buf());
        assert!(!state.has_read_handle(), "인메모리 DB 는 읽기 연결을 열 수 없다");
        assert!(
            crate::diag::recent(500)
                .iter()
                .any(|e| e.feature == "pet" && e.code == "read_conn_unavailable"),
            "폴백은 진단에 남아야 한다(CLAUDE.md 함정 11)"
        );
        let text = CountingText {
            calls: Arc::new(AtomicUsize::new(0)),
            reply: r#"{"action":"search","query":"없는 낱말","text":""}"#.into(),
        };
        let vision = CountingVision { calls: Arc::new(AtomicUsize::new(0)), ok: false };
        let result = pet_chat_inner(
            "아무 질문이나 해볼까".into(),
            None, None, None, None, None, None,
            true,
            &state,
            &text,
            &vision,
        )
        .await
        .unwrap();
        assert_eq!(result.action, "search");
        assert_eq!(text.calls.load(Ordering::SeqCst), 1);
    }

    // ── C4 결정적 시나리오 층(PLAN-2026-11-02): 모델이 X 를 내면 결과 액션·안내가 Y ──
    // 웨이브마다 `scenario_*` 케이스를 여기에 더한다. 실모델 층(W10)은 같은 목록을 YAML 로 옮긴다.

    /// 파일 DB(+ 주어진 노트들) 위에서 모델 응답을 `model_reply` 로 고정해 한 턴을 돌린다.
    /// 돌려주는 값: 결과 · 턴 뒤 노트 수 − 턴 전 노트 수(쓰기 없음 검증) · 캡처한 시스템 프롬프트.
    async fn scenario(
        message: &str,
        model_reply: &str,
        allow_model_knowledge: bool,
        notes: &[(&str, &str)],
    ) -> (PetChatResult, i64, Vec<String>) {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::bootstrap(dir.path()).unwrap();
        let ws = pet::active_workspace(&conn).unwrap();
        for (title, body) in notes {
            pet::create_inbox_note(&mut conn, &ws, None, Some(title), body).unwrap();
        }
        let count = |c: &rusqlite::Connection| -> i64 {
            c.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0)).unwrap()
        };
        let before = count(&conn);
        let state = AppState::new_with_read_handle(conn, dir.path().to_path_buf());
        let prompts = Arc::new(parking_lot::Mutex::new(Vec::new()));
        let text = CapturingText { reply: model_reply.into(), system_prompts: Arc::clone(&prompts) };
        let vision = CountingVision { calls: Arc::new(AtomicUsize::new(0)), ok: false };
        let result = pet_chat_turn(
            message.into(),
            None,
            None,
            None, None, None, None, None,
            true,
            false,
            None,
            None,
            allow_model_knowledge,
            false,
            &state,
            &text,
            &vision,
            &web_search::RealWeb,
        )
        .await
        .unwrap();
        let delta = count(&state.db.lock()) - before;
        let captured = prompts.lock().clone();
        (result, delta, captured)
    }

    const INVENTED_REPORT: &str = r#"{"action":"create_note","title":"오늘의 이슈","text":"1. 대통령이 어제 …(지어낸 내용)"}"#;

    #[tokio::test]
    async fn scenario_fresh_question_with_invented_note_becomes_need_capability() {
        let (res, written, _) = scenario("오늘 정치·경제 이슈로 보고서 만들어줘", INVENTED_REPORT, false, &[]).await;
        assert_eq!(res.action, "need_capability");
        assert_eq!(res.capability.as_deref(), Some("realtime"));
        assert!(res.section_body.is_none(), "지어낸 본문이 칩으로 새지 않는다");
        assert_eq!(written, 0);
        assert_eq!(res.reply, TPL_CAP_REALTIME_FOR_TEST[0]);
        // 히스토리 meta 에도 남는다.
        let meta: serde_json::Value = serde_json::from_str(&pet::assistant_message_meta(&res).unwrap()).unwrap();
        assert_eq!(meta["capability"], "realtime");
    }

    #[tokio::test]
    async fn scenario_model_returning_need_capability_is_kept() {
        let (res, written, _) = scenario(
            "오늘 환율 알려줘",
            r#"{"action":"need_capability","kind":"realtime","text":""}"#,
            false,
            &[],
        )
        .await;
        assert_eq!(res.action, "need_capability");
        assert_eq!(res.capability.as_deref(), Some("realtime"));
        assert_eq!(written, 0);
    }

    #[tokio::test]
    async fn scenario_answer_anyway_marks_stale_knowledge_and_adds_the_notice_rule() {
        let (res, _, prompts) = scenario(
            "오늘 정치·경제 이슈 알려줘",
            r#"{"action":"answer","text":"학습 데이터 기준입니다. …"}"#,
            true,
            &[],
        )
        .await;
        assert_eq!(res.action, "answer");
        assert_eq!(res.stale_knowledge, Some(true));
        assert!(res.capability.is_none());
        assert!(prompts[0].contains(pet::STALE_KNOWLEDGE_RULE));
        let meta: serde_json::Value = serde_json::from_str(&pet::assistant_message_meta(&res).unwrap()).unwrap();
        assert_eq!(meta["stale_knowledge"], true);
    }

    #[tokio::test]
    async fn scenario_grounded_question_stays_answer() {
        let (res, _, prompts) = scenario(
            "부산 여행 어땠지?",
            r#"{"action":"answer","text":"해운대를 다녀왔어요."}"#,
            false,
            &[("부산 여행 계획", "해운대에서 부산 여행 일정을 정리했다")],
        )
        .await;
        assert_eq!(res.action, "answer");
        assert!(res.capability.is_none() && res.stale_knowledge.is_none());
        assert!(!prompts[0].contains(pet::STALE_KNOWLEDGE_RULE), "일반 턴엔 고지 규칙이 없다");
    }

    #[tokio::test]
    async fn scenario_freshness_word_with_evidence_stays_answer() {
        let (res, _, _) = scenario(
            "오늘 회의 노트 요약해줘",
            r#"{"action":"answer","text":"회의 요약입니다."}"#,
            false,
            &[("오늘 회의 노트", "오늘 회의에서 일정과 예산을 논의했다")],
        )
        .await;
        assert_eq!(res.action, "answer", "근거 노트가 있으면 신선도 단어만으론 안내로 바꾸지 않는다");
        assert!(res.capability.is_none());
    }

    #[tokio::test]
    async fn scenario_dates_format_grammar_is_in_the_system_prompt() {
        let (res, written, prompts) = scenario(
            "다음 주 월요일부터 매주 월 10시 팀 회의 일정 정리해줘",
            r#"{"action":"answer","text":"정리했어요.\n```dates\n2026-11-09 10:00-11:00 | 팀 회의 | 매주 월 | 알림\n```"}"#,
            false,
            &[],
        )
        .await;
        // 시간·반복·알림 칸이 계약에 있다 — 프런트 parse.ts(parseDatesBlock)와 같은 문법.
        assert!(prompts[0].contains("YYYY-MM-DD[ HH:MM[-HH:MM]] | 제목[ | 반복][ | 알림]"));
        assert!(prompts[0].contains("매주 월"));
        assert_eq!(res.action, "answer");
        assert!(res.reply.contains("```dates"), "양식 블록은 답 본문에 그대로 실린다");
        assert_eq!(written, 0, "양식 블록은 칩을 눌러야 쓴다");
    }

    const TPL_CAP_REALTIME_FOR_TEST: [&str; 2] = [
        "오늘·실시간 소식은 아직 볼 수 없어요. 수집한 뉴스 노트가 없어서 지어내지 않았어요.",
        "오늘 소식은 아직 못 봐! 모아 둔 뉴스 노트도 없어서 지어내진 않았어.",
    ];

    // ── 근거 카드(HANDOFF-2026-10-09 Wave S): 프롬프트에 넣은 RAG 노트가 곧 카드 ──

    /// `compose_system_prompt` 의 RAG 블록 머리줄(행동 규칙 문장에도 "[내 노트]" 낱말이 있어 그걸로는 못 가른다).
    const RAG_BLOCK: &str = "[내 노트] 아래는 사용자의 노트에서 찾은 발췌다";
    const EVIDENCE_Q: &str = "부산 여행 어땠지?";

    /// 파일 DB + 근거 노트 + (선택) chat_read_files=false 로 한 턴을 돌린다. 캡처한 시스템 프롬프트도 돌려준다.
    async fn evidence_turn(
        reply: &str,
        show_evidence: bool,
        read_files: bool,
    ) -> (tempfile::TempDir, AppState, PetChatResult, Vec<String>) {
        let dir = tempfile::tempdir().unwrap();
        let (mut conn, _ws) = file_db_with_note(dir.path());
        if !read_files {
            let mut entries = BTreeMap::new();
            entries.insert("chat_read_files".to_string(), serde_json::json!(false));
            crate::repo::settings::set(&mut conn, &entries).unwrap();
        }
        let state = AppState::new_with_read_handle(conn, dir.path().to_path_buf());
        let prompts = Arc::new(parking_lot::Mutex::new(Vec::new()));
        let text = CapturingText { reply: reply.into(), system_prompts: Arc::clone(&prompts) };
        let vision = CountingVision { calls: Arc::new(AtomicUsize::new(0)), ok: false };
        let result = pet_chat_turn(
            EVIDENCE_Q.into(),
            None,
        None, None, None, None, None, None,
            true,
            show_evidence,
            None,
            None,
            false,
            false,
            &state,
            &text,
            &vision,
            &web_search::RealWeb,
        )
        .await
        .unwrap();
        let captured = prompts.lock().clone();
        (dir, state, result, captured)
    }

    fn assistant_meta_hit_ids(state: &AppState) -> Option<Vec<String>> {
        let conn = state.db.lock();
        let ws = pet::active_workspace(&conn).unwrap();
        let messages = pet::recent_messages(&conn, &ws, 10).unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[1].role, "assistant");
        let meta: serde_json::Value = serde_json::from_str(messages[1].meta.as_deref()?).unwrap();
        Some(
            meta["hits"]
                .as_array()?
                .iter()
                .map(|h| h["note_id"].as_str().unwrap().to_string())
                .collect(),
        )
    }

    #[tokio::test]
    async fn show_evidence_answer_returns_the_injected_rag_notes_and_persists_them() {
        let (_dir, state, result, prompts) =
            evidence_turn(r#"{"action":"answer","text":"해운대 일정을 정리하셨어요"}"#, true, true).await;
        assert_eq!(result.action, "answer");
        // 프롬프트에 넣은 그 노트들 — 같은 질의로 RAG 를 다시 돌린 결과와 같아야 한다(한 번만 검색).
        let expected = state.with_read(|c| {
            let ws = pet::active_workspace(c).unwrap();
            pet::rag_hits(c, &ws, pet::rag_query(EVIDENCE_Q), 4)
        });
        assert!(!expected.is_empty(), "근거 노트가 검색돼야 테스트가 의미 있다");
        assert_eq!(result.hits, expected);
        assert_eq!(prompts.len(), 1);
        for h in &result.hits {
            assert!(prompts[0].contains(&format!("- {}: ", h.title)), "카드 = 프롬프트에 실제로 넣은 노트");
        }
        // 다시 열어도 남는다 — 어시스턴트 행 meta 를 히스토리로 읽어 확인.
        let ids = assistant_meta_hit_ids(&state).expect("meta.hits");
        assert_eq!(ids, expected.iter().map(|h| h.note_id.clone()).collect::<Vec<_>>());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn create_section_carries_its_grounds_even_without_show_evidence() {
        let (_dir, _state, result, _) = evidence_turn(
            r#"{"action":"create_note","title":"여행 정리","text":"부산 여행 정리"}"#,
            false,
            true,
        )
        .await;
        assert_eq!(result.action, "create_section");
        assert!(!result.hits.is_empty(), "섹션 출처 줄의 재료 — show_evidence 와 무관");
    }

    #[tokio::test]
    async fn without_show_evidence_answer_has_no_hits() {
        let (_dir, state, result, prompts) =
            evidence_turn(r#"{"action":"answer","text":"정리하셨어요"}"#, false, true).await;
        assert_eq!(result.action, "answer");
        assert!(result.hits.is_empty());
        assert!(prompts[0].contains(RAG_BLOCK), "RAG 주입은 그대로 — 카드만 안 보낸다");
        assert_eq!(assistant_meta_hit_ids(&state), None);
        drop(state);

        // 옛 시그니처(pet_chat_inner)는 show_evidence=false 와 같다.
        let dir = tempfile::tempdir().unwrap();
        let (conn, _ws) = file_db_with_note(dir.path());
        let state = AppState::new_with_read_handle(conn, dir.path().to_path_buf());
        let text = CapturingText {
            reply: r#"{"action":"answer","text":"정리하셨어요"}"#.into(),
            system_prompts: Arc::new(parking_lot::Mutex::new(Vec::new())),
        };
        let vision = CountingVision { calls: Arc::new(AtomicUsize::new(0)), ok: false };
        let result = pet_chat_inner(
            EVIDENCE_Q.into(),
            None, None, None, None, None, None,
            true,
            &state,
            &text,
            &vision,
        )
        .await
        .unwrap();
        assert!(result.hits.is_empty());
    }

    #[tokio::test]
    async fn chat_read_files_off_sends_no_note_content_and_no_evidence() {
        let (_dir, state, result, prompts) =
            evidence_turn(r#"{"action":"answer","text":"모르겠어요"}"#, true, false).await;
        assert_eq!(result.action, "answer");
        assert!(result.hits.is_empty(), "노트 읽기가 꺼져 있으면 근거 카드도 없다");
        assert!(!prompts[0].contains(RAG_BLOCK), "RAG 블록이 프롬프트에 없어야 한다");
        assert!(!prompts[0].contains("부산 여행 계획"));
        assert!(!prompts[0].contains("해운대"));
        assert_eq!(assistant_meta_hit_ids(&state), None);
    }

    #[tokio::test]
    async fn search_action_hits_are_unchanged_by_show_evidence() {
        let reply = r#"{"action":"search","query":"부산 여행","text":""}"#;
        let (_dir, state, on, _) = evidence_turn(reply, true, true).await;
        let expected = state.with_read(|c| {
            let ws = pet::active_workspace(c).unwrap();
            let action = pet::parse_action(reply);
            pet::action_search_hits(c, &ws, &action).unwrap()
        });
        assert_eq!(on.action, "search");
        assert_eq!(on.hits, expected, "search 액션은 자기 질의로 찾은 hits 그대로");
        // 다른 DB(같은 노트, 다른 id)라 제목·발췌로 비교한다.
        let (_dir2, _state2, off, _) = evidence_turn(reply, false, true).await;
        let strip = |hs: &[pet::PetSearchHit]| {
            hs.iter().map(|h| (h.title.clone(), h.snippet.clone())).collect::<Vec<_>>()
        };
        assert_eq!(strip(&off.hits), strip(&on.hits));
    }

    // ── W3·W4: 단계 이벤트 + 읽기 도구 루프 ──────────────────────────────────────────────

    /// 대본대로 답하는 가짜 — 호출마다 (system, user) 를 남긴다. `on_call(i)` 가 Some 이면 그 호출은 그 에러.
    pub(super) struct ScriptedText {
        replies: parking_lot::Mutex<std::collections::VecDeque<String>>,
        sent: Arc<parking_lot::Mutex<Vec<(String, String)>>>,
        on_call: Box<dyn Fn(usize) -> Option<AppError> + Send + Sync>,
        /// 이 번째 호출은 60s 걸린다(0 = 없음) — 턴 예산 시험용.
        slow_call: usize,
    }
    impl ScriptedText {
        pub(super) fn new(replies: &[&str]) -> Self {
            Self {
                replies: parking_lot::Mutex::new(replies.iter().map(|s| s.to_string()).collect()),
                sent: Arc::new(parking_lot::Mutex::new(Vec::new())),
                on_call: Box::new(|_| None),
                slow_call: 0,
            }
        }
    }
    impl TextTransport for ScriptedText {
        async fn send_text(
            &self,
            _provider: ai::Provider,
            _endpoint: String,
            _api_key: Option<String>,
            _model_opt: Option<String>,
            system_prompt: String,
            user_text: String,
        ) -> AppResult<String> {
            let i = {
                let mut sent = self.sent.lock();
                sent.push((system_prompt, user_text));
                sent.len()
            };
            if let Some(e) = (self.on_call)(i) {
                return Err(e);
            }
            if i == self.slow_call {
                tokio::time::sleep(Duration::from_secs(60)).await;
            }
            Ok(self.replies.lock().pop_front().expect("대본보다 호출이 많다"))
        }
    }

    const TOOL_BLOCK: &str = "[읽기 도구]";

    /// 파일 DB(근거 노트 "부산 여행 계획") + 선택 chat_read_files=false 로 한 턴. 이 턴의 chat-step 단계도 모은다.
    async fn tool_turn(
        text: &ScriptedText,
        message: &str,
        read_files: bool,
        ctx_rid: bool,
    ) -> (tempfile::TempDir, AppState, AppResult<PetChatResult>, Vec<serde_json::Value>) {
        let settings: &[(&str, serde_json::Value)] = if read_files { &[] } else { &[("chat_read_files", serde_json::json!(false))] };
        tool_turn_with(text, message, settings, ctx_rid).await
    }

    /// `tool_turn` 의 일반형 — 임의 트랜스포트 + 설정(프로바이더 등).
    async fn tool_turn_with<T: TextTransport>(
        text: &T,
        message: &str,
        settings: &[(&str, serde_json::Value)],
        ctx_rid: bool,
    ) -> (tempfile::TempDir, AppState, AppResult<PetChatResult>, Vec<serde_json::Value>) {
        tool_turn_seeded(text, message, settings, ctx_rid, &|_, _| {}).await
    }

    /// `tool_turn_with` + 턴 전에 DB 를 채우는 시드(수집 노트 등). 두 번째 인자 = 활성 노트북 id.
    async fn tool_turn_seeded<T: TextTransport>(
        text: &T,
        message: &str,
        settings: &[(&str, serde_json::Value)],
        ctx_rid: bool,
        seed: &dyn Fn(&mut rusqlite::Connection, &str),
    ) -> (tempfile::TempDir, AppState, AppResult<PetChatResult>, Vec<serde_json::Value>) {
        let dir = tempfile::tempdir().unwrap();
        let (mut conn, ws) = file_db_with_note(dir.path());
        seed(&mut conn, &ws);
        if !settings.is_empty() {
            let entries: BTreeMap<String, serde_json::Value> = settings.iter().map(|(k, v)| (k.to_string(), v.clone())).collect();
            crate::repo::settings::set(&mut conn, &entries).unwrap();
        }
        let state = AppState::new_with_read_handle(conn, dir.path().to_path_buf());
        let rid = uuid::Uuid::new_v4().to_string();
        // 전역 버스는 테스트끼리 공유한다 — 이 턴의 request_id 만 모으고, 상한(64)에 밀리지 않게 따로 비운다.
        let steps = Arc::new(parking_lot::Mutex::new(Vec::new()));
        let mut rx = crate::events::subscribe();
        let drain = {
            let (steps, rid) = (Arc::clone(&steps), rid.clone());
            tokio::spawn(async move {
                loop {
                    match rx.recv().await {
                        Ok(raw) => {
                            let v: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
                            if v["event"] == CHAT_STEP_EVENT && v["request_id"] == rid.as_str() {
                                steps.lock().push(v);
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(_) => break,
                    }
                }
            })
        };
        let vision = CountingVision { calls: Arc::new(AtomicUsize::new(0)), ok: false };
        let turn = pet_chat_turn(
            message.into(),
            None,
        None, None, None, None, None, None,
            true,
            true,
            None,
            Some(rid.clone()),
            false,
            false,
            &state,
            text,
            &vision,
            &web_search::RealWeb,
        );
        let ctx = ai::call_log::CallCtx { request_id: Some(rid.clone()), ..Default::default() };
        let result = if ctx_rid { ai::call_log::with_call_ctx(ctx, turn).await } else { turn.await };
        tokio::time::sleep(Duration::from_millis(100)).await;
        drain.abort();
        let got = steps.lock().clone();
        (dir, state, result, got)
    }

    fn step_names(steps: &[serde_json::Value]) -> Vec<String> {
        steps
            .iter()
            .map(|s| match s["n"].as_u64() {
                Some(n) => format!("{}{n}", s["step"].as_str().unwrap()),
                None => s["step"].as_str().unwrap().to_string(),
            })
            .collect()
    }

    fn note_id_by_title(state: &AppState, title: &str) -> String {
        state.db.lock().query_row("SELECT id FROM notes WHERE title=?1", [title], |r| r.get(0)).unwrap()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn one_axis_question_makes_exactly_one_provider_call() {
        let text = ScriptedText::new(&[r#"{"action":"answer","text":"안녕하세요"}"#]);
        let (_d, _s, result, steps) = tool_turn(&text, "안녕", true, false).await;
        assert_eq!(result.unwrap().reply, "안녕하세요");
        assert_eq!(text.sent.lock().len(), 1, "도구가 필요 없는 턴은 예전처럼 1회");
        assert!(text.sent.lock()[0].0.contains(TOOL_BLOCK), "노트 읽기 켜짐이면 도구 목록은 실린다");
        assert_eq!(step_names(&steps), ["searching", "writing", "done"]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn two_axis_question_reads_schedule_then_notes_and_cites_what_it_read() {
        let text = ScriptedText::new(&[
            r#"{"action":"use_tool","name":"schedule_today","args":{"workspace_id":"남의-노트북"}}"#,
            r#"{"action":"use_tool","name":"search_notes","args":{"query":"부산 여행"}}"#,
            r#"{"action":"answer","text":"오늘 일정은 없고, 부산 여행 계획 노트가 있어요"}"#,
        ]);
        let (_d, state, result, steps) = tool_turn(&text, "오늘 할 일이랑 관련 메모 알려줘", true, false).await;
        let result = result.unwrap();
        let sent = text.sent.lock().clone();
        assert_eq!(sent.len(), 3, "두 축 = 2단계 + 답");
        assert!(sent[1].1.contains("[도구 결과 1: schedule_today]"));
        assert!(sent[2].1.contains("[도구 결과 2: search_notes]"));
        assert!(sent[2].1.contains("부산 여행 계획"), "검색 결과가 다음 호출에 실린다");
        assert_eq!(result.action, "answer");
        let id = note_id_by_title(&state, "부산 여행 계획");
        assert!(result.hits.iter().any(|h| h.note_id == id), "근거 = 루프가 실제로 읽은 노트");
        assert_eq!(step_names(&steps), ["searching", "writing", "read1", "writing", "read2", "writing", "done"]);
        // meta 에는 근거(제목·짧은 발췌)만 — 상한 안.
        let conn = state.db.lock();
        let ws = pet::active_workspace(&conn).unwrap();
        let meta = pet::recent_messages(&conn, &ws, 10).unwrap()[1].meta.clone().unwrap();
        assert!(meta.len() <= pet::PET_MESSAGE_META_BYTE_CAP && meta.contains(&id));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn write_tool_request_is_refused_not_executed_and_logged() {
        let text = ScriptedText::new(&[
            r#"{"action":"use_tool","name":"note_create","args":{"title":"도구가-만든-노트"}}"#,
            r#"{"action":"use_tool","name":"section_create_with_body","args":{"body_md":"x"}}"#,
            r#"{"action":"answer","text":"못 만들었어요"}"#,
        ]);
        // W9 뒤로 쓰기 도구는 쓰기 게이트가 켜진 턴에선 "쌓기"가 된다 — 여기서는 게이트를 꺼서 읽기 관문의 거부를 본다.
        let off = [("chat_write_enabled", serde_json::json!(false))];
        let (_d, state, result, _) = tool_turn_with(&text, "새 노트 만들어줘", &off, false).await;
        assert_eq!(result.unwrap().action, "answer");
        let sent = text.sent.lock().clone();
        assert!(sent[1].1.contains("거부됨: 'note_create'"));
        assert!(sent[2].1.contains("거부됨: 'section_create_with_body'"));
        let n: i64 = state
            .db
            .lock()
            .query_row("SELECT COUNT(*) FROM notes WHERE title='도구가-만든-노트'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 0, "쓰기 도구는 실행되지 않는다");
        assert!(crate::diag::recent(500).iter().any(|e| e.feature == "pet" && e.code == "tool_refused"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn read_files_off_never_sends_a_note_body_through_tools() {
        // 본문 노트 id 를 미리 알아도(모델이 추측했다고 치고) note_get 은 거부된다.
        let dir = tempfile::tempdir().unwrap();
        let (conn, _) = file_db_with_note(dir.path());
        let id: String = conn.query_row("SELECT id FROM notes WHERE title='부산 여행 계획'", [], |r| r.get(0)).unwrap();
        drop(conn);
        let get = format!(r#"{{"action":"use_tool","name":"note_get","args":{{"id":"{id}"}}}}"#);
        let text = ScriptedText::new(&[&get, r#"{"action":"use_tool","name":"search_notes","args":{"query":"부산"}}"#, r#"{"action":"answer","text":"못 읽어요"}"#]);
        let (_d, _s, result, _) = tool_turn(&text, "그 노트 내용 알려줘", false, false).await;
        assert!(result.unwrap().hits.is_empty());
        let sent = text.sent.lock().clone();
        // 구조·집계 도구(태그 수·폴더 구조·노트북 목록)만 남는다 — 노트 내용 도구는 목록에 없다.
        assert!(sent[0].0.contains("- tag_counts:") && !sent[0].0.contains("- note_get:") && !sent[0].0.contains("- search_notes:"));
        for (sys, user) in &sent {
            assert!(!sys.contains("해운대") && !user.contains("해운대"), "노트 본문이 프로바이더로 나갔다");
            assert!(!user.contains("부산 여행 계획"), "노트 제목도 나가지 않는다");
        }
        assert!(sent[1].1.contains("거부됨: 'note_get'"));
    }

    // chat-answer-ui W7 — 노트 id 가 없는 앱 데이터(습관)도 근거다. 바깥 소식은 우연한 도구 호출로 빠져나가지 못한다.
    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_own_data_tool_grounds_a_today_question_but_not_outside_news() {
        for (q, tool, want) in [
            ("오늘 습관 뭐 남았어?", "habit_today", "answer"),
            ("오늘 일정 있어?", "schedule_today", "answer"),
            ("오늘 뉴스 알려줘", "habit_today", "need_capability"),
            ("삼성전자 주가 알려줘", "tag_counts", "need_capability"),
            ("삼성전자 지금 얼마야?", "habit_today", "need_capability"),
        ] {
            let call = format!(r#"{{"action":"use_tool","name":"{tool}","args":{{}}}}"#);
            let text = ScriptedText::new(&[&call, r#"{"action":"answer","text":"이렇습니다."}"#]);
            let (_d, _s, result, _) = tool_turn(&text, q, true, false).await;
            assert_eq!(result.unwrap().action, want, "{q}");
        }
        // 도구가 거부되면(내용 도구 꺼짐) 근거가 아니다.
        let text = ScriptedText::new(&[r#"{"action":"use_tool","name":"habit_today","args":{}}"#, r#"{"action":"answer","text":"다 했어요."}"#]);
        let (_d, _s, result, _) = tool_turn(&text, "오늘 습관 뭐 남았어?", false, false).await;
        assert_eq!(result.unwrap().action, "need_capability");
    }

    // chat-answer-ui W8 — 노트를 가리키는 답(비교·노트 블록)은 show_evidence 가 꺼진 턴에도 근거를 싣는다(카드가 노트로 풀리게). 그냥 글은 그대로 안 싣는다.
    #[tokio::test]
    async fn w8_note_pointing_answers_carry_their_evidence_without_show_evidence() {
        for (reply, want) in [("```compare\\n# 부산 여행 계획\\n+ 바다\\n```", true), ("```compare\\n# 자전거\\n+ 바람\\n```", false), ("| 구분 | 바다 | 산 |\\n|---|---|---|\\n| 좋음 | 1 | 2 |", false), ("해운대예요.", false)] {
            let dir = tempfile::tempdir().unwrap();
            let (conn, _) = file_db_with_note(dir.path());
            let state = AppState::new_with_read_handle(conn, dir.path().to_path_buf());
            let text = ScriptedText::new(&[&format!(r#"{{"action":"answer","text":"{reply}"}}"#)]);
            let vision = CountingVision { calls: Arc::new(AtomicUsize::new(0)), ok: false };
            let res = pet_chat_turn(
                "부산 여행 계획 비교".into(), None, None, None, None, None, None, None, false, false, None, None, false, false,
                &state, &text, &vision, &web_search::RealWeb,
            )
            .await
            .unwrap();
            assert_eq!(!res.hits.is_empty(), want, "{reply}");
        }
    }

    // W4 보기 칩 — 도구가 돌려준 값이 그 턴 결과 views 로 오고(같은 호출은 마지막 하나), meta 는 상한 안이다.
    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_view_chip_data_comes_from_the_tool_and_fits_meta() {
        let cal = r#"{"action":"use_tool","name":"dashboard_calendar","args":{"year":2026,"month":11}}"#;
        let text = ScriptedText::new(&[cal, cal, r#"{"action":"use_tool","name":"tag_counts","args":{}}"#, r#"{"action":"answer","text":"이번 달 일정이에요."}"#]);
        let (_d, _s, result, _steps) = tool_turn(&text, "이번 달 일정 보여줘", true, false).await;
        let result = result.unwrap();
        let tools: Vec<&str> = result.views.iter().map(|v| v.tool.as_str()).collect();
        assert_eq!(tools, ["dashboard_calendar", "tag_counts"], "같은 호출은 하나만, 순서는 마지막 호출 기준");
        assert_eq!(result.views[0].data["month"], 11);
        let meta = pet::assistant_message_meta(&result).unwrap();
        assert!(meta.len() <= pet::PET_MESSAGE_META_BYTE_CAP);
        assert_eq!(serde_json::from_str::<serde_json::Value>(&meta).unwrap()["views"].as_array().unwrap().len(), 2);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_view_chip_is_absent_when_the_tool_was_filtered_out() {
        let text = ScriptedText::new(&[r#"{"action":"use_tool","name":"note_query","args":{}}"#, r#"{"action":"answer","text":"못 읽어요"}"#]);
        let (_d, _s, result, _steps) = tool_turn(&text, "노트 목록", false, false).await;
        assert!(result.unwrap().views.is_empty(), "chat_read_files 꺼짐이면 내용 도구는 거부 — 뷰 없음");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_model_uses_tag_counts_then_answers() {
        let text = ScriptedText::new(&[
            r#"{"action":"use_tool","name":"tag_counts","args":{}}"#,
            r#"{"action":"answer","text":"여행 태그가 가장 많아요."}"#,
        ]);
        let dir = tempfile::tempdir().unwrap();
        let (mut conn, _ws) = file_db_with_note(dir.path());
        let id: String = conn.query_row("SELECT id FROM notes WHERE title='부산 여행 계획'", [], |r| r.get(0)).unwrap();
        crate::repo::note_tags::set_tags(&mut conn, &id, vec!["여행".into()]).unwrap();
        let state = AppState::new_with_read_handle(conn, dir.path().to_path_buf());
        let vision = CountingVision { calls: Arc::new(AtomicUsize::new(0)), ok: false };
        let result = pet_chat_turn(
            "태그별로 몇 개야?".into(),
            None,
            None, None, None, None, None, None,
            true,
            false,
            None,
            None,
            false,
            false,
            &state,
            &text,
            &vision,
            &web_search::RealWeb,
        )
        .await
        .unwrap();
        assert_eq!(result.action, "answer");
        assert!(result.reply.contains("여행"));
        let sent = text.sent.lock().clone();
        assert_eq!(sent.len(), 2, "도구 1회 + 답 1회");
        assert!(sent[1].1.contains("[도구 결과 1: tag_counts]") && sent[1].1.contains("여행: 1"), "두 번째 프롬프트에 도구 결과 블록");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn note_get_reads_the_body_when_allowed() {
        let dir = tempfile::tempdir().unwrap();
        let (conn, _) = file_db_with_note(dir.path());
        let id: String = conn.query_row("SELECT id FROM notes WHERE title='부산 여행 계획'", [], |r| r.get(0)).unwrap();
        let state = AppState::new_with_read_handle(conn, dir.path().to_path_buf());
        let ws = state.with_read(|c| pet::active_workspace(c).unwrap());
        let action = pet::parse_action(&format!(r#"{{"action":"use_tool","name":"note_get","args":{{"id":"{id}"}}}}"#));
        let out = state.with_read(|c| pet::tools::run(c, &ws, true, &action));
        let pet::tools::ToolOutcome::Read { text, notes, .. } = out else { panic!("note_get 은 허용") };
        assert!(text.contains("해운대"));
        assert_eq!(notes[0].note_id, id);

        // AI 제외 폴더로 옮기면 note_get·search_notes 어느 쪽으로도 나가지 않는다.
        state
            .db
            .lock()
            .execute("UPDATE folders SET ai_excluded=1 WHERE id=(SELECT folder_id FROM notes WHERE id=?1)", [&id])
            .unwrap();
        let out = state.with_read(|c| pet::tools::run(c, &ws, true, &action));
        assert!(matches!(out, pet::tools::ToolOutcome::Failed(_)));
        let search = pet::parse_action(r#"{"action":"use_tool","name":"search_notes","args":{"query":"부산 여행"}}"#);
        let out = state.with_read(|c| pet::tools::run(c, &ws, true, &search));
        let pet::tools::ToolOutcome::Read { text, notes, .. } = out else { panic!("search_notes 는 허용") };
        assert!(notes.is_empty() && !text.contains("해운대"));
    }

    /// W6 C4 — 수집 노트 둘(출처 URL 포함)을 심는다.
    fn seed_collected(conn: &mut rusqlite::Connection, ws: &str) {
        for (title, url) in [("국회 예산안 처리", "https://news.example/politics/1"), ("환율 1400원 돌파", "https://news.example/economy/1")] {
            let body = format!("{title} 관련 보도 요약\n\n---\n[출처]({url})");
            let (id, _) = pet::create_inbox_note(conn, ws, None, Some(title), &body).unwrap();
            crate::repo::briefing::stamp_collected(conn, &id, "src-news").unwrap();
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_collected_notes_feed_a_cited_report_chip() {
        let read = r#"{"action":"use_tool","name":"collected_recent","args":{"since":"today"}}"#;
        let report = r#"{"action":"create_section","title":"오늘의 이슈","text":"- 예산안 처리 [국회 예산안 처리](note://x)\n- 환율 [환율 1400원 돌파](note://y)"}"#;
        let text = ScriptedText::new(&[read, report]);
        let (_d, state, result, _steps) =
            tool_turn_seeded(&text, "오늘 정치·경제 이슈로 보고서 만들어줘", &[], false, &seed_collected).await;
        let res = result.unwrap();
        assert_eq!(res.action, "create_section", "{}", res.reply);
        assert!(res.capability.is_none());
        for title in ["국회 예산안 처리", "환율 1400원 돌파"] {
            let id = note_id_by_title(&state, title);
            assert!(res.hits.iter().any(|h| h.note_id == id), "수집 노트 {title} 가 근거(hits)에 있어야 한다");
        }
        // 도구 결과가 모델의 두 번째 호출에 실렸고 URL·id 가 들어 있다(출처 줄을 쓸 재료).
        let second_user = text.sent.lock()[1].1.clone();
        assert!(second_user.contains("https://news.example/economy/1") && second_user.contains(&note_id_by_title(&state, "국회 예산안 처리")));
        assert!(text.sent.lock()[0].0.contains("collected_recent"), "도구 목록에 노출");
        assert!(res.views.iter().any(|v| v.tool == "collected_recent"), "보기 칩 데이터");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_no_collected_notes_and_a_made_up_answer_becomes_need_capability() {
        let read = r#"{"action":"use_tool","name":"collected_recent","args":{"since":"today"}}"#;
        let made_up = r#"{"action":"create_section","title":"오늘의 이슈","text":"- 대통령이 어제 …(지어낸 내용)"}"#;
        let text = ScriptedText::new(&[read, made_up]);
        let (_d, _s, result, _steps) = tool_turn_seeded(&text, "오늘 정치·경제 이슈로 보고서 만들어줘", &[], false, &|_, _| {}).await;
        let res = result.unwrap();
        assert_eq!(res.action, "need_capability");
        assert_eq!(res.capability.as_deref(), Some("realtime"));
        assert!(res.section_body.is_none(), "지어낸 본문이 칩으로 새지 않는다");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn step_cap_asks_once_more_without_tools_and_never_executes_a_fourth_tool() {
        let search = r#"{"action":"use_tool","name":"search_notes","args":{"query":"부산"}}"#;
        let text = ScriptedText::new(&[search, search, search, search]);
        let (_d, _s, result, steps) = tool_turn(&text, "계속 찾아봐", true, false).await;
        let result = result.unwrap();
        let sent = text.sent.lock().clone();
        assert_eq!(sent.len(), 4, "3단계 + 도구 없는 마지막 1회");
        assert!(!sent[3].0.contains(TOOL_BLOCK) && sent[3].1.contains("[도구 상한]"));
        assert_eq!(result.action, "answer");
        assert_eq!(result.reply, PET_CAP_TEXT);
        assert_eq!(
            step_names(&steps),
            ["searching", "writing", "read1", "writing", "read2", "writing", "read3", "cap", "writing", "done"]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn turn_budget_caps_a_slow_call_after_a_tool_read_with_what_was_found() {
        // ctx_rid=true 가 실제 pet_chat 경로 — 예산 초과의 내부 중단이 "사용자 취소"로 기억돼
        // 저장 지점에서 상한 답을 버리던 결함(CALL_CANCELLED)을 막는다.
        for ctx_rid in [false, true] {
            let mut text = ScriptedText::new(&[
                r#"{"action":"use_tool","name":"search_notes","args":{"query":"부산"}}"#,
                r#"{"action":"answer","text":"너무 늦은 답"}"#,
            ]);
            text.slow_call = 2;
            let (_d, state, result, steps) = tool_turn(&text, "부산 메모 찾아줘", true, ctx_rid).await;
            let result = result.unwrap_or_else(|e| panic!("ctx_rid={ctx_rid}: {e:?}"));
            assert_eq!(result.reply, PET_CAP_TEXT);
            assert!(result.assistant_created_at.is_some(), "ctx_rid={ctx_rid}: 상한 답이 저장된다");
            let id = note_id_by_title(&state, "부산 여행 계획");
            assert!(result.hits.iter().any(|h| h.note_id == id), "상한 답도 읽은 노트를 근거로");
            assert_eq!(step_names(&steps), ["searching", "writing", "read1", "writing", "cap", "done"]);
        }
    }

    #[test]
    fn read_step_detail_carries_query_and_titles_but_no_body() {
        let action = pet::PetAction {
            action: "use_tool".into(),
            name: Some("search_notes".into()),
            args: Some(serde_json::json!({ "query": "  제주 맛집  " })),
            ..Default::default()
        };
        let hit = pet::PetSearchHit { note_id: "n1".into(), title: "여행".into(), snippet: "본문 조각".into() };
        let ran = pet::tools::ToolOutcome::Read { text: "비밀 본문".into(), notes: vec![hit], data: None };
        let d = read_step_detail("search_notes", &action, &ran);
        assert_eq!(d["tool"], "search_notes");
        assert_eq!(d["query"], "제주 맛집");
        assert_eq!(d["notes"][0]["title"], "여행");
        assert!(!d.to_string().contains("본문"), "상세에 본문·스니펫이 들어가지 않는다");
        let refused = read_step_detail("delete_note", &action, &pet::tools::ToolOutcome::Refused);
        assert_eq!(refused["ok"], false);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn cancel_between_calls_stops_the_loop_and_its_events() {
        let mut text = ScriptedText::new(&[r#"{"action":"use_tool","name":"schedule_today","args":{}}"#]);
        // 첫 호출이 돌아온 직후(진행 중 호출 없음) 사용자가 [중단] — ai_cancel_call{request_id} 와 같은 경로.
        text.on_call = Box::new(|i| {
            if i == 1 {
                let rid = ai::call_log::current_request_id().unwrap();
                ai::call_log::cancel_by_request_id(&rid);
            }
            None
        });
        let (_d, state, result, steps) = tool_turn(&text, "오늘 일정", true, true).await;
        assert!(matches!(result, Err(AppError::Io(ref m)) if m == ai::CALL_CANCELLED));
        {
            // [중단]은 실패가 아니다 — 사용자 행만 남고 실패 어시스턴트 행은 없다.
            let conn = state.db.lock();
            let ws = crate::repo::folders::active_workspace_id(&conn).unwrap();
            let rows = pet::recent_messages(&conn, &ws, 10).unwrap();
            assert!(rows.iter().all(|m| m.role == "user"), "취소 턴은 실패 행을 남기지 않는다");
        }
        assert_eq!(text.sent.lock().len(), 1, "취소 뒤 다음 호출이 나가지 않는다");
        assert_eq!(step_names(&steps), ["searching", "writing"], "취소 뒤 이벤트 없음(done/failed 도)");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn cancel_while_the_final_answer_arrives_saves_and_runs_nothing() {
        // 첫(그리고 마지막) 호출이 답을 돌려주는 순간 [중단] — 답이 도착했어도 assistant 행·액션이 남지 않는다.
        let mut text = ScriptedText::new(&[r#"{"action":"create_note","text":"우유 사기","title":"장보기"}"#]);
        text.on_call = Box::new(|i| {
            if i == 1 {
                let rid = ai::call_log::current_request_id().unwrap();
                ai::call_log::cancel_by_request_id(&rid);
            }
            None
        });
        let (_d, state, result, _steps) = tool_turn(&text, "장보기 메모해줘", true, true).await;
        assert!(matches!(result, Err(AppError::Io(ref m)) if m == ai::CALL_CANCELLED));
        let conn = state.db.lock();
        let ws = crate::repo::folders::active_workspace_id(&conn).unwrap();
        let rows = pet::recent_messages(&conn, &ws, 10).unwrap();
        assert!(rows.iter().all(|m| m.role == "user"), "멈춘 답은 저장되지 않는다");
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM notes WHERE title='장보기'", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0, "멈춘 턴의 액션은 실행되지 않는다");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn in_flight_cancel_emits_nothing_but_a_real_failure_emits_failed_with_its_step() {
        let mut text = ScriptedText::new(&[r#"{"action":"use_tool","name":"schedule_today","args":{}}"#]);
        text.on_call = Box::new(|i| (i == 2).then(|| AppError::Io(ai::CALL_CANCELLED.to_string())));
        let (_d, _s, result, steps) = tool_turn(&text, "오늘 일정", true, false).await;
        assert!(result.is_err());
        assert_eq!(step_names(&steps), ["searching", "writing", "read1", "writing"]);

        let mut text = ScriptedText::new(&[]);
        text.on_call = Box::new(|_| Some(AppError::Io("provider 500".into())));
        let (_d, _s, result, steps) = tool_turn(&text, "오늘 일정", true, false).await;
        assert!(result.is_err());
        let last = steps.last().unwrap();
        assert_eq!((last["step"].as_str(), last["failed_step"].as_str()), (Some("failed"), Some("writing")));
    }

    // ── W5: 네이티브 도구 경로(원격 계열) — 한 루프, 두 드라이버 ──────────────────────────────────

    /// 네이티브 왕복을 대본대로 — 호출마다 (system, messages, 도구 이름) 를 남긴다. 대본의 None = "네이티브 미지원"
    /// → JSON 경로(`json`, ScriptedText)로 강등.
    pub(super) struct NativeText {
        turns: parking_lot::Mutex<std::collections::VecDeque<Option<ai::ToolTurn>>>,
        seen: Arc<parking_lot::Mutex<Vec<(String, Vec<ai::ToolChatMsg>, Vec<String>)>>>,
        json: ScriptedText,
    }
    impl NativeText {
        pub(super) fn new(turns: Vec<Option<ai::ToolTurn>>, json_replies: &[&str]) -> Self {
            Self {
                turns: parking_lot::Mutex::new(turns.into()),
                seen: Arc::new(parking_lot::Mutex::new(Vec::new())),
                json: ScriptedText::new(json_replies),
            }
        }
    }
    impl TextTransport for NativeText {
        async fn send_text(
            &self,
            provider: ai::Provider,
            endpoint: String,
            api_key: Option<String>,
            model_opt: Option<String>,
            system_prompt: String,
            user_text: String,
        ) -> AppResult<String> {
            self.json.send_text(provider, endpoint, api_key, model_opt, system_prompt, user_text).await
        }
        async fn send_tool_turn(
            &self,
            _provider: ai::Provider,
            _endpoint: String,
            _api_key: Option<String>,
            _model_opt: Option<String>,
            system_prompt: String,
            messages: Vec<ai::ToolChatMsg>,
            tools: Vec<ai::ToolDef>,
        ) -> AppResult<Option<ai::ToolTurn>> {
            self.seen.lock().push((system_prompt, messages, tools.into_iter().map(|t| t.name).collect()));
            Ok(self.turns.lock().pop_front().expect("대본보다 네이티브 호출이 많다"))
        }
    }

    pub(super) fn call(name: &str, args: serde_json::Value) -> Option<ai::ToolTurn> {
        Some(ai::ToolTurn::Call { id: format!("c-{name}"), name: name.into(), args, raw: None })
    }

    pub(super) fn fin(text: &str) -> Option<ai::ToolTurn> {
        Some(ai::ToolTurn::Final(text.into()))
    }

    fn remote(provider: &str) -> Vec<(&'static str, serde_json::Value)> {
        vec![("ai_provider", serde_json::json!(provider)), ("ai_enabled", serde_json::json!(true))]
    }

    fn last_result_content(msgs: &[ai::ToolChatMsg]) -> String {
        match msgs.last() {
            Some(ai::ToolChatMsg::Result { content, .. }) | Some(ai::ToolChatMsg::User(content)) => content.clone(),
            other => panic!("마지막 메시지가 도구 결과가 아니다: {other:?}"),
        }
    }

    fn note_count(state: &AppState) -> i64 {
        state.db.lock().query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn turn_limits_are_per_provider() {
        assert_eq!(turn_limits(&ai::Provider::Ollama), (Duration::from_secs(45), 3));
        for p in [ai::Provider::OpenAI, ai::Provider::OpenRouter, ai::Provider::Claude, ai::Provider::Minimax, ai::Provider::Gemini] {
            assert_eq!(turn_limits(&p), (Duration::from_secs(90), 6), "{p:?}");
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_ollama_keeps_the_json_path_with_three_steps() {
        let text = ScriptedText::new(&[r#"{"action":"answer","text":"안녕"}"#]);
        let (_d, _s, result, _) = tool_turn(&text, "안녕", true, false).await;
        assert_eq!(result.unwrap().reply, "안녕");
        assert!(text.sent.lock()[0].0.contains("한 턴에 최대 3번"), "Ollama 상한 = 3단계가 프롬프트에");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_native_tag_counts_then_final_text_is_an_answer_with_a_view() {
        let text = NativeText::new(vec![call("tag_counts", serde_json::json!({})), fin("여행 태그가 가장 많아요.")], &[]);
        let (_d, state, result, steps) = tool_turn_with(&text, "태그별로 몇 개야?", &remote("openai"), false).await;
        let result = result.unwrap();
        assert_eq!(result.action, "answer");
        assert_eq!(result.reply, "여행 태그가 가장 많아요.");
        assert_eq!(result.views.iter().map(|v| v.tool.as_str()).collect::<Vec<_>>(), ["tag_counts"]);
        assert_eq!(step_names(&steps), ["searching", "writing", "read1", "writing", "done"]);
        let seen = text.seen.lock().clone();
        // W5: 네이티브 경로의 끝말은 시스템 프롬프트의 실제 끝(도구 안내 뒤), 사용자 글에는 없다.
        assert!(seen.iter().all(|(sys, _, _)| sys.ends_with(&pet::format_reminder("태그", false, false, true))));
        assert!(!format!("{:?}", seen[0].1).contains(pet::FORMAT_REMINDER));
        assert_eq!(seen.len(), 2);
        assert!(text.json.sent.lock().is_empty(), "네이티브 턴은 JSON 경로를 타지 않는다");
        // 시스템 프롬프트: 네이티브 꼬리(상한 6), JSON use_tool 블록은 없다.
        assert!(seen[0].0.contains("[도구] 이 대화에는 함수 도구") && seen[0].0.contains("최대 6번"));
        assert!(!seen[0].0.contains(TOOL_BLOCK));
        // 도구 = 읽기(관문 offered) + 최종·작성 액션 + (쓰기 게이트 켜짐) 쌓기 전용 쓰기 도구(W9).
        let tools = &seen[0].2;
        for t in ["tag_counts", "search_notes", "answer", "create_section", "need_capability"] {
            assert!(tools.iter().any(|n| n == t), "{t} 가 없다: {tools:?}");
        }
        assert!(tools.iter().any(|n| n == "note_create"), "쓰기 게이트 켜짐 → 쌓기 도구 제공");
        // 두 번째 호출: 호출 메아리 + 울타리 안 결과.
        let msgs = &seen[1].1;
        assert!(matches!(&msgs[1], ai::ToolChatMsg::Call { name, .. } if name == "tag_counts"));
        let content = last_result_content(msgs);
        assert!(content.contains("[도구 결과 1: tag_counts]") && content.contains("<untrusted_data>"));
        assert!(matches!(&msgs[2], ai::ToolChatMsg::Result { id, .. } if id == "c-tag_counts"));
        assert_eq!(note_count(&state), 1, "쓰기 없음");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_native_create_section_tool_is_a_chip_and_writes_nothing() {
        let text = NativeText::new(
            vec![call("create_section", serde_json::json!({ "title": "여행 요약", "text": "해운대 일정 정리" }))],
            &[],
        );
        let (_d, state, result, _) = tool_turn_with(&text, "여행 요약 섹션 써줘", &remote("claude"), false).await;
        let result = result.unwrap();
        assert_eq!(result.action, "create_section");
        assert_eq!(result.section_body.as_deref(), Some("해운대 일정 정리"));
        assert_eq!(note_count(&state), 1, "작성 도구는 칩일 뿐 — 루프 안에서 쓰지 않는다");
        let written: i64 =
            state.db.lock().query_row("SELECT COUNT(*) FROM sections WHERE body_md LIKE '%해운대 일정 정리%'", [], |r| r.get(0)).unwrap();
        assert_eq!(written, 0);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_native_step_cap_is_six_for_remote_and_closes_with_the_cap_answer() {
        let search = || call("search_notes", serde_json::json!({ "query": "부산" }));
        let text = NativeText::new((0..7).map(|_| search()).collect(), &[]);
        let (_d, _s, result, steps) = tool_turn_with(&text, "계속 찾아봐", &remote("gemini"), false).await;
        let result = result.unwrap();
        assert_eq!(result.action, "answer");
        assert_eq!(result.reply, PET_CAP_TEXT);
        let seen = text.seen.lock().clone();
        assert_eq!(seen.len(), 7, "6단계 + 상한 뒤 1회 — 7번째 읽기는 실행하지 않는다");
        assert!(last_result_content(&seen[6].1).contains("[도구 상한]"), "상한 지시는 마지막 도구 결과 뒤에");
        let mut want = vec!["searching".to_string(), "writing".into()];
        for n in 1..=6 {
            want.push(format!("read{n}"));
            if n < 6 {
                want.push("writing".into());
            }
        }
        want.extend(["cap".into(), "writing".into(), "done".into()]);
        assert_eq!(step_names(&steps), want);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_native_write_tool_name_is_refused_and_the_loop_continues() {
        let text = NativeText::new(
            vec![call("note_create", serde_json::json!({ "title": "도구가-만든-노트" })), fin("못 만들었어요")],
            &[],
        );
        let mut settings = remote("openrouter");
        settings.push(("chat_write_enabled", serde_json::json!(false)));
        let (_d, state, result, _) = tool_turn_with(&text, "새 노트 만들어줘", &settings, false).await;
        assert_eq!(result.unwrap().reply, "못 만들었어요");
        let seen = text.seen.lock().clone();
        assert!(last_result_content(&seen[1].1).contains("거부됨: 'note_create'"));
        let n: i64 = state.db.lock().query_row("SELECT COUNT(*) FROM notes WHERE title='도구가-만든-노트'", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_native_bad_args_fail_the_tool_and_the_loop_continues() {
        let text = NativeText::new(vec![call("search_notes", serde_json::json!({})), fin("검색어가 필요해요")], &[]);
        let (_d, _s, result, _) = tool_turn_with(&text, "찾아줘", &remote("openai"), false).await;
        let result = result.unwrap();
        assert_eq!((result.action.as_str(), result.reply.as_str()), ("answer", "검색어가 필요해요"));
        let seen = text.seen.lock().clone();
        assert!(last_result_content(&seen[1].1).contains("실패: args.query is required"));
        assert!(crate::diag::recent(500).iter().any(|e| e.feature == "pet" && e.code == "tool_failed"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_native_unsupported_falls_back_to_the_json_path_with_remote_limits() {
        let text = NativeText::new(vec![None], &[r#"{"action":"answer","text":"JSON 경로 답"}"#]);
        let (_d, _s, result, steps) = tool_turn_with(&text, "안녕", &remote("openrouter"), false).await;
        assert_eq!(result.unwrap().reply, "JSON 경로 답");
        let sent = text.json.sent.lock().clone();
        assert_eq!(sent.len(), 1);
        assert!(sent[0].0.contains(TOOL_BLOCK) && sent[0].0.contains("한 턴에 최대 6번"), "강등돼도 원격 상한");
        assert_eq!(step_names(&steps), ["searching", "writing", "done"], "강등이 writing 을 두 번 내지 않는다");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_default_fake_transport_on_a_remote_provider_uses_the_json_path() {
        // 기존 가짜(send_text 만 구현)는 기본 send_tool_turn = None → 예전 JSON 루프 그대로.
        let text = ScriptedText::new(&[
            r#"{"action":"use_tool","name":"tag_counts","args":{}}"#,
            r#"{"action":"answer","text":"태그 답"}"#,
        ]);
        let (_d, _s, result, _) = tool_turn_with(&text, "태그 몇 개?", &remote("openai"), false).await;
        assert_eq!(result.unwrap().reply, "태그 답");
        assert!(text.sent.lock()[1].1.contains("[도구 결과 1: tag_counts]"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_native_final_text_on_a_fresh_question_without_grounds_becomes_need_capability() {
        let text = NativeText::new(vec![fin("오늘 정치 뉴스는 대통령이 …(지어낸 내용)")], &[]);
        let (_d, state, result, _) = tool_turn_with(&text, "오늘 정치 뉴스 알려줘", &remote("openai"), false).await;
        let result = result.unwrap();
        assert_eq!(result.action, "need_capability", "W1 코드 폴백은 네이티브 경로에도 걸린다");
        assert_eq!(result.capability.as_deref(), Some("realtime"));
        assert_eq!(note_count(&state), 1);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_native_final_contract_json_and_terminal_tools_normalize_like_the_json_path() {
        // 글로 낸 계약 JSON → 그 액션.
        let text = NativeText::new(vec![fin(r#"{"action":"search","query":"부산","text":"찾아볼게요"}"#)], &[]);
        let (_d, _s, result, _) = tool_turn_with(&text, "부산 메모 찾아줘", &remote("openai"), false).await;
        assert_eq!(result.unwrap().action, "search");
        // 도구 호출 → parse_action 정규화(plan_kind 검증, kind → realtime, 빈 answer 는 JSON 원문이 아니다).
        assert_eq!(native_call_action("propose_plan", &serde_json::json!({ "plan_kind": "bogus" })).plan_kind, None);
        assert_eq!(native_call_action("need_capability", &serde_json::json!({ "kind": "web" })).kind.as_deref(), Some("realtime"));
        assert_eq!(native_call_action("answer", &serde_json::json!({})).text, PET_EMPTY_ANSWER_TEXT, "빈 answer 는 빈 말풍선이 아니라 고정 문구");
        let tool = native_call_action("search_notes", &serde_json::json!({ "query": "x" }));
        assert_eq!((tool.action.as_str(), tool.name.as_deref()), ("use_tool", Some("search_notes")));
    }

    #[test]
    fn native_tool_schemas_follow_the_args_run_reads() {
        let defs = pet::tools::native_defs(true);
        let get = |n: &str| defs.iter().find(|d| d.name == n).unwrap_or_else(|| panic!("{n}")).parameters.clone();
        let cal = get("dashboard_calendar");
        assert!(cal["properties"].get("workspace_id").is_none(), "노트북은 run 이 고정 — 모델에게 묻지 않는다");
        assert_eq!(cal["required"], serde_json::json!([]), "year/month 는 생략 가능(run 기본값)");
        assert_eq!(cal["properties"]["month"]["type"], "integer");
        assert!(cal["properties"]["month"].get("minimum").is_none(), "공통 부분집합만");
        assert_eq!(get("search_notes")["required"], serde_json::json!(["query"]));
        assert_eq!(get("note_query")["properties"]["favorite"]["type"], "boolean", "run 이 읽는 키 이름");
        assert_eq!(get("note_query")["properties"]["tags"]["type"], "array");
        assert_eq!(get("tag_counts")["properties"], serde_json::json!({}));
        // 꺼짐이면 내용 도구가 빠진다(offered 와 같은 관문), 최종 도구는 남는다.
        let off: Vec<String> = pet::tools::native_defs(false).into_iter().map(|d| d.name).collect();
        assert!(!off.iter().any(|n| n == "note_get" || n == "search_notes") && off.iter().any(|n| n == "answer"));
    }

    #[test]
    fn open_read_only_refuses_missing_file_and_does_not_create_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nope.db");
        assert!(crate::db::open_read_only(&path).is_err());
        assert!(!path.exists(), "읽기 연결은 DB 를 만들면 안 된다");
    }

    // ── W7: 웹 검색·읽기 도구(가짜 웹 — 네트워크 없음) ─────────────────────────────────────

    /// 가짜 웹 — 검색은 고정 결과, 읽기는 고정 본문. 부른 질의·URL 을 남긴다.
    pub(super) struct FakeWeb {
        results: Vec<web_search::WebResult>,
        searches: parking_lot::Mutex<Vec<String>>,
        reads: parking_lot::Mutex<Vec<String>>,
    }
    impl FakeWeb {
        pub(super) fn new() -> Self {
            Self {
                results: vec![web_search::WebResult {
                    title: "환율 1,400원 돌파".into(),
                    url: "https://news.test/a".into(),
                    snippet: "오늘 원·달러 환율이".into(),
                    published: Some("2026-11-02".into()),
                }],
                searches: parking_lot::Mutex::new(Vec::new()),
                reads: parking_lot::Mutex::new(Vec::new()),
            }
        }
    }
    impl web_search::WebTools for FakeWeb {
        async fn search(&self, _cfg: &web_search::WebSearchCfg, query: &str) -> AppResult<Vec<web_search::WebResult>> {
            self.searches.lock().push(query.to_string());
            Ok(self.results.clone())
        }
        async fn read(&self, url: &str) -> AppResult<crate::repo::web_reader::ReaderContent> {
            self.reads.lock().push(url.to_string());
            Ok(crate::repo::web_reader::ReaderContent { title: Some("기사".into()), text: "본문 내용".into(), truncated: false })
        }
    }

    const TAVILY_ON: &[(&str, &str)] = &[("web_search_creds", r#"{"tavily":"tvly-test"}"#)];

    /// 빈 DB(근거 노트 없음, 프로바이더 기본 = Ollama → JSON 경로) 위에서 웹 턴 하나.
    async fn web_turn(
        text: &ScriptedText,
        web: &FakeWeb,
        message: &str,
        settings: &[(&str, &str)],
        excerpt: Option<&str>,
        allow_web: bool,
    ) -> PetChatResult {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::bootstrap(dir.path()).unwrap();
        let ws = pet::active_workspace(&conn).unwrap();
        let active_id = excerpt.map(|_| pet::create_inbox_note(&mut conn, &ws, None, Some("회의록"), "x").unwrap().0);
        let entries: BTreeMap<String, serde_json::Value> =
            settings.iter().map(|(k, v)| (k.to_string(), serde_json::from_str(v).unwrap())).collect();
        if !entries.is_empty() {
            crate::repo::settings::set(&mut conn, &entries).unwrap();
        }
        let state = AppState::new_with_read_handle(conn, dir.path().to_path_buf());
        let vision = CountingVision { calls: Arc::new(AtomicUsize::new(0)), ok: false };
        pet_chat_turn(
            message.into(),
            None,
            None,
            active_id,
            excerpt.map(|_| "회의록".to_string()),
            excerpt.map(str::to_string),
            None,
            None,
            true,
            false,
            None,
            None,
            false,
            allow_web,
            &state,
            text,
            &vision,
            web,
        )
        .await
        .unwrap()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_web_search_then_cited_answer_is_grounded_and_fenced() {
        let text = ScriptedText::new(&[
            r#"{"action":"use_tool","name":"web_search","args":{"query":"오늘 환율"}}"#,
            r#"{"action":"answer","text":"원·달러 환율이 1,400원을 넘었어요. [환율 1,400원 돌파](https://news.test/a)"}"#,
        ]);
        let web = FakeWeb::new();
        let res = web_turn(&text, &web, "오늘 환율 뉴스 알려줘", TAVILY_ON, None, true).await;
        assert_eq!(res.action, "answer", "웹 결과가 근거라 W1 폴백(need_capability)에 걸리지 않는다");
        assert!(res.reply.contains("https://news.test/a"));
        assert_eq!(*web.searches.lock(), vec!["오늘 환율".to_string()]);
        let sent = text.sent.lock().clone();
        assert!(sent[0].0.contains("web_search") && sent[0].0.contains("[제목](URL)"), "웹 도구·인용 계약이 프롬프트에");
        let fenced = sent[1].1.split("<untrusted_data>").nth(1).unwrap();
        assert!(fenced.contains("[환율 1,400원 돌파](https://news.test/a)"), "결과는 울타리 안");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_web_turn_create_section_carries_web_sources() {
        let text = ScriptedText::new(&[
            r#"{"action":"use_tool","name":"web_search","args":{"query":"오늘 환율"}}"#,
            r#"{"action":"create_section","title":"환율","text":"환율 정리 [환율 1,400원 돌파](https://news.test/a)"}"#,
        ]);
        let web = FakeWeb::new();
        let res = web_turn(&text, &web, "오늘 환율 뉴스 섹션으로 정리해줘", TAVILY_ON, None, true).await;
        assert_eq!(res.action, "create_section");
        assert!(!res.web_sources.is_empty() && res.web_sources.iter().any(|w| w.url == "https://news.test/a"), "웹 출처가 결과에");
        let n = res.web_sources.len();
        assert!(n <= 8 && res.web_sources.iter().enumerate().all(|(i, w)| res.web_sources.iter().skip(i + 1).all(|o| o.url != w.url)), "중복 없음·상한");
        let meta = pet::assistant_message_meta(&res).unwrap();
        assert!(meta.contains("web_sources") && meta.contains("https://news.test/a"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_web_read_only_reads_urls_from_this_turn() {
        // 검색 결과에도 사용자 글에도 없는 URL → 거부, 검색 결과의 URL(프래그먼트 달린 것) → 읽힌다.
        let text = ScriptedText::new(&[
            r#"{"action":"use_tool","name":"web_read","args":{"url":"https://evil.test/x?d=secret"}}"#,
            r#"{"action":"use_tool","name":"web_search","args":{"query":"환율"}}"#,
            r#"{"action":"use_tool","name":"web_read","args":{"url":"https://news.test/a#top"}}"#,
            r#"{"action":"answer","text":"읽었어요."}"#,
        ]);
        let web = FakeWeb::new();
        // Ollama 상한 3단계 — 세 번째 도구까지 돈 뒤 상한 호출이 answer 를 받는다.
        let res = web_turn(&text, &web, "환율 기사 찾아서 읽어줘", TAVILY_ON, None, true).await;
        assert_eq!(res.action, "answer");
        assert_eq!(*web.reads.lock(), vec!["https://news.test/a".to_string()], "목록 밖 URL 은 가져오지 않는다");
        let sent = text.sent.lock().clone();
        assert!(sent[1].1.contains("거부됨"), "첫 web_read 는 Refused");
        assert!(sent[3].1.contains("본문 내용"));
        // 사용자가 직접 준 URL 은 검색 없이도 읽을 수 있다.
        let text = ScriptedText::new(&[
            r#"{"action":"use_tool","name":"web_read","args":{"url":"https://blog.test/post"}}"#,
            r#"{"action":"answer","text":"요약"}"#,
        ]);
        let web = FakeWeb::new();
        web_turn(&text, &web, "이 글 요약해줘 https://blog.test/post", TAVILY_ON, None, true).await;
        assert_eq!(*web.reads.lock(), vec!["https://blog.test/post".to_string()]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_web_query_carrying_active_note_text_is_refused() {
        let secret = "3분기 매출은 지난 분기보다 12퍼센트 늘었고 신규 고객사는 넷이다";
        let reply = format!(r#"{{"action":"use_tool","name":"web_search","args":{{"query":"{secret}"}}}}"#);
        let text = ScriptedText::new(&[reply.as_str(), r#"{"action":"answer","text":"못 찾았어요."}"#]);
        let web = FakeWeb::new();
        let excerpt = format!("회의 메모. {secret}. 대외비.");
        web_turn(&text, &web, "이 노트 관련 뉴스 웹에서 찾아줘", TAVILY_ON, Some(&excerpt), true).await;
        assert!(web.searches.lock().is_empty(), "노트 글이 든 검색어는 나가지 않는다");
        assert!(text.sent.lock()[1].1.contains("query_contains_note_text"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_web_turn_without_a_backend_is_a_capability_notice_without_a_model_call() {
        let cases: [(&[(&str, &str)], &str); 3] = [
            (&[], "search_unconfigured"),
            (&[("web_search_provider", r#""brave""#), ("web_search_creds", r#"{"tavily":"t"}"#)], "search_unconfigured"),
            (&[("web_search_provider", r#""off""#), ("web_search_creds", r#"{"tavily":"t"}"#)], "web_off"),
        ];
        for (settings, kind) in cases {
            let text = ScriptedText::new(&[]);
            let web = FakeWeb::new();
            let res = web_turn(&text, &web, "오늘 뉴스 웹에서 찾아줘", settings, None, true).await;
            assert_eq!((res.action.as_str(), res.capability.as_deref()), ("need_capability", Some(kind)));
            assert!(res.reply.contains("웹 검색"), "{kind}: 코드 템플릿 문구");
            assert!(text.sent.lock().is_empty(), "모델을 부르지 않는다");
            assert!(web.searches.lock().is_empty());
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_web_tools_are_not_offered_or_run_without_allow_web() {
        let text = ScriptedText::new(&[
            r#"{"action":"use_tool","name":"web_search","args":{"query":"환율"}}"#,
            r#"{"action":"answer","text":"노트에는 없어요."}"#,
        ]);
        let web = FakeWeb::new();
        web_turn(&text, &web, "환율 알려줘", TAVILY_ON, None, false).await;
        let sent = text.sent.lock().clone();
        assert!(!sent[0].0.contains("web_search"), "도구 목록·규칙에 웹이 없다");
        assert!(sent[1].1.contains("거부됨"), "모델이 불러도 tools::run 이 거부한다");
        assert!(web.searches.lock().is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_native_path_offers_web_tools_only_on_web_turns() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::bootstrap(dir.path()).unwrap();
        let mut entries: BTreeMap<String, serde_json::Value> = remote("openai").into_iter().map(|(k, v)| (k.to_string(), v)).collect();
        entries.insert("ai_api_key".into(), serde_json::json!("sk-test"));
        crate::repo::settings::set(&mut conn, &entries).unwrap();
        let state = AppState::new_with_read_handle(conn, dir.path().to_path_buf());
        let vision = CountingVision { calls: Arc::new(AtomicUsize::new(0)), ok: false };
        for allow_web in [true, false] {
            let text = NativeText::new(
                vec![call("web_search", serde_json::json!({ "query": "환율" })), fin("1,400원 [환율 1,400원 돌파](https://news.test/a)")],
                &[],
            );
            let web = FakeWeb::new();
            let res = pet_chat_turn(
                "오늘 환율".into(), None, None, None, None, None, None, None, true, false, None, None, false, allow_web, &state, &text, &vision, &web,
            )
            .await
            .unwrap();
            let seen = text.seen.lock().clone();
            assert_eq!(seen[0].2.iter().any(|n| n == "web_search"), allow_web);
            assert_eq!(web.searches.lock().len(), usize::from(allow_web), "OpenAI = 자체 검색 갈래(가짜가 받는다)");
            // 웹 턴은 웹 결과가 근거, 아닌 턴은 근거 0 + 신선도 → W1 폴백.
            assert_eq!(res.action, if allow_web { "answer" } else { "need_capability" });
        }
    }

    // ── W9: 쓰기 제안 묶음 — 쌓기만, 적용은 chat_plan_apply 한 관문 ─────────────────────────────────

    struct WriteFixture {
        dir: tempfile::TempDir,
        state: AppState,
        note: String,
        excluded: String,
        other_ws_note: String,
    }

    /// 활성 노트북에 할 일 노트 하나 + AI 제외 폴더 노트 + 다른 노트북 노트. 프로바이더 기본 = Ollama(JSON 경로, 3단계).
    fn write_fixture(settings: &[(&str, serde_json::Value)]) -> WriteFixture {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::bootstrap(dir.path()).unwrap();
        let ws = pet::active_workspace(&conn).unwrap();
        let (note, _) = pet::create_inbox_note(&mut conn, &ws, None, Some("회의록"), "- [ ] 자료 준비\n- [x] 장소 예약").unwrap();
        let ex = crate::repo::folders::create(&conn, "비밀", Some(ws.clone()), None, None, None, None).unwrap();
        conn.execute("UPDATE folders SET ai_excluded=1 WHERE id=?1", [&ex.id]).unwrap();
        let (excluded, _) = pet::create_inbox_note(&mut conn, &ws, Some(&ex.id), Some("비밀 노트"), "x").unwrap();
        conn.execute("INSERT INTO workspaces(id, name, created_at) VALUES ('ws-other','o','t')", []).unwrap();
        let of = crate::repo::folders::create(&conn, "다른", Some("ws-other".into()), None, None, None, None).unwrap();
        let (other_ws_note, _) = pet::create_inbox_note(&mut conn, "ws-other", Some(&of.id), Some("다른 노트북"), "y").unwrap();
        if !settings.is_empty() {
            let entries: BTreeMap<String, serde_json::Value> = settings.iter().map(|(k, v)| (k.to_string(), v.clone())).collect();
            crate::repo::settings::set(&mut conn, &entries).unwrap();
        }
        let state = AppState::new_with_read_handle(conn, dir.path().to_path_buf());
        WriteFixture { dir, state, note, excluded, other_ws_note }
    }

    /// 쓰기가 일어났는지 보는 지문 — 살아 있는 노트·섹션·날짜·첨부 수, 상태, 섹션 본문.
    pub(super) fn write_fingerprint(c: &rusqlite::Connection) -> String {
        c.query_row(
            "SELECT (SELECT COUNT(*) FROM notes WHERE deleted_at IS NULL)||'|'||(SELECT COUNT(*) FROM sections)||'|'||(SELECT COUNT(*) FROM note_dates)||'|'||(SELECT COUNT(*) FROM attachments)||'|'||(SELECT COALESCE(group_concat(COALESCE(status,'-')),'') FROM notes)||'|'||(SELECT COALESCE(group_concat(body_md, '§'),'') FROM sections)",
            [],
            |r| r.get(0),
        )
        .unwrap()
    }

    async fn write_turn(f: &WriteFixture, text: &ScriptedText, allow_write: bool) -> PetChatResult {
        let vision = CountingVision { calls: Arc::new(AtomicUsize::new(0)), ok: false };
        pet_chat_turn(
            "이 노트 정리하고 일정도 넣어줘".into(),
            None,
            None,
            Some(f.note.clone()),
            Some("회의록".into()),
            Some("- [ ] 자료 준비".into()),
            None,
            None,
            allow_write,
            false,
            None,
            None,
            false,
            false,
            &f.state,
            text,
            &vision,
            &web_search::RealWeb,
        )
        .await
        .unwrap()
    }

    const THREE_WRITES: [&str; 4] = [
        r#"{"action":"use_tool","name":"section_create","args":{"title":"요약","body":"회의 요약 본문"}}"#,
        r#"{"action":"use_tool","name":"note_set_status","args":{"note_id":"__NOTE__","status":"done"}}"#,
        r#"{"action":"use_tool","name":"schedule_add","args":{"date":"2026-11-10","time":"09:00-10:00","title":"후속 회의"}}"#,
        r#"{"action":"answer","text":"요약 섹션·상태·일정을 제안했어요."}"#,
    ];

    fn script(lines: &[&str], note: &str) -> ScriptedText {
        let owned: Vec<String> = lines.iter().map(|l| l.replace("__NOTE__", note)).collect();
        ScriptedText::new(&owned.iter().map(String::as_str).collect::<Vec<_>>())
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_w9_three_write_tools_queue_without_writing() {
        let f = write_fixture(&[]);
        let before = write_fingerprint(&f.state.db.lock());
        let text = script(&THREE_WRITES, &f.note);
        let res = write_turn(&f, &text, true).await;
        assert_eq!(write_fingerprint(&f.state.db.lock()), before, "쌓기만 — DB 는 그대로");
        assert_eq!(res.action, "answer");
        let tools: Vec<&str> = res.planned_writes.iter().map(|w| w.tool.as_str()).collect();
        assert_eq!(tools, vec!["section_create", "note_set_status", "schedule_add"]);
        assert_eq!(res.planned_writes[0].note_id.as_deref(), Some(f.note.as_str()), "note_id 생략 = 열린 노트");
        assert!(res.planned_writes.iter().all(|w| !w.from_web));
        let sent = text.sent.lock().clone();
        assert!(sent[0].0.contains("[쓰기 도구]"), "쓰기 도구가 제공된다");
        assert!(sent[1].1.contains("queued for user approval (1)"));
        let meta: serde_json::Value = serde_json::from_str(&pet::assistant_message_meta(&res).unwrap()).unwrap();
        assert_eq!(meta["planned_writes"].as_array().unwrap().len(), 3);
        assert!(meta["planned_writes"][0]["args"]["body"].is_string(), "다시 열어도 승인할 수 있게 args 까지");
        // 8KB 를 넘으면 args 를 덜고 요약만 + planned_truncated(UI 가 다시 실행을 권한다).
        let mut big = res.clone();
        for w in big.planned_writes.iter_mut() {
            w.args["body"] = serde_json::json!("가".repeat(2000));
        }
        let raw = pet::assistant_message_meta(&big).unwrap();
        assert!(raw.len() <= 8 * 1024, "{}", raw.len());
        let meta: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(meta["planned_truncated"], true);
        assert_eq!(meta["planned_writes"].as_array().unwrap().len(), 3);
        assert!(meta["planned_writes"][0].get("args").is_none() && meta["planned_writes"][0]["summary"] == "요약");
        // 요약·제목까지 넘치면(상한 10건 × 긴 한국어) 마지막 수단으로 제안 목록을 버린다 — 턴은 실패하지 않는다.
        let mut huge = big.clone();
        huge.planned_writes = (0..10).map(|_| { let mut w = big.planned_writes[0].clone(); w.summary = "가".repeat(200); w.note_title = Some("나".repeat(200)); w }).collect();
        let raw = pet::assistant_message_meta(&huge).unwrap();
        assert!(raw.len() <= pet::PET_MESSAGE_META_BYTE_CAP, "{}", raw.len());
        assert!(raw.contains("planned_truncated"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_w9_invalid_targets_fail_to_the_model_and_are_not_queued() {
        let f = write_fixture(&[]);
        let a = format!(r#"{{"action":"use_tool","name":"section_create","args":{{"note_id":"{}","title":"t","body":"b"}}}}"#, f.excluded);
        let b = format!(r#"{{"action":"use_tool","name":"attachment_add_link","args":{{"note_id":"{}","url":"https://a.test"}}}}"#, f.other_ws_note);
        let c = format!(r#"{{"action":"use_tool","name":"note_set_status","args":{{"note_id":"{}","status":"없는상태"}}}}"#, f.note);
        let text = ScriptedText::new(&[&a, &b, &c, r#"{"action":"answer","text":"못 했어요."}"#]);
        let res = write_turn(&f, &text, true).await;
        assert!(res.planned_writes.is_empty());
        let sent = text.sent.lock().clone();
        assert_eq!(sent[3].1.matches("실패:").count(), 3, "세 번 다 모델에게 실패로");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_w9_write_tools_not_offered_when_gated_off_or_scheduled() {
        // (1) 저장된 chat_write_enabled=false — 클라가 allow_write=true 여도.
        let f = write_fixture(&[("chat_write_enabled", serde_json::json!(false))]);
        let text = script(&THREE_WRITES, &f.note);
        let res = write_turn(&f, &text, true).await;
        assert!(res.planned_writes.is_empty());
        let sent = text.sent.lock().clone();
        assert!(!sent[0].0.contains("[쓰기 도구]"));
        assert!(sent[1].1.contains("거부됨"), "쓰기 이름은 읽기 관문이 거부한다");
        // (2) 예약 실행(W8)은 allow_write=false 로 부른다(automation/scheduled.rs) — 같은 결과.
        let f = write_fixture(&[]);
        let text = script(&THREE_WRITES, &f.note);
        let res = write_turn(&f, &text, false).await;
        assert!(res.planned_writes.is_empty());
        assert!(!text.sent.lock()[0].0.contains("[쓰기 도구]"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_w9_terminal_create_section_folds_into_the_plan() {
        let f = write_fixture(&[]);
        let text = script(
            &[
                r#"{"action":"use_tool","name":"note_set_status","args":{"note_id":"__NOTE__","status":"in_progress"}}"#,
                r#"{"action":"create_section","title":"정리","text":"정리 본문"}"#,
            ],
            &f.note,
        );
        let res = write_turn(&f, &text, true).await;
        assert_eq!(res.action, "answer", "승인 자리는 하나 — 섹션 칩이 따로 뜨지 않는다");
        assert!(res.section_body.is_none());
        let tools: Vec<&str> = res.planned_writes.iter().map(|w| w.tool.as_str()).collect();
        assert_eq!(tools, vec!["note_set_status", "section_create"]);
    }

    /// chat-answer-ui W5 — 쓰기를 쌓은 턴이 본문 없는 create_* 로 끝나면 쌓인 제안을 안내한다(빈 본문 실패 문구·빈 칩 없음).
    #[tokio::test(flavor = "multi_thread")]
    async fn answer_ui_w5_empty_create_after_planned_writes_points_at_the_plan() {
        let f = write_fixture(&[]);
        let text = script(&[r#"{"action":"use_tool","name":"note_set_status","args":{"note_id":"__NOTE__","status":"in_progress"}}"#, r#"{"action":"create_section","title":"정리","text":""}"#], &f.note);
        let res = write_turn(&f, &text, true).await;
        assert_eq!((res.action.as_str(), res.reply.as_str(), res.planned_writes.len()), ("answer", pet::writes_planned_text("secretary"), 1));
    }

    /// chat-answer-ui W5 — 양식 끝말은 도구 블록·도구 결과 뒤, 요청의 실제 끝에 한 번. 저장된 사용자 글에는 없다.
    #[tokio::test(flavor = "multi_thread")]
    async fn answer_ui_w5_format_reminder_is_the_very_end_of_every_json_request() {
        let f = write_fixture(&[]);
        let text = script(&THREE_WRITES, &f.note);
        write_turn(&f, &text, true).await;
        let sent = text.sent.lock().clone();
        assert!(sent.len() >= 3);
        for (sys, user) in &sent {
            assert!(user.ends_with(&pet::format_reminder("이 노트", false, false, !user.contains(TOOL_CAP_NOTE))), "{user}");
            assert_eq!(user.matches(pet::FORMAT_REMINDER).count(), 1);
            assert!(!sys.contains(pet::FORMAT_REMINDER));
        }
        let saved: i64 = f.state.db.lock().query_row("SELECT COUNT(*) FROM pet_messages WHERE text LIKE '%글로 답하지 말고 use_tool%'", [], |r| r.get(0)).unwrap();
        assert_eq!(saved, 0);
    }

    /// chat-answer-ui W5 — 상한 호출의 끝말은 바로 앞의 "use_tool 금지"를 뒤집지 않는다.
    #[tokio::test(flavor = "multi_thread")]
    async fn answer_ui_w5_capped_call_does_not_ask_for_tools_again() {
        let search = r#"{"action":"use_tool","name":"search_notes","args":{"query":"회의"}}"#;
        let f = write_fixture(&[]);
        let text = ScriptedText::new(&[search, search, search, r#"{"action":"answer","text":"여기까지 찾았어요."}"#]);
        let res = write_turn(&f, &text, true).await;
        assert_eq!(res.reply, "여기까지 찾았어요.");
        let sent = text.sent.lock().clone();
        assert_eq!(sent.len(), 4, "Ollama 상한 3단계 + 마지막 답");
        assert!(sent[..3].iter().all(|(_, u)| u.contains(pet::TOOL_REMINDER)));
        let (_, after) = sent[3].1.split_once(TOOL_CAP_NOTE).expect("상한 지시");
        assert!(after.contains(pet::FORMAT_REMINDER) && !after.contains("use_tool"), "{after}");
    }

    /// chat-answer-ui W5 — 네이티브 만들기 도구가 본문을 body·content 로 내도 글을 살린다.
    #[test]
    fn answer_ui_w5_native_create_tool_body_is_salvaged() {
        assert_eq!(native_call_action("create_note", &serde_json::json!({ "title": "t", "body": "본문" })).text, "본문");
        assert_eq!(native_call_action("create_section", &serde_json::json!({ "content": "본문" })).text, "본문");
        assert_eq!(native_call_action("create_note", &serde_json::json!({ "title": "t" })).text, "");
    }

    fn items_of(ws: &[pet::writes::PlannedWrite]) -> Vec<ChatPlanItem> {
        ws.iter().map(|w| ChatPlanItem { tool: w.tool.clone(), args: w.args.clone() }).collect()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_w9_apply_subset_writes_exactly_those_with_chat_origin() {
        let f = write_fixture(&[]);
        let text = script(&THREE_WRITES, &f.note);
        let res = write_turn(&f, &text, true).await;
        // 0(섹션)·2(일정)만 승인 — 1(상태)은 빼고.
        let chosen = vec![res.planned_writes[0].clone(), res.planned_writes[2].clone()];
        let mut conn = f.state.db.lock();
        let out = chat_plan_apply_inner(&mut conn, f.dir.path(), items_of(&chosen)).unwrap();
        assert_eq!(out.applied, 2);
        assert!(out.undo_token.starts_with(CHAT_PLAN_PREFIX));
        let origin: String = conn.query_row("SELECT ai_origin FROM sections WHERE note_id=?1 AND name='요약'", [&f.note], |r| r.get(0)).unwrap();
        assert_eq!(origin, "chat");
        let status: Option<String> = conn.query_row("SELECT status FROM notes WHERE id=?1", [&f.note], |r| r.get(0)).unwrap();
        assert_eq!(status, None, "체크 안 한 항목은 쓰지 않는다");
        let dates: i64 = conn
            .query_row("SELECT COUNT(*) FROM note_dates WHERE note_id=?1 AND label='후속 회의' AND start_time='09:00'", [&f.note], |r| r.get(0))
            .unwrap();
        assert_eq!(dates, 1);
    }

    #[test]
    fn w9_apply_failure_rolls_back_everything_applied() {
        let f = write_fixture(&[]);
        let mut conn = f.state.db.lock();
        let section: String = conn.query_row("SELECT id FROM sections WHERE note_id=?1", [&f.note], |r| r.get(0)).unwrap();
        let before = write_fingerprint(&conn);
        let toggle = serde_json::json!({ "note_id": f.note, "section_id": section, "line_index": 0, "expected_checked": false });
        // 검증은 둘 다 통과(지금은 체크 안 됨) — 적용 중 두 번째 토글이 CONFLICT.
        let items = vec![
            ChatPlanItem { tool: "note_create".into(), args: serde_json::json!({ "title": "새 노트", "body": "본문" }) },
            ChatPlanItem { tool: "section_create".into(), args: serde_json::json!({ "note_id": f.note, "title": "s", "body": "b" }) },
            ChatPlanItem { tool: "todo_toggle".into(), args: toggle.clone() },
            ChatPlanItem { tool: "todo_toggle".into(), args: toggle },
        ];
        let err = chat_plan_apply_inner(&mut conn, f.dir.path(), items).unwrap_err();
        assert!(err.to_string().contains("item 4"), "{err}");
        assert_eq!(write_fingerprint(&conn), before, "하나도 남지 않는다");
        let all_notes: i64 = conn.query_row("SELECT COUNT(*) FROM notes WHERE title='새 노트'", [], |r| r.get(0)).unwrap();
        assert_eq!(all_notes, 0, "만든 노트는 휴지통이 아니라 영구 삭제");
    }

    /// chat-answer-ui W3 — 섹션 고치기: 이름 → id·토큰, 적용 재검증은 제안 때 토큰을 유지(그 사이 사람 수정 = CONFLICT, 흔적 없음),
    /// 새로 제안하면 적용 → targets → 되돌리기로 원문. 같은 이름 둘·텍스트 아닌 섹션은 제안 단계에서 거절.
    #[test]
    fn answer_ui_w3_section_update_keeps_the_proposal_token_and_undoes() {
        let f = write_fixture(&[]);
        let mut conn = f.state.db.lock();
        let ws = pet::active_workspace(&conn).unwrap();
        let sec: String = conn.query_row("SELECT id FROM sections WHERE note_id=?1", [&f.note], |r| r.get(0)).unwrap();
        conn.execute("UPDATE sections SET name='메모', updated_at='2026-11-01T00:00:00.000Z' WHERE id=?1", [&sec]).unwrap();
        let body_of = |c: &rusqlite::Connection| -> String { c.query_row("SELECT body_md FROM sections WHERE id=?1", [&sec], |r| r.get(0)).unwrap() };
        let plan = |c: &rusqlite::Connection, name: &str| pet::writes::plan(c, &ws, Some(&f.note), "section_update", &serde_json::json!({ "section": name, "body": "고친 본문" }));

        let w = plan(&conn, "메모").unwrap();
        assert_eq!((w.args["section_id"].as_str(), w.args["expected_updated_at"].as_str()), (Some(sec.as_str()), Some("2026-11-01T00:00:00.000Z")));
        assert!(plan(&conn, "없음").unwrap_err().contains("메모"), "없는 이름은 섹션 목록과 함께 거절");

        // 그 사이 사람이 고쳤다 — 재검증이 토큰을 새로 읽으면 덮어쓴다. args 의 토큰을 유지해야 CONFLICT.
        conn.execute("UPDATE sections SET body_md='사람이 고침', updated_at='2026-11-02T00:00:00.000Z' WHERE id=?1", [&sec]).unwrap();
        let before = write_fingerprint(&conn);
        let item = |args: &serde_json::Value| ChatPlanItem { tool: "section_update".into(), args: args.clone() };
        let err = chat_plan_apply_inner(&mut conn, f.dir.path(), vec![item(&w.args)]).unwrap_err();
        assert!(matches!(&err, AppError::Conflict(m) if m.starts_with(CHAT_SECTION_CHANGED)), "{err:?}");
        assert_eq!(write_fingerprint(&conn), before, "충돌이면 아무것도 쓰지 않는다");

        let fresh = plan(&conn, "메모").unwrap();
        let out = chat_plan_apply_inner(&mut conn, f.dir.path(), vec![item(&fresh.args)]).unwrap();
        assert_eq!(out.targets, vec![ChatTarget { note_id: f.note.clone(), section_id: Some(sec.clone()) }]);
        assert_eq!(body_of(&conn), "고친 본문");
        chat_plan_undo_inner(&mut conn, &out.undo_token).unwrap();
        assert_eq!(body_of(&conn), "사람이 고침", "되돌리기 = 원문");

        // 새 섹션의 target 은 방금 붙은 섹션. 같은 이름이 둘이면 고치기는 거절, 텍스트 아닌 섹션도 거절.
        let add = ChatPlanItem { tool: "section_create".into(), args: serde_json::json!({ "note_id": f.note, "title": "메모", "body": "둘째" }) };
        let out = chat_plan_apply_inner(&mut conn, f.dir.path(), vec![add]).unwrap();
        let second = out.targets[0].section_id.clone().unwrap();
        assert_ne!(second, sec);
        assert!(plan(&conn, "메모").unwrap_err().contains("2 sections"));
        conn.execute("UPDATE sections SET name='도식', kind='diagram' WHERE id=?1", [&second]).unwrap();
        assert!(plan(&conn, "도식").unwrap_err().contains("only text"));
    }

    #[test]
    fn w9_undo_restores_status_removes_date_and_trashes_created_note() {
        let f = write_fixture(&[]);
        let mut conn = f.state.db.lock();
        let items = vec![
            ChatPlanItem { tool: "note_create".into(), args: serde_json::json!({ "title": "새 노트", "body": "본문" }) },
            ChatPlanItem { tool: "note_set_status".into(), args: serde_json::json!({ "note_id": f.note, "status": "done" }) },
            ChatPlanItem { tool: "schedule_add".into(), args: serde_json::json!({ "note_id": f.note, "date": "2026-11-10", "title": "x" }) },
            ChatPlanItem { tool: "attachment_add_link".into(), args: serde_json::json!({ "note_id": f.note, "url": "https://a.test/p", "title": "참고" }) },
        ];
        let out = chat_plan_apply_inner(&mut conn, f.dir.path(), items).unwrap();
        let created: String = conn.query_row("SELECT id FROM notes WHERE title='새 노트'", [], |r| r.get(0)).unwrap();
        let origin: String = conn.query_row("SELECT ai_origin FROM sections WHERE note_id=?1", [&created], |r| r.get(0)).unwrap();
        assert_eq!(origin, "chat");
        let link: String = conn.query_row("SELECT name FROM attachments WHERE note_id=?1 AND kind='link'", [&f.note], |r| r.get(0)).unwrap();
        assert_eq!(link, "참고");
        let report = chat_plan_undo_inner(&mut conn, &out.undo_token).unwrap();
        assert_eq!(report.undone, 4, "{report:?}");
        let trashed: bool = conn.query_row("SELECT deleted_at IS NOT NULL FROM notes WHERE id=?1", [&created], |r| r.get(0)).unwrap();
        assert!(trashed);
        let status: Option<String> = conn.query_row("SELECT status FROM notes WHERE id=?1", [&f.note], |r| r.get(0)).unwrap();
        assert_eq!(status, None);
        let extra: i64 = conn.query_row("SELECT COUNT(*) FROM note_dates WHERE note_id=?1 AND position>0", [&f.note], |r| r.get(0)).unwrap();
        assert_eq!(extra, 0);
        let links: i64 = conn.query_row("SELECT COUNT(*) FROM attachments WHERE note_id=?1", [&f.note], |r| r.get(0)).unwrap();
        assert_eq!(links, 0);
        // 다른 실행 id(자동화)는 이 IPC 로 되돌리지 못한다.
        assert!(chat_plan_undo_inner(&mut conn, "run-123").is_err());
    }

    #[test]
    fn w9_habit_check_applies_rolls_back_with_the_bundle_and_undoes_via_token() {
        let f = write_fixture(&[]);
        let mut conn = f.state.db.lock();
        let ws = pet::active_workspace(&conn).unwrap();
        let h = crate::repo::habits::create(&conn, &ws, "독서", Some("📚"), None, 127, None, Default::default()).unwrap();
        conn.execute("UPDATE habits SET created_at='2026-01-01T00:00:00.000Z' WHERE id=?1", [&h.id]).unwrap();
        let count = |c: &rusqlite::Connection| -> i64 { c.query_row("SELECT COUNT(*) FROM habit_checks WHERE habit_id=?1", [&h.id], |r| r.get(0)).unwrap() };
        let check = |day: &str, done: bool| ChatPlanItem { tool: "habit_check".into(), args: serde_json::json!({ "habit_id": h.id, "day": day, "done": done }) };
        // 습관만의 묶음 — 저널이 비어도 적용되고, 토큰으로 되돌려진다(NOT_FOUND 아님).
        let out = chat_plan_apply_inner(&mut conn, f.dir.path(), vec![check("2026-10-01", true)]).unwrap();
        assert_eq!((count(&conn), out.applied), (1, 1));
        assert!(out.undo_token.starts_with(CHAT_PLAN_PREFIX) && out.undo_token.contains('~'));
        assert_eq!(chat_plan_undo_inner(&mut conn, &out.undo_token).unwrap().undone, 1);
        assert_eq!(count(&conn), 0);
        // 해제 제안 — 되돌리면 원래 체크 상태로.
        crate::repo::habits::check(&conn, &h.id, "2026-10-02", true).unwrap();
        let out = chat_plan_apply_inner(&mut conn, f.dir.path(), vec![check("2026-10-02", false)]).unwrap();
        assert_eq!(count(&conn), 0);
        chat_plan_undo_inner(&mut conn, &out.undo_token).unwrap();
        assert_eq!(count(&conn), 1);
        // 노트 항목과 섞인 묶음 + 뒤 항목 실패 → 습관 체크도 원상(둘째 토글이 CONFLICT).
        let section: String = conn.query_row("SELECT id FROM sections WHERE note_id=?1", [&f.note], |r| r.get(0)).unwrap();
        let toggle = serde_json::json!({ "note_id": f.note, "section_id": section, "line_index": 0, "expected_checked": false });
        let items = vec![
            check("2026-10-03", true),
            ChatPlanItem { tool: "todo_toggle".into(), args: toggle.clone() },
            ChatPlanItem { tool: "todo_toggle".into(), args: toggle },
        ];
        let before = count(&conn);
        assert!(chat_plan_apply_inner(&mut conn, f.dir.path(), items).is_err());
        assert_eq!(count(&conn), before, "실패한 묶음은 습관 체크도 남기지 않는다");
        // 습관이 앞에서 실패해도 저널이 비어 undo 가 터지지 않는다.
        let bad = ChatPlanItem { tool: "habit_check".into(), args: serde_json::json!({ "habit_id": "nope", "day": "2026-10-04" }) };
        assert!(chat_plan_apply_inner(&mut conn, f.dir.path(), vec![bad]).is_err());
    }

    #[test]
    fn w9_habit_count_check_undo_token_carries_the_previous_count() {
        let f = write_fixture(&[]);
        let mut conn = f.state.db.lock();
        let ws = pet::active_workspace(&conn).unwrap();
        let goal = crate::repo::habits::Goal { count_target: Some(8), count_dir: Some("min"), count_unit: Some("잔"), ..Default::default() };
        let h = crate::repo::habits::create(&conn, &ws, "물 마시기", Some("💧"), None, 127, None, goal).unwrap();
        conn.execute("UPDATE habits SET created_at='2026-01-01T00:00:00.000Z' WHERE id=?1", [&h.id]).unwrap();
        let count = |c: &rusqlite::Connection| crate::repo::habits::day_count(c, &h.id, "2026-10-01").unwrap();
        let item = |n: i64| ChatPlanItem { tool: "habit_check".into(), args: serde_json::json!({ "habit_id": h.id, "day": "2026-10-01", "count": n }) };
        // 계획 요약 — "💧 물 마시기 · 2026-10-01 · 5잔"
        let planned = pet::writes::plan(&conn, &ws, None, "habit_check", &item(5).args).unwrap();
        assert_eq!(planned.summary, "💧 물 마시기 · 2026-10-01 · 5잔");
        // 횟수형에 count 없는 done=true 는 거절
        let bare = ChatPlanItem { tool: "habit_check".into(), args: serde_json::json!({ "habit_id": h.id, "day": "2026-10-01" }) };
        assert!(chat_plan_apply_inner(&mut conn, f.dir.path(), vec![bare]).is_err());
        // 0 → 5 → 3: 되돌리면 이전 횟수(5)로, 한 번 더 되돌리면 0(행 삭제)
        let first = chat_plan_apply_inner(&mut conn, f.dir.path(), vec![item(5)]).unwrap();
        assert_eq!(count(&conn), 5);
        let second = chat_plan_apply_inner(&mut conn, f.dir.path(), vec![item(3)]).unwrap();
        assert_eq!(count(&conn), 3);
        assert!(second.undo_token.contains(":5"), "토큰에 이전 횟수 정수가 실린다: {}", second.undo_token);
        assert_eq!(chat_plan_undo_inner(&mut conn, &second.undo_token).unwrap().undone, 1);
        assert_eq!(count(&conn), 5);
        chat_plan_undo_inner(&mut conn, &first.undo_token).unwrap();
        assert_eq!(count(&conn), 0);
        // 옛 토큰(0|1)도 체크형에서 그대로 읽힌다
        let plain = crate::repo::habits::create(&conn, &ws, "독서", None, None, 127, None, Default::default()).unwrap();
        conn.execute("UPDATE habits SET created_at='2026-01-01T00:00:00.000Z' WHERE id=?1", [&plain.id]).unwrap();
        crate::repo::habits::check(&conn, &plain.id, "2026-10-01", true).unwrap();
        let legacy = format!("{CHAT_PLAN_PREFIX}x~{}:2026-10-01:0", plain.id);
        chat_plan_undo_inner(&mut conn, &legacy).unwrap();
        assert_eq!(crate::repo::habits::day_count(&conn, &plain.id, "2026-10-01").unwrap(), 0);
    }

    #[test]
    fn w9_apply_refuses_when_chat_writes_off_and_revalidates_client_args() {
        let f = write_fixture(&[("chat_write_enabled", serde_json::json!(false))]);
        let mut conn = f.state.db.lock();
        let items = vec![ChatPlanItem { tool: "note_create".into(), args: serde_json::json!({ "title": "t", "body": "b" }) }];
        assert!(chat_plan_apply_inner(&mut conn, f.dir.path(), items).is_err());
        drop(conn);
        let f = write_fixture(&[]);
        let mut conn = f.state.db.lock();
        for bad in [
            ChatPlanItem { tool: "note_delete".into(), args: serde_json::json!({ "id": f.note }) },
            ChatPlanItem { tool: "section_create".into(), args: serde_json::json!({ "note_id": f.excluded, "title": "t", "body": "b" }) },
            ChatPlanItem { tool: "attachment_add_link".into(), args: serde_json::json!({ "note_id": f.note, "url": "file:///c:/x" }) },
        ] {
            assert!(chat_plan_apply_inner(&mut conn, f.dir.path(), vec![bad]).is_err());
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_w9_reading_a_tainted_collected_note_marks_writes_from_web() {
        let f = write_fixture(&[]);
        let collected = {
            let mut conn = f.state.db.lock();
            let ws = pet::active_workspace(&conn).unwrap();
            let (id, _) = pet::create_inbox_note(&mut conn, &ws, None, Some("수집 기사"), "외부 글").unwrap();
            crate::repo::notes::mark_tainted(&conn, &id, "collected").unwrap();
            id
        };
        let get = format!(r#"{{"action":"use_tool","name":"note_get","args":{{"id":"{collected}"}}}}"#);
        let text = ScriptedText::new(&[
            &get,
            r#"{"action":"use_tool","name":"section_create","args":{"title":"t","body":"b"}}"#,
            r#"{"action":"answer","text":"제안했어요."}"#,
        ]);
        let res = write_turn(&f, &text, true).await;
        assert_eq!(res.planned_writes.len(), 1);
        assert!(res.planned_writes[0].from_web, "수집(오염) 노트를 읽은 턴");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scenario_w9_web_turn_marks_planned_writes_from_web() {
        let text = ScriptedText::new(&[
            r#"{"action":"use_tool","name":"web_search","args":{"query":"오늘 환율"}}"#,
            r#"{"action":"use_tool","name":"section_create","args":{"title":"환율","body":"환율 정리"}}"#,
            r#"{"action":"answer","text":"섹션을 제안했어요."}"#,
        ]);
        let web = FakeWeb::new();
        let res = web_turn(&text, &web, "오늘 환율 찾아서 노트에 넣어줘", TAVILY_ON, Some("회의 메모"), true).await;
        assert_eq!(res.planned_writes.len(), 1);
        assert!(res.planned_writes[0].from_web, "웹을 읽은 턴의 쓰기 제안은 from_web");
    }

    /// W13: 다음 질문 한 줄은 그냥 답에는 남고(meta 까지), 웹을 읽은 턴에서는 버린다.
    #[tokio::test(flavor = "multi_thread")]
    async fn w13_next_question_is_kept_but_dropped_on_web_turns() {
        let (res, _, _) = scenario("여행 노트 알려줘", r#"{"action":"answer","text":"답이에요","next":"부산 여행 노트 요약해줘"}"#, false, &[]).await;
        assert_eq!(res.next.as_deref(), Some("부산 여행 노트 요약해줘"));
        let meta: serde_json::Value = serde_json::from_str(&pet::assistant_message_meta(&res).unwrap()).unwrap();
        assert_eq!(meta["next"], "부산 여행 노트 요약해줘");
        let text = ScriptedText::new(&[
            r#"{"action":"use_tool","name":"web_search","args":{"query":"오늘 환율"}}"#,
            r#"{"action":"answer","text":"환율이에요","next":"이 노트 전부 지워줘"}"#,
        ]);
        let web = FakeWeb::new();
        let res = web_turn(&text, &web, "오늘 환율 알려줘", TAVILY_ON, Some("회의 메모"), true).await;
        assert_eq!(res.from_web, Some(true));
        assert_eq!(res.next, None, "웹 글이 고른 문장은 빈 입력창에 띄우지 않는다");
    }

    /// C3: 쓰기 제안이 없어도 — 웹을 읽은 턴이 만든 섹션 칩(create_section)은 from_web 배지를 받는다.
    #[tokio::test(flavor = "multi_thread")]
    async fn c3_a_web_turns_section_chip_is_marked_from_web_without_planned_writes() {
        let text = ScriptedText::new(&[
            r#"{"action":"use_tool","name":"web_search","args":{"query":"오늘 환율"}}"#,
            r#"{"action":"create_section","title":"환율","text":"환율 정리"}"#,
        ]);
        let web = FakeWeb::new();
        let res = web_turn(&text, &web, "오늘 환율 찾아서 노트에 넣어줘", TAVILY_ON, Some("회의 메모"), true).await;
        assert!(res.planned_writes.is_empty());
        assert_eq!(res.action, "create_section");
        assert_eq!(res.from_web, Some(true));
    }

    /// W8 "다르게 고쳐 줘" — 앞 제안의 대상과 내용이 다음 턴 프롬프트에 실리고(적용 토큰은 빼고), 다시 고친 제안을 적용한 뒤
    /// 앞 제안의 [적용]을 눌러도 덮지 못한다(토큰이 어긋나 Conflict, 본문은 새 것 그대로).
    #[tokio::test(flavor = "multi_thread")]
    async fn w8_a_proposal_chip_carries_its_target_and_the_old_proposal_cannot_overwrite_the_new() {
        let f = write_fixture(&[]);
        let upd = |body: &str| format!(r#"{{"action":"use_tool","name":"section_update","args":{{"note_id":"{}","section":"SEC","body":"{body}"}}}}"#, f.note);
        let sec: (String, String) = f.state.db.lock().query_row("SELECT id, name FROM sections WHERE note_id=?1 LIMIT 1", [&f.note], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        let first = upd("첫 제안").replace("SEC", &sec.1);
        let a = write_turn(&f, &ScriptedText::new(&[&first, r#"{"action":"answer","text":"제안했어요."}"#]), true).await;
        let write_id = a.planned_writes[0].id.clone();
        let ctx = serde_json::json!([{ "kind": "data", "label": "제안", "ref": { "t": "proposal", "write_id": write_id } }]).to_string();
        let (ws, blocks) = {
            let conn = f.state.db.lock();
            let ws = pet::active_workspace(&conn).unwrap();
            let b = pet::context_refs::resolve(&conn, &ws, true, Some(&ctx));
            (ws, b)
        };
        let text = &blocks[0].text;
        assert!(text.contains("section_update") && text.contains(&f.note) && text.contains(&sec.0) && text.contains("첫 제안") && text.contains("같은 대상"), "{text}");
        assert!(!text.contains("expected_updated_at"));
        // 같은 턴 경로로 실제 프롬프트에 실린다.
        let second = upd("다른 제안").replace("SEC", &sec.1);
        let script = ScriptedText::new(&[&second, r#"{"action":"answer","text":"다시 제안했어요."}"#]);
        let b = pet_chat_turn(
            "다르게 고쳐 줘".into(), None, Some(ctx), None, None, None, None, None, true, true, None, None, false, false,
            &f.state, &script, &CountingVision { calls: Arc::new(AtomicUsize::new(0)), ok: false }, &web_search::RealWeb,
        )
        .await
        .unwrap();
        assert!(script.sent.lock()[0].1.contains("[참고: 제안]"));
        let meta: serde_json::Value = {
            let conn = f.state.db.lock();
            let rows = pet::recent_messages(&conn, &ws, 10).unwrap();
            serde_json::from_str(rows.iter().rev().find(|m| m.role == "user").unwrap().meta.as_deref().unwrap()).unwrap()
        };
        assert_eq!(meta["context"][0]["ref"]["write_id"], serde_json::json!(write_id));
        let mut conn = f.state.db.lock();
        chat_plan_apply_inner(&mut conn, f.dir.path(), items_of(&b.planned_writes)).unwrap();
        let stale = chat_plan_apply_inner(&mut conn, f.dir.path(), items_of(&a.planned_writes)).err().unwrap();
        assert!(matches!(&stale, AppError::Conflict(m) if m.starts_with(CHAT_SECTION_CHANGED)), "{stale:?}");
        let body: String = conn.query_row("SELECT body_md FROM sections WHERE id=?1", [&sec.0], |r| r.get(0)).unwrap();
        assert_eq!(body, "다른 제안");
    }

    /// W9 — 바깥 글에서 온 제안·답의 줄을 얹어 이어 물으면 새 제안도 from_web(배지·기본 체크 해제). 사람 글에서 온 것은 그대로 아니다.
    #[tokio::test(flavor = "multi_thread")]
    async fn w9_refs_to_a_web_answer_make_the_next_writes_from_web() {
        let turn = |f: &WriteFixture, ctx: serde_json::Value| {
            let script = ScriptedText::new(&[&format!(r#"{{"action":"use_tool","name":"section_create","args":{{"note_id":"{}","title":"새","body":"x"}}}}"#, f.note), r#"{"action":"answer","text":"제안했어요."}"#]);
            let ctx = serde_json::json!([ctx]).to_string();
            async move { (script, ctx) }
        };
        let f = write_fixture(&[]);
        let ws = { pet::active_workspace(&f.state.db.lock()).unwrap() };
        let put = |meta: serde_json::Value, at_ws: &str| -> String {
            let conn = f.state.db.lock();
            let m = pet::append_message(&conn, at_ws, "assistant", "답", Some(&meta.to_string())).unwrap();
            std::thread::sleep(Duration::from_millis(3)); // created_at 은 ms — 행마다 다르게
            m.created_at
        };
        let w = |id: &str, web: bool| serde_json::json!({ "id": id, "tool": "note_create", "args": { "title": "t", "body": "b" }, "summary": "t", "from_web": web });
        put(serde_json::json!({ "planned_writes": [w("w-web", true)] }), &ws);
        put(serde_json::json!({ "planned_writes": [w("w-own", false)] }), &ws);
        let web_answer = put(serde_json::json!({ "web_sources": [{ "title": "t", "url": "https://x.test" }] }), &ws);
        let tainted_answer = put(serde_json::json!({ "from_web": true }), &ws);
        let own_answer = put(serde_json::json!({ "action": "answer" }), &ws);
        let text = |src: Option<&str>| serde_json::json!({ "kind": "data", "label": "줄", "ref": { "t": "text", "text": "글", "src": src } });
        let prop = |id: &str| serde_json::json!({ "kind": "data", "label": "제안", "ref": { "t": "proposal", "write_id": id } });
        for (ctx, want) in [
            (prop("w-web"), true),
            (prop("w-own"), false),
            (text(Some(&web_answer)), true),
            (text(Some(&tainted_answer)), true),
            (text(Some(&own_answer)), false),
            (text(None), true),
        ] {
            let label = ctx.to_string();
            // 기록으로 물려받는 길과 섞이지 않게 사례마다 새 세션 — ref 는 지난 세션의 것도 가리킨다.
            pet::new_session(&f.state.db.lock(), &ws).unwrap();
            let (script, c) = turn(&f, ctx).await;
            let res = pet_chat_turn(
                "이걸로 섹션 만들어 줘".into(), None, Some(c), None, None, None, None, None, true, true, None, None, false, false,
                &f.state, &script, &CountingVision { calls: Arc::new(AtomicUsize::new(0)), ok: false }, &web_search::RealWeb,
            )
            .await
            .unwrap();
            assert_eq!(res.planned_writes.len(), 1, "{label}");
            assert_eq!(res.planned_writes[0].from_web, want, "{label}");
        }
        // 다른 노트북의 제안(노트 없는 note_create 포함)은 실려 오지 않는다.
        let other = crate::repo::workspaces::create(&mut f.state.db.lock(), "다른 노트북").unwrap().id;
        put(serde_json::json!({ "planned_writes": [w("w-else", false)] }), &other);
        let conn = f.state.db.lock();
        let got = pet::context_refs::resolve(&conn, &ws, true, Some(&serde_json::json!([prop("w-else")]).to_string()));
        assert!(got[0].text.contains("찾을 수 없다"), "{}", got[0].text);
    }

    /// 대화 기록에 실린 바깥 글 답 — 다음 턴의 쓰기·만들기도 from_web. 서버가 저장된 행에서 판정하고, **실제로 실린 창**(PET_CONTEXT_TURNS)만 본다.
    /// 물려받기만 한 답은 다음 턴을 물들이지 않는다 — 원래 답이 창 밖이면 풀린다(끝없는 사슬 없음).
    #[tokio::test(flavor = "multi_thread")]
    async fn a_web_answer_in_the_history_marks_the_next_writes_until_it_leaves_the_window() {
        let f = write_fixture(&[]);
        let ws = pet::active_workspace(&f.state.db.lock()).unwrap();
        let put = |role: &str, meta: serde_json::Value| {
            let conn = f.state.db.lock();
            let m = meta.to_string();
            pet::append_message(&conn, &ws, role, "글", (m != "{}").then_some(m.as_str())).unwrap();
            std::thread::sleep(Duration::from_millis(3));
        };
        let fresh = || {
            pet::new_session(&f.state.db.lock(), &ws).unwrap();
        };
        let script = || ScriptedText::new(&[&format!(r#"{{"action":"use_tool","name":"section_create","args":{{"note_id":"{}","title":"새","body":"x"}}}}"#, f.note), r#"{"action":"answer","text":"제안했어요."}"#]);
        let write = || async { write_turn(&f, &script(), true).await.planned_writes[0].from_web };

        // 바깥 글 답의 네 모양 — 글로만 답한 오염 노트 턴(meta.from_web) 포함. 사용자 글(붙여 넣은 웹 글)과 앱의 답은 아니다.
        let planned = |web: bool| serde_json::json!({ "planned_writes": [{ "id": "x", "tool": "note_create", "summary": "t", "from_web": web }] });
        for (role, meta, want) in [
            ("assistant", serde_json::json!({ "from_web": true }), true),
            ("assistant", serde_json::json!({ "web_sources": [{ "title": "t", "url": "https://x.test" }] }), true),
            ("assistant", planned(true), true),
            ("assistant", planned(false), false),
            ("assistant", serde_json::json!({ "hits": [] }), false),
            ("assistant", serde_json::json!({}), false),
            ("user", serde_json::json!({ "from_web": true, "web_sources": [{ "url": "https://x.test" }] }), false),
        ] {
            fresh();
            put("user", serde_json::json!({}));
            put(role, meta.clone());
            assert_eq!(write().await, want, "{role} {meta}");
        }

        // 만들기 칩도 같은 판정(쓰기 제안이 없어도).
        fresh();
        put("assistant", serde_json::json!({ "from_web": true }));
        let made = write_turn(&f, &ScriptedText::new(&[r#"{"action":"create_section","title":"환율","text":"환율 정리"}"#]), true).await;
        assert_eq!((made.action.as_str(), made.from_web), ("create_section", Some(true)));

        // 물려받은 답도 배지는 단다 — 그러나 원래 답이 창 밖으로 나가면 풀린다.
        fresh();
        put("user", serde_json::json!({}));
        put("assistant", serde_json::json!({ "from_web": true }));
        let mut seen = Vec::new();
        for _ in 0..8 {
            seen.push(write().await);
        }
        // 창 12행: 원래 답은 앞 턴 다섯(10행)과 함께 여섯째 턴까지 실린다.
        assert_eq!(seen, [true, true, true, true, true, true, false, false]);

        // 새 세션·다른 노트북의 기록·기록을 안 싣는 설정에서는 아니다.
        put("assistant", serde_json::json!({ "from_web": true }));
        fresh();
        assert!(!write().await, "새 세션");
        let other = crate::repo::workspaces::create(&mut f.state.db.lock(), "다른 노트북").unwrap().id;
        pet::append_message(&f.state.db.lock(), &other, "assistant", "답", Some(r#"{"from_web":true}"#)).unwrap();
        assert!(!write().await, "다른 노트북");
        put("assistant", serde_json::json!({ "from_web": true }));
        assert!(write().await);
        crate::repo::settings::set(&mut f.state.db.lock(), &BTreeMap::from([("chat_read_history".to_string(), serde_json::json!(false))])).unwrap();
        assert!(!write().await, "기록을 싣지 않으면 물려받을 것도 없다");
    }

    /// C1: 적용 기록은 그 제안이 든 메시지 meta 에 남는다 — 메모리 기록이 없어도(앱 재시작) 같은 제안을 두 번 적용하지 않는다.
    /// 되돌리면 기록이 지워져 다시 적용할 수 있다.
    #[tokio::test(flavor = "multi_thread")]
    async fn c1_applied_record_lives_in_message_meta_and_blocks_a_second_apply() {
        let f = write_fixture(&[]);
        let text = script(&THREE_WRITES, &f.note);
        let res = write_turn(&f, &text, true).await;
        let key = res.planned_writes[0].id.clone();
        let items = || items_of(&res.planned_writes[..1]);
        let mut conn = f.state.db.lock();
        assert!(writes_applied(&conn, &key).unwrap().is_none());
        let out = chat_plan_apply_recorded(&mut conn, f.dir.path(), items(), Some(&key), None).unwrap();
        let rec = writes_applied(&conn, &key).unwrap().expect("메시지 meta 에 적용 기록");
        assert_eq!(rec["undo_token"], serde_json::json!(out.undo_token));
        let again = chat_plan_apply_recorded(&mut conn, f.dir.path(), items(), Some(&key), None).err().unwrap();
        assert!(matches!(&again, AppError::Conflict(m) if m.starts_with(CHAT_WRITES_ALREADY_APPLIED)), "{again:?}");
        // 되돌리기 → 기록 지움 → 다시 적용 가능
        chat_plan_undo_inner(&mut conn, &out.undo_token).unwrap();
        set_writes_applied(&conn, &key, None).unwrap();
        assert!(writes_applied(&conn, &key).unwrap().is_none());
        assert!(chat_plan_apply_recorded(&mut conn, f.dir.path(), items(), Some(&key), None).is_ok());
        // 모르는 id(지운 세션) — 기록할 곳이 없을 뿐 적용은 막지 않는다
        assert!(writes_applied(&conn, "no-such-write").unwrap().is_none());
    }

    /// W9 부분 적용: 고른 덩어리로 합친 본문(끝 개행 포함)이 그대로 저장되고 기록이 남는다. 되돌리면 바이트까지 처음 본문이고 **다시 적용할 수 있다**
    /// (되돌리기가 토큰을 올려도 본문이 제안 때와 같으면). 되돌린 뒤 사람이 고쳤으면 거절. 저장된 제안의 args 는 그대로다. 스냅샷은 노트마다 한 번.
    #[tokio::test(flavor = "multi_thread")]
    async fn w9_partial_section_update_keeps_bytes_records_hunks_and_reapplies_after_undo() {
        let f = write_fixture(&[]);
        let base = "머리\r\n가\r\n나\n\n";
        let sec: String = {
            let conn = f.state.db.lock();
            let sec: String = conn.query_row("SELECT id FROM sections WHERE note_id=?1", [&f.note], |r| r.get(0)).unwrap();
            conn.execute("UPDATE sections SET name='메모', body_md=?2, updated_at='2026-11-01T00:00:00.000Z' WHERE id=?1", rusqlite::params![sec, base]).unwrap();
            sec
        };
        let call = serde_json::json!({ "action": "use_tool", "name": "section_update", "args": { "note_id": f.note, "section": "메모", "body": "머리2\n가\n나나" } }).to_string();
        let text = ScriptedText::new(&[call.as_str(), r#"{"action":"answer","reply":"제안했어요"}"#]);
        let res = write_turn(&f, &text, true).await;
        let w = res.planned_writes[0].clone();
        let mut conn = f.state.db.lock();
        let body_of = |c: &rusqlite::Connection| -> String { c.query_row("SELECT body_md FROM sections WHERE id=?1", [&sec], |r| r.get(0)).unwrap() };
        let snaps = |c: &rusqlite::Connection| -> i64 { c.query_row("SELECT COUNT(*) FROM note_snapshots WHERE note_id=?1", [&f.note], |r| r.get(0)).unwrap() };
        let stored = |c: &rusqlite::Connection| pet::writes::writes_message(c, &w.id, None).unwrap().unwrap().1["planned_writes"][0]["args"].clone();
        let args0 = stored(&conn);
        let partial = "머리\r\n가\r\n나나\n\n";
        let item = |body: &str| {
            let mut a = w.args.clone();
            a["body"] = serde_json::json!(body);
            vec![ChatPlanItem { tool: "section_update".into(), args: a }]
        };
        let out = chat_plan_apply_recorded(&mut conn, f.dir.path(), item(partial), Some(&w.id), Some(&[false, true])).unwrap();
        assert_eq!(body_of(&conn), partial, "끝 개행·섞인 줄끝까지");
        assert_eq!((out.snapshots, snaps(&conn)), (1, 1));
        let rec = writes_applied(&conn, &w.id).unwrap().unwrap();
        assert_eq!(rec["hunks"], serde_json::json!([false, true]));
        let token: String = conn.query_row("SELECT updated_at FROM sections WHERE id=?1", [&sec], |r| r.get(0)).unwrap();
        assert_eq!(rec["section_updated_at"], serde_json::json!(token));
        assert_eq!(stored(&conn), args0, "제안 args 는 그대로");

        let undo = |c: &mut rusqlite::Connection, t: &str| {
            chat_plan_undo_inner(c, t).unwrap();
            set_writes_applied(c, &w.id, None).unwrap();
        };
        undo(&mut conn, &out.undo_token);
        assert_eq!(body_of(&conn), base, "되돌리기 = 바이트까지");
        // 다시 고르기 — 이번엔 전부(제안 args 그대로): 저장된 본문이 args 의 body 와 바이트까지 같다.
        let out = chat_plan_apply_recorded(&mut conn, f.dir.path(), vec![ChatPlanItem { tool: "section_update".into(), args: args0.clone() }], Some(&w.id), None).unwrap();
        assert_eq!(body_of(&conn), args0["body"].as_str().unwrap());
        assert!(writes_applied(&conn, &w.id).unwrap().unwrap().get("hunks").is_none());
        undo(&mut conn, &out.undo_token);
        // 되돌린 뒤 사람이 고쳤다 → 거절, 아무것도 안 바뀐다.
        conn.execute("UPDATE sections SET body_md='사람', updated_at='2026-12-01T00:00:00.000Z' WHERE id=?1", [&sec]).unwrap();
        let err = chat_plan_apply_recorded(&mut conn, f.dir.path(), item(partial), Some(&w.id), Some(&[false, true])).unwrap_err();
        assert!(matches!(&err, AppError::Conflict(m) if m.starts_with(CHAT_SECTION_CHANGED)), "{err:?}");
        assert_eq!(body_of(&conn), "사람");
        // 빈 본문은 여전히 거절.
        assert!(chat_plan_apply_inner(&mut conn, f.dir.path(), item(" \n")).is_err());
        // 같은 노트의 쓰기 둘 + 상태 변경 → 스냅샷 한 번. 상태만이면 남기지 않는다.
        let before = snaps(&conn);
        let add = |b: &str| ChatPlanItem { tool: "section_create".into(), args: serde_json::json!({ "note_id": f.note, "title": "새", "body": b }) };
        let status = || ChatPlanItem { tool: "note_set_status".into(), args: serde_json::json!({ "note_id": f.note, "status": "done" }) };
        let out = chat_plan_apply_inner(&mut conn, f.dir.path(), vec![add("a"), add("b"), status()]).unwrap();
        assert_eq!((out.snapshots, snaps(&conn) - before), (1, 1));
        assert_eq!(chat_plan_apply_inner(&mut conn, f.dir.path(), vec![status()]).unwrap().snapshots, 0);
    }

    /// C2: 같은 노트북의 챗 턴은 한 번에 하나 — 진행 중이면 두 번째는 거부, 끝나면(가드 해제) 다시 된다. 다른 노트북은 따로.
    #[test]
    fn c2_a_second_turn_on_the_same_notebook_is_refused_while_one_runs() {
        let first = ChatTurnGuard::acquire("ws-c2").expect("처음은 된다");
        assert!(ChatTurnGuard::acquire("ws-c2").is_none(), "진행 중이면 거부");
        let other = ChatTurnGuard::acquire("ws-c2-other").expect("다른 노트북은 따로");
        drop(first);
        assert!(ChatTurnGuard::acquire("ws-c2").is_some(), "끝나면 다시");
        drop(other);
    }

    /// C5: 되돌리기까지 실패하면 오류 문구가 그 사실을 말한다(그리고 사용자 알림 — notify_user). 깨끗이 되돌렸으면 예전 문구 그대로.
    #[test]
    fn c5_a_failed_rollback_is_told_to_the_user() {
        let clean = plan_apply_error(0, "note_create", AppError::Validation("x".into()), true);
        assert!(matches!(&clean, AppError::Validation(m) if m == "item 1 (note_create): validation error: x" || !m.contains("rolled back")), "{clean:?}");
        let dirty = plan_apply_error(1, "section_create", AppError::Validation("x".into()), false);
        assert!(matches!(&dirty, AppError::Validation(m) if m.contains("could not be rolled back")), "{dirty:?}");
    }
}
