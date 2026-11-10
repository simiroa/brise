// repo::ai::judge — 로컬 판정기 인터페이스 + 그림자 모드 일치율 + 켜기 기준(PLAN-2026-11-02-token-economy E3·E4).
// 판정 종류마다 "원격 모델에 묻기 전에 로컬이 고를 수 있나"를 한 경로로 다룬다(정돈·챗·수집이 같은 인터페이스).
// 지금 구현체는 `NoLocalJudge` 하나 — 항상 "판정 불가"라 모든 경로가 기존과 같다. ort/Laya 구현은 패키징 결정 뒤에 같은 trait 로 꽂는다.
// 기록에 본문·제목·노트 id 는 없다 — 종류별 일별 숫자(agree/disagree/abstained)와 T1 집계(ai_usage_daily)뿐.
use crate::error::{db, AppError, AppResult};
use rusqlite::{params, Connection};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum JudgeKind {
    FolderChoice,
    TopicAssign,
    ChatFront,
    Relevance,
    Nutrition,
}

impl JudgeKind {
    pub const ALL: [JudgeKind; 5] = [Self::FolderChoice, Self::TopicAssign, Self::ChatFront, Self::Relevance, Self::Nutrition];
    pub fn as_str(self) -> &'static str {
        match self {
            Self::FolderChoice => "folder_choice",
            Self::TopicAssign => "topic_assign",
            Self::ChatFront => "chat_front",
            Self::Relevance => "relevance",
            Self::Nutrition => "nutrition",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|k| k.as_str() == s)
    }
}

/// 고르기 질문 하나 — 선택지(폴더 이름+지침 앞부분 등)와 판단 대상 글. 참조만 들고 있어 복사하지 않는다.
pub struct JudgeQuestion<'a> {
    pub kind: JudgeKind,
    pub choices: &'a [&'a str],
    pub text: &'a str,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Verdict {
    /// `index` 번째 선택지, 보정된 확신 0..=1.
    Choice { index: usize, confidence: f64 },
    /// 모델이 없거나 확신 미달 — 원격(T2)으로 넘긴다.
    Unavailable,
}

pub trait LocalJudge: Send + Sync {
    /// 모델이 준비돼 있나. false 면 호출자는 질문을 만들지도 않고 곧장 원격으로 간다(그림자 기록도 없음).
    fn available(&self) -> bool;
    fn judge(&self, q: &JudgeQuestion) -> Verdict;
}

/// 로컬 모델이 없는 지금의 유일한 구현.
pub struct NoLocalJudge;

impl LocalJudge for NoLocalJudge {
    fn available(&self) -> bool {
        false
    }
    fn judge(&self, _q: &JudgeQuestion) -> Verdict {
        Verdict::Unavailable
    }
}

/// 앱이 쓰는 판정기 한 곳. ponytail: 실제 구현이 생기면 설정에서 모델 경로를 읽어 OnceLock 으로 바꾼다.
pub fn local_judge() -> &'static dyn LocalJudge {
    #[cfg(test)]
    if let Some(j) = TEST_JUDGE.with(|t| t.get()) {
        return j;
    }
    static J: NoLocalJudge = NoLocalJudge;
    &J
}

#[cfg(test)]
thread_local! {
    static TEST_JUDGE: std::cell::Cell<Option<&'static dyn LocalJudge>> = const { std::cell::Cell::new(None) };
}

/// 테스트 전용 — 이 스레드의 판정기를 갈아끼운다(`None` 이면 원래대로). 새는 `Box` 는 테스트 프로세스와 함께 끝난다.
#[cfg(test)]
pub fn set_test_judge(j: Option<Box<dyn LocalJudge>>) {
    TEST_JUDGE.with(|t| t.set(j.map(|b| &*Box::leak(b))));
}

// ── 그림자 모드 ────────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shadow {
    Agree,
    Disagree,
    Abstained,
}

pub fn record_shadow(conn: &Connection, day: &str, kind: JudgeKind, outcome: Shadow) -> AppResult<()> {
    let (a, d, x) = match outcome {
        Shadow::Agree => (1, 0, 0),
        Shadow::Disagree => (0, 1, 0),
        Shadow::Abstained => (0, 0, 1),
    };
    conn.execute(
        "INSERT INTO ai_judge_shadow_daily(day, kind, agree, disagree, abstained) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(day, kind) DO UPDATE SET agree = agree + excluded.agree, disagree = disagree + excluded.disagree, abstained = abstained + excluded.abstained",
        params![day, kind.as_str(), a, d, x],
    )
    .map_err(db)?;
    Ok(())
}

/// 원격 판정이 나온 뒤 부른다 — 로컬 판정과 비교해 기록만 한다(적용 안 함). 판정기가 없으면 아무것도 안 한다.
/// 반환: 로컬이 답했으면 일치 여부.
pub fn shadow_compare(conn: &Connection, judge: &dyn LocalJudge, q: &JudgeQuestion, remote_index: usize) -> AppResult<Option<bool>> {
    if !judge.available() {
        return Ok(None);
    }
    shadow_record(conn, q.kind, judge.judge(q), remote_index)
}

/// 이미 받은 로컬 판정(`v`)을 원격 판정과 비교해 기록 — 호출자가 적용 여부(`decide`)를 위해 먼저 판정했을 때.
pub fn shadow_record(conn: &Connection, kind: JudgeKind, v: Verdict, remote_index: usize) -> AppResult<Option<bool>> {
    let day = super::usage::local_day();
    match v {
        Verdict::Unavailable => {
            record_shadow(conn, &day, kind, Shadow::Abstained)?;
            Ok(None)
        }
        Verdict::Choice { index, .. } => {
            let same = index == remote_index;
            record_shadow(conn, &day, kind, if same { Shadow::Agree } else { Shadow::Disagree })?;
            Ok(Some(same))
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Agreement {
    pub agree: i64,
    pub disagree: i64,
    pub abstained: i64,
}

impl Agreement {
    pub fn answered(&self) -> i64 {
        self.agree + self.disagree
    }
    /// 로컬이 답한 것 중 일치 비율 — 답한 게 없으면 None.
    pub fn rate(&self) -> Option<f64> {
        (self.answered() > 0).then(|| self.agree as f64 / self.answered() as f64)
    }
}

/// 오늘 포함 최근 `days` 일의 종류별 합.
pub fn agreement(conn: &Connection, kind: JudgeKind, today: &str, days: i64) -> AppResult<Agreement> {
    let today_d = chrono::NaiveDate::parse_from_str(today, "%Y-%m-%d").map_err(|e| AppError::Validation(e.to_string()))?;
    let since = (today_d - chrono::Duration::days(days - 1)).format("%Y-%m-%d").to_string();
    conn.query_row(
        "SELECT COALESCE(SUM(agree),0), COALESCE(SUM(disagree),0), COALESCE(SUM(abstained),0) FROM ai_judge_shadow_daily WHERE kind=?1 AND day>=?2 AND day<=?3",
        params![kind.as_str(), since, today],
        |r| Ok(Agreement { agree: r.get(0)?, disagree: r.get(1)?, abstained: r.get(2)? }),
    )
    .map_err(db)
}

// ── 켜기 기준(E4) ──────────────────────────────────────────────────────────────────────────────

/// ponytail: 기본값은 가정이다("일치율 기준·최소 표본 수는 그림자 데이터로 정함", PLAN 열린 것) — 데이터가 쌓이면 조정.
pub const ENABLE_MIN_SAMPLES: i64 = 200;
pub const ENABLE_AGREEMENT: f64 = 0.9;
pub const WINDOW_DAYS: i64 = 14;
/// 켠 뒤 로컬 적용 문턱 — 이 미만이면 원격으로 넘긴다.
pub const APPLY_CONFIDENCE: f64 = 0.85;
/// 켠 뒤 교정률이 켜기 전보다 이만큼(절대값) 오르면 그림자로 되돌린다.
pub const REGRESSION_DELTA: f64 = 0.10;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Shadow,
    On,
}

/// 설정 `ai_judge_modes` { kind: "shadow"|"on" } → "on" 인 종류만 담은 맵. 없거나 모르는 건 그림자(기본).
pub fn modes(v: Option<&serde_json::Value>) -> HashMap<JudgeKind, Mode> {
    let mut out = HashMap::new();
    if let Some(serde_json::Value::Object(map)) = v {
        for (k, m) in map {
            if let (Some(kind), Some("on")) = (JudgeKind::parse(k), m.as_str()) {
                out.insert(kind, Mode::On);
            }
        }
    }
    out
}

/// `validate_setting` 의 `ai_judge_modes` arm — 알려진 종류만, 값은 "shadow"|"on".
pub fn valid_modes(v: &serde_json::Value) -> bool {
    v.as_object().is_some_and(|m| m.iter().all(|(k, val)| JudgeKind::parse(k).is_some() && matches!(val.as_str(), Some("shadow" | "on"))))
}

/// "켜기" 제안을 낼 만큼 쌓였나 — 표본 충분 + 일치율 기준 이상. 제안일 뿐, 켜는 건 사람의 승인.
pub fn suggest_enable(a: &Agreement) -> bool {
    a.answered() >= ENABLE_MIN_SAMPLES && a.rate().is_some_and(|r| r >= ENABLE_AGREEMENT)
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Decision {
    /// 로컬 판정을 적용한다(원격 호출 0).
    Apply(usize),
    /// 원격으로 간다.
    Remote,
}

/// 켠 종류는 확신 ≥ 문턱일 때만 로컬 적용, 그림자·확신 미달·판정 불가는 원격. 정책 등급은 바꾸지 않는다(호출자가 자동 칸 동작에만 부른다).
pub fn decide(mode: Mode, v: Verdict) -> Decision {
    match (mode, v) {
        (Mode::On, Verdict::Choice { index, confidence }) if confidence >= APPLY_CONFIDENCE => Decision::Apply(index),
        _ => Decision::Remote,
    }
}

/// 로컬이 적용돼 원격 호출을 아낀 건 — T1 집계(`ai_usage_daily`)에 더한다.
pub fn record_applied(conn: &Connection, kind: JudgeKind) -> AppResult<()> {
    super::usage::record_tier_skip(conn, &format!("judge:{}", kind.as_str()), "T1", 1)
}

/// 켠 뒤 교정률이 켜기 전보다 `REGRESSION_DELTA` 넘게 올랐나 → 그림자로 되돌릴 것.
pub fn regressed(rate_before: f64, rate_now: f64) -> bool {
    rate_now - rate_before > REGRESSION_DELTA
}

/// 설정 `ai_judge_baseline` { kind: 켜기 직전 교정률 0..=1 } — 켠 종류의 회귀 판정 기준.
pub fn valid_baseline(v: &serde_json::Value) -> bool {
    v.as_object().is_some_and(|m| m.iter().all(|(k, r)| JudgeKind::parse(k).is_some() && r.as_f64().is_some_and(|x| (0.0..=1.0).contains(&x))))
}

/// 사람의 승인으로 종류를 켠다 — 모드와 켜기 직전 교정률(`rate_now`, 모르면 0)을 한 번에 저장.
pub fn mark_enabled(conn: &mut Connection, kind: JudgeKind, rate_now: Option<f64>) -> AppResult<()> {
    let all = crate::repo::settings::get_all(conn)?;
    let mut m = all.get("ai_judge_modes").and_then(|v| v.as_object().cloned()).unwrap_or_default();
    let mut base = all.get("ai_judge_baseline").and_then(|v| v.as_object().cloned()).unwrap_or_default();
    m.insert(kind.as_str().into(), "on".into());
    base.insert(kind.as_str().into(), rate_now.unwrap_or(0.0).into());
    let entries = std::collections::BTreeMap::from([("ai_judge_modes".to_string(), m.into()), ("ai_judge_baseline".to_string(), base.into())]);
    crate::repo::settings::set(conn, &entries).map(|_| ())
}

/// 켠 종류 중 교정률이 켜기 직전보다 `REGRESSION_DELTA` 넘게 오른 것을 그림자로 되돌린다(`diag` 에 남김). 되돌린 종류 반환.
pub fn revert_if_regressed(conn: &mut Connection, rate_now: Option<f64>) -> AppResult<Vec<JudgeKind>> {
    let Some(rate) = rate_now else { return Ok(vec![]) };
    let all = crate::repo::settings::get_all(conn)?;
    let on = modes(all.get("ai_judge_modes"));
    let base = all.get("ai_judge_baseline").and_then(|v| v.as_object().cloned()).unwrap_or_default();
    let back: Vec<JudgeKind> = JudgeKind::ALL
        .into_iter()
        .filter(|k| on.get(k) == Some(&Mode::On) && base.get(k.as_str()).and_then(|b| b.as_f64()).is_some_and(|b| regressed(b, rate)))
        .collect();
    if back.is_empty() {
        return Ok(back);
    }
    let mut m = all.get("ai_judge_modes").and_then(|v| v.as_object().cloned()).unwrap_or_default();
    for k in &back {
        m.insert(k.as_str().into(), "shadow".into());
        crate::diag::warn("ai", "judge_reverted_to_shadow", format!("{} correction rate rose to {:.0}%", k.as_str(), rate * 100.0));
    }
    crate::repo::settings::set(conn, &std::collections::BTreeMap::from([("ai_judge_modes".to_string(), m.into())]))?;
    Ok(back)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn() -> Connection {
        let mut c = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&mut c).unwrap();
        c
    }

    struct Fixed(Verdict);
    impl LocalJudge for Fixed {
        fn available(&self) -> bool {
            true
        }
        fn judge(&self, _: &JudgeQuestion) -> Verdict {
            self.0
        }
    }

    fn q() -> JudgeQuestion<'static> {
        JudgeQuestion { kind: JudgeKind::FolderChoice, choices: &["a", "b"], text: "x" }
    }

    #[test]
    fn no_local_judge_leaves_no_trace() {
        let c = conn();
        assert_eq!(shadow_compare(&c, local_judge(), &q(), 0).unwrap(), None);
        let n: i64 = c.query_row("SELECT COUNT(*) FROM ai_judge_shadow_daily", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
    }

    #[test]
    fn shadow_counts_agree_disagree_and_abstain_without_applying() {
        let c = conn();
        let yes = Fixed(Verdict::Choice { index: 1, confidence: 0.99 });
        assert_eq!(shadow_compare(&c, &yes, &q(), 1).unwrap(), Some(true));
        assert_eq!(shadow_compare(&c, &yes, &q(), 0).unwrap(), Some(false));
        assert_eq!(shadow_compare(&c, &Fixed(Verdict::Unavailable), &q(), 0).unwrap(), None);
        let today = super::super::usage::local_day();
        let a = agreement(&c, JudgeKind::FolderChoice, &today, 14).unwrap();
        assert_eq!(a, Agreement { agree: 1, disagree: 1, abstained: 1 });
        assert_eq!(a.rate(), Some(0.5));
        assert_eq!(agreement(&c, JudgeKind::Relevance, &today, 14).unwrap().rate(), None);
    }

    #[test]
    fn enable_is_suggested_only_with_enough_samples_and_agreement() {
        assert!(!suggest_enable(&Agreement { agree: 50, disagree: 0, abstained: 0 }), "표본 부족");
        assert!(!suggest_enable(&Agreement { agree: 170, disagree: 30, abstained: 0 }), "85% < 90%");
        assert!(suggest_enable(&Agreement { agree: 190, disagree: 10, abstained: 40 }));
    }

    #[test]
    fn decide_applies_only_when_on_and_confident() {
        let hi = Verdict::Choice { index: 2, confidence: 0.9 };
        let lo = Verdict::Choice { index: 2, confidence: 0.5 };
        assert_eq!(decide(Mode::On, hi), Decision::Apply(2));
        assert_eq!(decide(Mode::On, lo), Decision::Remote, "확신 미달 → 원격 1회");
        assert_eq!(decide(Mode::Shadow, hi), Decision::Remote, "그림자는 적용 0");
        assert_eq!(decide(Mode::On, Verdict::Unavailable), Decision::Remote);
    }

    #[test]
    fn applied_calls_land_in_the_t1_tier_and_regression_is_detected() {
        let c = conn();
        record_applied(&c, JudgeKind::Relevance).unwrap();
        let n: i64 = c.query_row("SELECT calls FROM ai_usage_daily WHERE tier='T1' AND feature='judge:relevance'", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        assert!(regressed(0.05, 0.20));
        assert!(!regressed(0.05, 0.10));
    }

    #[test]
    fn enabling_stores_the_baseline_and_a_correction_spike_reverts_to_shadow() {
        let mut c = conn();
        mark_enabled(&mut c, JudgeKind::FolderChoice, Some(0.05)).unwrap();
        let all = crate::repo::settings::get_all(&c).unwrap();
        assert_eq!(modes(all.get("ai_judge_modes")).get(&JudgeKind::FolderChoice), Some(&Mode::On));
        assert!(revert_if_regressed(&mut c, Some(0.10)).unwrap().is_empty(), "10%p 이하는 유지");
        assert!(revert_if_regressed(&mut c, None).unwrap().is_empty(), "교정률을 모르면 유지");
        assert_eq!(revert_if_regressed(&mut c, Some(0.30)).unwrap(), vec![JudgeKind::FolderChoice]);
        let all = crate::repo::settings::get_all(&c).unwrap();
        assert!(modes(all.get("ai_judge_modes")).is_empty(), "그림자로 복귀");
    }

    #[test]
    fn modes_setting_defaults_to_shadow_and_rejects_unknown_shapes() {
        let on = serde_json::json!({ "folder_choice": "on", "relevance": "shadow", "bogus": "on" });
        let m = modes(Some(&on));
        assert_eq!(m.get(&JudgeKind::FolderChoice), Some(&Mode::On));
        assert_eq!(m.get(&JudgeKind::Relevance), None);
        assert!(!valid_modes(&on), "모르는 종류 거부");
        assert!(valid_modes(&serde_json::json!({ "folder_choice": "on" })));
        assert!(!valid_modes(&serde_json::json!({ "folder_choice": "yes" })));
        assert!(!valid_modes(&serde_json::json!([])));
    }
}
