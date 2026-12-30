// repo/ai/gateway.rs — AI 호출 관문(PLAN-2026-11-14-ai-gateway).
// 자격 해석 → 프라이버시 게이트 → 정책 사다리 → 한도 → 맥락 → 호출 → 기록을 호출부가 손으로 반복하던 것을
// 이 모듈 하나로 접는다. 거절 문구·코드는 현행 호출부와 바이트 동일하게 보존한다(표 주도 테스트가 단언).

use super::gate::AiPolicyLevel;
use crate::error::AppError;

/// 어느 프로필로 풀 것인가. `Service` = 설정 키(`chat_ai_profile` 등), `Id` = 역할 행·프리셋·IPC 의 profile_id.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProfileSel<'a> {
    Default,
    Service(&'static str),
    Id(&'a str),
}

/// 정책 사다리 요구. 면제는 **사유가 필수** — 면제가 코드에 남는다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    Required(AiPolicyLevel),
    Exempt(&'static str),
}

/// 하루 한도. `Brain` = `brain_daily_call_cap`(자동화·수집 요약, 기기 합계), `Count` = 세기만, `Exempt` = 사유 필수.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Budget {
    Brain,
    Count,
    Exempt(&'static str),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContextUse {
    None,
    Notebook,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Deadline {
    /// 사용자 대면 45초(`TEXT_OPERATION_DEADLINE`).
    Interactive,
    /// 백그라운드 후처리 120초(`BACKGROUND_OPERATION_DEADLINE`).
    Background,
}

/// 거절을 오류로 올릴지(`Err`), 호출부가 조용히 건너뛸지(`Skip` — 링크 요약처럼 실패를 표면에 올리지 않는 자동 작업).
/// `admit` 이 읽는다: 거절 진단의 code 가 `refused_*`(Err) / `skipped_*`(Skip) 로 갈린다. 반환은 둘 다 `Err(AiRefusal)` —
/// 건너뛰기(`Ok(None)`·원문 폴백)는 호출부의 몫이다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refuse {
    Err,
    Skip,
}

/// 거절 문구가 노출되는 표면. 두 표면의 현행 문구가 달라서(IPC / 자동화) 보존용으로 구분한다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Surface {
    Interactive,
    Automation,
}

pub struct AiRequest<'a> {
    /// call_log 의 op 이자 장부 feature. 예: "ask:translate", "brain:classify", "chat:turn", "collect:summary".
    pub feature: &'static str,
    /// = 노트북 id (내부 식별자 `workspace_id`).
    pub workspace_id: &'a str,
    pub profile: ProfileSel<'a>,
    pub level: Level,
    pub budget: Budget,
    pub context: ContextUse,
    pub deadline: Deadline,
    pub refuse: Refuse,
    /// Q4: 로컬 모델이어도 노트북의 `ai_enabled` 를 요구한다(링크 요약 — 외부 페이지를 가져와 보내는, 사용자가 켜는 별개 동의).
    pub require_enabled: bool,
}

/// 단계별 거절. 뒤 단계는 실행되지 않으므로 거절된 요청은 전송기에도 장부에도 닿지 않는다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AiRefusal {
    PrivacyBlocked,
    PolicyBlocked { required: AiPolicyLevel, have: AiPolicyLevel },
    BudgetSpent { cap: i64, used: i64 },
    ProviderInvalid(String),
    /// G4: 고른 프로필 id 가 설정에 없다(지워졌거나 다른 기기에서 온 값). 예전엔 조용히 기본 프로필로 갔다 —
    /// 로컬 전용으로 고른 카드·프리셋이 클라우드 기본 프로필로 새는 길이라 거절한다.
    ProfileMissing(String),
    /// PLAN-2026-11-20 W2: 해석된 프로필의 하루 호출 한도(메인 `ai_main_daily_call_cap`, 추가 `ai_profiles[].daily_call_cap`)를 다 썼다.
    /// `Budget`(자동화 총량)과 별개 축 — 면제(`Budget::Exempt`)·세기만(`Count`) 요청도 걸린다. 세는 기준은 budget.rs 와 같다(전송기에 닿은 호출, 성공·실패 모두).
    ProfileCapReached { profile_id: String, cap: i64, used: i64 },
    /// 설정·DB 를 못 읽었다(거절이 아니라 오류 — 호출부는 그대로 올린다).
    Storage(String),
}

/// 프로필 한도 거절의 안정 코드 — diag code·자동화 실행 기록 코드·IPC 오류 메시지 접두사가 모두 이 문자열이다.
pub const PROFILE_CAP_CODE: &str = "profile_cap_reached";

/// `into_app_error` 를 거친 오류가 프로필 한도 거절인가(자동화 워커가 실행 기록 코드를 고를 때).
pub fn is_profile_cap(e: &AppError) -> bool {
    matches!(e, AppError::Validation(m) if m.starts_with(PROFILE_CAP_CODE))
}

impl AiRefusal {
    /// 자동화 `Report.error_code` 와 diag code 가 쓰는 안정 문자열.
    pub fn code(&self) -> &'static str {
        match self {
            AiRefusal::PrivacyBlocked => "ai_disabled",
            AiRefusal::PolicyBlocked { .. } => "policy_blocked",
            AiRefusal::BudgetSpent { .. } => "daily_cap_reached",
            AiRefusal::ProviderInvalid(_) => "provider_invalid",
            AiRefusal::ProfileMissing(_) => "profile_missing",
            AiRefusal::ProfileCapReached { .. } => PROFILE_CAP_CODE,
            AiRefusal::Storage(_) => "storage_error",
        }
    }

    /// 현행 호출부 문구와 바이트 동일(`commands/ai.rs`·`commands/pet.rs`·`automation/proposal.rs`).
    /// 사다리·프로바이더 문구는 W2 에서 `require_ai_policy_level`·`resolve_provider_and_endpoint` 의 현행 문구를 옮겨 채운다.
    pub fn into_app_error(self, surface: Surface) -> AppError {
        if let AiRefusal::Storage(m) = &self {
            return AppError::Io(m.clone());
        }
        let msg = match (&self, surface) {
            // 자동화 표면의 현행 문구(`automation::creds_for`).
            (AiRefusal::PolicyBlocked { required, .. }, Surface::Automation) => {
                format!("AI policy level must be '{}' for this notebook", required.as_str())
            }
            (AiRefusal::PrivacyBlocked, Surface::Interactive) => "cloud AI requires ai_enabled (Settings > AI)".to_string(),
            (AiRefusal::PrivacyBlocked, Surface::Automation) => {
                "this notebook does not send notes to external AI — pick a local AI profile".to_string()
            }
            (AiRefusal::BudgetSpent { cap, .. }, _) => format!("today's AI call limit ({cap}) is used up"),
            (AiRefusal::PolicyBlocked { required, have }, _) => {
                // 현행 `commands::ai::require_ai_policy_level` 문구와 동일(IPC 표면).
                format!(
                    "action requires AI policy level '{}' or higher, but the current policy is '{}' (Settings > AI Features)",
                    required.as_str(),
                    have.as_str()
                )
            }
            (AiRefusal::ProviderInvalid(m), _) => m.clone(),
            (AiRefusal::ProfileMissing(id), _) => format!("AI profile '{id}' no longer exists — pick another profile (Settings > AI)"),
            // 프런트가 알아보는 안정 접두사(`profile_cap_reached:`) — [다른 프로필로 다시] 실패 줄이 이것으로 갈린다. 접두사를 바꾸지 말 것.
            (AiRefusal::ProfileCapReached { profile_id, cap, .. }, _) => {
                format!("{PROFILE_CAP_CODE}: AI profile '{profile_id}' used today's call limit ({cap}) — pick another profile or raise the limit (Settings > AI)")
            }
            (AiRefusal::Storage(_), _) => unreachable!("위에서 반환"),
        };
        AppError::Validation(msg)
    }
}

/// 프라이버시 판정(2단계)을 통과했다는 증표. 필드가 비공개라 **이 모듈 밖에서는 만들 수 없다** — `check_privacy`·`admit` 만 낸다.
/// 실전송기는 이 증표의 메서드로만 얻는다(생성자는 `pub(in crate::repo::ai)`). 그래서 `repo/ai` 밖에서 판정 없이
/// 전송기를 만들면 **컴파일 에러**다(PLAN-2026-11-14 §2.4). 예외는 평가 하네스용 `Gateway::eval_*` 뿐이고 래칫이 운영 코드에서 0 으로 막는다.
#[derive(Debug, Clone)]
pub struct Admitted {
    _sealed: (),
    /// 해석된 프로필 — (id, 그 프로필의 대체 모델). `admit` 이 채우고, 판정만 하는 `check_privacy*` 경로는 `with_profile` 로 붙인다.
    /// None = 프로필 없는 판정(연결 시험 초안) — 호출 기록에 프로필이 없고 프로필 사용량 표에도 안 들어간다.
    profile: Option<(String, Option<String>)>,
}

impl Admitted {
    const fn mint() -> Self {
        Self { _sealed: (), profile: None }
    }

    /// 판정만 하는 `check_privacy*` 경로(챗·펫·수집 요약·폴더 계획·전사·소스 추가·장부 파싱)의 **유일한** 프로필 붙이기 —
    /// 프로필 하루 한도(4a, `admit` 과 같은 판정)를 먼저 보고, 통과하면 그 프로필(대체 모델·호출 기록 id)을 싣는다.
    /// `Result` 라 호출부가 한도를 잊을 수 없다(`with_profile` 은 비공개). 판정과 **같은** 자격(`AiCreds`)을 넘겨야 한다.
    /// 거절은 `ai_gateway/refused_profile_cap_reached` 진단(하루 1회) — 표면 문구·건너뛰기는 호출부 몫.
    pub fn for_profile(self, feature: &'static str, conn: &rusqlite::Connection, c: &super::AiCreds) -> Result<Self, AiRefusal> {
        Gateway::check_profile_cap(feature, conn, c)?;
        Ok(self.with_profile(c))
    }

    fn with_profile(mut self, c: &super::AiCreds) -> Self {
        self.profile = Some((c.profile_id.clone(), c.model_fallback.clone()));
        self
    }

    pub(in crate::repo::ai) fn profile_id(&self) -> Option<String> {
        self.profile.as_ref().map(|(id, _)| id.clone())
    }

    fn fallback(&self) -> Option<String> {
        self.profile.as_ref().and_then(|(_, f)| f.clone())
    }

    // ── 6단계: 전송기 생성 ───────────────────────────────────────────────────────────────────────
    // 대체 모델은 **그 프로필의 것**(W2): 메인 = `ai_model_fallback`, 추가 = `ai_profiles[].model_fallback`. 전역 한 값을 읽지 않는다.
    // `_conn`·`_db` 는 호출부 시그니처를 지키려고 남긴 자리 — 예전엔 여기서 전역 `ai_model_fallback` 을 읽었다.
    pub fn text(&self, _conn: &rusqlite::Connection, deadline: Deadline) -> super::RealTextTransport {
        self.text_with(self.fallback(), deadline)
    }
    /// 대체 모델을 직접 정하는 경로용.
    pub fn text_with(&self, fallback: Option<String>, deadline: Deadline) -> super::RealTextTransport {
        let t = super::RealTextTransport::new(self.profile_id(), fallback);
        match deadline {
            Deadline::Interactive => t,
            Deadline::Background => t.with_deadline(super::transport::BACKGROUND_OPERATION_DEADLINE),
        }
    }
    pub fn text_db(&self, db: &parking_lot::Mutex<rusqlite::Connection>, deadline: Deadline) -> super::RealTextTransport {
        self.text(&db.lock(), deadline)
    }
    pub fn vision_db(&self, _db: &parking_lot::Mutex<rusqlite::Connection>) -> super::RealVisionTransport {
        super::RealVisionTransport::new(self.profile_id(), self.fallback())
    }
    pub fn translate_db(&self, _db: &parking_lot::Mutex<rusqlite::Connection>) -> super::RealTranslateTransport {
        super::RealTranslateTransport::new(self.profile_id(), self.fallback())
    }
    /// 대체 모델 없음 — `RealAudioTransport` 머리 주석(오디오를 받는 대체 모델이 없다).
    pub fn audio(&self) -> super::RealAudioTransport {
        super::RealAudioTransport::new(self.profile_id())
    }
}

/// 판정이 안쪽 함수에 있어 전송기를 그 **앞에서** 만들어 넘기는 경로(챗 한 턴·워커 실행·화면 요약 …)용.
/// 바깥이 같은 판정으로 증표를 얻었을 때만 `Some(실전송기)`, 아니면 `None` — 안쪽이 자기 판정으로 거절 경로(실패 행·
/// `ai_disabled` 보고서·`disabled` 요약)를 그대로 타므로 `None` 은 불리지 않는다. 두 판정이 어긋나도 **보내지 않는 쪽**으로만 틀린다.
fn not_admitted() -> AppError {
    AppError::Validation("AI call was not admitted by the gateway".to_string())
}

impl<T: super::TextTransport> super::TextTransport for Option<T> {
    async fn send_text(&self, provider: super::Provider, endpoint: String, api_key: Option<String>, model_opt: Option<String>, system_prompt: String, user_text: String) -> crate::error::AppResult<String> {
        match self {
            Some(t) => t.send_text(provider, endpoint, api_key, model_opt, system_prompt, user_text).await,
            None => Err(not_admitted()),
        }
    }
    async fn send_json(&self, provider: super::Provider, endpoint: String, api_key: Option<String>, model_opt: Option<String>, system_prompt: String, user_text: String, schema: serde_json::Value) -> crate::error::AppResult<serde_json::Value> {
        match self {
            Some(t) => t.send_json(provider, endpoint, api_key, model_opt, system_prompt, user_text, schema).await,
            None => Err(not_admitted()),
        }
    }
    async fn send_text_schema(&self, provider: super::Provider, endpoint: String, api_key: Option<String>, model_opt: Option<String>, system_prompt: String, user_text: String, schema: serde_json::Value) -> crate::error::AppResult<String> {
        match self {
            Some(t) => t.send_text_schema(provider, endpoint, api_key, model_opt, system_prompt, user_text, schema).await,
            None => Err(not_admitted()),
        }
    }
    async fn send_tool_turn(&self, provider: super::Provider, endpoint: String, api_key: Option<String>, model_opt: Option<String>, system_prompt: String, messages: Vec<super::ToolChatMsg>, tools: Vec<super::ToolDef>) -> crate::error::AppResult<Option<super::ToolTurn>> {
        match self {
            Some(t) => t.send_tool_turn(provider, endpoint, api_key, model_opt, system_prompt, messages, tools).await,
            None => Err(not_admitted()),
        }
    }
}

impl<V: super::VisionTransport> super::VisionTransport for Option<V> {
    async fn send_vision(&self, provider: super::Provider, endpoint: String, api_key: Option<String>, model_opt: Option<String>, system_prompt: String, user_text: String, image_base64: String, mime: String) -> crate::error::AppResult<String> {
        match self {
            Some(v) => v.send_vision(provider, endpoint, api_key, model_opt, system_prompt, user_text, image_base64, mime).await,
            None => Err(not_admitted()),
        }
    }
}

impl<A: super::AudioTransport> super::AudioTransport for Option<A> {
    async fn send_audio(&self, provider: super::Provider, endpoint: String, api_key: Option<String>, model_opt: Option<String>, system_prompt: String, user_text: String, audio_base64: String, mime: String) -> crate::error::AppResult<String> {
        match self {
            Some(a) => a.send_audio(provider, endpoint, api_key, model_opt, system_prompt, user_text, audio_base64, mime).await,
            None => Err(not_admitted()),
        }
    }
}

/// 1~5 단계를 통과한 증표. 전송기는 `pass`(또는 아래 편의 메서드 — 요청의 마감시한을 그대로 쓴다)로만 만든다.
pub struct Admission {
    pub creds: super::plan::folder::Creds,
    /// 해석된 프로필 id(없는·지운 id 면 기본으로 폴백한 **뒤**) — `pass` 도 같은 프로필을 싣는다.
    pub profile_id: String,
    pub pass: Admitted,
    pub deadline: Deadline,
    /// 요청의 feature·노트북 — 장부 기록(`counted`)이 쓴다.
    pub feature: &'static str,
    pub workspace_id: String,
    /// 5단계 — `ContextUse::Notebook` 요청이고 노트북 맥락이 비어 있지 않을 때만 Some.
    /// 판정은 2단계(`privacy_gate_ok`)가 이미 했으므로 로컬 모델은 `ai_enabled` 없이도 받는다(Q2). 상한은 `PROMPT_CAP_CHARS`.
    pub context_block: Option<String>,
}

impl Admission {
    /// `Budget::Count` 기록 어댑터 — 이 요청의 노트북·해석된 프로필의 프로바이더로 `kind` 를 센다.
    pub fn counted<'t, T>(&self, inner: &'t T, db: &'t parking_lot::Mutex<rusqlite::Connection>, kind: &'static str) -> Counted<'t, T> {
        Counted::new(inner, db, self.workspace_id.clone(), crate::automation::run::provider_label(&self.creds.provider), kind, self.feature)
    }
    pub fn text_db(&self, db: &parking_lot::Mutex<rusqlite::Connection>) -> super::RealTextTransport {
        self.pass.text_db(db, self.deadline)
    }
    pub fn translate_db(&self, db: &parking_lot::Mutex<rusqlite::Connection>) -> super::RealTranslateTransport {
        self.pass.translate_db(db)
    }
}

/// W5: 맥락은 입력 상한(`AI_GENERATE_INPUT_CHAR_CAP` 등) **안에서** 싣는다 — 사용자 입력(`used_chars`)이 먼저고 남은 만큼만,
/// 넘치면 맥락부터 줄인다(입력을 자르지 않는다). 줄였거나 뺐으면 `ai_gateway/context_trimmed` 진단.
pub fn fit_context(block: Option<String>, used_chars: usize, cap: usize) -> Option<String> {
    let block = block?;
    let (room, n) = (cap.saturating_sub(used_chars), block.chars().count());
    if n <= room {
        return Some(block);
    }
    crate::diag::warn("ai_gateway", "context_trimmed", format!("{room} of {n} chars"));
    (room > 0).then(|| block.chars().take(room).collect())
}

/// 전송기를 감싸 시스템 프롬프트 끝에 `Admission::context_block` 을 붙인다(블록이 None 이면 그대로) — 시스템 프롬프트에만 손댄다.
/// 맥락 길이는 넘기기 전에 `fit_context` 로 호출부의 입력 상한 안에 맞춘다(생성 — `ai_generate_from_prompt`).
pub struct Contextual<'t, T> {
    inner: &'t T,
    suffix: Option<String>,
}

impl<'t, T> Contextual<'t, T> {
    pub fn new(inner: &'t T, context_block: Option<String>) -> Self {
        Self { inner, suffix: context_block }
    }
}

impl<T> Contextual<'_, T> {
    fn sys(&self, system: String) -> String {
        match &self.suffix {
            Some(c) => format!("{system}

{c}"),
            None => system,
        }
    }
}

impl<T: super::TextTransport> super::TextTransport for Contextual<'_, T> {
    async fn send_text(&self, provider: super::Provider, endpoint: String, api_key: Option<String>, model_opt: Option<String>, system_prompt: String, user_text: String) -> crate::error::AppResult<String> {
        self.inner.send_text(provider, endpoint, api_key, model_opt, self.sys(system_prompt), user_text).await
    }
    // 네이티브 JSON/도구 모드를 가진 전송기를 그대로 타도록 나머지 진입점도 위임한다(기본 구현은 send_text 로 떨어져 모드를 잃는다).
    async fn send_json(&self, provider: super::Provider, endpoint: String, api_key: Option<String>, model_opt: Option<String>, system_prompt: String, user_text: String, schema: serde_json::Value) -> crate::error::AppResult<serde_json::Value> {
        self.inner.send_json(provider, endpoint, api_key, model_opt, self.sys(system_prompt), user_text, schema).await
    }
    async fn send_text_schema(&self, provider: super::Provider, endpoint: String, api_key: Option<String>, model_opt: Option<String>, system_prompt: String, user_text: String, schema: serde_json::Value) -> crate::error::AppResult<String> {
        self.inner.send_text_schema(provider, endpoint, api_key, model_opt, self.sys(system_prompt), user_text, schema).await
    }
    async fn send_tool_turn(&self, provider: super::Provider, endpoint: String, api_key: Option<String>, model_opt: Option<String>, system_prompt: String, messages: Vec<super::ToolChatMsg>, tools: Vec<super::ToolDef>) -> crate::error::AppResult<Option<super::ToolTurn>> {
        self.inner.send_tool_turn(provider, endpoint, api_key, model_opt, self.sys(system_prompt), messages, tools).await
    }
}

/// `Budget::Count` — 감싼 전송기에 **닿은** 호출마다(성공·실패 모두, Q5) 장부 `ai_usage` 에 `kind` 로 센다. 막지는 않는다.
/// 챗(`chat`, Q1)과 IPC 4종(`organize`·`translate`·`cleanup`·`generate`)이 쓴다 — 예전엔 `record_history` 가 감사 기록마다
/// main 의 프로바이더로 부수 기록했다(적용·거절도 호출로 셌다). 잠금은 호출이 끝난 뒤에만 잡는다.
pub struct Counted<'t, T> {
    inner: &'t T,
    db: &'t parking_lot::Mutex<rusqlite::Connection>,
    workspace_id: String,
    provider: String,
    kind: &'static str,
    feature: &'static str,
}

impl<'t, T> Counted<'t, T> {
    pub fn new(inner: &'t T, db: &'t parking_lot::Mutex<rusqlite::Connection>, workspace_id: String, provider: String, kind: &'static str, feature: &'static str) -> Self {
        Self { inner, db, workspace_id, provider, kind, feature }
    }
    fn count<R>(&self, out: R) -> R {
        super::budget::record_as(&self.db.lock(), &self.workspace_id, self.kind, &self.provider, self.feature);
        out
    }
}

impl<T: super::TextTransport> super::TextTransport for Counted<'_, T> {
    async fn send_text(&self, provider: super::Provider, endpoint: String, api_key: Option<String>, model_opt: Option<String>, system_prompt: String, user_text: String) -> crate::error::AppResult<String> {
        self.count(self.inner.send_text(provider, endpoint, api_key, model_opt, system_prompt, user_text).await)
    }
    async fn send_json(&self, provider: super::Provider, endpoint: String, api_key: Option<String>, model_opt: Option<String>, system_prompt: String, user_text: String, schema: serde_json::Value) -> crate::error::AppResult<serde_json::Value> {
        self.count(self.inner.send_json(provider, endpoint, api_key, model_opt, system_prompt, user_text, schema).await)
    }
    async fn send_text_schema(&self, provider: super::Provider, endpoint: String, api_key: Option<String>, model_opt: Option<String>, system_prompt: String, user_text: String, schema: serde_json::Value) -> crate::error::AppResult<String> {
        self.count(self.inner.send_text_schema(provider, endpoint, api_key, model_opt, system_prompt, user_text, schema).await)
    }
    async fn send_tool_turn(&self, provider: super::Provider, endpoint: String, api_key: Option<String>, model_opt: Option<String>, system_prompt: String, messages: Vec<super::ToolChatMsg>, tools: Vec<super::ToolDef>) -> crate::error::AppResult<Option<super::ToolTurn>> {
        self.count(self.inner.send_tool_turn(provider, endpoint, api_key, model_opt, system_prompt, messages, tools).await)
    }
}

impl<V: super::VisionTransport> super::VisionTransport for Counted<'_, V> {
    async fn send_vision(&self, provider: super::Provider, endpoint: String, api_key: Option<String>, model_opt: Option<String>, system_prompt: String, user_text: String, image_base64: String, mime: String) -> crate::error::AppResult<String> {
        self.count(self.inner.send_vision(provider, endpoint, api_key, model_opt, system_prompt, user_text, image_base64, mime).await)
    }
}

impl<T: super::TranslateTransport> super::TranslateTransport for Counted<'_, T> {
    async fn translate(&self, provider: super::Provider, endpoint: String, api_key: Option<String>, model_opt: Option<String>, text: String, target_lang: String) -> crate::error::AppResult<String> {
        self.count(self.inner.translate(provider, endpoint, api_key, model_opt, text, target_lang).await)
    }
}

pub struct Gateway;

impl Gateway {
    /// 동기·DB 읽기만. 1 프로필 → 2 프라이버시 → 3 정책 사다리 → 4 한도 순으로, 거절하면 뒤 단계는 실행하지 않는다.
    /// 거절은 `ai_gateway/refused_*` 로 진단에 남는다(같은 feature×코드는 프로세스 수명 동안 1회).
    pub fn admit(conn: &rusqlite::Connection, req: &AiRequest<'_>) -> Result<Admission, AiRefusal> {
        let r = Self::admit_inner(conn, req);
        if let Err(e) = &r {
            note(req.feature, e, if req.refuse == Refuse::Skip { "skipped" } else { "refused" });
        }
        r
    }

    // ── 6~7단계: 호출 + 기록(W3) ───────────────────────────────────────────────────────────────
    /// 호출 `fut` 을 기다린 뒤 **성공·실패 모두** 장부에 센다(Q5 — 전송기에 닿았던 호출). 거절된 요청은 여기까지 오지 않는다.
    /// 기록 실패는 `budget::record` 가 진단에 남긴다. 잠금은 호출이 끝난 뒤에만 잡는다(네트워크 대기 중에는 들고 있지 않는다).
    pub async fn settled<T>(db: &parking_lot::Mutex<rusqlite::Connection>, workspace_id: &str, provider: &str, feature: &'static str, fut: impl std::future::Future<Output = T>) -> T {
        let out = fut.await;
        super::budget::record(&db.lock(), workspace_id, provider, feature);
        out
    }

    /// `settled` 의 연결 공장 판 — 호출마다 연결을 새로 여는 수집 요약용.
    pub async fn settled_open<T>(open: &impl Fn() -> crate::error::AppResult<rusqlite::Connection>, workspace_id: &str, provider: &str, feature: &'static str, fut: impl std::future::Future<Output = T>) -> T {
        let out = fut.await;
        match open() {
            Ok(conn) => super::budget::record(&conn, workspace_id, provider, feature),
            Err(e) => crate::diag::warn("ai_gateway", "usage_record_failed", format!("{feature}: db open: {e}")),
        }
        out
    }

    /// **평가 하네스·시나리오 전용**(`*_eval.rs`·`*_scenarios.rs`·`tests/`) — 설정 없이 실전송기를 만든다. 운영 코드 금지(래칫이 센다).
    pub fn eval_text() -> super::RealTextTransport {
        super::RealTextTransport::new(None, None)
    }
    pub fn eval_vision() -> super::RealVisionTransport {
        super::RealVisionTransport::new(None, None)
    }

    /// 2단계만(이미 풀린 자격의 프라이버시) — 거절은 진단에 남고, 문구는 호출부가 표면별로 정한다(현행 유지).
    /// G1: 2단계를 **대상 노트북**의 `ai_enabled` 로 — 호출자가 값을 넣지 않고 관문이 `gate::ai_enabled_for(conn, workspace_id)` 로 직접 읽는다.
    /// 예전엔 호출자가 넘긴 bool(대개 활성 노트북 값)로 판정해, 활성 B 가 켜져 있으면 꺼진 노트북 A 의 일도 클라우드로 나갔다.
    pub fn check_privacy_in(feature: &'static str, conn: &rusqlite::Connection, workspace_id: &str, provider: &super::Provider, endpoint: &str) -> Result<Admitted, AiRefusal> {
        let ai_enabled = super::gate::ai_enabled_for(conn, workspace_id).map_err(|e| AiRefusal::Storage(e.to_string()))?;
        Self::check_privacy(feature, provider, endpoint, ai_enabled)
    }

    /// bool 판 — **이미 관문이 대상 노트북으로 푼 자격**(`Gateway::resolve`·`admit` 의 `Creds.ai_enabled`)에만 쓴다(워커 러너 4곳·연결 시험의
    /// 순수 판정·테스트). 새 호출처는 `check_privacy_in` — 래칫(`check-privacy`)이 파일별 수를 묶어 둔다.
    pub fn check_privacy(feature: &'static str, provider: &super::Provider, endpoint: &str, ai_enabled: bool) -> Result<Admitted, AiRefusal> {
        if super::privacy_gate_ok(provider, endpoint, ai_enabled) {
            return Ok(Admitted::mint());
        }
        note(feature, &AiRefusal::PrivacyBlocked, "refused");
        Err(AiRefusal::PrivacyBlocked)
    }

    /// 1단계만(프로필 → 자격 + 그 노트북의 `ai_enabled`) — **증표 없음**. 자격은 그냥 데이터라 이것만으로는 전송기를 못 만든다.
    /// 판정을 안쪽 러너에 미뤄 두는 워커(`automation::creds_for` — 프라이버시 거절을 실행 기록 `ai_disabled` 로 남긴다)용.
    pub fn resolve(conn: &rusqlite::Connection, req: &AiRequest<'_>) -> Result<super::plan::folder::Creds, AiRefusal> {
        Self::resolve_full(conn, req).map(|(c, _)| c)
    }

    /// `resolve` + 해석된 프로필(id·대체 모델·한도)이 담긴 원시 자격 — `admit` 이 증표와 한도에 쓴다.
    fn resolve_full(conn: &rusqlite::Connection, req: &AiRequest<'_>) -> Result<(super::plan::folder::Creds, super::AiCreds), AiRefusal> {
        let storage = |e: AppError| AiRefusal::Storage(e.to_string());
        let settings = crate::repo::settings::get_all(conn).map_err(storage)?;
        let c = match req.profile {
            ProfileSel::Default => super::resolve_ai_creds(&settings, None),
            ProfileSel::Id(id) if !super::profile_exists(&settings, id) => return Err(AiRefusal::ProfileMissing(id.to_string())),
            ProfileSel::Id(id) => super::resolve_ai_creds(&settings, Some(id)),
            ProfileSel::Service(key) => super::read_ai_creds_for(&settings, key),
        };
        let (provider, endpoint) = super::resolve_provider_and_endpoint(&c.provider.to_lowercase(), c.endpoint.clone()).map_err(|e| match e {
            AppError::Validation(m) => AiRefusal::ProviderInvalid(m),
            e => storage(e),
        })?;
        let ai_enabled = super::gate::ai_enabled_for(conn, req.workspace_id).map_err(storage)?;
        Ok((super::plan::folder::Creds { provider, endpoint, api_key: c.api_key.clone(), model: c.model.clone(), ai_enabled }, c))
    }

    /// 2 프라이버시(+ Q4 `require_enabled`) → 3 정책 사다리. `admit`·`probe` 공용.
    fn privacy_and_ladder(conn: &rusqlite::Connection, req: &AiRequest<'_>, provider: &super::Provider, endpoint: &str, ai_enabled: bool) -> Result<(), AiRefusal> {
        if !super::privacy_gate_ok(provider, endpoint, ai_enabled) || (req.require_enabled && !ai_enabled) {
            return Err(AiRefusal::PrivacyBlocked);
        }
        if let Level::Required(required) = req.level {
            let have = super::gate::policy_level_for(conn, req.workspace_id).map_err(|e| AiRefusal::Storage(e.to_string()))?;
            if have < required {
                return Err(AiRefusal::PolicyBlocked { required, have });
            }
        }
        Ok(())
    }

    /// 호출 없는 사전 판정(1~3단계) — 메뉴 노출·프로필 고르기 검사처럼 지금 부르지 않는 곳. 부작용 없음(증표도 안 낸다).
    /// 거절 진단은 `probe_*` 코드라 실제 거절(`refused_*`)과 섞이지 않는다.
    pub fn probe(conn: &rusqlite::Connection, req: &AiRequest<'_>) -> Result<(), AiRefusal> {
        let r = Self::resolve(conn, req).and_then(|c| Self::privacy_and_ladder(conn, req, &c.provider, &c.endpoint, c.ai_enabled));
        if let Err(e) = &r {
            note(req.feature, e, "probe");
        }
        r
    }

    /// `probe` 의 설정 맵 판 — 연결 없이 이미 읽은 자격만 보는 곳(트레이 메뉴의 "새 세션" 노출, `pet::chat_available`).
    pub fn probe_privacy(feature: &'static str, provider: &super::Provider, endpoint: &str, ai_enabled: bool) -> bool {
        let ok = super::privacy_gate_ok(provider, endpoint, ai_enabled);
        if !ok {
            note(feature, &AiRefusal::PrivacyBlocked, "probe");
        }
        ok
    }

    /// 4a 단계만 — 판정이 안쪽에 있는 경로(챗 한 턴·답변 역할, `pet_chat_turn`)가 자기 판정 자리에서 `admit` 과 같은 한도를 건다.
    /// 거절은 `ai_gateway/refused_profile_cap_reached` 진단(하루 1회).
    pub fn check_profile_cap(feature: &'static str, conn: &rusqlite::Connection, c: &super::AiCreds) -> Result<(), AiRefusal> {
        let r = Self::profile_cap(conn, c);
        if let Err(e) = &r {
            note(feature, e, "refused");
        }
        r
    }

    /// 0 = 없음. 세는 기준은 budget.rs 와 같다(전송기에 닿은 호출, 성공·실패 모두 — `call_log::finish` 가 쓴 프로필 표).
    /// ponytail: 한 번 통과한 증표로 여러 번 부르는 배치(워커 실행 하나·챗 읽기 도구 루프)는 들어올 때 한 번만 본다 — 한도를 조금 넘길 수 있다.
    fn profile_cap(conn: &rusqlite::Connection, c: &super::AiCreds) -> Result<(), AiRefusal> {
        if c.daily_call_cap <= 0 {
            return Ok(());
        }
        let used = super::usage::profile_calls_on(conn, &c.profile_id, &super::usage::local_day()).map_err(|e| AiRefusal::Storage(e.to_string()))?;
        if used >= c.daily_call_cap {
            return Err(AiRefusal::ProfileCapReached { profile_id: c.profile_id.clone(), cap: c.daily_call_cap, used });
        }
        Ok(())
    }

    fn admit_inner(conn: &rusqlite::Connection, req: &AiRequest<'_>) -> Result<Admission, AiRefusal> {
        let storage = |e: AppError| AiRefusal::Storage(e.to_string());
        // 1 프로필 해석
        let (creds, raw) = Self::resolve_full(conn, req)?;
        let (provider, endpoint, ai_enabled) = (&creds.provider, &creds.endpoint, creds.ai_enabled);
        Self::privacy_and_ladder(conn, req, provider, endpoint, ai_enabled)?;
        // 4a 프로필 하루 한도 — `Budget` 과 별개 축이라 match 밖(면제·세기만 요청도 걸린다).
        Self::profile_cap(conn, &raw)?;
        // 4b 자동화 총량
        if req.budget == Budget::Brain {
            let (cap, used) = (super::budget::cap(conn).map_err(storage)?, super::budget::used_today(conn).map_err(storage)?);
            if used >= cap {
                return Err(AiRefusal::BudgetSpent { cap, used });
            }
        }
        // 5 맥락 — 2단계가 이미 판정했다(Q2: 같은 조건). 읽기 실패·빈 맥락은 None(호출은 막지 않는다).
        let context_block = (req.context == ContextUse::Notebook).then(|| crate::repo::notebook_context::prompt_block(conn, req.workspace_id)).flatten();
        Ok(Admission { creds, profile_id: raw.profile_id.clone(), pass: Admitted::mint().with_profile(&raw), deadline: req.deadline, feature: req.feature, workspace_id: req.workspace_id.to_string(), context_block })
    }
}

/// 거절 진단 — `ai_gateway/<kind>_<code>`(`refused_`·`skipped_`·`probe_`). 같은 (feature, code) 는 **하루 1회**
/// (워커 틱이 쏟아내지 않게, 다음 날엔 다시 보인다). ponytail: 본 적 있는 키를 날짜째 메모리에 쌓는다 — 하루 몇 줄.
fn note(feature: &str, e: &AiRefusal, kind: &str) {
    use std::collections::HashSet;
    use std::sync::{Mutex, OnceLock};
    if matches!(e, AiRefusal::Storage(_)) {
        return; // 오류는 호출부가 올린다
    }
    let code = format!("{kind}_{}", e.code());
    static SEEN: OnceLock<Mutex<HashSet<(String, String, String)>>> = OnceLock::new();
    let key = (feature.to_string(), code.clone(), crate::util::today_local_iso());
    let first = SEEN.get_or_init(Default::default).lock().map(|mut s| s.insert(key)).unwrap_or(true);
    if first {
        let detail = match e {
            AiRefusal::BudgetSpent { cap, used } => format!("{feature}: {used}/{cap}"),
            AiRefusal::PolicyBlocked { required, have } => format!("{feature}: need {} have {}", required.as_str(), have.as_str()),
            _ => feature.to_string(),
        };
        crate::diag::warn("ai_gateway", &code, detail);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup(entries: &[(&str, serde_json::Value)]) -> (rusqlite::Connection, String) {
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::db::migrations::apply(&mut conn, &crate::db::migrations::migrations()).unwrap();
        crate::db::migrations::seed(&mut conn).unwrap();
        let ws: String = conn.query_row("SELECT id FROM workspaces LIMIT 1", [], |r| r.get(0)).unwrap();
        let map = entries.iter().map(|(k, v)| (k.to_string(), v.clone())).collect();
        crate::repo::settings::set(&mut conn, &map).unwrap();
        (conn, ws)
    }

    fn req<'a>(ws: &'a str, level: Level, budget: Budget) -> AiRequest<'a> {
        AiRequest { feature: "test:feature", workspace_id: ws, profile: ProfileSel::Default, level, budget, context: ContextUse::None, deadline: Deadline::Interactive, refuse: Refuse::Err, require_enabled: false }
    }

    /// 단계별 거절 표 — 거절은 순서대로 privacy → policy → budget 이고 통과하면 자격이 나온다.
    #[test]
    fn admit_refuses_stage_by_stage() {
        let org = Level::Required(AiPolicyLevel::Organize);
        let (conn, ws) = setup(&[]);
        assert!(Gateway::admit(&conn, &req(&ws, org, Budget::Brain)).is_ok(), "로컬 기본은 통과");

        let (conn, ws) = setup(&[("ai_provider", serde_json::json!("openai")), ("ai_api_key", serde_json::json!("k"))]);
        assert_eq!(Gateway::admit(&conn, &req(&ws, org, Budget::Brain)).err(), Some(AiRefusal::PrivacyBlocked), "클라우드 + ai_enabled=false");

        let (conn, ws) = setup(&[("ai_provider", serde_json::json!("openai")), ("ai_enabled", serde_json::json!(true)), ("ai_policy_level", serde_json::json!("gather"))]);
        assert_eq!(
            Gateway::admit(&conn, &req(&ws, org, Budget::Brain)).err(),
            Some(AiRefusal::PolicyBlocked { required: AiPolicyLevel::Organize, have: AiPolicyLevel::Gather })
        );
        assert!(Gateway::admit(&conn, &req(&ws, Level::Exempt("test"), Budget::Brain)).is_ok(), "면제는 사다리를 건너뛴다");

        let (conn, ws) = setup(&[("brain_daily_call_cap", serde_json::json!(0))]);
        assert_eq!(Gateway::admit(&conn, &req(&ws, org, Budget::Brain)).err(), Some(AiRefusal::BudgetSpent { cap: 0, used: 0 }));
        assert!(Gateway::admit(&conn, &req(&ws, org, Budget::Count)).is_ok(), "Count 는 막지 않는다");
    }

    // ── W5: 5단계 맥락 (Q2 — 맥락을 싣는 조건 = 호출 게이트와 같은 조건) ─────────────────────────────
    fn ctx_req<'a>(ws: &'a str, context: ContextUse) -> AiRequest<'a> {
        AiRequest { context, ..req(ws, Level::Exempt("test"), Budget::Count) }
    }

    #[test]
    fn local_model_gets_the_notebook_context_even_with_ai_enabled_off() {
        let (conn, ws) = setup(&[]); // ollama + loopback, ai_enabled=false → 게이트는 통과
        crate::repo::notebook_context::set(&conn, &ws, "me", "디자이너다").unwrap();
        let block = Gateway::admit(&conn, &ctx_req(&ws, ContextUse::Notebook)).unwrap().context_block.unwrap();
        assert!(block.contains("디자이너다"), "{block}");
        assert!(Gateway::admit(&conn, &ctx_req(&ws, ContextUse::None)).unwrap().context_block.is_none(), "요청하지 않으면 싣지 않는다");
    }

    #[test]
    fn cloud_with_ai_enabled_off_is_refused_before_context_is_ever_read() {
        let (conn, ws) = setup(&[("ai_provider", serde_json::json!("openai")), ("ai_api_key", serde_json::json!("k"))]);
        crate::repo::notebook_context::set(&conn, &ws, "me", "비밀").unwrap();
        assert_eq!(Gateway::admit(&conn, &ctx_req(&ws, ContextUse::Notebook)).err(), Some(AiRefusal::PrivacyBlocked));
    }

    #[test]
    fn context_block_is_capped() {
        let (conn, ws) = setup(&[]);
        crate::repo::notebook_context::set(&conn, &ws, "standards", &"가".repeat(crate::repo::notebook_context::SECTION_MAX_CHARS)).unwrap();
        let block = Gateway::admit(&conn, &ctx_req(&ws, ContextUse::Notebook)).unwrap().context_block.unwrap();
        assert!(block.chars().count() < crate::repo::notebook_context::PROMPT_CAP_CHARS + 100);
    }

    #[tokio::test]
    async fn contextual_transport_appends_the_block_to_the_system_prompt_only() {
        use std::sync::Mutex;
        struct Spy(Mutex<Vec<(String, String)>>);
        impl super::super::TextTransport for Spy {
            async fn send_text(&self, _: super::super::Provider, _: String, _: Option<String>, _: Option<String>, system: String, user: String) -> crate::error::AppResult<String> {
                self.0.lock().unwrap().push((system, user));
                Ok(String::new())
            }
        }
        let spy = Spy(Mutex::new(Vec::new()));
        let ctx = Contextual::new(&spy, Some("[노트북 맥락] X".into()));
        super::super::TextTransport::send_text(&ctx, super::super::Provider::Ollama, String::new(), None, None, "SYS".into(), "USER".into()).await.unwrap();
        let none = Contextual::new(&spy, None);
        super::super::TextTransport::send_text(&none, super::super::Provider::Ollama, String::new(), None, None, "SYS".into(), "USER".into()).await.unwrap();
        let calls = spy.0.lock().unwrap();
        assert_eq!(calls[0], ("SYS

[노트북 맥락] X".to_string(), "USER".to_string()));
        assert_eq!(calls[1], ("SYS".to_string(), "USER".to_string()), "블록이 없으면 그대로");
    }

    // ── W0·W2①: 기능 표 — 클라우드 + ai_enabled=false 면 어느 기능도 증표를 못 받는다(= 실전송기 0개) ────────────
    /// 관문을 지나는 모든 기능. 코드에 새 feature 가 생기면 아래 `every_gateway_feature_in_the_code_is_in_the_table` 이 실패한다 —
    /// 표에 넣는 순간 이 표 주도 거절 단언을 함께 받는다. 실제 경로의 "전송기 0회" 는 호출부별 테스트(commands/ai·pet·automation·collect)가 지킨다.
    const FEATURES: &[&str] = &[
        "ai:organize", "ai:plan_folder", "ai:test_connection", "ai:transcribe",
        "ask:cleanup", "ask:generate", "ask:organize", "ask:translate",
        "brain:classify", "brain:draft_steps", "brain:knowledge", "brain:nl_action", "brain:nl_refine",
        "brain:profile_pick", "brain:propose_roles", "brain:role", "brain:run",
        "chat:available", "chat:capture_vision", "chat:save_summary", "chat:turn",
        "collect:source_nl", "collect:summary", "link:summary", "sync:ledger_parse",
    ];

    #[test]
    fn cloud_with_ai_enabled_off_refuses_every_feature_in_the_table() {
        let (conn, ws) = setup(&[("ai_provider", serde_json::json!("openai")), ("ai_api_key", serde_json::json!("k")), ("ai_policy_level", serde_json::json!("organize"))]);
        for &feature in FEATURES {
            assert!(Gateway::check_privacy(feature, &super::super::Provider::OpenAI, "https://api.openai.com/v1", false).is_err(), "{feature}");
            for budget in [Budget::Brain, Budget::Count, Budget::Exempt("t")] {
                let r = AiRequest { feature, ..req(&ws, Level::Exempt("t"), budget) };
                assert_eq!(Gateway::admit(&conn, &r).err(), Some(AiRefusal::PrivacyBlocked), "{feature}");
                assert_eq!(Gateway::probe(&conn, &r).err(), Some(AiRefusal::PrivacyBlocked), "{feature}");
            }
        }
        // Q4: 로컬이어도 require_enabled 면 ai_enabled=false 에서 거절(링크 요약)
        let (conn, ws) = setup(&[]);
        let r = AiRequest { feature: "link:summary", require_enabled: true, ..req(&ws, Level::Exempt("t"), Budget::Count) };
        assert_eq!(Gateway::admit(&conn, &r).err(), Some(AiRefusal::PrivacyBlocked));
        assert!(Gateway::admit(&conn, &AiRequest { require_enabled: false, ..r }).is_ok(), "같은 요청도 require_enabled 가 없으면 로컬은 통과");
    }

    #[test]
    fn every_gateway_feature_in_the_code_is_in_the_table() {
        let re = regex::Regex::new(r#"(?s)(?:check_privacy|probe_privacy|service_pass|tidy_pass|admit_tidy|ipc_creds|settled|settled_open)\([^;]*?"([a-z_]+:[a-z_]+)"|feature: "([a-z_]+:[a-z_]+)""#).unwrap();
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for e in std::fs::read_dir(dir).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() { walk(&p, out) } else if p.extension().is_some_and(|x| x == "rs") { out.push(p) }
            }
        }
        let mut files = Vec::new();
        walk(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut files);
        let mut missing = std::collections::BTreeSet::new();
        for f in files {
            let text = std::fs::read_to_string(&f).unwrap();
            for c in re.captures_iter(&text) {
                let name = c.get(1).or_else(|| c.get(2)).unwrap().as_str();
                if !name.starts_with("test:") && !name.ends_with(":test") && !FEATURES.contains(&name) {
                    missing.insert(format!("{name} ({})", f.file_name().unwrap().to_string_lossy()));
                }
            }
        }
        assert!(missing.is_empty(), "관문 feature 표(FEATURES)에 없는 기능: {missing:?}");
    }

    // ── W3 ③: 거절된 요청은 전송 로그(ai_usage_daily)에도 행을 남기지 않는다 — 증표가 없으면 전송기가 없다 ─────────────
    #[test]
    fn a_refused_request_leaves_no_ai_usage_daily_row() {
        let (conn, ws) = setup(&[("ai_provider", serde_json::json!("openai")), ("ai_api_key", serde_json::json!("k"))]);
        assert!(Gateway::admit(&conn, &req(&ws, Level::Exempt("t"), Budget::Count)).is_err());
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM ai_usage_daily", [], |r| r.get(0)).unwrap();
        let m: i64 = conn.query_row("SELECT COUNT(*) FROM ai_usage", [], |r| r.get(0)).unwrap();
        assert_eq!((n, m), (0, 0));
    }

    // ── PLAN-2026-11-20 W2: 대체 모델·호출 기록의 프로필 id 는 **해석된 프로필의 것** ─────────────────────────────────────
    fn profiles_setup(extra: &[(&str, serde_json::Value)]) -> (rusqlite::Connection, String) {
        let mut entries = vec![
            ("ai_model_fallback", serde_json::json!("gemini-main-fallback")),
            (
                "ai_profiles",
                serde_json::json!([
                    { "id": "local", "name": "로컬", "provider": "ollama", "endpoint": "", "api_key": "", "model": "llama3.2" },
                    { "id": "work", "name": "업무", "provider": "ollama", "endpoint": "", "api_key": "", "model": "qwen3", "model_fallback": "qwen3-small", "daily_call_cap": 2 }
                ]),
            ),
        ];
        entries.extend(extra.iter().cloned());
        setup(&entries)
    }

    fn admitted_text(conn: &rusqlite::Connection, ws: &str, profile: ProfileSel<'_>, budget: Budget) -> Result<(String, super::super::RealTextTransport), AiRefusal> {
        let adm = Gateway::admit(conn, &AiRequest { profile, ..req(ws, Level::Exempt("t"), budget) })?;
        let t = adm.pass.text(conn, Deadline::Interactive);
        Ok((adm.profile_id, t))
    }

    #[test]
    fn each_profile_gets_its_own_fallback_model_and_id() {
        let (conn, ws) = profiles_setup(&[]);
        let (id, t) = admitted_text(&conn, &ws, ProfileSel::Default, Budget::Count).unwrap();
        assert_eq!((id.as_str(), t.profile_id.as_deref(), t.fallback_model.as_deref()), ("main", Some("main"), Some("gemini-main-fallback")));
        // Ollama 추가 프로필은 메인의 대체 모델을 물려받지 않는다(예전 전역 한 값의 결함).
        let (id, t) = admitted_text(&conn, &ws, ProfileSel::Id("local"), Budget::Count).unwrap();
        assert_eq!((id.as_str(), t.fallback_model.as_deref()), ("local", None));
        let (_, t) = admitted_text(&conn, &ws, ProfileSel::Id("work"), Budget::Count).unwrap();
        assert_eq!(t.fallback_model.as_deref(), Some("qwen3-small"));
        // 기본이 추가 프로필이면 그 프로필의 대체 모델·id.
        let (conn, ws) = profiles_setup(&[("ai_default_profile", serde_json::json!("work"))]);
        let (id, t) = admitted_text(&conn, &ws, ProfileSel::Default, Budget::Count).unwrap();
        assert_eq!((id.as_str(), t.fallback_model.as_deref()), ("work", Some("qwen3-small")));
        // 서비스 키가 모르는 id 면 기본으로 폴백한 **뒤**의 id 가 실린다.
        let (conn, ws) = profiles_setup(&[("chat_ai_profile", serde_json::json!("ghost"))]);
        let (id, t) = admitted_text(&conn, &ws, ProfileSel::Service("chat_ai_profile"), Budget::Count).unwrap();
        assert_eq!((id.as_str(), t.profile_id.as_deref()), ("main", Some("main")));
        // 판정만 하는 경로(연결 시험 초안)는 프로필이 없다 — 기록·한도 대상 아님.
        let pass = Gateway::check_privacy("t", &super::super::Provider::Ollama, "http://127.0.0.1:11434", false).unwrap();
        let t = pass.text(&conn, Deadline::Interactive);
        assert_eq!((t.profile_id.as_deref(), t.fallback_model.as_deref()), (None, None));
        let c = super::super::resolve_ai_creds(&crate::repo::settings::get_all(&conn).unwrap(), Some("work"));
        assert_eq!(pass.with_profile(&c).audio().profile_id.as_deref(), Some("work"));
    }

    fn calls_today(conn: &rusqlite::Connection, profile_id: &str, n: i64) {
        let d = super::super::usage::UsageDelta { day: super::super::usage::local_day(), feature: "chat".into(), tier: "T2", calls: n, ..Default::default() };
        super::super::usage::upsert_profile_daily(conn, profile_id, &d).unwrap();
    }

    #[test]
    fn the_profile_daily_cap_refuses_at_the_cap_on_every_budget_path() {
        let (conn, ws) = profiles_setup(&[("ai_main_daily_call_cap", serde_json::json!(3))]);
        let capped = |conn: &rusqlite::Connection, p: ProfileSel<'_>, b: Budget| admitted_text(conn, &ws, p, b).err();
        calls_today(&conn, "main", 2);
        assert_eq!(capped(&conn, ProfileSel::Default, Budget::Count), None, "한도 아래(2/3)");
        calls_today(&conn, "main", 1);
        let at = Some(AiRefusal::ProfileCapReached { profile_id: "main".into(), cap: 3, used: 3 });
        for b in [Budget::Count, Budget::Exempt("t"), Budget::Brain] {
            assert_eq!(capped(&conn, ProfileSel::Default, b), at, "한도에 닿으면(3/3) 어느 Budget 이든 거절: {b:?}");
        }
        calls_today(&conn, "main", 5);
        assert!(matches!(capped(&conn, ProfileSel::Default, Budget::Count), Some(AiRefusal::ProfileCapReached { used: 8, .. })), "넘김");
        // 다른 프로필은 자기 축 — local 은 한도 없음, work 는 자기 한도(2).
        assert_eq!(capped(&conn, ProfileSel::Id("local"), Budget::Count), None);
        calls_today(&conn, "work", 2);
        assert_eq!(capped(&conn, ProfileSel::Id("work"), Budget::Count), Some(AiRefusal::ProfileCapReached { profile_id: "work".into(), cap: 2, used: 2 }));
        // 0 = 없음.
        let (conn, ws2) = profiles_setup(&[("ai_main_daily_call_cap", serde_json::json!(0))]);
        calls_today(&conn, "main", 100);
        assert!(admitted_text(&conn, &ws2, ProfileSel::Default, Budget::Count).is_ok());
    }

    /// 판정만 하는 경로의 유일한 프로필 붙이기(`for_profile`)도 같은 한도 — 사람이 부르는 경로는 그 거절을 VALIDATION `profile_cap_reached:` 로 올린다.
    #[test]
    fn for_profile_applies_the_same_cap_as_admit() {
        let (conn, _ws) = profiles_setup(&[]);
        let settings = crate::repo::settings::get_all(&conn).unwrap();
        let work = super::super::resolve_ai_creds(&settings, Some("work"));
        let pass = || Gateway::check_privacy("t", &super::super::Provider::Ollama, "http://127.0.0.1:11434", false).unwrap();
        assert_eq!(pass().for_profile("t", &conn, &work).unwrap().profile_id().as_deref(), Some("work"), "한도 아래(0/2)");
        calls_today(&conn, "work", 2);
        let refused = pass().for_profile("collect:source_nl", &conn, &work).err().expect("2/2 = 거절");
        assert!(is_profile_cap(&refused.into_app_error(Surface::Interactive)));
        let local = super::super::resolve_ai_creds(&settings, Some("local"));
        assert!(pass().for_profile("t", &conn, &local).is_ok(), "다른 프로필은 자기 축");
    }

    #[test]
    fn the_profile_cap_refusal_has_a_stable_machine_readable_shape() {
        let r = AiRefusal::ProfileCapReached { profile_id: "work".into(), cap: 2, used: 2 };
        assert_eq!(r.code(), "profile_cap_reached");
        for surface in [Surface::Interactive, Surface::Automation] {
            let e = r.clone().into_app_error(surface);
            assert!(is_profile_cap(&e), "{e:?}");
            let v = serde_json::to_value(&e).unwrap();
            assert_eq!(v["code"], "VALIDATION");
            assert!(v["message"].as_str().unwrap().starts_with("profile_cap_reached: AI profile 'work'"), "{v}");
        }
        assert!(!is_profile_cap(&AiRefusal::BudgetSpent { cap: 1, used: 1 }.into_app_error(Surface::Automation)));
    }

    // ── W3 ④: 워커 경로도 대체 모델 설정(`ai_model_fallback`)을 읽는다 — 예전 `background()` 는 `new(None)` 이었다 ─────────
    #[test]
    fn the_worker_path_transport_carries_the_fallback_model_setting() {
        let (conn, ws) = setup(&[("ai_model_fallback", serde_json::json!("second-model")), ("ai_policy_level", serde_json::json!("organize"))]);
        let (_creds, pass) = crate::automation::creds_for(&conn, &ws, "").unwrap();
        let t = pass.expect("로컬 기본 프로필은 통과").text(&conn, Deadline::Background);
        assert_eq!(t.fallback_model.as_deref(), Some("second-model"));
        assert_eq!(t.deadline(), super::super::transport::BACKGROUND_OPERATION_DEADLINE);
        // 클라우드 + ai_enabled=false → 자격은 나오지만 증표는 없다(러너가 ai_disabled 로 멈춘다)
        let (conn, ws) = setup(&[("ai_provider", serde_json::json!("openai")), ("ai_api_key", serde_json::json!("k")), ("ai_policy_level", serde_json::json!("organize"))]);
        let (creds, pass) = crate::automation::creds_for(&conn, &ws, "").unwrap();
        assert!(pass.is_none() && !creds.ai_enabled);
    }

    // ── W1: 장부 작성자 하나 ────────────────────────────────────────────────────────────────────────
    fn usage(conn: &rusqlite::Connection) -> Vec<(String, String, i64)> {
        let mut st = conn.prepare("SELECT action_type, provider, calls FROM ai_usage ORDER BY action_type").unwrap();
        st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().map(Result::unwrap).collect()
    }

    /// `Counted` 는 전송기에 닿은 호출을 성공·실패 모두 해석된 **프로필의** 프로바이더로 센다(예전 부수 기록은 main 의 것).
    #[tokio::test]
    async fn counted_records_every_call_that_reached_the_transport_with_the_profiles_provider() {
        struct Flaky(std::sync::atomic::AtomicUsize);
        impl super::super::TextTransport for Flaky {
            async fn send_text(&self, _: super::super::Provider, _: String, _: Option<String>, _: Option<String>, _: String, _: String) -> crate::error::AppResult<String> {
                if self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 { Ok("ok".into()) } else { Err(AppError::Io("down".into())) }
            }
        }
        let (conn, ws) = setup(&[
            ("ai_provider", serde_json::json!("ollama")),
            ("ai_enabled", serde_json::json!(true)),
            ("ai_profiles", serde_json::json!([{ "id": "work", "name": "work", "provider": "claude", "endpoint": "", "api_key": "k", "model": "" }])),
        ]);
        let adm = Gateway::admit(&conn, &AiRequest { profile: ProfileSel::Id("work"), ..req(&ws, Level::Exempt("test"), Budget::Count) }).unwrap();
        let db = parking_lot::Mutex::new(conn);
        let flaky = Flaky(Default::default());
        let t = adm.counted(&flaky, &db, "translate");
        use super::super::TextTransport;
        assert!(t.send_text(super::super::Provider::Claude, String::new(), None, None, String::new(), String::new()).await.is_ok());
        assert!(t.send_text(super::super::Provider::Claude, String::new(), None, None, String::new(), String::new()).await.is_err());
        assert_eq!(usage(&db.lock()), vec![("translate".to_string(), "claude".to_string(), 2)]);
        assert_eq!(super::super::budget::used_today(&db.lock()).unwrap(), 0, "Count 종류는 한도에 들지 않는다");
    }

    /// 감사 기록은 호출 수가 아니다 — `record_history` 는 더 이상 `ai_usage` 를 쓰지 않는다(적용·거절 기록이 호출로 세지던 이중 기록 제거).
    #[test]
    fn audit_history_no_longer_writes_the_usage_ledger() {
        let (conn, ws) = setup(&[]);
        super::super::history::record_history(&conn, &ws, None, "organize.applied", None, "x").unwrap();
        assert!(usage(&conn).is_empty());
    }

    #[test]
    fn context_is_trimmed_first_to_fit_the_input_cap() {
        let block = Some("가".repeat(100));
        assert_eq!(fit_context(block.clone(), 10, 1000).map(|b| b.chars().count()), Some(100), "여유가 있으면 그대로");
        assert_eq!(fit_context(block.clone(), 950, 1000).map(|b| b.chars().count()), Some(50), "남은 만큼만");
        assert_eq!(fit_context(block, 1000, 1000), None, "입력이 상한을 다 쓰면 맥락은 빠진다");
        assert_eq!(fit_context(None, 0, 1000), None);
    }

    /// G4: 없는 프로필 id 는 기본 프로필로 새지 않고 거절된다(로컬 전용으로 고른 카드·프리셋이 클라우드 기본으로 가던 길).
    #[test]
    fn a_missing_profile_id_is_refused_not_silently_defaulted() {
        let (conn, ws) = setup(&[("ai_provider", serde_json::json!("openai")), ("ai_enabled", serde_json::json!(true))]);
        let r = AiRequest { profile: ProfileSel::Id("ghost"), ..req(&ws, Level::Exempt("t"), Budget::Count) };
        assert_eq!(Gateway::admit(&conn, &r).err(), Some(AiRefusal::ProfileMissing("ghost".into())));
        assert_eq!(Gateway::probe(&conn, &r).err(), Some(AiRefusal::ProfileMissing("ghost".into())));
        match AiRefusal::ProfileMissing("ghost".into()).into_app_error(Surface::Interactive) {
            AppError::Validation(m) => assert!(m.contains("'ghost' no longer exists"), "{m}"),
            e => panic!("{e:?}"),
        }
        assert!(Gateway::admit(&conn, &AiRequest { profile: ProfileSel::Id("main"), ..r }).is_ok(), "main 은 늘 있다");
    }

    /// G1: `check_privacy_in` 은 호출자가 아니라 대상 노트북의 값을 읽는다 — 활성 B 가 켜져 있어도 꺼진 A 는 거절.
    #[test]
    fn check_privacy_in_reads_the_target_notebook_not_the_active_one() {
        let (mut conn, b) = setup(&[("ai_enabled", serde_json::json!(true))]);
        let a = crate::repo::workspaces::create(&mut conn, "A").unwrap().id;
        let cloud = (super::super::Provider::OpenAI, "https://api.openai.com/v1");
        assert!(Gateway::check_privacy_in("t", &conn, &b, &cloud.0, cloud.1).is_ok());
        assert_eq!(Gateway::check_privacy_in("t", &conn, &a, &cloud.0, cloud.1).err(), Some(AiRefusal::PrivacyBlocked));
    }

    #[test]
    fn automation_policy_message_is_the_legacy_one() {
        match (AiRefusal::PolicyBlocked { required: AiPolicyLevel::Organize, have: AiPolicyLevel::Refine }).into_app_error(Surface::Automation) {
            AppError::Validation(m) => assert_eq!(m, "AI policy level must be 'organize' for this notebook"),
            e => panic!("{e:?}"),
        }
    }

    #[test]
    fn refusal_codes_are_the_legacy_strings() {
        assert_eq!(AiRefusal::PrivacyBlocked.code(), "ai_disabled");
        assert_eq!(AiRefusal::BudgetSpent { cap: 200, used: 200 }.code(), "daily_cap_reached");
    }

    #[test]
    fn privacy_message_differs_per_surface_like_today() {
        let m = |s| match AiRefusal::PrivacyBlocked.into_app_error(s) {
            AppError::Validation(m) => m,
            e => panic!("{e:?}"),
        };
        assert_eq!(m(Surface::Interactive), "cloud AI requires ai_enabled (Settings > AI)");
        assert!(m(Surface::Automation).starts_with("this notebook does not send notes to external AI"));
    }

    #[test]
    fn budget_message_names_the_cap() {
        match (AiRefusal::BudgetSpent { cap: 7, used: 7 }).into_app_error(Surface::Automation) {
            AppError::Validation(m) => assert_eq!(m, "today's AI call limit (7) is used up"),
            e => panic!("{e:?}"),
        }
    }
}
