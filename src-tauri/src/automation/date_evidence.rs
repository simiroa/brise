// automation/date_evidence.rs — 모델이 낸 날짜에 본문 근거가 있나(2026-12-29 실모델 시험: 날짜 없는 메모 50개 중 16개에 날짜를 지어냈다).
// 근거는 **정밀도별**로 본다: "9월 커피값"은 달까지만, "내년 봄"은 해까지만 — 그보다 자세한 칸은 버린다. 값이 맞는지는 보지 않는다(근거가 있나만).
// ponytail: 낱말·숫자 꼴 목록이다 — "재시도 12/20" 처럼 날짜 꼴인 수는 못 가린다. 목록에 없는 언어·표현의 날짜는 버려진다(지어낸 날짜보다 빈 날짜가 낫다).
use super::run::DateOut;
use regex::Regex;
use std::sync::OnceLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Grain {
    None,
    Year,
    Month,
    Day,
}

const MONTHS: &str = "jan|feb|fév|fev|mar|mär|apr|avr|abr|may|mai|jun|juin|jul|juil|aug|août|aout|ago|sep|oct|okt|nov|dec|déc|dez|dic|ene";

fn day_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        let nums = r"(?:^|\D)(?:1[0-2]|0?[1-9])/(?:3[01]|[12]\d|0?[1-9])(?:\D|$)|(?:^|[^\d.])(?:1[0-2]|0?[1-9])\.(?:3[01]|[12]\d|0[1-9])(?:[^\d.]|$)|(?:19|20)\d\d[-./]\s?\d{1,2}[-./]\s?\d{1,2}|(?:^|\D)(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:[0-2]\d|3[01])(?:\D|$)|(?:^|\D)(?:0[1-9]|1[0-2])-(?:[0-2]\d|3[01])(?:\D|$)";
        let ko = r"\d{1,2}\s*일|[월화수목금토일](?:요일|욜)|\([월화수목금토일]\)|오늘|금일|내일|명일|(?:^|\s)낼|모레|글피|어제|그제|그저께|엊그제|주말|(?:이번|지난|저번|다음|다다음)\s*주|담\s*주|다음\s*날|전날|(?:\d+|일|이|삼|한|두|세)\s*(?:주|주일|달|개월)\s*(?:뒤|후|전)|며칠|사흘|나흘|열흘|보름|말일|월말|월초|연말|연초|설날|추석|크리스마스|성탄절|어린이날|어버이날|광복절|개천절|한글날|현충일|삼일절";
        let en = r"\b(?:today|tonight|tomorrow|tmrw|yesterday|weekend|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|tue|thu|fri|(?:this|next|last) week|christmas|new year'?s|halloween|thanksgiving|\d+ (?:days?|weeks?|months?) (?:ago|later|from)|in (?:\d+|a|two|three) (?:days?|weeks?|months?)|\d{1,2}(?:st|nd|rd|th))\b";
        let eu = r"\b(?:aujourd.hui|demain|hier|ce soir|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|semaine prochaine|week-end|dans \d+ (?:jours?|semaines?|mois)|heute|morgen|gestern|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|hoy|mañana|ayer|lunes|martes|miércoles|jueves|viernes|sábado|domingo)\b";
        let cj = r"\d{1,2}\s*[日号號]|今日|本日|明日|明後日|昨日|来週|今週|先週|週末|[月火水木金土日]曜|今天|明天|后天|後天|昨天|下周|周末|星期";
        let md = format!(r"\b(?:{MONTHS})[a-zéû]*\.?\s+\d{{1,2}}\b|\b\d{{1,2}}(?:st|nd|rd|th|er)?\.?\s+(?:of\s+|de\s+)?(?:{MONTHS})[a-zéû]*\b");
        Regex::new(&format!("(?i){nums}|{ko}|{en}|{eu}|{cj}|{md}")).unwrap()
    })
}

fn month_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\d{1,2}\s*월|(?:이번|지난|저번|다음|다다음)\s*달|담달|시월|유월|정월|(?:19|20)\d\d[-./]\d{1,2}|\b(?:january|february|april|june|july|august|september|october|november|december|janvier|février|avril|juin|juillet|août|septembre|octobre|novembre|décembre|(?:this|next|last) month|mois prochain|ce mois)\b|\d{1,2}\s*月|来月|今月|先月|下个?月|上个?月").unwrap()
    })
}

fn year_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)\d{2,4}\s*년|내년|내후년|작년|재작년|올해|금년|지난해|올\s*(?:봄|여름|가을|겨울)|(?:^|\D)(?:19|20)\d\d(?:\D|$)|\b(?:this|next|last) year\b|année prochaine|l'an |\d{2,4}\s*年|来年|去年|今年|明年").unwrap())
}

fn time_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)(?:\d|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*시|\d{1,2}:\d\d|\d\s*[ap]\.?m|\d{1,2}\s*h\d{0,2}\b|\d\s*(?:uhr|heures?|o'clock)|정오|자정|오전|오후|아침|점심|저녁|새벽|밤|\b(?:noon|midnight|morning|evening|midi|minuit)\b|\d\s*[時点點]").unwrap())
}

/// 주소와 버전 번호(3.11.14)를 지운다 — 날짜 꼴이지만 날짜가 아니다. 연도로 시작하는 점 표기(2026.10.12 · 26.10.12)는 남긴다.
fn strip_noise(text: &str) -> String {
    static URL: OnceLock<Regex> = OnceLock::new();
    static DOTS: OnceLock<Regex> = OnceLock::new();
    let t = URL.get_or_init(|| Regex::new(r"(?i)(?:https?://|www\.)\S+").unwrap()).replace_all(text, " ");
    DOTS.get_or_init(|| Regex::new(r"\d+(?:\.\d+){2,}").unwrap())
        .replace_all(&t, |c: &regex::Captures| {
            let p: Vec<u32> = c[0].split('.').filter_map(|x| x.parse().ok()).collect();
            match p[..] {
                [y, m, d] if ((20..=99).contains(&y) || (1900..2100).contains(&y)) && (1..=12).contains(&m) && (1..=31).contains(&d) => format!("{}-{m:02}-{d:02}", if y < 100 { 2000 + y } else { y }),
                _ => " ".into(),
            }
        })
        .into_owned()
}

/// 본문(제목 포함)이 받쳐 주는 만큼만 남긴다. 연도조차 근거가 없으면 None.
pub(crate) fn supported(date: Option<DateOut>, text: &str) -> Option<DateOut> {
    let mut d = date?;
    let t = strip_noise(text);
    let grain = if day_re().is_match(&t) {
        Grain::Day
    } else if month_re().is_match(&t) {
        Grain::Month
    } else if year_re().is_match(&t) {
        Grain::Year
    } else {
        Grain::None
    };
    if grain == Grain::None {
        return None;
    }
    if grain < Grain::Month {
        d.month = None;
    }
    if grain < Grain::Day {
        d.day = None;
    }
    if d.day.is_none() || !time_re().is_match(&t) {
        d.time = None;
    }
    Some(d)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn got(text: &str) -> Option<(bool, bool, bool)> {
        let d = DateOut { year: Some(2026), month: Some(10), day: Some(8), time: Some("15:00".into()) };
        supported(Some(d), text).map(|d| (d.month.is_some(), d.day.is_some(), d.time.is_some()))
    }

    /// 실모델이 날짜를 지어낸 글들(2026-12-29) — 근거가 없으면 통째로 버린다.
    #[test]
    fn invented_dates_are_dropped() {
        for t in [
            "한강 반포 10km 58분. 무릎 괜찮음. 다음엔 페이스 5:30 목표.",
            "올림픽공원 7km, 페이스 5:40. 바람 많이 붊.",
            "수면 앱 구독 해지함. 월 9,900원 아낌.",
            "커퓌 2시 컷 지키니까 잠이 잘옴ㅋㅋ",
            "회사 커피 맛없어서 결국 다시 사 먹는 중… 커피값 줄이기 실패.",
            "입사 동기들이랑 저녁 먹음. 다들 이직 고민 중이더라.",
            "Morning run 5km felt great.",
            "https://example.com/a/2026/11/14?x=1",
            "버전 3.11.14 에서 빌드 10.8.2 실패",
            "언젠가 가을쯤 다시 이야기하기로",
            "친구에게 사진 보낼 것",
            "3.5km 걷고 8.5만원 씀",
            "",
        ] {
            assert_eq!(got(t), None, "{t}");
        }
        assert!(supported(None, "내일").is_none());
    }

    #[test]
    fn real_dates_survive_in_every_ui_language() {
        for t in [
            "목요일 오후 3시 치과", "담주 월욜 오후 세시 치꽈 예약", "모레 낮 12시에 가족 신년 모임", "10월 9일 오전 12시 30분 심야버스",
            "2026.10.12 10:00 회의", "26.10.12 오전 회의", "10/12 14:00 회의", "20261012 10:00", "회의(금) 9:30", "낼 아침 병원",
            "Dentist appointment this Friday at 3pm", "Oct 12, 3 pm", "12th of October at noon",
            "Réunion Brise mardi 13 octobre à 14h30", "demain à 9h", "来週の月曜 10時に歯医者", "10月12日 14:00",
        ] {
            assert_eq!(got(t), Some((true, true, true)), "{t}");
        }
        assert_eq!(got("11/14~16 부산"), Some((true, true, false)), "시각 근거가 없으면 시각만 버린다");
    }

    #[test]
    fn detail_beyond_the_evidence_is_cut() {
        assert_eq!(got("9월 커피값만 8만원 넘음"), Some((true, false, false)));
        assert_eq!(got("이번 달 카드값 82만원"), Some((true, false, false)));
        assert_eq!(got("내년 봄 제주도 렌터카 알아보기"), Some((false, false, false)));
    }
}
