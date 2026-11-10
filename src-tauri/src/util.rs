// 공용 헬퍼: UUIDv4 문자열, ISO8601 UTC 타임스탬프
use chrono::{Datelike, SecondsFormat};

/// `WHERE id IN (...)` 배치 로더의 청크 크기. SQLite 변수 상한(bundled=32766)에 여유를 둔 값 —
/// id 가 이보다 많으면 로더가 이 크기로 나눠 여러 쿼리로 조회하고 결과를 합친다. 상한을 넘겨
/// "too many SQL variables" 로 실패하는 것을 막는다(대규모 코퍼스). 추가 바인드(ws/year 등)가
/// 있는 쿼리도 이 여유 안에 든다.
pub const IN_CHUNK: usize = 16_000;

/// 제목 없는 새 노트의 저장 센티널. **값은 DB 호환 때문에 바꾸지 않는다**(프런트 `lib/noteTitle.UNTITLED_NOTE_SENTINEL` 짝).
pub const UNTITLED_NOTE: &str = "Untitled Note";

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// 오늘 날짜(로컬 타임존, y/m/d) — note_create 의 "생성일로 자동 등록" 기본값이 UTC 자정 부근에
/// 하루 어긋나지 않도록 `now_iso()`(UTC)와 별도로 로컬 시각을 쓴다.
pub fn today_ymd_local() -> (i64, i64, i64) {
    let d = chrono::Local::now().date_naive();
    (d.year() as i64, d.month() as i64, d.day() as i64)
}

/// 오늘 날짜(로컬) `YYYY-MM-DD` — "로컬 오늘 ISO"의 유일한 구현(TS `lib/dateUtils.todayIso` 짝). 흩어진
/// `Local::now().format("%Y-%m-%d")` 를 여기로 모았다(감사 2026-11-09 X1).
pub fn today_local_iso() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// 눈에 안 보이는 제어 문자 — 폭 0 공백·결합 금지·bidi 제어·단어 결합자·태그 문자(U+E0000대)·BOM. 사람이 못 보는 곳에 심은 지시문과
/// 방향 뒤집기 속임수를 수집 본문에서 걷어 낸다(PLAN-2026-10-08 W8). 줄바꿈·탭·일반 공백은 건드리지 않는다.
pub fn strip_invisible(s: &str) -> String {
    s.chars()
        .filter(|c| {
            !matches!(
                *c as u32,
                0x00AD            // soft hyphen
                | 0x034F          // combining grapheme joiner
                | 0x061C          // arabic letter mark
                | 0x180E          // mongolian vowel separator
                | 0x200B..=0x200F // zero width space/joiners, LRM/RLM
                | 0x202A..=0x202E // bidi embedding/override
                | 0x2060..=0x2064 // word joiner, invisible operators
                | 0x2066..=0x2069 // bidi isolates
                | 0xFEFF          // BOM / zero width no-break space
                | 0xE0000..=0xE007F // tag characters
            )
        })
        .collect()
}

#[cfg(test)]
mod strip_invisible_tests {
    use super::strip_invisible;

    #[test]
    fn removes_zero_width_bidi_and_tag_characters_but_keeps_text_and_whitespace() {
        let tag = char::from_u32(0xE0041).unwrap();
        let src = format!("안\u{200B}녕\u{202E} 하\u{FEFF}세\u{2066}요{tag}\n둘째\t줄");
        assert_eq!(strip_invisible(&src), "안녕 하세요\n둘째\t줄");
        assert_eq!(strip_invisible("평범한 글"), "평범한 글");
    }
}
