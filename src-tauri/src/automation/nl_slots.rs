//! 단계 줄 = 칸(slots) ↔ 정규형 글(PLAN-2026-11-13 §5.1 "모델은 고르고, 글은 코드가 쓴다").
//!
//! AI 다듬기는 줄 글을 직접 쓰지 않고 칸만 고른다(동사 id·대상·범위·지침·지시·둘 곳). 이 모듈이 그 칸을 §1.3 정규형 글로 조립한다.
//! 그래서 "요약한다 기록 폴더에 둔다" 같은 동사 겹침·연결 어미·지어낸 빈칸은 구조상 나올 수 없다.
//! 불변식: 정규형 줄은 `render(from_parse(parse(줄))) == 줄` (아래 왕복 시험).
//! ponytail: 한국어만 — 다른 언어 카드는 다듬기가 원문 유지(keep)만 받는다. 기본 세트 줄이 ko 만 쓰는 것과 같은 천장, 언어별 조립표가 생기면 여기서 locale 로 가른다.
//! ponytail: 조건(scope.conds)은 칸에 없다 — 조건이 든 줄은 원문 유지로만 남는다(보존 검사가 조건 소실을 막는다).
use super::nl_parser::{attach_josa, StepParse};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct StepSlots {
    /// 카탈로그 동사 id(summarize·rewrite·tidy·move·meta·wiki_add·wiki_update·wiki_rewrite·lint·report)
    pub verb: String,
    /// 'folder' | 'note' | 'prev' | 'hole'
    pub subject_kind: String,
    pub subject: Option<String>,
    /// 'new' | 'changed' | None(전부)
    pub scope: Option<String>,
    pub guide: Option<String>,
    /// 지시 내용(무엇만) — "결정사항과 할 일만" · "세 줄로" · 태그 기준 "프로젝트 이름으로"
    pub what: Option<String>,
    /// 'folder' | 'same_place' | 'hole' | None
    pub dest_kind: Option<String>,
    pub dest: Option<String>,
}

pub const VERBS: [&str; 10] = ["summarize", "rewrite", "tidy", "move", "meta", "wiki_add", "wiki_update", "wiki_rewrite", "lint", "report"];
const HOLE: &str = "‹폴더›";

fn some_trim(s: &Option<String>) -> Option<&str> {
    s.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

/// 파서가 읽은 단계 줄 → 칸. 동사가 없거나 겹치면 None(칸으로 옮길 수 없는 줄 = 원문 유지 대상).
pub fn from_parse(sp: &StepParse) -> Option<StepSlots> {
    let verb = sp.verb.as_ref()?;
    if !sp.extra_verbs.is_empty() || sp.has_connective || !sp.conds.is_empty() {
        return None;
    }
    let subj = sp.subject.as_ref()?;
    // 이름은 폴더·노트 칸만 — 빈칸·이전 결과·그 자리는 이름이 없다(파서는 빈칸 글 ‹폴더› 를 이름에 담는다).
    Some(StepSlots {
        verb: verb.id.clone(),
        subject_kind: subj.kind.clone(),
        subject: subj.name.clone().filter(|_| matches!(subj.kind.as_str(), "folder" | "note")),
        scope: sp.scope_mode.clone().filter(|m| m != "all"),
        guide: sp.guide.clone().filter(|_| !sp.guide_is_folder),
        what: sp.instruction.clone(),
        dest_kind: sp.dest.as_ref().map(|d| d.kind.clone()),
        dest: sp.dest.as_ref().filter(|d| d.kind == "folder").and_then(|d| d.name.clone()),
    })
}

fn folder_word(name: Option<&str>) -> String {
    match name {
        Some(n) => format!("{n} 폴더"),
        None => HOLE.to_string(),
    }
}

fn subject_phrase(s: &StepSlots) -> String {
    match s.subject_kind.as_str() {
        "prev" => "이전 결과".into(),
        "note" => format!("「{}」", some_trim(&s.subject).unwrap_or("노트")),
        "hole" => match s.scope.as_deref() {
            Some("new") => format!("{HOLE}에 새로 온 노트"),
            Some("changed") => format!("{HOLE}에서 바뀐 노트"),
            _ => HOLE.into(),
        },
        _ => {
            let f = folder_word(some_trim(&s.subject));
            match s.scope.as_deref() {
                Some("new") => format!("{} 새로 온 노트", attach_josa(&f, "에")),
                Some("changed") => format!("{}서 바뀐 노트", attach_josa(&f, "에")),
                _ => f,
            }
        }
    }
}

/// 둘 곳 꼬리 — `place` 는 "에 둔다"(요약·보고서) / "로 옮긴다"(분류·옮기기).
fn dest_tail(s: &StepSlots, moves: bool) -> Option<String> {
    let place = match s.dest_kind.as_deref()? {
        "same_place" if !moves => return Some("그 자리에 둔다".into()),
        "folder" => folder_word(some_trim(&s.dest)),
        _ => HOLE.into(),
    };
    Some(if moves { format!("{} 옮긴다", attach_josa(&place, "으로/로")) } else { format!("{} 둔다", attach_josa(&place, "에")) })
}

/// 칸 → §1.3 정규형 한 줄. 동사 id 가 카탈로그 밖이면 None.
pub fn render_ko(s: &StepSlots) -> Option<String> {
    if !VERBS.contains(&s.verb.as_str()) {
        return None;
    }
    let particle = match s.verb.as_str() {
        "meta" => "에",
        "wiki_update" | "wiki_rewrite" => "으로/로",
        _ => "을/를",
    };
    let mut parts = vec![attach_josa(&subject_phrase(s), particle)];
    if let Some(g) = some_trim(&s.guide) {
        parts.push(format!("「{g}」대로"));
    }
    if let Some(w) = some_trim(&s.what) {
        parts.push(w.to_string());
    }
    let body = match s.verb.as_str() {
        "summarize" => dest_tail(s, false).map(|t| format!("요약해 {t}")).unwrap_or_else(|| "요약한다".into()),
        "report" => dest_tail(s, false).map(|t| format!("보고서로 묶어 {t}")).unwrap_or_else(|| "보고서로 묶는다".into()),
        "rewrite" => "다시 써 그 자리에 둔다".into(),
        "tidy" => dest_tail(s, true).map(|t| format!("분류해 {t}")).unwrap_or_else(|| "분류한다".into()),
        "move" => dest_tail(s, true).unwrap_or_else(|| format!("{HOLE}로 옮긴다")),
        "meta" => "태그를 단다".into(),
        "wiki_add" => "주제 노트에 추가한다".into(),
        "wiki_update" => "주제 노트를 업데이트한다".into(),
        "wiki_rewrite" => "주제 노트를 새로 정리한다".into(),
        _ => "점검한다".into(),
    };
    parts.push(body);
    Some(parts.join(" "))
}

/// = 엔진이 받는 알림 값(`registry::NOTIFY`)과 같은 집합 — 토스트는 엔진에 없어 "지원 안 하는 알림" 힌트로 옮겼다(2026-11-17).
pub const NOTIFY_CHANNELS: [&str; 5] = ["chat", "report", "silent", "fail", "approve"];

/// 알림 채널 id → 정규 알림 줄(단어집 notify.channels 의 대표 꼴).
pub fn render_notify_ko(channel: &str) -> Option<&'static str> {
    Some(match channel {
        "chat" => "챗에",
        "report" => "하루 보고서에 모아서",
        "silent" => "알리지 않음",
        "fail" => "실패했을 때만 알린다",
        "approve" => "승인할 게 생기면 알린다",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::automation::nl_parser::parse_line;

    fn vocab() -> (Vec<String>, Vec<String>) {
        let f = ["받은편지", "회의록", "자료", "기록", "위키", "규칙"].map(String::from).to_vec();
        let n = ["요약 지침", "위키 쓰는 법", "주간 회의", "용어집"].map(String::from).to_vec();
        (f, n)
    }

    fn slots_of(line: &str) -> Option<StepSlots> {
        let (f, n) = vocab();
        let p = parse_line("step", line, &f, &n, "ko");
        from_parse(p.step.as_ref()?)
    }

    /// 불변식: 정규형 줄은 칸으로 옮겼다 다시 써도 같은 글. 동사 10개 × 대상 4종 × 둘 곳 갈래를 덮는다.
    #[test]
    fn canonical_lines_round_trip_through_slots() {
        let lines = [
            "회의록 폴더에 새로 온 노트를 「요약 지침」대로 결정사항과 할 일만 요약해 기록 폴더에 둔다",
            "회의록 폴더에 새로 온 노트를 요약해 ‹폴더›에 둔다",
            "회의록 폴더에 새로 온 노트를 요약해 그 자리에 둔다",
            "자료 폴더에 새로 온 노트를 세 줄로 요약해 기록 폴더에 둔다",
            "기록 폴더를 다시 써 그 자리에 둔다",
            "받은편지 폴더에 새로 온 노트를 분류해 자료 폴더로 옮긴다",
            "회의록 폴더에 새로 온 노트를 분류해 ‹폴더›로 옮긴다",
            "이전 결과를 기록 폴더로 옮긴다",
            "이전 결과에 프로젝트 이름으로 태그를 단다",
            "기록 폴더에 새로 온 노트를 주제 노트에 추가한다",
            "이전 결과로 「위키 쓰는 법」대로 주제 노트를 업데이트한다",
            "기록 폴더에서 바뀐 노트로 「위키 쓰는 법」대로 주제 노트를 업데이트한다",
            "기록 폴더로 「위키 쓰는 법」대로 주제 노트를 새로 정리한다",
            "위키 폴더를 점검한다",
            "기록 폴더를 보고서로 묶어 ‹폴더›에 둔다",
            "「주간 회의」를 요약해 기록 폴더에 둔다",
            "‹폴더›를 요약해 기록 폴더에 둔다",
            "‹폴더›에 새로 온 노트를 요약해 기록 폴더에 둔다",
            "‹폴더›에서 바뀐 노트를 점검한다",
        ];
        for line in lines {
            let s = slots_of(line).unwrap_or_else(|| panic!("no slots: {line}"));
            assert_eq!(render_ko(&s).as_deref(), Some(line), "round trip: {s:?}");
        }
    }

    #[test]
    fn notify_render_parses_back_to_its_channel() {
        let (f, n) = vocab();
        for ch in NOTIFY_CHANNELS {
            let line = render_notify_ko(ch).unwrap();
            let p = parse_line("notify", line, &f, &n, "ko");
            assert_eq!(p.notify.and_then(|x| x.channel).as_deref(), Some(ch), "{line}");
        }
    }

    /// 칸 밖 동사는 글이 되지 않는다 — 모델이 enum 을 어겨도 코드가 막는다.
    #[test]
    fn unknown_verb_does_not_render() {
        let s = StepSlots { verb: "kakao".into(), subject_kind: "prev".into(), ..Default::default() };
        assert_eq!(render_ko(&s), None);
    }
}
