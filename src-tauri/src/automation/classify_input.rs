// automation/classify_input.rs — 정돈 분류 입력의 **한 빌더**(PLAN-2026-11-10-brain-roles 0-B3 첫 사용처, W0 F3).
// 격리 경로(오염 노트)와 일반 분류 경로가 모두 여기서 `{"note": {...}}` 를 만든다 — 모델에게 노트의 현재 태그·상태·날짜·지역·폴더 이름을
// 보여 주려고(기존 값을 모르고 덮거나 유사 태그를 새로 만들던 F2·F3). 원격 모델로 보내기 전 제목과 같은 가림(redact)을 태그·지역·폴더 이름에도 건다.
use crate::error::{db as dberr, AppResult};
use crate::repo::ai::redact;
use rusqlite::{params, Connection};
use serde_json::{json, Value};

const MAX_TAGS: usize = 20;
const NAME_CAP: usize = 60;

/// 노트의 현재 메타 — 모델 입력의 재료이자 격리 캐시 키의 일부.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct NoteState {
    pub tags: Vec<String>,
    pub status: Option<String>,
    /// "2026" · "2026-05" · "2026-05-03" (시각이 있으면 " 14:30").
    pub date: Option<String>,
    /// 날짜 출처(`notes.date_set_by`) — `default` 면 시스템이 채운 자리표시자라 본문이 말하는 날짜로 채워도 된다.
    pub date_set_by: String,
    pub region: Option<String>,
    pub folder_name: String,
}

fn cap(s: &str) -> String {
    s.chars().take(NAME_CAP).collect()
}

pub fn load_state(conn: &Connection, note_id: &str) -> AppResult<NoteState> {
    #[allow(clippy::type_complexity)]
    let (status, y, m, d, st, region, date_set_by, folder_name): (Option<String>, i64, Option<i64>, Option<i64>, Option<String>, Option<String>, String, String) = conn
        .query_row(
            "SELECT n.status, n.year, n.month, n.day, n.start_time, n.region, n.date_set_by, f.name FROM notes n JOIN folders f ON f.id=n.folder_id WHERE n.id=?1",
            [note_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?)),
        )
        .map_err(dberr)?;
    let mut stmt = conn
        .prepare("SELECT t.name FROM note_tags nt JOIN tags t ON t.id=nt.tag_id WHERE nt.note_id=?1 ORDER BY t.name COLLATE NOCASE LIMIT ?2")
        .map_err(dberr)?;
    let tags = stmt.query_map(params![note_id, MAX_TAGS as i64], |r| r.get::<_, String>(0)).map_err(dberr)?.collect::<Result<Vec<_>, _>>().map_err(dberr)?;
    let mut date = format!("{y:04}");
    if let Some(m) = m {
        date.push_str(&format!("-{m:02}"));
        if let Some(d) = d {
            date.push_str(&format!("-{d:02}"));
        }
    }
    if let Some(t) = st {
        date.push(' ');
        date.push_str(&t);
    }
    Ok(NoteState { tags, status, date: Some(date), date_set_by, region: region.filter(|r| !r.trim().is_empty()), folder_name })
}

impl NoteState {
    /// 원격 모델용 — 사용자 글(태그·지역·폴더 이름)에 제목과 같은 가림을 건다. 로컬 모델은 그대로.
    pub fn for_model(&self, local: bool) -> NoteState {
        if local {
            return self.clone();
        }
        let red = |s: &str| redact::redact(&cap(s)).0;
        NoteState { tags: self.tags.iter().map(|t| red(t)).collect(), region: self.region.as_deref().map(red), folder_name: red(&self.folder_name), ..self.clone() }
    }

    /// 격리 캐시 키에 넣는 지문 — 이 중 하나라도 바뀌면 옛 결과를 재사용하지 않는다.
    pub fn digest(&self) -> String {
        format!("{:?}|{:?}|{:?}|{}|{:?}|{}", self.tags, self.status, self.date, self.date_set_by, self.region, self.folder_name)
    }

    fn to_json(&self) -> Value {
        json!({ "tags": self.tags, "status": self.status, "date": self.date, "date_set_by": self.date_set_by, "region": self.region, "folder_name": self.folder_name })
    }
}

/// 입력 한 노트의 칸들(제목·본문은 호출자가 이미 가리고 자른 것).
pub struct NoteInput<'a> {
    pub id: &'a str,
    pub title: &'a str,
    pub created: &'a str,
    pub body: &'a str,
    pub state: &'a NoteState,
    /// 일반 분류만 — (현재 폴더 키, 출처). 격리 경로는 None(원문 취급 제한 그대로).
    pub placement: Option<(&'a str, &'a str)>,
    /// 일반 분류만 — 노트북 태그 어휘(상위 N, 가림 끝난 것). 격리 경로는 어휘가 시스템 프롬프트에 이미 있다.
    pub vocabulary: Option<&'a [String]>,
    /// 이 노트에 해당하는 사용자 역할 키(`r1`…, W4 — 범위·원장으로 거른 것). 역할이 없거나 격리 경로면 None.
    pub roles: Option<&'a [String]>,
}

pub fn build(i: &NoteInput) -> Value {
    let mut note = json!({ "id": i.id, "title": i.title, "created": i.created, "body": i.body, "current": i.state.to_json() });
    if let Some((folder, origin)) = i.placement {
        note["current_folder"] = json!(folder);
        note["origin"] = json!(origin);
    }
    if let Some(r) = i.roles {
        note["roles"] = json!(r);
    }
    let mut out = json!({ "note": note });
    if let Some(v) = i.vocabulary {
        out["workspace_tag_vocabulary"] = json!(v);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn st() -> NoteState {
        NoteState { tags: vec!["여행".into()], status: Some("done".into()), date: Some("2026-05-03".into()), date_set_by: "human".into(), region: Some("서울".into()), folder_name: "받은편지함".into() }
    }

    #[test]
    fn input_json_carries_current_state_and_vocabulary() {
        let s = st();
        let vocab = vec!["여행".to_string(), "개발".to_string()];
        let v = build(&NoteInput { id: "n1", title: "t", created: "c", body: "b", state: &s, placement: Some(("s1", "user")), vocabulary: Some(&vocab), roles: None });
        let cur = &v["note"]["current"];
        assert_eq!(cur["tags"], json!(["여행"]));
        assert_eq!(cur["status"], "done");
        assert_eq!(cur["date"], "2026-05-03");
        assert_eq!(cur["region"], "서울");
        assert_eq!(cur["folder_name"], "받은편지함");
        assert_eq!(v["workspace_tag_vocabulary"], json!(["여행", "개발"]));
        assert_eq!(v["note"]["current_folder"], "s1");
        // 격리 경로: 위치·어휘 없음, 상태는 있음.
        let iso = build(&NoteInput { id: "n1", title: "t", created: "c", body: "b", state: &s, placement: None, vocabulary: None, roles: None });
        assert!(iso.get("workspace_tag_vocabulary").is_none() && iso["note"].get("origin").is_none());
        assert_eq!(iso["note"]["current"]["tags"], json!(["여행"]));
    }

    #[test]
    fn remote_models_get_redacted_tags_and_folder_names() {
        let mut s = st();
        s.tags = vec!["mail me@example.com".into()];
        s.folder_name = "key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789".into();
        let red = s.for_model(false);
        assert!(!red.tags[0].contains("me@example.com"), "{:?}", red.tags);
        assert!(!red.folder_name.contains("abcdefghijklmnopqrstuvwxyz"), "{}", red.folder_name);
        assert_eq!(s.for_model(true), s, "로컬 모델은 그대로");
    }

    #[test]
    fn digest_changes_when_any_state_field_changes() {
        let a = st();
        let mut b = st();
        b.tags.push("개발".into());
        assert_ne!(a.digest(), b.digest());
        let mut c = st();
        c.region = None;
        assert_ne!(a.digest(), c.digest());
        // 격리 캐시 키 — 태그가 바뀌면 같은 제목·본문이라도 다른 키.
        let key = |s: &NoteState| crate::automation::isolate::content_hash("t", "b", &s.digest(), &[], &[]);
        assert_ne!(key(&a), key(&b));
        assert_eq!(key(&a), key(&st()));
    }
}
