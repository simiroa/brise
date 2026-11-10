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

/// `[from, to]` 의 슬롯(날짜 + 시각), 오름차순. 창은 370일 이하로만 부른다 — 매일 규칙이 OCCURRENCE_CAP(400)에 걸리면 **오래된** 쪽이 남는다.
fn rrule_slots(rrule: &str, time: &str, start: &str, from: NaiveDate, to: NaiveDate) -> Vec<NaiveDateTime> {
    use crate::repo::schedule::{parse_hhmm_min, rrule as rr};
    let (Ok(parts), Some(min), Ok(seed)) = (rr::parse(rrule), parse_hhmm_min(time), NaiveDate::parse_from_str(start, "%Y-%m-%d")) else {
        return vec![];
    };
    let at = NaiveTime::from_hms_opt((min / 60) as u32, (min % 60) as u32, 0).unwrap_or_default();
    let naive = |d: crate::repo::dashboard::dateord::NaiveYmd| NaiveDate::from_ymd_opt(i32::try_from(d.y).ok()?, d.m, d.d);
    rr::expand(&parts, ymd(seed), ymd(from), ymd(to)).0.into_iter().filter_map(naive).map(|d| d.and_time(at)).collect()
}

/// 지금 이전(같은 순간 포함)의 가장 최근 슬롯 — 규칙이 틀렸거나 슬롯이 없으면 None.
pub fn rrule_latest_slot(rrule: &str, time: &str, start: &str, now: NaiveDateTime) -> Option<NaiveDateTime> {
    rrule_slots(rrule, time, start, now.date() - Duration::days(370), now.date()).into_iter().rev().find(|t| *t <= now)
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
}
