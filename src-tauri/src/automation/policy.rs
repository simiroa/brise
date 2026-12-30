// automation/policy.rs — 자동·승인·확인 필요·금지 정책(PLAN-2026-11-02-brain-longevity §1, GRILL R3b). 표 = 이 함수 하나.
// 새 동작을 넣는 웨이브는 이 enum 과 `grade` 에 먼저 줄을 더한다(L0). 행동마다 "누가 결정하나"만 답한다 — 실제 쓰기 경로
// (plan_apply·유지보수 경로)는 그대로 두고, 쓰기 전에 `grade(..) == Auto` 를 본다.
// 그 아래 층 — 역할 폴더별 권한(GRILL-10-28 Q4, `role_allows`)과 위키 요약 다시 쓰기 자격(`summary_rewritable`)도 여기 산다(L7).
// `gate` 는 폴더의 역할을 DB 에서 읽을 뿐 판정은 이 파일을 부른다.
use crate::repo::ai::gate::{ActionKind, Role};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Grade {
    /// 코드가 바로 한다(저널로 되돌릴 수 있어야 한다).
    Auto,
    /// 칩·보고서 한 번 클릭.
    Approve,
    /// AI 가 판단 못 함 — 사람이 옮기거나 [확인]으로 풀린다(180일 뒤 소멸).
    Review,
    /// 하지 않는다.
    Forbid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    // 자동
    MoveSourceToRole,
    AddMeta,
    AppendLog,
    RewriteIndex,
    PruneOldLog,
    MarkNoSource,
    SureMerge,
    RereadCitedNote,
    // 승인
    NewFolder,
    Archive,
    StatusOutsideRecord,
    UnsureMerge,
    SplitTopic,
    AddFolderRule,
    AddNotebookContext,
    SaveDecision,
    RehandSummary,
    VerifyTopic,
    ChangeLifecycle,
    TrashLowValueBatch,
    EnableLocalJudge,
    /// 정돈이 사람·가져오기·수집이 넣은 날짜·지역을 모델 값으로 바꾸려 할 때(출처 `*_set_by` 가 default/automation 이 아님) — 제안으로만.
    OverwriteHumanMeta,
    // 확인 필요
    UnsureClassification,
    Suspicious,
    RepeatedFailure,
    // 금지(예외는 ctx)
    Delete,
    EditHumanText,
    Trash,
}

/// 금지 칸의 예외를 가르는 사실들. 기본값 = 예외 없음.
#[derive(Debug, Clone, Copy, Default)]
pub struct Ctx {
    /// 빈 노트(제목 없음/기본 제목 + 본문·섹션·첨부 모두 빔 + 하루 지남 + 쓰는 중 아님) — token-economy E1.
    pub empty_note: bool,
    /// AI 가 만들고 사람이 손대지 않은 주제의 확실한 병합(R4, L7).
    pub ai_topic_sure_merge: bool,
}

pub fn grade(action: Action, ctx: &Ctx) -> Grade {
    use Action::*;
    match action {
        MoveSourceToRole | AddMeta | AppendLog | RewriteIndex | PruneOldLog | MarkNoSource | SureMerge | RereadCitedNote => Grade::Auto,
        NewFolder | Archive | StatusOutsideRecord | UnsureMerge | SplitTopic | AddFolderRule | AddNotebookContext | SaveDecision | RehandSummary
        | VerifyTopic | ChangeLifecycle | TrashLowValueBatch | EnableLocalJudge | OverwriteHumanMeta => Grade::Approve,
        UnsureClassification | Suspicious | RepeatedFailure => Grade::Review,
        Trash if ctx.empty_note || ctx.ai_topic_sure_merge => Grade::Auto,
        Delete | EditHumanText | Trash => Grade::Forbid,
    }
}

/// M1 §0 권한표 — 이 역할의 폴더에서 이 동작을 바로 해도 되는가. `None`(AI 제외·`rules` 없는 사용자 폴더)은 전부 거부.
pub fn role_allows(role: Option<Role>, kind: ActionKind) -> bool {
    use ActionKind::*;
    let Some(role) = role else { return false };
    match kind {
        Destructive => false,
        // 6차 H3: 옮기기 액션은 세컨드 브레인 폴더 어디서든 꺼낼 수 있다(원천만이던 제한 해제) — 위키는 주제 노트라 빼고, 왕복은 검사(folder_ping_pong)·저장 린트(폴더 순환)·이동 상한이 막는다.
        // 성격(M2, B7): 작업 = 옮겨 받고·내고 태그·메타, 보관 = 옮겨 받기만, 지침 = 읽기만(아무것도 허용하지 않는다).
        MoveOut => matches!(role, Role::Source | Role::Material | Role::Record | Role::Rules | Role::Work),
        MoveIn => matches!(role, Role::Material | Role::Record | Role::Rules | Role::Work | Role::Archive),
        SetMeta => matches!(role, Role::Material | Role::Record | Role::Work),
        // 사용자 폴더로 옮긴 노트도 빈 날짜·지역은 채운다(오너 2026-12-29) — "금요일 3시 치과"가 건강 폴더로 가면 날짜가 버려지던 것. 태그·상태·덮어쓰기는 여전히 안 한다.
        FillEmptyMeta => matches!(role, Role::Material | Role::Record | Role::Work | Role::Rules),
        SetStatus => role == Role::Record,
        CreateNote | AppendSection | AppendToSection | UpdateSection | LinkNotes => role == Role::Wiki,
    }
}

/// 위키 요약을 AI 가 다시 써도 되는가 — AI 가 쓴 섹션(`ai_origin`)이고 사람이 꺼내 가지 않았을 때만.
/// 그 밖은 사람 글이라 `EditHumanText`(금지)다.
pub fn summary_rewritable(ai_written: bool, user_released: bool) -> bool {
    ai_written && !user_released
}

#[cfg(test)]
mod tests {
    use super::*;
    use Action::*;

    const ALL_KINDS: [ActionKind; 11] = [
        ActionKind::MoveOut,
        ActionKind::MoveIn,
        ActionKind::SetMeta,
        ActionKind::FillEmptyMeta,
        ActionKind::SetStatus,
        ActionKind::CreateNote,
        ActionKind::AppendSection,
        ActionKind::AppendToSection,
        ActionKind::UpdateSection,
        ActionKind::LinkNotes,
        ActionKind::Destructive,
    ];

    /// §0 표 전체 — (역할 × 동작) 허용 칸을 한 번에 적고, 나머지는 전부 거부임을 본다.
    #[test]
    fn role_matrix_matches_the_m1_permission_table() {
        use ActionKind::*;
        let table: [(Option<Role>, &[ActionKind]); 9] = [
            (Some(Role::Source), &[MoveOut]),
            (Some(Role::Material), &[MoveOut, MoveIn, SetMeta, FillEmptyMeta]),
            (Some(Role::Record), &[MoveOut, MoveIn, SetMeta, FillEmptyMeta, SetStatus]),
            (Some(Role::Wiki), &[CreateNote, AppendSection, AppendToSection, UpdateSection, LinkNotes]),
            (Some(Role::Rules), &[MoveOut, MoveIn, FillEmptyMeta]),
            (Some(Role::Work), &[MoveOut, MoveIn, SetMeta, FillEmptyMeta]),
            (Some(Role::Archive), &[MoveIn]),
            (Some(Role::Guide), &[]),
            (None, &[]),
        ];
        for (role, allowed) in table {
            for kind in ALL_KINDS {
                assert_eq!(role_allows(role, kind), allowed.contains(&kind), "{role:?} × {kind:?}");
            }
        }
    }

    #[test]
    fn destructive_is_denied_for_every_role() {
        for role in [Role::Source, Role::Material, Role::Record, Role::Wiki, Role::Rules, Role::Work, Role::Guide, Role::Archive] {
            assert!(!role_allows(Some(role), ActionKind::Destructive));
        }
    }

    /// 사람이 쓴 요약(ai_origin 없음)이나 꺼내 간 요약은 다시 쓰지 않는다.
    #[test]
    fn summary_rewrite_only_for_ai_text_not_released() {
        assert!(summary_rewritable(true, false));
        assert!(!summary_rewritable(false, false));
        assert!(!summary_rewritable(true, true));
        assert!(!summary_rewritable(false, true));
    }

    fn g(a: Action) -> Grade {
        grade(a, &Ctx::default())
    }

    #[test]
    fn auto_row() {
        for a in [MoveSourceToRole, AddMeta, AppendLog, RewriteIndex, PruneOldLog, MarkNoSource, SureMerge, RereadCitedNote] {
            assert_eq!(g(a), Grade::Auto, "{a:?}");
        }
    }

    #[test]
    fn approve_row() {
        for a in [NewFolder, Archive, StatusOutsideRecord, UnsureMerge, SplitTopic, AddFolderRule, AddNotebookContext, SaveDecision, RehandSummary, VerifyTopic, ChangeLifecycle, TrashLowValueBatch, EnableLocalJudge, OverwriteHumanMeta] {
            assert_eq!(g(a), Grade::Approve, "{a:?}");
        }
    }

    #[test]
    fn review_row() {
        for a in [UnsureClassification, Suspicious, RepeatedFailure] {
            assert_eq!(g(a), Grade::Review, "{a:?}");
        }
    }

    /// 금지 칸 — 휴지통은 예외 둘(빈 노트·AI 주제 확실한 병합)만 자동이고, 삭제·사람 글 수정은 어떤 예외로도 풀리지 않는다.
    #[test]
    fn forbid_row_and_its_two_trash_exceptions_only() {
        for a in [Delete, EditHumanText, Trash] {
            assert_eq!(g(a), Grade::Forbid, "{a:?}");
        }
        let empty = Ctx { empty_note: true, ..Default::default() };
        let merge = Ctx { ai_topic_sure_merge: true, ..Default::default() };
        assert_eq!(grade(Trash, &empty), Grade::Auto);
        assert_eq!(grade(Trash, &merge), Grade::Auto);
        for ctx in [empty, merge] {
            assert_eq!(grade(Delete, &ctx), Grade::Forbid, "예외는 휴지통에만");
            assert_eq!(grade(EditHumanText, &ctx), Grade::Forbid);
        }
        // 영양가 없음 일괄 휴지통은 빈 노트가 아니다 — 승인.
        assert_eq!(grade(TrashLowValueBatch, &empty), Grade::Approve);
    }
}
