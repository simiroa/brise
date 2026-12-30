// automation/registry.rs — 역할 **유형**의 코드 레지스트리(PLAN-2026-11-10-brain-roles 0-A3·0-B3·W1). 유형마다 소속(surface)·칸(stage)·
// AI 에 넘기는 필드·조건 글이 참조할 수 있는 필드·범위 필드·쓰기 동작·결과 틀·트리거·조일 수 있는 등급과, 코드가 심는 기본 역할 정의를 한 곳에 둔다.
// DB 표 `automation_kinds` 는 이 목록의 거울이다(`sync_kinds`, 부팅 때 멱등) — `automations.kind` 가 FK 로 건다.
// 새 유형 = 아래 `KINDS` 에 항목 하나(+ 그 유형의 러너). 저장 관문(`repo::automation::def::save`)이 이 표로 검증한다.
use crate::automation::policy::{self, Action, Grade};
use crate::error::{db as dberr, AppResult};
use rusqlite::{params, Connection, OptionalExtension};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KindSpec {
    pub id: &'static str,
    pub surface: &'static str,
    pub stage: &'static str,
    pub description: &'static str,
    /// AI 입력 JSON 의 필드(빌더가 내보내는 것과 **같아야** 한다 — 테스트가 지킨다). AI 를 부르지 않는 유형은 빈 목록.
    pub ai_inputs: &'static [&'static str],
    /// 조건 글이 참조할 수 있는 필드 ⊆ `ai_inputs`(0-B3). 범위 필드는 SQL 로만 거르므로 여기 넣지 않는다.
    pub condition_fields: &'static [&'static str],
    /// `scope_json` 에 허용하는 키.
    pub scope_fields: &'static [&'static str],
    /// 이 유형이 쓰는 plan_apply 동작. `move_note` 가 있으면 `result_json.move_to` 를 받고 순환 검사 그래프에 화살표를 낸다.
    pub actions: &'static [&'static str],
    /// `result_json.where` 허용값.
    pub results: &'static [&'static str],
    /// `trigger_kind` 허용값.
    pub triggers: &'static [&'static str],
    /// `grade_overrides_json` 에 허용하는 (키, 정책 동작) — 조이기만(`policy::grade` 가 천장).
    pub graded: &'static [(&'static str, Action)],
    /// `config_json` 에 허용하는 키.
    pub config_fields: &'static [&'static str],
}

/// `result_json.notify` 허용값(GRILL Q11 · M5) — 모든 유형 공통. 뜻은 `report::notify_channel` 한 곳:
/// chat = 실행마다 챗 카드 · report = 다음 보고서에 한 줄 · silent = 둘 다 없음 · fail = 실패(failed·partial)했을 때만 챗 카드 · approve = 승인할 것이 생겼을 때만 챗 카드.
/// 질문 답변 역할은 fail·approve 를 받지 않는다(배달이 챗 한 턴 자체라 조건부로 거를 수 없다).
pub const NOTIFY: [&str; 5] = ["chat", "report", "silent", "fail", "approve"];
/// `result_json` 에 허용하는 키 — 모든 유형 공통(값 검증은 유형별).
/// `missing_folders` = 가져오기가 못 맞춘 폴더 이름(빈칸 표, `group_io`) — 검사가 `missing_folder` 로 막는다.
pub const RESULT_FIELDS: [&str; 6] = ["where", "notify", "notify_text", "move_to", "into", "missing_folders"];

/// 정돈 분류 입력 빌더(`classify_input::build`)가 내보내는 칸 — 정돈과, 같은 분류 호출에 실려 판정받는 사용자 역할(`move`·`meta`)이 공유한다.
/// `id` 는 배관이라 뺀다. `roles` = 그 노트에 해당하는 사용자 역할 키(W4).
const CLASSIFY_INPUTS: &[&str] = &["title", "created", "body", "tags", "status", "date", "date_set_by", "region", "folder_name", "current_folder", "origin", "roles", "workspace_tag_vocabulary"];
const CLASSIFY_CONDITION_FIELDS: &[&str] = &["title", "created", "body", "tags", "status", "date", "region", "folder_name"];

/// `meta` 역할의 `config_json.fields` 허용값(무엇을 채우나).
pub const META_FIELDS: [&str; 4] = ["tags", "status", "date", "region"];

/// brain 단계 유형의 행 트리거 칸 허용값. 그룹 안 단계의 언제는 그룹 트리거가 정한다(행 칸은 'manual' 로 둔다).
const STEP_TRIGGERS: &[&str] = &["arrive", "repeat", "after", "manual"];

/// 정돈 계열 단계(GRILL 7차 Z5) — 분류(`tidy`)·위키 가꾸기(`wiki`)·위키 점검(`lint`). `run::run_step` 이 실행한다.
pub const TIDY_FAMILY: [&str; 3] = ["tidy", "wiki", "lint"];

pub const KINDS: [KindSpec; 15] = [
    KindSpec {
        id: "tidy",
        surface: "brain",
        stage: "tidy",
        description: "Classify step: read source-folder notes, move them to role folders, fill tags/dates/region, follow same-body twins, and leave each note's topic hint for a wiki step.",
        ai_inputs: CLASSIFY_INPUTS,
        condition_fields: CLASSIFY_CONDITION_FIELDS,
        scope_fields: &["roles", "folders", "tags", "status", "period", "source", "conds", "notes"],
        actions: &["move_note", "set_meta", "append_section", "append_to_section", "update_section", "link_notes", "create_note"],
        results: &["note_itself"],
        triggers: STEP_TRIGGERS,
        graded: &[
            ("move_source_to_role", Action::MoveSourceToRole),
            ("add_meta", Action::AddMeta),
            ("append_log", Action::AppendLog),
            ("overwrite_human_meta", Action::OverwriteHumanMeta),
        ],
        // inbox_keep_status = 안 맞아 받은편지함에 남는 노트에 붙일 상태 키(방식 제텔카스텐 '임시', PLAN-2026-11-18-brain-methods M3).
        config_fields: &["profile_id", "scope_mode", "guide_note_id", "line", "verb_word", "inbox_keep_status"],
    },
    KindSpec {
        id: "report",
        surface: "brain",
        stage: "notify",
        description: "Report step: write a report note of what the brain did since this step's last report into the record folder (code only, no model call).",
        ai_inputs: &[],
        condition_fields: &[],
        scope_fields: &["notes"],
        actions: &["create_note", "set_meta"],
        results: &["new_note"],
        triggers: STEP_TRIGGERS,
        graded: &[],
        config_fields: &["scope_mode", "guide_note_id", "line", "verb_word"],
    },
    // 사용자 역할 유형(W4, GRILL Q12). 범위가 정돈 원천(받은편지함)이면 **정돈 분류 호출 한 번에** 후보로 실려 판정받는다(역할마다 AI 호출 없음,
    // `automation::roles`). 옮기기는 6차 H3 부터 세컨드 브레인 폴더 어디서든(policy::role_allows MoveOut) — 원천 범위면 정돈에 실리고, 그 밖은 메타처럼 따로 도는 묶음 호출.
    KindSpec {
        id: "move",
        surface: "brain",
        stage: "tidy",
        description: "User role: when a note meets the condition, move it to the chosen material/record/rules folder. Source scope rides the tidy classify call (rank = candidate order); material/record/rules scope runs as its own batched pass.",
        ai_inputs: CLASSIFY_INPUTS,
        condition_fields: CLASSIFY_CONDITION_FIELDS,
        scope_fields: &["roles", "folders", "tags", "conds", "missing_folders", "notes"],
        actions: &["move_note"],
        results: &["note_itself"],
        // 원천 범위 = 정돈이 돌 때(arrive), 그 밖 = 메타와 같은 트리거(그룹 안에선 그룹 트리거가 정한다).
        triggers: &["arrive", "repeat", "after", "manual"],
        graded: &[("move_source_to_role", Action::MoveSourceToRole)],
        config_fields: &["profile_id", "scope_mode", "guide_note_id", "line", "verb_word"],
    },
    KindSpec {
        id: "meta",
        surface: "brain",
        stage: "tidy",
        description: "User role: when a note meets the condition, fill tags/status/date/region per the instruction. Source scope rides the tidy classify call; material/record scope runs as its own batched pass (one call per batch).",
        ai_inputs: CLASSIFY_INPUTS,
        condition_fields: CLASSIFY_CONDITION_FIELDS,
        scope_fields: &["roles", "folders", "tags", "conds", "missing_folders", "notes"],
        actions: &["set_meta"],
        results: &["note_itself"],
        triggers: &["arrive", "repeat", "after", "manual"],
        graded: &[("add_meta", Action::AddMeta), ("overwrite_human_meta", Action::OverwriteHumanMeta)],
        // tag_values = 이 메타 단계가 붙여도 되는 태그 값(비면 노트북에 이미 있는 태그만 — plan_apply 가 거른다, M4).
        config_fields: &["fields", "profile_id", "scope_mode", "guide_note_id", "line", "verb_word", "tag_values"],
    },
    // 질문 답변(알려주기, W5 · GRILL Q5) — AI 프리셋 + 반복 = 정해진 시각에 프롬프트 하나를 챗 엔진으로 돌려 결과 노트 + 챗 카드. 프리셋을 **id 로 참조**한다(글 복사 금지).
    // 정돈 분류 호출에 실리지도, 따로 도는 묶음 호출을 쓰지도 않는다(`automation::answer` 가 자기 러너) — 그래서 AI 입력·조건 필드가 없다.
    KindSpec {
        id: "answer",
        surface: "brain",
        stage: "notify",
        description: "Answer role: on a schedule (or on demand) run one AI preset as a chat turn and leave the answer as a record note plus a chat card. References the preset by id (config.preset_id); never copies its prompt.",
        ai_inputs: &[],
        condition_fields: &[],
        scope_fields: &[],
        actions: &["create_note"],
        results: &["new_note"],
        triggers: &["repeat", "manual"],
        graded: &[],
        config_fields: &["preset_id", "allow_web", "profile_id"],
    },
    // 들여오기(수집, W6 · GRILL Q3·Q4) — 어댑터마다 한 유형. surface='collect' 라 브레인 일시정지와 무관하고(0-B4), 화면은 설정 › 수집(같은 역할 폼 틀).
    // 트리거는 이 유형 고유의 `repeat` 모양 `{every_min}` | `{on_open:true}`(창을 열 때) — rrule 이 아니라 수집 스레드(`collect::run_cycle`)가 판정한다.
    // 설정 = `{source: 어댑터 설정(collect::config), summary, dry_run, briefing}`, 결과 = 새 노트(`into.folders` 없으면 받은편지함). 쓰기는 노트 생성·하루치 노트 덧붙이기·요약 블록.
    fetch_kind("fetch_rss", "Fetch role: poll an RSS/Atom feed (YouTube channel feeds get subtitles) and write each new item as a note."),
    fetch_kind("fetch_web", "Fetch role: read one web page and write its text as a note."),
    fetch_kind("fetch_youtube", "Fetch role: fetch one YouTube video's subtitles with yt-dlp and write them as a note."),
    fetch_kind("fetch_claude_prompts", "Fetch role: append the prompts typed in local Claude Code sessions to one note per project and day."),
    fetch_kind("fetch_codex_prompts", "Fetch role: append the prompts typed in local Codex CLI sessions to one note per project and day."),
    fetch_kind("fetch_browser_history", "Fetch role: append visited pages from a local Chromium browser history to one note per day (Windows)."),
    // 위키 가꾸기·점검(GRILL 7차 Z5) — 정돈 실행 안 고정 단계였던 것을 보통 단계로. 어느 카드에도 넣고 순서도 바꾼다.
    // 위키 가꾸기 = 분류 단계가 남긴 주제 힌트(`automation_topic_hints`)를 소비 — 주제 노트 요약·기록·병합·목차. 위키 폴더 = result.into(없으면 위키 역할 폴더).
    KindSpec {
        id: "wiki",
        surface: "brain",
        stage: "tend",
        description: "Wiki step: tend wiki topic notes (summary + append-only log, merges, index) from the topic hints classify steps left; notes it has tended are in its own ledger.",
        // = wiki.rs run_cluster 의 입력 JSON 최상위 칸(노트 칸은 notes[].{id,title,created,suspicious,body,labels}).
        ai_inputs: &["topic_label", "existing", "known_topics", "notes"],
        condition_fields: &[],
        scope_fields: &["notes"],
        actions: &["create_note", "append_section", "append_to_section", "update_section", "link_notes"],
        results: &["new_note"],
        triggers: STEP_TRIGGERS,
        graded: &[],
        config_fields: &["profile_id", "wiki_mode", "scope_mode", "guide_note_id", "line", "verb_word"],
    },
    KindSpec {
        id: "lint",
        surface: "brain",
        stage: "tend",
        description: "Wiki check step without a model call: mark log lines whose source is gone or superseded in the wiki folder (scope; default the wiki-role folder). Counts of orphan topics, broken links, duplicate titles appear in the report.",
        ai_inputs: &[],
        condition_fields: &[],
        scope_fields: &["roles", "folders", "missing_folders"],
        actions: &["update_section"],
        results: &["note_itself"],
        triggers: STEP_TRIGGERS,
        graded: &[],
        config_fields: &["line", "verb_word"],
    },
    KindSpec {
        id: "summarize",
        surface: "brain",
        stage: "tend",
        description: "NL action: summarize each scoped note into a new summary note in the destination folder (result.into) with a link back to the source note.",
        ai_inputs: &["title", "body", "tags", "folder", "guide", "instruction"],
        condition_fields: &[],
        scope_fields: &["roles", "folders", "tags", "conds", "missing_folders", "notes"],
        actions: &["create_note", "link_notes"],
        results: &["new_note"],
        triggers: STEP_TRIGGERS,
        graded: &[],
        config_fields: &["profile_id", "scope_mode", "guide_note_id", "line", "verb_word"],
    },
    KindSpec {
        id: "rewrite",
        surface: "brain",
        stage: "tend",
        description: "NL action: rewrite each scoped note's body in place according to guide note, line, and instruction, recording full before-images in the undo journal.",
        ai_inputs: &["title", "body", "tags", "folder", "guide", "instruction"],
        condition_fields: &[],
        scope_fields: &["roles", "folders", "tags", "conds", "missing_folders", "notes"],
        actions: &["update_section", "update_note"],
        results: &["note_itself"],
        triggers: STEP_TRIGGERS,
        graded: &[],
        config_fields: &["profile_id", "scope_mode", "guide_note_id", "line", "verb_word"],
    },
];

/// 들여오기 유형 하나 — 어댑터만 다르고 모양은 같다.
const fn fetch_kind(id: &'static str, description: &'static str) -> KindSpec {
    KindSpec {
        id,
        surface: "collect",
        stage: "ingest",
        description,
        ai_inputs: &[],
        condition_fields: &[],
        scope_fields: &[],
        actions: &["create_note", "append_to_section", "update_section"],
        results: &["new_note"],
        triggers: &["repeat"],
        graded: &[],
        config_fields: &["source", "summary", "dry_run", "briefing"],
    }
}

pub fn kind(id: &str) -> Option<&'static KindSpec> {
    KINDS.iter().find(|k| k.id == id)
}

/// 엄격함 순서 — 자동 < 승인 < 확인 필요 < 금지. 등급 조이기는 이 값이 같거나 커지는 쪽만 허용한다.
pub fn grade_rank(g: Grade) -> u8 {
    match g {
        Grade::Auto => 0,
        Grade::Approve => 1,
        Grade::Review => 2,
        Grade::Forbid => 3,
    }
}

pub fn parse_grade(s: &str) -> Option<Grade> {
    Some(match s {
        "auto" => Grade::Auto,
        "approve" => Grade::Approve,
        "review" => Grade::Review,
        "forbid" => Grade::Forbid,
        _ => return None,
    })
}

/// 이 동작의 코드 천장(`policy::grade`, 예외 없는 기본 사실)보다 느슨하지 않은가.
pub fn tightens(action: Action, wanted: Grade) -> bool {
    grade_rank(wanted) >= grade_rank(policy::grade(action, &policy::Ctx::default()))
}

/// 한 역할 행의 실제 등급표 — 코드 천장(`policy::grade`) 위에 행의 `grade_overrides_json` 을 **조이는 쪽만** 얹는다(0-B2·Q8).
/// 저장 관문이 이미 느슨한 값을 막지만, 실행 때도 천장보다 느슨한 값은 무시한다(DB 를 손으로 고쳐도 풀리지 않게).
#[derive(Debug, Clone, Default)]
pub struct Grades(std::collections::HashMap<String, Grade>);

impl Grades {
    pub fn load(conn: &Connection, automation_id: &str) -> AppResult<Grades> {
        let raw: Option<String> = conn
            .query_row("SELECT grade_overrides_json FROM automations WHERE id=?1", [automation_id], |r| r.get(0))
            .optional()
            .map_err(dberr)?;
        let map = raw
            .and_then(|r| serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(&r).ok())
            .unwrap_or_default()
            .into_iter()
            .filter_map(|(k, v)| v.as_str().and_then(parse_grade).map(|g| (k, g)))
            .collect();
        Ok(Grades(map))
    }

    /// 이 동작의 등급 — 키는 레지스트리 `graded` 의 키.
    pub fn of(&self, key: &str, action: Action) -> Grade {
        let base = policy::grade(action, &policy::Ctx::default());
        match self.0.get(key) {
            Some(g) if grade_rank(*g) > grade_rank(base) => *g,
            _ => base,
        }
    }
}

/// 레지스트리 → `automation_kinds` (멱등). 레지스트리에서 빠졌고 아무 행도 쓰지 않는 유형 행은 지운다(쓰는 행이 있으면 FK 가 지키므로 남긴다).
pub fn sync_kinds(conn: &Connection) -> AppResult<()> {
    for k in &KINDS {
        conn.execute(
            "INSERT INTO automation_kinds(id, surface, stage, description) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET surface=excluded.surface, stage=excluded.stage, description=excluded.description
             WHERE surface IS NOT excluded.surface OR stage IS NOT excluded.stage OR description IS NOT excluded.description",
            params![k.id, k.surface, k.stage, k.description],
        )
        .map_err(dberr)?;
    }
    let ids = serde_json::to_string(&KINDS.iter().map(|k| k.id).collect::<Vec<_>>()).unwrap_or_else(|_| "[]".into());
    conn.execute(
        "DELETE FROM automation_kinds WHERE id NOT IN (SELECT value FROM json_each(?1)) AND id NOT IN (SELECT kind FROM automations)",
        [ids],
    )
    .map_err(dberr)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::automation::classify_input::{build, NoteInput, NoteState};
    use std::collections::BTreeSet;

    /// 0-B3 불변식 — 정돈 입력 빌더가 내보내는 필드 집합 = 레지스트리의 `ai_inputs`(양방향). 빌더에 칸을 더하면 레지스트리도 고쳐야 한다.
    #[test]
    fn tidy_ai_inputs_equal_the_fields_the_classify_builder_emits() {
        let st = NoteState { tags: vec!["t".into()], status: Some("s".into()), date: Some("2026".into()), date_set_by: "human".into(), region: Some("r".into()), folder_name: "f".into() };
        let vocab = vec!["v".to_string()];
        let roles = vec!["r1".to_string()];
        let v = build(&NoteInput { id: "n", title: "t", created: "c", body: "b", state: &st, placement: Some(("s1", "user")), vocabulary: Some(&vocab), roles: Some(&roles) });
        let mut emitted = BTreeSet::new();
        for (k, val) in v.as_object().unwrap() {
            if k == "note" {
                for (nk, nv) in val.as_object().unwrap() {
                    if nk == "current" {
                        emitted.extend(nv.as_object().unwrap().keys().cloned());
                    } else if nk != "id" {
                        emitted.insert(nk.clone());
                    }
                }
            } else {
                emitted.insert(k.clone());
            }
        }
        for id in ["tidy", "move", "meta"] {
            let listed: BTreeSet<String> = kind(id).unwrap().ai_inputs.iter().map(|s| s.to_string()).collect();
            assert_eq!(emitted, listed, "classify_input::build 와 registry {id}.ai_inputs 가 어긋났다");
        }
    }

    /// 0-B3 — 모든 유형에서 조건 글이 참조할 수 있는 필드 ⊆ AI 입력. 그리고 레지스트리 자체의 일관성(허용값·기본 역할이 자기 허용 목록 안).
    #[test]
    fn every_kind_is_self_consistent() {
        for k in &KINDS {
            for f in k.condition_fields {
                assert!(k.ai_inputs.contains(f), "{}: condition field {f} is not an AI input", k.id);
            }
            assert!(["collect", "brain"].contains(&k.surface), "{}", k.id);
            assert!(["ingest", "tidy", "tend", "notify"].contains(&k.stage), "{}", k.id);
            for t in k.triggers {
                assert!(["arrive", "repeat", "after", "manual"].contains(t), "{}: {t}", k.id);
            }
            for (_, a) in k.graded {
                assert_ne!(policy::grade(*a, &policy::Ctx::default()), Grade::Forbid, "{}: 금지 동작은 조일 게 없다", k.id);
            }
        }
    }

    fn kinds_table(conn: &Connection) -> Vec<(String, String, String, String)> {
        let mut s = conn.prepare("SELECT id, surface, stage, description FROM automation_kinds ORDER BY id").unwrap();
        s.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap().collect::<Result<_, _>>().unwrap()
    }

    /// 레지스트리 ↔ automation_kinds 동기화는 멱등이고, 표가 레지스트리와 같아진다(바뀐 설명은 고치고, 안 쓰는 옛 유형은 지운다).
    #[test]
    fn sync_kinds_is_idempotent_and_mirrors_the_registry() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        conn.execute("UPDATE automation_kinds SET description='stale' WHERE id='tidy'", []).unwrap();
        conn.execute("INSERT INTO automation_kinds(id, surface, stage) VALUES ('gone','brain','tend')", []).unwrap();
        sync_kinds(&conn).unwrap();
        let first = kinds_table(&conn);
        sync_kinds(&conn).unwrap();
        assert_eq!(kinds_table(&conn), first, "두 번째 동기화는 아무것도 바꾸지 않는다");
        let expected: Vec<(String, String, String, String)> =
            { let mut v: Vec<_> = KINDS.iter().map(|k| (k.id.into(), k.surface.into(), k.stage.into(), k.description.into())).collect(); v.sort(); v };
        assert_eq!(first, expected);
    }

    /// 실행 때 등급 — 조이기는 반영, 천장보다 느슨한 값(손으로 고친 DB)은 무시.
    #[test]
    fn runtime_grades_apply_only_tightening_overrides() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&mut conn).unwrap();
        conn.execute("INSERT INTO workspaces(id, name, created_at) VALUES ('w','n','t')", []).unwrap();
        conn.execute(
            "INSERT INTO automations(id, workspace_id, kind, name, grade_overrides_json, created_at, updated_at) VALUES ('a','w','tidy','x','{\"add_meta\":\"approve\",\"overwrite_human_meta\":\"auto\"}','t','t')",
            [],
        )
        .unwrap();
        let g = Grades::load(&conn, "a").unwrap();
        assert_eq!(g.of("add_meta", Action::AddMeta), Grade::Approve);
        assert_eq!(g.of("overwrite_human_meta", Action::OverwriteHumanMeta), Grade::Approve, "풀기는 무시");
        assert_eq!(g.of("move_source_to_role", Action::MoveSourceToRole), Grade::Auto);
    }

    #[test]
    fn tighten_only() {
        assert!(tightens(Action::AddMeta, Grade::Approve), "자동 → 승인은 조이기");
        assert!(tightens(Action::AddMeta, Grade::Auto), "같은 등급은 허용");
        assert!(!tightens(Action::OverwriteHumanMeta, Grade::Auto), "승인 → 자동은 풀기");
    }
}
