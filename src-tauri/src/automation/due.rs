// automation/due.rs — 예약 판정(순수 함수). 시계는 인자로 받는다 — 시나리오가 시각을 고정해 시험한다(PLAN W1·W4).
//
// 모델: 예약은 "슬롯"의 열이다(매일 03:00, 매주 월 03:00, 매월 1일 03:00 …). **지금 이전의 가장 최근 슬롯**이 워터마크보다
// 새로우면 돌 때가 된 것이다. 앱이 꺼져 슬롯 여러 개를 놓쳐도 가장 최근 하나만 보므로 **따라잡기는 1회**다(`reminder_last_tick_at`
// 선례와 같은 자세). 켠 직후(워터마크 없음)는 소급하지 않는다 — 워터마크만 지금의 슬롯으로 세우고 첫 실행은 다음 슬롯이다.
use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime, NaiveTime};

pub const SLOT_FMT: &str = "%Y-%m-%dT%H:%M:%S";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Period {
    /// 하루 두 번 — `at_min` 과 그 12시간 뒤(보고서 전용, 2026-10-30 오너 결정).
    TwiceDaily,
    Daily,
    Weekly,
    Monthly,
}

impl Period {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "twice_daily" => Some(Self::TwiceDaily),
            "daily" => Some(Self::Daily),
            "weekly" => Some(Self::Weekly),
            "monthly" => Some(Self::Monthly),
            _ => None,
        }
    }
}

/// 슬롯의 요일 규칙 — 정돈: 매주 = 월요일, 매월 = 1일(설정은 주기와 시각뿐이다). 보고서: 매주 = 설정 요일(0=월 … 6=일),
/// 매월 = 그 요일의 그 달 첫 번째 날.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Anchor {
    /// 정돈
    Tidy,
    /// 보고서 — 요일 0=월 … 6=일
    Weekday(u32),
}

fn at_time(d: NaiveDate, minutes: i64) -> NaiveDateTime {
    d.and_time(NaiveTime::from_hms_opt((minutes / 60) as u32 % 24, (minutes % 60) as u32, 0).unwrap())
}

fn first_weekday_of_month(year: i32, month: u32, weekday: u32) -> NaiveDate {
    let first = NaiveDate::from_ymd_opt(year, month, 1).unwrap();
    let delta = (weekday + 7 - first.weekday().num_days_from_monday()) % 7;
    first + Duration::days(delta as i64)
}

fn prev_month(year: i32, month: u32) -> (i32, u32) {
    if month == 1 { (year - 1, 12) } else { (year, month - 1) }
}

/// `now` 이전(같은 순간 포함)의 가장 최근 슬롯. `at_min` = 하루 중 분(0..1440).
pub fn latest_slot(period: Period, anchor: Anchor, at_min: i64, now: NaiveDateTime) -> NaiveDateTime {
    match period {
        Period::TwiceDaily => {
            // 슬롯 = 매일 a, a+12h(a = at_min mod 12h). 오늘 늦은 것 → 오늘 이른 것 → 어제 늦은 것 순으로 첫 번째 ≤ now.
            let a = at_min.rem_euclid(720);
            let (today, yesterday) = (now.date(), now.date() - Duration::days(1));
            [at_time(today, a + 720), at_time(today, a), at_time(yesterday, a + 720)].into_iter().find(|s| *s <= now).unwrap()
        }
        Period::Daily => {
            let today = at_time(now.date(), at_min);
            if today <= now { today } else { at_time(now.date() - Duration::days(1), at_min) }
        }
        Period::Weekly => {
            let weekday = match anchor { Anchor::Tidy => 0, Anchor::Weekday(w) => w % 7 };
            let back = (now.date().weekday().num_days_from_monday() + 7 - weekday) % 7;
            let this = at_time(now.date() - Duration::days(back as i64), at_min);
            if this <= now { this } else { this - Duration::days(7) }
        }
        Period::Monthly => {
            let slot_in = |y: i32, m: u32| match anchor {
                Anchor::Tidy => at_time(NaiveDate::from_ymd_opt(y, m, 1).unwrap(), at_min),
                Anchor::Weekday(w) => at_time(first_weekday_of_month(y, m, w % 7), at_min),
            };
            let this = slot_in(now.year(), now.month());
            if this <= now {
                this
            } else {
                let (y, m) = prev_month(now.year(), now.month());
                slot_in(y, m)
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    /// 아직 돌 때가 아니다.
    Idle,
    /// 워터마크가 없다(방금 켰다) — 소급하지 않고 워터마크만 이 슬롯으로 세운다.
    InitWatermark(NaiveDateTime),
    /// 이 슬롯이 돌 때가 됐다(놓친 슬롯이 여럿이어도 한 번).
    Run(NaiveDateTime),
}

pub fn decide(slot: NaiveDateTime, watermark: Option<&str>) -> Decision {
    match watermark.and_then(|w| NaiveDateTime::parse_from_str(w, SLOT_FMT).ok()) {
        None => Decision::InitWatermark(slot),
        Some(w) if slot > w => Decision::Run(slot),
        Some(_) => Decision::Idle,
    }
}

// ── 사용자 정의 반복(rrule + 시각) ─────────────────────────────────────────────────────────
// 사용자 역할의 `repeat` 트리거 `{rrule, time "HH:MM", start "YYYY-MM-DD"}` 의 슬롯 계산 — 역할의 모든 반복(메타·질문 답변)이 이 한 곳을 지난다.
// 예전엔 프리셋 예약(`scheduled.rs`)이 가졌던 계산이다(PLAN-2026-11-10 W5 에서 예약 경로를 지우며 옮김).

fn ymd(d: NaiveDate) -> crate::repo::dashboard::dateord::NaiveYmd {
    crate::repo::dashboard::dateord::NaiveYmd { y: d.year() as i64, m: d.month(), d: d.day() }
}

/// `[from, to]` 의 규칙 날짜, 오름차순. 창은 370일 이하로만 부른다 — 매일 규칙이 OCCURRENCE_CAP(400)에 걸리면 **오래된** 쪽이 남는다.
fn rrule_dates(rrule: &str, start: &str, from: NaiveDate, to: NaiveDate) -> Vec<NaiveDate> {
    use crate::repo::schedule::rrule as rr;
    let (Ok(parts), Ok(seed)) = (rr::parse(rrule), NaiveDate::parse_from_str(start, "%Y-%m-%d")) else {
        return vec![];
    };
    let naive = |d: crate::repo::dashboard::dateord::NaiveYmd| NaiveDate::from_ymd_opt(i32::try_from(d.y).ok()?, d.m, d.d);
    rr::expand(&parts, ymd(seed), ymd(from), ymd(to)).0.into_iter().filter_map(naive).collect()
}

/// 지금 이전(같은 순간 포함)의 가장 최근 슬롯 — 규칙이 틀렸거나 슬롯이 없으면 None.
pub fn rrule_latest_slot(rrule: &str, time: &str, start: &str, now: NaiveDateTime) -> Option<NaiveDateTime> {
    let min = crate::repo::schedule::parse_hhmm_min(time)?;
    rrule_dates(rrule, start, now.date() - Duration::days(370), now.date()).into_iter().rev().map(|d| at_time(d, min)).find(|t| *t <= now)
}

/// 조용한 시간 `"HH:MM-HH:MM"`(설정 `brain_quiet_hours`) → (시작 분, 끝 분). 빈 문자열·틀린 값·같은 두 시각 = 끔(None). 시작 > 끝이면 자정을 넘는다.
pub fn parse_quiet(s: &str) -> Option<(i64, i64)> {
    let (a, b) = s.split_once('-')?;
    let (a, b) = (crate::repo::schedule::parse_hhmm_min(a.trim())?, crate::repo::schedule::parse_hhmm_min(b.trim())?);
    (a != b).then_some((a, b))
}

/// `t` 가 조용한 시간 안이면 그 창의 끝(자정을 넘는 창의 밤 쪽이면 다음 날 끝), 아니면 None.
fn quiet_end(t: NaiveDateTime, (s, e): (i64, i64)) -> Option<NaiveDateTime> {
    use chrono::Timelike;
    let m = (t.hour() * 60 + t.minute()) as i64;
    let inside = if s < e { m >= s && m < e } else { m >= s || m < e };
    if !inside {
        return None;
    }
    let day = if s > e && m >= s { t.date() + Duration::days(1) } else { t.date() };
    Some(at_time(day, e))
}

/// 사용자 반복 트리거(X2 계약) `{rrule, time?, times?[], start, interval_hours?, quiet?}` 의 지금 이전 가장 최근 슬롯.
/// 하루 슬롯 = `interval_hours` 가 있으면 00:00 부터 N시간마다, 아니면 `times`(있으면 `time` 보다 우선), 아니면 `time` 하나.
/// 조용한 시간(`quiet_window`, 트리거 `quiet` 가 켜졌을 때만) 안의 슬롯 — 시각은 창 끝으로 미루고, 간격은 건너뛴다.
/// `quiet` 가 없으면: `times`·`interval_hours` 를 쓰는 트리거(새 칩)는 켜짐, 옛 `{time}` 하나짜리는 꺼짐(없는 칸 = 지금 동작 — 03:00 예약이 07:00 으로 밀리지 않게).
pub fn repeat_latest_slot(trigger: &serde_json::Map<String, serde_json::Value>, start: &str, quiet_window: Option<(i64, i64)>, now: NaiveDateTime) -> Option<NaiveDateTime> {
    use crate::repo::schedule::parse_hhmm_min;
    let s = |k: &str| trigger.get(k).and_then(|v| v.as_str()).unwrap_or_default();
    let interval = trigger.get("interval_hours").and_then(|v| v.as_i64()).filter(|h| (1..=23).contains(h));
    let times: Vec<i64> = trigger.get("times").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|t| t.as_str().and_then(parse_hhmm_min)).collect()).unwrap_or_default();
    let minutes: Vec<i64> = match interval {
        Some(h) => (0..24 * 60).step_by(h as usize * 60).collect(),
        None if !times.is_empty() => times,
        None => vec![parse_hhmm_min(s("time"))?],
    };
    let new_style = interval.is_some() || trigger.contains_key("times");
    let quiet = trigger.get("quiet").and_then(|v| v.as_bool()).unwrap_or(new_style);
    let window = quiet_window.filter(|_| quiet);
    // 끝으로 미룬 슬롯은 하루 안쪽으로만 밀린다 — 규칙 날짜 마지막 셋이면 지금 이전 가장 최근 슬롯을 놓치지 않는다.
    let dates = rrule_dates(s("rrule"), start, now.date() - Duration::days(370), now.date());
    let mut best: Option<NaiveDateTime> = None;
    for d in dates.iter().rev().take(3) {
        for &m in &minutes {
            let slot = at_time(*d, m);
            let slot = match window.and_then(|w| quiet_end(slot, w)) {
                Some(_) if interval.is_some() => continue,
                Some(end) => end,
                None => slot,
            };
            if slot <= now && best.is_none_or(|b| slot > b) {
                best = Some(slot);
            }
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dt(s: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M").unwrap()
    }

    const AT: i64 = 3 * 60;

    #[test]
    fn daily_slot_is_today_after_the_time_and_yesterday_before_it() {
        assert_eq!(latest_slot(Period::Daily, Anchor::Tidy, AT, dt("2026-10-28 03:00")), dt("2026-10-28 03:00"));
        assert_eq!(latest_slot(Period::Daily, Anchor::Tidy, AT, dt("2026-10-28 14:30")), dt("2026-10-28 03:00"));
        assert_eq!(latest_slot(Period::Daily, Anchor::Tidy, AT, dt("2026-10-28 02:59")), dt("2026-10-27 03:00"));
    }

    /// 놓친 슬롯이 여럿이어도 가장 최근 하나만 — 따라잡기는 1회.
    #[test]
    fn a_long_gap_catches_up_exactly_once_and_then_goes_quiet() {
        let watermark = "2026-10-20T03:00:00";
        let now = dt("2026-10-28 09:00");
        let slot = latest_slot(Period::Daily, Anchor::Tidy, AT, now);
        assert_eq!(decide(slot, Some(watermark)), Decision::Run(dt("2026-10-28 03:00")));
        let after = slot.format(SLOT_FMT).to_string();
        assert_eq!(decide(latest_slot(Period::Daily, Anchor::Tidy, AT, dt("2026-10-28 09:01")), Some(&after)), Decision::Idle);
        assert_eq!(decide(latest_slot(Period::Daily, Anchor::Tidy, AT, dt("2026-10-29 03:00")), Some(&after)), Decision::Run(dt("2026-10-29 03:00")));
    }

    #[test]
    fn no_watermark_means_just_enabled_so_no_retroactive_run() {
        assert_eq!(decide(dt("2026-10-28 03:00"), None), Decision::InitWatermark(dt("2026-10-28 03:00")));
    }

    #[test]
    fn weekly_tidy_runs_on_monday_and_monthly_tidy_on_the_first() {
        // 2026-10-28 은 수요일.
        assert_eq!(latest_slot(Period::Weekly, Anchor::Tidy, AT, dt("2026-10-28 09:00")), dt("2026-10-26 03:00"));
        assert_eq!(latest_slot(Period::Weekly, Anchor::Tidy, AT, dt("2026-10-26 02:00")), dt("2026-10-19 03:00"));
        assert_eq!(latest_slot(Period::Monthly, Anchor::Tidy, AT, dt("2026-10-28 09:00")), dt("2026-10-01 03:00"));
        assert_eq!(latest_slot(Period::Monthly, Anchor::Tidy, AT, dt("2026-10-01 02:00")), dt("2026-09-01 03:00"));
        assert_eq!(latest_slot(Period::Monthly, Anchor::Tidy, AT, dt("2027-01-01 02:00")), dt("2026-12-01 03:00"), "연말 경계");
    }

    #[test]
    fn twice_daily_slots_are_the_time_and_twelve_hours_later() {
        let t = Period::TwiceDaily;
        assert_eq!(latest_slot(t, Anchor::Weekday(0), AT, dt("2026-10-28 14:59")), dt("2026-10-28 03:00"));
        assert_eq!(latest_slot(t, Anchor::Weekday(0), AT, dt("2026-10-28 15:00")), dt("2026-10-28 15:00"));
        assert_eq!(latest_slot(t, Anchor::Weekday(0), AT, dt("2026-10-28 02:00")), dt("2026-10-27 15:00"));
        // 21:00 이면 슬롯은 09:00 · 21:00.
        let late = 21 * 60;
        assert_eq!(latest_slot(t, Anchor::Weekday(0), late, dt("2026-10-28 08:59")), dt("2026-10-27 21:00"));
        assert_eq!(latest_slot(t, Anchor::Weekday(0), late, dt("2026-10-28 09:00")), dt("2026-10-28 09:00"));
        assert_eq!(latest_slot(t, Anchor::Weekday(0), late, dt("2026-10-28 23:00")), dt("2026-10-28 21:00"));
        assert_eq!(Period::parse("twice_daily"), Some(Period::TwiceDaily));
    }

    #[test]
    fn report_slots_follow_the_configured_weekday() {
        // 금요일(4): 2026-10-28(수) 기준 가장 최근 금요일은 10-23.
        assert_eq!(latest_slot(Period::Weekly, Anchor::Weekday(4), AT, dt("2026-10-28 09:00")), dt("2026-10-23 03:00"));
        // 매월 + 월요일(0): 10월의 첫 월요일은 10-05, 9월은 09-07.
        assert_eq!(latest_slot(Period::Monthly, Anchor::Weekday(0), AT, dt("2026-10-28 09:00")), dt("2026-10-05 03:00"));
        assert_eq!(latest_slot(Period::Monthly, Anchor::Weekday(0), AT, dt("2026-10-04 09:00")), dt("2026-09-07 03:00"));
    }

    #[test]
    fn rrule_slots_are_the_rule_dates_at_the_time_and_survive_an_old_start() {
        // 2026-10-05 = 월요일.
        let weekly = |now: &str| rrule_latest_slot("FREQ=WEEKLY;BYDAY=MO", "10:00", "2026-10-05", dt(now));
        assert_eq!(weekly("2026-11-01 12:00"), Some(dt("2026-10-26 10:00")), "일요일엔 지난 월요일");
        assert_eq!(weekly("2026-11-02 10:00"), Some(dt("2026-11-02 10:00")), "같은 순간 포함");
        assert_eq!(rrule_latest_slot("FREQ=DAILY", "08:00", "2020-01-01", dt("2026-11-02 08:30")), Some(dt("2026-11-02 08:00")), "오래된 시작일도 가장 최근 슬롯");
        assert_eq!(rrule_latest_slot("nope", "08:00", "2026-10-05", dt("2026-11-02 08:30")), None);
        assert_eq!(rrule_latest_slot("FREQ=DAILY", "25:00", "2026-10-05", dt("2026-11-02 08:30")), None);
    }

    fn trig(v: serde_json::Value) -> serde_json::Map<String, serde_json::Value> {
        v.as_object().cloned().unwrap()
    }
    const QUIET: Option<(i64, i64)> = Some((23 * 60, 7 * 60));

    /// X2 — 하루 여러 시각 · 요일 묶음(평일/주말 BYDAY) · 옛 `{time}` 하나는 조용한 시간을 안 본다(지금 동작).
    #[test]
    fn repeat_slots_cover_multiple_times_and_byday_presets() {
        let t = trig(serde_json::json!({ "rrule": "FREQ=DAILY", "time": "09:00", "times": ["09:00", "18:00"] }));
        let at = |now: &str| repeat_latest_slot(&t, "2026-11-01", QUIET, dt(now));
        assert_eq!(at("2026-11-10 12:00"), Some(dt("2026-11-10 09:00")));
        assert_eq!(at("2026-11-10 18:00"), Some(dt("2026-11-10 18:00")));
        assert_eq!(at("2026-11-11 08:00"), Some(dt("2026-11-10 18:00")), "다음 날 첫 시각 전엔 어제 마지막");
        // 2026-11-14 = 토, 11-16 = 월.
        let weekdays = trig(serde_json::json!({ "rrule": "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "times": ["10:00"] }));
        assert_eq!(repeat_latest_slot(&weekdays, "2026-11-01", QUIET, dt("2026-11-15 12:00")), Some(dt("2026-11-13 10:00")), "주말엔 금요일 것");
        let weekend = trig(serde_json::json!({ "rrule": "FREQ=WEEKLY;BYDAY=SA,SU", "times": ["10:00"] }));
        assert_eq!(repeat_latest_slot(&weekend, "2026-11-01", QUIET, dt("2026-11-16 12:00")), Some(dt("2026-11-15 10:00")));
        let legacy = trig(serde_json::json!({ "rrule": "FREQ=DAILY", "time": "03:00" }));
        assert_eq!(repeat_latest_slot(&legacy, "2026-11-01", QUIET, dt("2026-11-10 04:00")), Some(dt("2026-11-10 03:00")), "옛 모양은 미루지 않는다");
        let legacy_quiet = trig(serde_json::json!({ "rrule": "FREQ=DAILY", "time": "03:00", "quiet": true }));
        assert_eq!(repeat_latest_slot(&legacy_quiet, "2026-11-01", QUIET, dt("2026-11-10 04:00")), Some(dt("2026-11-09 07:00")), "명시하면 미룬다");
    }

    /// X2 — 조용한 시간: 시각 목록은 창 끝으로 미루고(자정 넘는 창 · 안 넘는 창), 간격은 건너뛴다, quiet:false · 빈 설정 = 끔.
    #[test]
    fn quiet_hours_defer_times_and_skip_intervals_across_midnight() {
        let t = trig(serde_json::json!({ "rrule": "FREQ=DAILY", "times": ["23:30", "12:00"] }));
        let at = |now: &str, w| repeat_latest_slot(&t, "2026-11-01", w, dt(now));
        assert_eq!(at("2026-11-10 23:45", QUIET), Some(dt("2026-11-10 12:00")), "23:30 은 내일 07:00 으로");
        assert_eq!(at("2026-11-11 06:59", QUIET), Some(dt("2026-11-10 12:00")));
        assert_eq!(at("2026-11-11 07:00", QUIET), Some(dt("2026-11-11 07:00")), "미룬 슬롯");
        assert_eq!(at("2026-11-10 23:45", None), Some(dt("2026-11-10 23:30")), "설정이 꺼지면 그대로");
        let off = trig(serde_json::json!({ "rrule": "FREQ=DAILY", "times": ["23:30"], "quiet": false }));
        assert_eq!(repeat_latest_slot(&off, "2026-11-01", QUIET, dt("2026-11-10 23:45")), Some(dt("2026-11-10 23:30")));
        // 자정을 안 넘는 창(13:00-14:00).
        let lunch = trig(serde_json::json!({ "rrule": "FREQ=DAILY", "times": ["13:30"] }));
        assert_eq!(repeat_latest_slot(&lunch, "2026-11-01", parse_quiet("13:00-14:00"), dt("2026-11-10 13:45")), Some(dt("2026-11-09 14:00")));
        assert_eq!(repeat_latest_slot(&lunch, "2026-11-01", parse_quiet("13:00-14:00"), dt("2026-11-10 14:00")), Some(dt("2026-11-10 14:00")));
        // 간격 3시간: 00·03·06(조용 — 건너뜀) 09·12·15·18·21, 23:00 이후 없음.
        let every = trig(serde_json::json!({ "rrule": "FREQ=DAILY", "interval_hours": 3 }));
        assert_eq!(repeat_latest_slot(&every, "2026-11-01", QUIET, dt("2026-11-10 08:00")), Some(dt("2026-11-09 21:00")), "밤 슬롯은 건너뛴다");
        assert_eq!(repeat_latest_slot(&every, "2026-11-01", QUIET, dt("2026-11-10 10:00")), Some(dt("2026-11-10 09:00")));
        assert_eq!(repeat_latest_slot(&every, "2026-11-01", None, dt("2026-11-10 08:00")), Some(dt("2026-11-10 06:00")), "끄면 밤에도");
        assert_eq!(parse_quiet(""), None);
        assert_eq!(parse_quiet("07:00-07:00"), None);
        assert_eq!(parse_quiet("23:00-07:00"), Some((1380, 420)));
    }
}
