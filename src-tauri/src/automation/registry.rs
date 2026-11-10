// automation/registry.rs — 역할 **유형**의 코드 레지스트리(PLAN-2026-11-10-brain-roles 0-A3·0-B3·W1). 유형마다 소속(surface)·칸(stage)·
// AI 에 넘기는 필드·조건 글이 참조할 수 있는 필드·범위 필드·쓰기 동작·결과 틀·트리거·조일 수 있는 등급과, 코드가 심는 기본 역할 정의를 한 곳에 둔다.
// DB 표 `automation_kinds` 는 이 목록의 거울이다(`sync_kinds`, 부팅 때 멱등) — `automations.kind` 가 FK 로 건다.
// 새 유형 = 아래 `KINDS` 에 항목 하나(+ 그 유형의 러너). 저장 관문(`repo::automation::def::save`)이 이 표로 검증한다.
use crate::automation::policy::{self, Action, Grade};
use crate::error::{db as dberr, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};

/// 코드가 노트북마다 심는 기본 역할 — **코드 소유 필드만** 담는다(해시 대상). 사용자 소유 필드(지침·조건·등급 조이기·시험 운행·순위·모델·켜짐)는
/// 여기 없고 `ensure_definitions` 가 덮지 않는다. 기본 역할의 코드 소유 필드는 저장 관문이 사용자 편집을 거부한다 — 그래서 해시 갱신이 사용자 값을 지울 일이 없다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Builtin {
    /// `automations.builtin_key` — 조회 열쇠. 유형 id 와 같은 글자를 쓴다(실행 기록의 `automation_kind` 표시가 그대로).
    pub key: &'static str,
    pub name: &'static str,
    pub trigger_kind: &'static str,
    pub trigger_json: &'static str,
    pub scope_json: &'static str,
    pub result_json: &'static str,
    pub config_json: &'static str,
}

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
    /// 혼자 도는 역할이 아니라 다른 유형의 실행 안 단계(W3 — 위키 가꾸기·점검은 정돈 실행의 메모리 분류 결과를 쓴다). `Some` 이면 행을 만들 수 없다.
    pub part_of: Option<&'static str>,
    pub builtin: Option<Builtin>,
}

/// `result_json.notify` 허용값(GRILL Q11) — 모든 유형 공통.
pub const NOTIFY: [&str; 3] = ["chat", "report", "silent"];
/// `result_json` 에 허용하는 키 — 모든 유형 공통(값 검증은 유형별).
pub const RESULT_FIELDS: [&str; 4] = ["where", "notify", "move_to", "into"];

/// 정돈 분류 입력 빌더(`classify_input::build`)가 내보내는 칸 — 정돈과, 같은 분류 호출에 실려 판정받는 사용자 역할(`move`·`meta`)이 공유한다.
/// `id` 는 배관이라 뺀다. `roles` = 그 노트에 해당하는 사용자 역할 키(W4).
const CLASSIFY_INPUTS: &[&str] = &["title", "created", "body", "tags", "status", "date", "date_set_by", "region", "folder_name", "current_folder", "origin", "roles", "workspace_tag_vocabulary"];
const CLASSIFY_CONDITION_FIELDS: &[&str] = &["title", "created", "body", "tags", "status", "date", "region", "folder_name"];

/// `meta` 역할의 `config_json.fields` 허용값(무엇을 채우나).
pub const META_FIELDS: [&str; 4] = ["tags", "status", "date", "region"];

pub const KINDS: [KindSpec; 13] = [
    KindSpec {
        id: "tidy",
        surface: "brain",
        stage: "tidy",
        description: "Classify source-folder notes, move them to role folders and fill tags/dates/region; tends wiki topics in the same run.",
        ai_inputs: CLASSIFY_INPUTS,
        condition_fields: CLASSIFY_CONDITION_FIELDS,
        scope_fields: &["roles", "folders", "tags", "status", "period", "source"],
        actions: &["move_note", "set_meta", "append_section", "append_to_section", "update_section", "link_notes", "create_note"],
        results: &["note_itself"],
        triggers: &["arrive", "repeat", "after", "manual"],
        graded: &[
            ("move_source_to_role", Action::MoveSourceToRole),
            ("add_meta", Action::AddMeta),
            ("append_log", Action::AppendLog),
            ("overwrite_human_meta", Action::OverwriteHumanMeta),
        ],
        config_fields: &[],
        part_of: None,
        builtin: Some(Builtin {
            key: "tidy",
            name: "정돈",
            trigger_kind: "repeat",
            trigger_json: r#"{"setting":"brain_tidy"}"#,
            scope_json: r#"{"roles":["source"]}"#,
            result_json: r#"{"where":"note_itself","notify":"report","move_to":{"roles":["material","record","rules"]}}"#,
            config_json: "{}",
        }),
    },
    KindSpec {
        id: "report",
        surface: "brain",
        stage: "notify",
        description: "Write a report note of what the brain did since the last report (code only, no model call).",
        ai_inputs: &[],
        condition_fields: &[],
        scope_fields: &[],
        actions: &["create_note", "set_meta"],
        results: &["new_note"],
        triggers: &["repeat", "manual"],
        graded: &[],
        config_fields: &[],
        part_of: None,
        builtin: Some(Builtin {
            key: "report",
            name: "보고서",
            trigger_kind: "repeat",
            trigger_json: r#"{"setting":"brain_report"}"#,
            scope_json: "{}",
            result_json: r#"{"where":"new_note","notify":"chat","into":{"roles":["record"]}}"#,
            config_json: "{}",
        }),
    },
    // 사용자 역할 유형(W4, GRILL Q12). 범위가 정돈 원천(받은편지함)이면 **정돈 분류 호출 한 번에** 후보로 실려 판정받는다(역할마다 AI 호출 없음,
    // `automation::roles`). 옮기기는 권한표상 원천에서만 꺼낼 수 있어(policy::role_allows MoveOut) 언제나 정돈에 실린다.
    KindSpec {
        id: "move",
        surface: "brain",
        stage: "tidy",
        description: "User role: when a source-folder note meets the condition, move it to the chosen material/record/rules folder. Judged inside the tidy classify call (rank = candidate order).",
        ai_inputs: CLASSIFY_INPUTS,
        condition_fields: CLASSIFY_CONDITION_FIELDS,
        scope_fields: &["roles", "folders", "tags"],
        actions: &["move_note"],
        results: &["note_itself"],
        // 정돈에 실려 돈다 — 언제 = 정돈이 돌 때(들어온 노트가 자리 잡으면). 따로 도는 트리거는 없다.
        triggers: &["arrive"],
        graded: &[("move_source_to_role", Action::MoveSourceToRole)],
        config_fields: &[],
        part_of: None,
        builtin: None,
    },
    KindSpec {
        id: "meta",
        surface: "brain",
        stage: "tidy",
        description: "User role: when a note meets the condition, fill tags/status/date/region per the instruction. Source scope rides the tidy classify call; material/record scope runs as its own batched pass (one call per batch).",
        ai_inputs: CLASSIFY_INPUTS,
        condition_fields: CLASSIFY_CONDITION_FIELDS,
        scope_fields: &["roles", "folders", "tags"],
        actions: &["set_meta"],
        results: &["note_itself"],
        triggers: &["arrive", "repeat", "after", "manual"],
        graded: &[("add_meta", Action::AddMeta), ("overwrite_human_meta", Action::OverwriteHumanMeta)],
        config_fields: &["fields"],
        part_of: None,
        builtin: None,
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
        config_fields: &["preset_id", "allow_web"],
        part_of: None,
        builtin: None,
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
    // 정돈 실행 안의 단계들 — 행이 없다(`part_of`). 표에 실어 AI·사람이 "무엇이 도는지"를 한 곳에서 읽게 한다.
    KindSpec {
        id: "wiki",
        surface: "brain",
        stage: "tend",
        description: "Tend wiki topic notes (summary + append-only log + index) from the notes the same tidy run just classified. Runs inside tidy.",
        // = wiki.rs run_cluster 의 입력 JSON 최상위 칸(노트 칸은 notes[].{id,title,created,suspicious,body,labels}).
        ai_inputs: &["topic_label", "existing", "known_topics", "notes"],
        condition_fields: &[],
        scope_fields: &[],
        actions: &["create_note", "append_section", "append_to_section", "update_section", "link_notes"],
        results: &[],
        triggers: &[],
        graded: &[],
        config_fields: &[],
        part_of: Some("tidy"),
        builtin: None,
    },
    KindSpec {
        id: "lint",
        surface: "brain",
        stage: "tend",
        description: "Check the wiki without a model call: mark log lines whose source is gone or superseded, count orphan topics, broken links, duplicate titles, expired seeds, archive candidates. Runs inside tidy; counts appear in the report.",
        ai_inputs: &[],
        condition_fields: &[],
        scope_fields: &[],
        actions: &["update_section"],
        results: &[],
        triggers: &[],
        graded: &[],
        config_fields: &[],
        part_of: Some("tidy"),
        builtin: None,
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
        part_of: None,
        builtin: None,
    }
}

pub fn kind(id: &str) -> Option<&'static KindSpec> {
    KINDS.iter().find(|k| k.id == id)
}

pub fn builtins() -> impl Iterator<Item = (&'static KindSpec, &'static Builtin)> {
    KINDS.iter().filter_map(|k| k.builtin.as_ref().map(|b| (k, b)))
}

/// 기본 역할 정의 — 없는 열쇠는 코드 버그다(레지스트리 항목과 호출자가 어긋남).
pub fn builtin(key: &str) -> &'static Builtin {
    builtins().find(|(_, b)| b.key == key).map(|(_, b)| b).unwrap_or_else(|| panic!("unknown builtin automation key: {key}"))
}

impl Builtin {
    /// 코드 소유 필드의 SHA-256(16진) — 유형 id 포함, NUL 로 경계를 가른다. 사용자 소유 필드는 넣지 않는다(0-B5).
    pub fn hash(&self, kind: &str) -> String {
        let mut h = Sha256::new();
        for part in [kind, self.key, self.name, self.trigger_kind, self.trigger_json, self.scope_json, self.result_json, self.config_json] {
            h.update(part.as_bytes());
            h.update([0u8]);
        }
        format!("{:x}", h.finalize())
    }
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
            if let Some(parent) = k.part_of {
                assert!(kind(parent).is_some_and(|p| p.part_of.is_none()) && k.builtin.is_none() && k.triggers.is_empty(), "{}: 단계 유형은 행이 없다", k.id);
            }
            if let Some(b) = &k.builtin {
                assert_eq!(b.key, k.id, "builtin_key = kind id 규약");
                assert!(k.triggers.contains(&b.trigger_kind));
                let res: serde_json::Value = serde_json::from_str(b.result_json).unwrap();
                assert!(k.results.contains(&res["where"].as_str().unwrap()), "{}", k.id);
                for key in serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(b.scope_json).unwrap().keys() {
                    assert!(k.scope_fields.contains(&key.as_str()), "{}: scope {key}", k.id);
                }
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
