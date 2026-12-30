// repo/ai/gate.rs — AI 가 노트에 손대도 되는지의 판정 두 벌(PLAN-2026-10-08 W1, M1 §0).
//
// ① **노트북 단위 게이트** — `ai_enabled`·`ai_policy_level` 은 노트북 키인데 기존 판독기(`settings::get_all`)는
//    **활성 노트북**만 본다(F2). 워커는 활성이 아닌 노트북에도 쓰므로 연결·노트북 id 로 읽는 판독기가 따로 필요하다.
// ② **역할 폴더 판정** — 폴더가 어떤 역할이고(`folder_role`) 그 역할이 이 동작을 해도 되는가(`folder_allows`).
//    권한표는 코드 고정이다(M1 §0, 설정 없음) — 표 자체는 `automation::policy::role_allows`(L7, 판정 한 곳). 판정은 `plan_apply` 한 지점에서 자동화 호출자에게만 건다.
use crate::error::{db as dberr, AppResult};
use crate::repo::{settings, settings_schema};
use rusqlite::Connection;

/// §6-A 전역 AI 정책 사다리(docs/PLAN-2026-08-30-ai-surface-and-clients.md §2·§6-A) — 3계층(손질/정돈/수집).
/// 선언 순서가 곧 랭크다(derive(PartialOrd, Ord) 는 variant 선언 순서를 따른다) — Gather < Refine < Organize.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum AiPolicyLevel {
    Gather,
    Refine,
    Organize,
}

impl AiPolicyLevel {
    /// 알 수 없는 값(오타·구버전 프런트가 보낸 값)과 결측 키는 전부 Organize(가장 넓음)로 폴백한다 —
    /// settings_schema.rs::default_settings 의 시드값("organize")과 반드시 같아야 한다("기존 동작 유지").
    pub(crate) fn parse(raw: &str) -> Self {
        match raw {
            "gather" => AiPolicyLevel::Gather,
            "refine" => AiPolicyLevel::Refine,
            _ => AiPolicyLevel::Organize,
        }
    }

    pub(crate) fn as_str(&self) -> &'static str {
        match self {
            AiPolicyLevel::Gather => "gather",
            AiPolicyLevel::Refine => "refine",
            AiPolicyLevel::Organize => "organize",
        }
    }
}

/// 노트북 키 하나 — 그 노트북의 저장 행, 없으면 기본값(`get_all` 의 노트북 규칙과 같다: 전역 행은 보지 않는다).
fn notebook_value(conn: &Connection, workspace_id: &str, key: &str) -> AppResult<Option<serde_json::Value>> {
    if let Some(v) = settings::notebook_setting_raw(conn, workspace_id, key)? {
        return Ok(Some(v));
    }
    Ok(settings_schema::default_settings(workspace_id)
        .into_iter()
        .find(|(k, _)| *k == key)
        .and_then(|(_, v)| serde_json::from_str(&v).ok()))
}

/// 이 노트북의 `ai_enabled`(프라이버시 게이트). 활성 노트북이 아니어도 그 노트북 값을 읽는다.
pub(crate) fn ai_enabled_for(conn: &Connection, workspace_id: &str) -> AppResult<bool> {
    Ok(notebook_value(conn, workspace_id, "ai_enabled")?.and_then(|v| v.as_bool()).unwrap_or(false))
}

/// 이 노트북의 `ai_policy_level`. 결측·모르는 값은 Organize(`AiPolicyLevel::parse`).
pub(crate) fn policy_level_for(conn: &Connection, workspace_id: &str) -> AppResult<AiPolicyLevel> {
    Ok(notebook_value(conn, workspace_id, "ai_policy_level")?
        .as_ref()
        .and_then(|v| v.as_str())
        .map(AiPolicyLevel::parse)
        .unwrap_or(AiPolicyLevel::Organize))
}

// ── 역할 폴더 ───────────────────────────────────────────────────────────────────────────────

/// 자동화가 폴더를 다루는 자격. `None`(= `folder_role` 의 반환) 은 "전부 거부" — AI 제외 폴더거나 `rules` 없는
/// 사용자 폴더다(M1 §0 마지막 두 행).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    /// 원천(받은편지함) — 노트를 옮겨 낸다.
    Source,
    /// 자료 — 옮겨 받고 메타(날짜·지역·태그 더하기·일정)를 붙인다.
    Material,
    /// 기록 — 자료와 같고 **상태**도 붙인다.
    Record,
    /// 위키(노트북당 1) — 주제 노트를 만들고 가꾼다.
    Wiki,
    /// `rules` 가 있는 사용자 폴더 — 옮겨 받기만.
    Rules,
    /// 성격 작업(방식 골격, M2) — 옮겨 받고·내고 태그·메타를 붙인다. 다시 쓰기는 승인 경로뿐.
    Work,
    /// 성격 지침(`auto_role='guide'`) — 사람 것, AI 는 읽기만(어떤 동작도 허용하지 않는다).
    Guide,
    /// 성격 보관 — 옮겨 받기만.
    Archive,
}

impl Role {
    /// 모델 프롬프트에 보일 역할 이름.
    pub fn label(self) -> &'static str {
        match self {
            Role::Source => "source",
            Role::Material => "material",
            Role::Record => "record",
            Role::Wiki => "wiki",
            Role::Rules => "rules",
            Role::Work => "work",
            Role::Guide => "guide",
            Role::Archive => "archive",
        }
    }
}

/// 권한표의 열(동작 종류). 같은 종류를 한 판정으로 묶어 plan_apply 가 폴더마다 `folder_allows` 한 번씩 부른다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActionKind {
    /// 노트가 **나가는** 폴더에 대한 판정.
    MoveOut,
    /// 노트가 **들어가는** 폴더에 대한 판정.
    MoveIn,
    /// 날짜·지역·태그 더하기 (제목·태그 빼기는 §0 공통 금지라 plan_apply 가 따로 거부).
    SetMeta,
    /// **비어 있는** 날짜·지역만 채우기(오너 2026-12-29) — `SetMeta` 가 되는 폴더 + 지침 있는 사용자 폴더. 빈 칸인지는 `plan_apply` 가 다시 본다.
    FillEmptyMeta,
    SetStatus,
    CreateNote,
    AppendSection,
    AppendToSection,
    UpdateSection,
    LinkNotes,
    /// 어느 역할에도 허용되지 않는 동작 — 삭제·휴지통·병합·기존 `UpdateNote` 덮어쓰기.
    Destructive,
}

/// 폴더의 역할. 순서: AI 제외 → 거부(제외가 항상 이긴다) · `auto_role` → 그 역할 · `rules` 있는 사용자 폴더 → `Rules` ·
/// 그 밖(= `rules` 없는 사용자 폴더) → 거부. 역할 폴더는 `rules` 가 비어도 역할이다(지침이 없을 뿐 폴더의 신분은 그대로).
/// **유일한 상속**(M2): 역할 없는 폴더의 부모가 묶음 안(부모의 부모가 있음) 작업·자료 폴더면 그 성격을 물려받는다 — 방식의 하위 폴더("1 프로젝트 / 앱 출시")가
/// 분류 목적지가 되고, 자기 `rules` 는 "들어오는 것"(분류 기준)으로 실린다. 목적지 목록과 옮기기 관문이 둘 다 이 함수를 지나서 한 곳에서 정한다.
/// 묶음 포인터를 보지 않는다(깊이 2 는 묶음 안에서만 생기므로 "부모에게 부모가 있다" = 묶음 안).
pub fn folder_role(conn: &Connection, folder_id: &str) -> AppResult<Option<Role>> {
    // 제외는 부모·조부모에게서 상속한다(PLAN-2026-10-29-subfolders 0-7, V128) — `rules` 는 상속하지 않는다.
    let Some((_, ai_excluded)) = crate::repo::folders::effective_exclusions(conn, folder_id)? else { return Ok(None) };
    if ai_excluded {
        return Ok(None);
    }
    let (rules, auto_role, parent_role, grand): (Option<String>, Option<String>, Option<String>, Option<String>) = conn
        .query_row(
            "SELECT f.rules, f.auto_role, p.auto_role, p.parent_id FROM folders f LEFT JOIN folders p ON p.id = f.parent_id WHERE f.id=?1",
            [folder_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(dberr)?;
    let inherited = if grand.is_some() { parent_role.as_deref().filter(|r| matches!(*r, "work" | "material")) } else { None };
    Ok(match auto_role.as_deref().or(inherited) {
        Some("source") => Some(Role::Source),
        Some("material") => Some(Role::Material),
        Some("record") => Some(Role::Record),
        Some("wiki") => Some(Role::Wiki),
        Some("work") => Some(Role::Work),
        Some("guide") => Some(Role::Guide),
        Some("archive") => Some(Role::Archive),
        _ => rules.filter(|r| !r.trim().is_empty()).map(|_| Role::Rules),
    })
}

/// 폴더가 AI 제외인가 — 역할과 무관하게 **모든 호출자**(수동 계획 포함)에 거는 판정이자 **앱 전체의 한 관문**(자기 OR 부모).
/// **폴더를 못 찾으면 제외**(프라이버시 쪽 — 오너 2026-11-09, 감사 D5). 예전엔 이 함수만 "없음 → 허용"이고 `okf` 는 "없음 → 제외"라 폴백이 반대였다.
/// 집합을 거르는 SQL(`TIDY_ELIGIBLE_SQL`·`not_excluded_by_parent!`)은 같은 정의를 SQL 로 쓴 짝이고, 어긋나지 않는다는 건 테스트가 지킨다.
pub fn is_ai_excluded(conn: &Connection, folder_id: &str) -> AppResult<bool> {
    Ok(crate::repo::folders::effective_exclusions(conn, folder_id)?.is_none_or(|(_, ai)| ai))
}

/// 권한표(`automation::policy::role_allows`)를 폴더 id 로 — plan_apply 가 부르는 한 줄.
pub fn folder_allows(conn: &Connection, folder_id: &str, kind: ActionKind) -> AppResult<bool> {
    Ok(crate::automation::policy::role_allows(folder_role(conn, folder_id)?, kind))
}
