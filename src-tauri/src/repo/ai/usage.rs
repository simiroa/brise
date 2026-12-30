// repo::ai::usage — AI 효율 장부(PLAN-2026-11-02-token-economy E0).
// call_log.rs 가 "호출 한 건의 기록(jsonl, 2세대 회전)"이라면 여기는 "영구 일별 집계(DB)"와 그 조회다.
//   ② ai_usage_daily upsert — 모델 호출(T2)은 call_log::finish 가, 코드 거름(T0)·로컬 판정(T1)은
//      해당 경로(자동화·E3)가 `record_tier_skip` 으로 더한다.
//   ③ 품질 신호 — 이번엔 정돈 14일 교정률·되돌리기만(나머지는 갭).
//   ④ 절감 추정 = (T0+T1 건수) × 같은 기능의 평균 원격 토큰/비용.
//   ⑤ 비용 = 내장 단가표(specs/ai/model_prices.json) + 사용자 수정(설정 `ai_model_prices`), 조회 때 계산.
// 본문·제목은 어디에도 없다 — 이름표(기능·공급자·모델)와 숫자뿐.
use crate::error::{db, AppError, AppResult};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::sync::OnceLock;

/// 로컬 날짜 YYYY-MM-DD — 기존 `ai_usage.day` 와 같은 기준(`util::today_ymd_local`).
pub fn local_day() -> String {
    let (y, m, d) = crate::util::today_ymd_local();
    format!("{y:04}-{m:02}-{d:02}")
}

/// 집계 한 줄에 더할 값. `ms` 는 모델 호출만(T0/T1 은 None).
#[derive(Debug, Clone, Default)]
pub struct UsageDelta {
    pub day: String,
    pub feature: String,
    pub tier: &'static str,
    pub provider: String,
    pub model: String,
    pub calls: i64,
    pub ok: i64,
    pub err: i64,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub estimated_calls: i64,
    pub ms: Option<i64>,
}

/// 단일 upsert 지점. ms_p50 은 부호 기반 스트리밍 추정: 새 값 쪽으로 최대 max(현재/8, 1)ms 만
/// 움직인다 — 평균과 달리 이상치 한 건(타임아웃 60s)에 끌려가지 않고 중앙값 근처에 머문다.
/// ponytail: 정확한 백분위가 필요해지면 행에 지연 버킷 칸을 몇 개 두고 거기서 계산.
pub fn upsert_daily(conn: &Connection, d: &UsageDelta) -> AppResult<()> {
    conn.execute(
        "INSERT INTO ai_usage_daily(day, feature, tier, provider, model, calls, ok, err, tokens_in, tokens_out, estimated_calls, ms_p50)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
         ON CONFLICT(day, feature, tier, provider, model) DO UPDATE SET
           calls = calls + excluded.calls,
           ok = ok + excluded.ok,
           err = err + excluded.err,
           tokens_in = tokens_in + excluded.tokens_in,
           tokens_out = tokens_out + excluded.tokens_out,
           estimated_calls = estimated_calls + excluded.estimated_calls,
           ms_p50 = CASE
             WHEN excluded.ms_p50 IS NULL THEN ms_p50
             WHEN ms_p50 IS NULL THEN excluded.ms_p50
             ELSE ms_p50 + MAX(-MAX(ms_p50 / 8, 1), MIN(MAX(ms_p50 / 8, 1), excluded.ms_p50 - ms_p50))
           END",
        params![d.day, d.feature, d.tier, d.provider, d.model, d.calls, d.ok, d.err, d.tokens_in, d.tokens_out, d.estimated_calls, d.ms],
    )
    .map_err(db)?;
    Ok(())
}

/// 프로필 축 upsert(PLAN-2026-11-20 W2, V132 `ai_usage_profile_daily`) — `upsert_daily` 와 같은 합산·p50 규칙을 (day, profile_id, feature) 칸에.
/// 모델 호출(T2)만 들어온다(T0/T1 은 프로필이 없다).
pub fn upsert_profile_daily(conn: &Connection, profile_id: &str, d: &UsageDelta) -> AppResult<()> {
    conn.execute(
        "INSERT INTO ai_usage_profile_daily(day, profile_id, feature, calls, ok, err, tokens_in, tokens_out, estimated_calls, ms_p50)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(day, profile_id, feature) DO UPDATE SET
           calls = calls + excluded.calls,
           ok = ok + excluded.ok,
           err = err + excluded.err,
           tokens_in = tokens_in + excluded.tokens_in,
           tokens_out = tokens_out + excluded.tokens_out,
           estimated_calls = estimated_calls + excluded.estimated_calls,
           ms_p50 = CASE
             WHEN excluded.ms_p50 IS NULL THEN ms_p50
             WHEN ms_p50 IS NULL THEN excluded.ms_p50
             ELSE ms_p50 + MAX(-MAX(ms_p50 / 8, 1), MIN(MAX(ms_p50 / 8, 1), excluded.ms_p50 - ms_p50))
           END",
        params![d.day, profile_id, d.feature, d.calls, d.ok, d.err, d.tokens_in, d.tokens_out, d.estimated_calls, d.ms],
    )
    .map_err(db)?;
    Ok(())
}

/// 그 프로필의 `day` 호출 수(기능 합) — 관문의 프로필 하루 한도가 읽는다. 세는 기준은 budget.rs 와 같다(전송기에 닿은 호출, 성공·실패 모두).
pub fn profile_calls_on(conn: &Connection, profile_id: &str, day: &str) -> AppResult<i64> {
    conn.query_row("SELECT COALESCE(SUM(calls), 0) FROM ai_usage_profile_daily WHERE day=?1 AND profile_id=?2", params![day, profile_id], |r| r.get(0)).map_err(db)
}

/// `ai_profile_usage` 한 칸(오늘 또는 창). `ms_p50` = 칸 안 행들의 호출 수 가중 평균(행마다 스트리밍 추정이라 근사의 근사 — 표시용).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct UsageStat {
    pub calls: i64,
    pub ok: i64,
    pub err: i64,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub estimated_calls: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ms_p50: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FeatureCalls {
    pub feature: String,
    pub calls: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ProfileUsageReport {
    pub today: UsageStat,
    pub window: UsageStat,
    /// 창 안 호출 수 상위 3 기능(내림차순).
    pub top_features: Vec<FeatureCalls>,
    /// 그 프로필의 하루 호출 한도(0 = 없음) — 줄 끝 "오늘 n회(/한도)".
    pub cap: i64,
}

/// 프로필 사용량(설정 › AI 제공자 › 사용량 묶음) — 전부 `ai_usage_profile_daily` 하나에서. 창 = `today` 포함 최근 `days` 로컬일.
pub fn profile_report(conn: &Connection, profile_id: &str, days: i64, today: &str, cap: i64) -> AppResult<ProfileUsageReport> {
    let since = chrono::NaiveDate::parse_from_str(today, "%Y-%m-%d")
        .map_err(|e| AppError::Validation(format!("bad day {today}: {e}")))?
        .checked_sub_days(chrono::Days::new(days.max(1) as u64 - 1))
        .map(|d| d.format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| today.to_string());
    let stat = |from: &str| -> AppResult<UsageStat> {
        conn.query_row(
            "SELECT COALESCE(SUM(calls),0), COALESCE(SUM(ok),0), COALESCE(SUM(err),0), COALESCE(SUM(tokens_in),0), COALESCE(SUM(tokens_out),0),
                    COALESCE(SUM(estimated_calls),0),
                    CAST(ROUND(SUM(ms_p50 * calls) * 1.0 / NULLIF(SUM(CASE WHEN ms_p50 IS NULL THEN 0 ELSE calls END), 0)) AS INTEGER)
             FROM ai_usage_profile_daily WHERE profile_id=?1 AND day >= ?2 AND day <= ?3",
            params![profile_id, from, today],
            |r| Ok(UsageStat { calls: r.get(0)?, ok: r.get(1)?, err: r.get(2)?, tokens_in: r.get(3)?, tokens_out: r.get(4)?, estimated_calls: r.get(5)?, ms_p50: r.get(6)? }),
        )
        .map_err(db)
    };
    let mut st = conn
        .prepare("SELECT feature, SUM(calls) AS n FROM ai_usage_profile_daily WHERE profile_id=?1 AND day >= ?2 AND day <= ?3 GROUP BY feature ORDER BY n DESC, feature LIMIT 3")
        .map_err(db)?;
    let top_features = st
        .query_map(params![profile_id, since, today], |r| Ok(FeatureCalls { feature: r.get(0)?, calls: r.get(1)? }))
        .map_err(db)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db)?;
    Ok(ProfileUsageReport { today: stat(today)?, window: stat(&since)?, top_features, cap })
}

/// T0(코드가 거름)·T1(로컬 판정) 건수 — 자동화(E1)·로컬 판정기(E3)가 부른다. 호출자 연결을 그대로 쓴다.
pub fn record_tier_skip(conn: &Connection, feature: &str, tier: &'static str, n: i64) -> AppResult<()> {
    if !matches!(tier, "T0" | "T1") {
        return Err(AppError::Validation(format!("tier must be T0 or T1, got {tier}")));
    }
    if n <= 0 {
        return Ok(());
    }
    upsert_daily(conn, &UsageDelta { day: local_day(), feature: feature.to_string(), tier, calls: n, ok: n, ..Default::default() })
}

/// call_log::CallLogEntry(종료) → 집계 한 줄. 기능 = op(없으면 caller).
pub(super) fn delta_for_entry(entry: &super::call_log::CallLogEntry, answered_model: &str, day: String) -> UsageDelta {
    let ok = entry.outcome.as_deref() == Some("ok");
    UsageDelta {
        day,
        feature: entry.op.clone().or_else(|| entry.caller.clone()).unwrap_or_default(),
        tier: "T2",
        provider: entry.provider.clone(),
        model: answered_model.to_string(),
        calls: 1,
        ok: i64::from(ok),
        err: i64::from(!ok),
        tokens_in: entry.tokens_in.unwrap_or(0) as i64,
        tokens_out: entry.tokens_out.unwrap_or(0) as i64,
        estimated_calls: i64::from(entry.tokens_estimated),
        ms: entry.duration_ms,
    }
}

type SharedDb = std::sync::Arc<parking_lot::Mutex<Connection>>;

/// 앱의 쓰기 연결(AppState.db) — lib.rs 부팅 때 call_log::init 옆에서 한 번 넘겨받는다.
static SHARED_DB: OnceLock<SharedDb> = OnceLock::new();

pub fn init(db: SharedDb) {
    let _ = SHARED_DB.set(db);
}

/// call_log::finish 가 종료 항목마다 부른다. 앱 쓰기 연결(AppState.db)을 **별도 스레드에서** 잠가 쓴다:
///  - 같은 연결이라 복원·초기화의 파일 교체(그 잠금을 쥔 채 with_db_file_swap)와 자연히 직렬화된다 —
///    예전처럼 쓰기마다 따로 연 핸들이 교체 순간에 겹쳐 os error 32 를 내는 창이 없다.
///  - 스레드라 교착이 없다 — 호출자가 그 잠금을 쥔 채 AI 를 기다려도, 이 스레드는 풀릴 때까지 기다릴 뿐
///    아무도 이 스레드를 기다리지 않는다.
/// init 전(단위 테스트)에는 아무것도 안 쓴다. 실패는 AI 호출을 실패시키지 않고 diag 에 누적 유실
/// 건수와 함께 남긴다(1·2·4·8…번째 — 홍수 방지, 함정 11).
pub(super) fn record_finished_call(entry: &super::call_log::CallLogEntry, answered_model: &str) -> Option<std::thread::JoinHandle<()>> {
    record_finished_call_into(SHARED_DB.get()?.clone(), entry, answered_model)
}

fn record_finished_call_into(conn: SharedDb, entry: &super::call_log::CallLogEntry, answered_model: &str) -> Option<std::thread::JoinHandle<()>> {
    let delta = delta_for_entry(entry, answered_model, local_day());
    let profile_id = entry.profile_id.clone();
    std::thread::Builder::new().name("ai-usage-upsert".into()).spawn(move || {
        // 같은 잠금 안에서 두 표 — 프로필 축은 관문이 프로필을 실은 호출만(연결 시험·평가 하네스는 None).
        let res = {
            let c = conn.lock();
            upsert_daily(&c, &delta).and_then(|()| profile_id.as_deref().map_or(Ok(()), |p| upsert_profile_daily(&c, p, &delta)))
        };
        if let Err(e) = res {
            static LOST: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let lost = LOST.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
            if lost.is_power_of_two() {
                crate::diag::warn("ai", "usage_daily_upsert_failed", format!("lost={lost}: {e}"));
            }
        }
    })
    .ok()
}

// ── 단가표 ────────────────────────────────────────────────────────────────────────────────────

/// USD / 100만 토큰.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Price {
    #[serde(rename = "in")]
    pub input: f64,
    #[serde(rename = "out")]
    pub output: f64,
}

#[derive(Deserialize)]
struct PriceFile {
    models: HashMap<String, Price>,
}

fn builtin_prices() -> &'static HashMap<String, Price> {
    static P: OnceLock<HashMap<String, Price>> = OnceLock::new();
    P.get_or_init(|| {
        serde_json::from_str::<PriceFile>(include_str!("../../../../specs/ai/model_prices.json"))
            .map(|f| f.models)
            .unwrap_or_default()
    })
}

/// `validate_setting` 의 `ai_model_prices` arm — 쓰기 관문은 엄격하다(읽기는 아래에서 관대):
/// 객체, 항목 ≤64, 키 = 비지 않은 ≤128자, 값 = 정확히 { in, out } 유한한 0 이상 숫자.
pub fn valid_price_overrides(v: &serde_json::Value) -> bool {
    let num_ok = |n: Option<&serde_json::Value>| n.and_then(|n| n.as_f64()).is_some_and(|x| x.is_finite() && x >= 0.0);
    v.as_object().is_some_and(|map| {
        map.len() <= 64
            && map.iter().all(|(k, p)| {
                !k.trim().is_empty()
                    && k.len() <= 128
                    && p.as_object().is_some_and(|o| o.len() == 2 && num_ok(o.get("in")) && num_ok(o.get("out")))
            })
    })
}

/// 설정 `ai_model_prices` 값(객체 또는 JSON 문자열, 모양 = model_prices.json 의 models) → 맵.
/// 모양이 틀린 항목은 버린다(나머지는 살린다).
pub fn parse_price_overrides(v: Option<&serde_json::Value>) -> HashMap<String, Price> {
    let obj = match v {
        Some(serde_json::Value::String(s)) => serde_json::from_str::<serde_json::Value>(s).ok(),
        Some(o @ serde_json::Value::Object(_)) => Some(o.clone()),
        _ => None,
    };
    let Some(serde_json::Value::Object(map)) = obj else { return HashMap::new() };
    map.into_iter()
        // 빈 키는 모든 모델 이름의 접두사라 price_for 에서 전 모델 단가를 덮어쓴다 — 버린다.
        .filter(|(k, _)| !k.is_empty())
        .filter_map(|(k, v)| serde_json::from_value::<Price>(v).ok().filter(|p| p.input >= 0.0 && p.output >= 0.0).map(|p| (k, p)))
        .collect()
}

/// 가장 긴 접두사 일치(날짜 꼬리 `claude-haiku-4-5-20251001` 이 `claude-haiku-4-5` 에 붙도록).
/// OpenRouter 의 `vendor/model` 은 vendor 를 떼고도 찾는다. 사용자 수정은 같은 키의 내장 값을
/// 덮어쓴 **합친 표 하나**에서 찾는다 — 수정 표를 먼저 따로 뒤지면 `gpt-4o` 만 고쳐도
/// `gpt-4o-mini` 가 그 접두사에 걸려 내장의 더 구체적인 행을 잃는다.
/// Ollama 는 로컬이라 0. 모르는 모델은 None(토큰만 보여 준다).
pub fn price_for(provider: &str, model: &str, overrides: &HashMap<String, Price>) -> Option<Price> {
    if provider == "ollama" {
        return Some(Price { input: 0.0, output: 0.0 });
    }
    let bare = model.rsplit('/').next().unwrap_or(model);
    let pick = |key: &str| overrides.get(key).or_else(|| builtin_prices().get(key)).copied();
    [model, bare].iter().find_map(|m| {
        builtin_prices().keys().chain(overrides.keys()).filter(|k| m.starts_with(k.as_str())).max_by_key(|k| k.len()).and_then(|k| pick(k))
    })
}

fn cost(p: Price, tokens_in: i64, tokens_out: i64) -> f64 {
    (tokens_in as f64 * p.input + tokens_out as f64 * p.output) / 1_000_000.0
}

// ── 조회(ai_efficiency_report) ─────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct UsageDailyRow {
    pub day: String,
    pub feature: String,
    pub tier: String,
    pub provider: String,
    pub model: String,
    pub calls: i64,
    pub ok: i64,
    pub err: i64,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub estimated_calls: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ms_p50: Option<i64>,
    /// T2 이고 단가를 알 때만. T0/T1·모르는 모델은 omit.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub est_cost: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct TidyQuality {
    pub window_days: i64,
    pub tidy_moves: i64,
    pub corrections: i64,
    pub undos: i64,
    /// corrections / tidy_moves — 옮긴 게 없으면 omit.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub correction_rate: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct SavingsEstimate {
    /// 기간 안 T0+T1 건수.
    pub skipped_calls: i64,
    /// 같은 기능의 원격(T2) 호출이 기간 안에 없어 평균을 못 낸 건수 — 절감에 안 들어감.
    pub unestimated_calls: i64,
    pub tokens_saved: i64,
    /// 단가를 아는 기능분만.
    pub cost_saved: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct EfficiencyReport {
    pub days: i64,
    pub rows: Vec<UsageDailyRow>,
    /// 최근 7일(오늘 포함) T2 추정 비용 합(단가 아는 것만).
    pub week_remote_cost: f64,
    /// 최근 7일 T2 중 단가를 몰라 비용에 안 들어간 호출 수.
    pub week_unpriced_calls: i64,
    /// 기간 안 (T0+T1) / 전체 × 100 — 호출이 0이면 omit.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_pct: Option<f64>,
    pub quality: TidyQuality,
    pub savings: SavingsEstimate,
}

const QUALITY_WINDOW_DAYS: i64 = 14;

/// 정돈 품질(③ 중 이번 범위): 최근 14일 자동 이동 대비 사람의 되옮김·고쳐 쓰기·태그 되돌림 비율 + 되돌리기 수.
/// 이동 = automation_journal kind='move_note', 교정 = automation_events override_*, 되돌리기 = events 'undo'.
pub fn tidy_quality(conn: &Connection, now_utc: chrono::DateTime<chrono::Utc>) -> AppResult<TidyQuality> {
    let since = (now_utc - chrono::Duration::days(QUALITY_WINDOW_DAYS)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let count = |sql: &str| -> AppResult<i64> { conn.query_row(sql, [&since], |r| r.get(0)).map_err(db) };
    let tidy_moves = count("SELECT COUNT(*) FROM automation_journal WHERE kind='move_note' AND at >= ?1")?;
    let corrections = count("SELECT COUNT(*) FROM automation_events WHERE kind IN ('override_move','override_edit','override_tag') AND at >= ?1")?;
    let undos = count("SELECT COUNT(*) FROM automation_events WHERE kind='undo' AND at >= ?1")?;
    Ok(TidyQuality {
        window_days: QUALITY_WINDOW_DAYS,
        tidy_moves,
        corrections,
        undos,
        correction_rate: (tidy_moves > 0).then(|| corrections as f64 / tidy_moves as f64),
    })
}

/// `today` = 로컬 YYYY-MM-DD(테스트가 고정). 기간 = today 포함 최근 `days` 일.
pub fn report(conn: &Connection, days: i64, today: &str, now_utc: chrono::DateTime<chrono::Utc>, overrides: &HashMap<String, Price>) -> AppResult<EfficiencyReport> {
    let today_d = chrono::NaiveDate::parse_from_str(today, "%Y-%m-%d").map_err(|e| AppError::Validation(e.to_string()))?;
    let since = (today_d - chrono::Duration::days(days - 1)).format("%Y-%m-%d").to_string();
    let week_since = (today_d - chrono::Duration::days(6)).format("%Y-%m-%d").to_string();
    let mut st = conn
        .prepare(
            "SELECT day, feature, tier, provider, model, calls, ok, err, tokens_in, tokens_out, estimated_calls, ms_p50
             FROM ai_usage_daily WHERE day >= ?1 AND day <= ?2 ORDER BY day, feature, tier, provider, model",
        )
        .map_err(db)?;
    let rows: Vec<UsageDailyRow> = st
        .query_map(params![since, today], |r| {
            Ok(UsageDailyRow {
                day: r.get(0)?,
                feature: r.get(1)?,
                tier: r.get(2)?,
                provider: r.get(3)?,
                model: r.get(4)?,
                calls: r.get(5)?,
                ok: r.get(6)?,
                err: r.get(7)?,
                tokens_in: r.get(8)?,
                tokens_out: r.get(9)?,
                estimated_calls: r.get(10)?,
                ms_p50: r.get(11)?,
                est_cost: None,
            })
        })
        .map_err(db)?
        .collect::<Result<_, _>>()
        .map_err(db)?;
    let rows: Vec<UsageDailyRow> = rows
        .into_iter()
        .map(|mut r| {
            if r.tier == "T2" {
                r.est_cost = price_for(&r.provider, &r.model, overrides).map(|p| cost(p, r.tokens_in, r.tokens_out));
            }
            r
        })
        .collect();

    let (mut week_remote_cost, mut week_unpriced_calls) = (0.0, 0);
    let (mut local, mut total) = (0i64, 0i64);
    // 기능별 원격 합: (calls, tokens, priced_calls, cost)
    let mut remote: BTreeMap<&str, (i64, i64, i64, f64)> = BTreeMap::new();
    let mut skipped: BTreeMap<&str, i64> = BTreeMap::new();
    for r in &rows {
        total += r.calls;
        if r.tier == "T2" {
            let e = remote.entry(r.feature.as_str()).or_default();
            e.0 += r.calls;
            e.1 += r.tokens_in + r.tokens_out;
            if let Some(c) = r.est_cost {
                e.2 += r.calls;
                e.3 += c;
            }
            if r.day.as_str() >= week_since.as_str() {
                match r.est_cost {
                    Some(c) => week_remote_cost += c,
                    None => week_unpriced_calls += r.calls,
                }
            }
        } else {
            local += r.calls;
            *skipped.entry(r.feature.as_str()).or_default() += r.calls;
        }
    }
    let mut savings = SavingsEstimate::default();
    for (feature, n) in skipped {
        let skipped_n = n;
        savings.skipped_calls += n;
        // 거른 수는 노트 수다 — 분류는 한 호출에 여러 노트를 실으니 그만큼 나눈다(아낀 양을 부풀리지 않게 묶음 최대치로).
        let n = if feature == "brain:classify" { n as f64 / crate::automation::run::CLASSIFY_PACK_NOTES as f64 } else { n as f64 };
        match remote.get(feature) {
            Some(&(calls, tokens, priced, c)) if calls > 0 => {
                savings.tokens_saved += (n * tokens as f64 / calls as f64).round() as i64;
                if priced > 0 {
                    savings.cost_saved += n * c / priced as f64;
                }
            }
            _ => savings.unestimated_calls += skipped_n,
        }
    }
    Ok(EfficiencyReport {
        days,
        rows,
        week_remote_cost,
        week_unpriced_calls,
        local_pct: (total > 0).then(|| local as f64 * 100.0 / total as f64),
        quality: tidy_quality(conn, now_utc)?,
        savings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn() -> Connection {
        let mut c = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&mut c).unwrap();
        c
    }

    fn t2(day: &str, feature: &str, model: &str, tin: i64, tout: i64, ms: i64, ok: bool) -> UsageDelta {
        UsageDelta {
            day: day.into(),
            feature: feature.into(),
            tier: "T2",
            provider: "openai".into(),
            model: model.into(),
            calls: 1,
            ok: i64::from(ok),
            err: i64::from(!ok),
            tokens_in: tin,
            tokens_out: tout,
            ms: Some(ms),
            ..Default::default()
        }
    }

    fn count_rows(c: &Connection) -> i64 {
        c.query_row("SELECT COUNT(*) FROM ai_usage_daily", [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn two_calls_with_an_empty_feature_upsert_into_one_row() {
        // 같은 키(빈 feature 포함)의 두 호출이 한 행으로 합쳐진다. NULL-PK 가드는 아래 테스트가 본다.
        let c = conn();
        upsert_daily(&c, &t2("2026-11-03", "", "gpt-4o-mini", 10, 5, 100, true)).unwrap();
        upsert_daily(&c, &t2("2026-11-03", "", "gpt-4o-mini", 20, 7, 100, false)).unwrap();
        assert_eq!(count_rows(&c), 1);
        let (calls, ok, err, tin, tout): (i64, i64, i64, i64, i64) = c
            .query_row("SELECT calls, ok, err, tokens_in, tokens_out FROM ai_usage_daily", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
            .unwrap();
        assert_eq!((calls, ok, err, tin, tout), (2, 1, 1, 30, 12));
    }

    #[test]
    fn key_columns_default_to_empty_string_so_omitted_keys_collide_on_the_pk() {
        // 음성: 키 칸이 NULL 허용(DEFAULT 없음)이었다면 PK 가 NULL 을 서로 다른 값으로 봐 두 번째 INSERT 도 성공한다.
        let c = conn();
        let ins = "INSERT INTO ai_usage_daily(day, calls) VALUES ('2026-11-03', 1)";
        c.execute(ins, []).unwrap();
        assert!(c.execute(ins, []).is_err(), "생략한 키 칸이 '' 로 채워져 PK 충돌해야 한다");
        assert_eq!(count_rows(&c), 1);
    }

    #[test]
    fn a_different_model_or_day_is_a_separate_row() {
        let c = conn();
        upsert_daily(&c, &t2("2026-11-03", "generate", "gpt-4o-mini", 1, 1, 1, true)).unwrap();
        upsert_daily(&c, &t2("2026-11-03", "generate", "gpt-4o", 1, 1, 1, true)).unwrap();
        upsert_daily(&c, &t2("2026-11-04", "generate", "gpt-4o", 1, 1, 1, true)).unwrap();
        assert_eq!(count_rows(&c), 3);
    }

    #[test]
    fn ms_p50_estimate_is_not_dragged_by_a_single_outlier_like_a_mean_would_be() {
        let c = conn();
        for _ in 0..20 {
            upsert_daily(&c, &t2("2026-11-03", "f", "m", 0, 0, 1000, true)).unwrap();
        }
        upsert_daily(&c, &t2("2026-11-03", "f", "m", 0, 0, 60_000, true)).unwrap();
        let p50: i64 = c.query_row("SELECT ms_p50 FROM ai_usage_daily", [], |r| r.get(0)).unwrap();
        // 평균이었다면 ≈3810. 추정은 한 걸음(1000/8=125)만 움직인다.
        assert_eq!(p50, 1125);
    }

    #[test]
    fn record_tier_skip_counts_t0_t1_and_rejects_t2() {
        let c = conn();
        record_tier_skip(&c, "automation", "T0", 3).unwrap();
        record_tier_skip(&c, "automation", "T1", 2).unwrap();
        record_tier_skip(&c, "automation", "T0", 0).unwrap(); // 0 은 아무것도 안 한다
        assert!(record_tier_skip(&c, "automation", "T2", 1).is_err(), "T2 는 logged_call 만 기록한다");
        let t0: i64 = c.query_row("SELECT calls FROM ai_usage_daily WHERE tier='T0'", [], |r| r.get(0)).unwrap();
        assert_eq!(t0, 3);
        assert_eq!(count_rows(&c), 2);
    }

    #[test]
    fn price_for_matches_the_longest_prefix_strips_vendor_and_prefers_user_overrides() {
        let none = HashMap::new();
        // 날짜 꼬리 모델명도 붙는다
        assert_eq!(price_for("claude", "claude-haiku-4-5-20251001", &none), Some(Price { input: 1.0, output: 5.0 }));
        // gpt-4o 가 gpt-4o-mini 를 가로채지 않는다(가장 긴 접두사)
        assert_eq!(price_for("openai", "gpt-4o-mini", &none), Some(Price { input: 0.15, output: 0.6 }));
        assert_eq!(price_for("openrouter", "openai/gpt-4o-mini", &none), Some(Price { input: 0.15, output: 0.6 }));
        assert_eq!(price_for("ollama", "llama3.1", &none), Some(Price { input: 0.0, output: 0.0 }));
        assert_eq!(price_for("gemini", "some-unknown-model", &none), None, "모르는 모델은 토큰만");
        let mut ov = HashMap::new();
        ov.insert("gpt-4o-mini".to_string(), Price { input: 1.0, output: 2.0 });
        assert_eq!(price_for("openai", "gpt-4o-mini", &ov), Some(Price { input: 1.0, output: 2.0 }));
        // 음성: 덜 구체적인 키(gpt-4o)만 고쳤으면 gpt-4o-mini 는 내장의 더 구체적인 행을 지킨다.
        let mut ov2 = HashMap::new();
        ov2.insert("gpt-4o".to_string(), Price { input: 9.0, output: 9.0 });
        assert_eq!(price_for("openai", "gpt-4o-mini", &ov2), Some(Price { input: 0.15, output: 0.6 }));
        assert_eq!(price_for("openai", "gpt-4o-2024-08-06", &ov2), Some(Price { input: 9.0, output: 9.0 }));
        // 내장에 없는 모델도 사용자가 단가를 넣으면 비용이 생긴다
        let mut ov3 = HashMap::new();
        ov3.insert("gemini-3.1-flash-lite".to_string(), Price { input: 0.1, output: 0.2 });
        assert_eq!(price_for("gemini", "gemini-3.1-flash-lite", &ov3), Some(Price { input: 0.1, output: 0.2 }));
    }

    #[test]
    fn parse_price_overrides_accepts_object_or_string_and_drops_bad_entries() {
        let v = serde_json::json!({ "my-model": { "in": 2, "out": 4 }, "bad": { "in": "x" }, "neg": { "in": -1, "out": 1 } });
        let m = parse_price_overrides(Some(&v));
        assert_eq!(m.len(), 1);
        assert_eq!(m["my-model"], Price { input: 2.0, output: 4.0 });
        let s = serde_json::Value::String(v.to_string());
        assert_eq!(parse_price_overrides(Some(&s)).len(), 1);
        assert!(parse_price_overrides(None).is_empty());
        // 음성: 빈 키가 살아남으면 접두사 매칭으로 모든 모델 단가를 덮어쓴다.
        let e = serde_json::json!({ "": { "in": 999, "out": 999 } });
        let m = parse_price_overrides(Some(&e));
        assert!(m.is_empty());
        assert_ne!(price_for("openai", "gpt-4o-mini", &m), Some(Price { input: 999.0, output: 999.0 }));
    }

    #[test]
    fn report_recomputes_cost_when_a_price_is_edited_and_counts_unpriced_calls() {
        let c = conn();
        upsert_daily(&c, &t2("2026-11-03", "generate", "gpt-4o-mini", 1_000_000, 1_000_000, 10, true)).unwrap();
        upsert_daily(&c, &t2("2026-11-03", "generate", "mystery-model", 500, 500, 10, true)).unwrap();
        let now = chrono::Utc::now();
        let r = report(&c, 7, "2026-11-03", now, &HashMap::new()).unwrap();
        assert!((r.week_remote_cost - 0.75).abs() < 1e-9, "내장 단가 0.15+0.60: {}", r.week_remote_cost);
        assert_eq!(r.week_unpriced_calls, 1);
        let mut ov = HashMap::new();
        ov.insert("gpt-4o-mini".to_string(), Price { input: 1.0, output: 1.0 });
        let r2 = report(&c, 7, "2026-11-03", now, &ov).unwrap();
        assert!((r2.week_remote_cost - 2.0).abs() < 1e-9, "단가 수정 → 과거분 재계산: {}", r2.week_remote_cost);
    }

    #[test]
    fn report_window_excludes_days_outside_and_week_cost_is_only_the_last_7_days() {
        let c = conn();
        upsert_daily(&c, &t2("2026-11-03", "g", "gpt-4o-mini", 1_000_000, 0, 1, true)).unwrap();
        upsert_daily(&c, &t2("2026-10-20", "g", "gpt-4o-mini", 1_000_000, 0, 1, true)).unwrap();
        upsert_daily(&c, &t2("2026-09-01", "g", "gpt-4o-mini", 1_000_000, 0, 1, true)).unwrap();
        let r = report(&c, 30, "2026-11-03", chrono::Utc::now(), &HashMap::new()).unwrap();
        assert_eq!(r.rows.len(), 2, "30일 밖(09-01)은 빠진다");
        assert!((r.week_remote_cost - 0.15).abs() < 1e-9, "주간 비용엔 10-20 이 안 들어간다");
    }

    #[test]
    fn savings_multiplies_skips_by_the_same_features_average_remote_tokens() {
        let c = conn();
        upsert_daily(&c, &t2("2026-11-03", "automation", "gpt-4o-mini", 300, 100, 1, true)).unwrap();
        upsert_daily(&c, &t2("2026-11-03", "automation", "gpt-4o-mini", 100, 100, 1, true)).unwrap(); // 평균 300 토큰
        upsert_daily(&c, &UsageDelta { day: "2026-11-03".into(), feature: "automation".into(), tier: "T0", calls: 4, ok: 4, ..Default::default() }).unwrap();
        upsert_daily(&c, &UsageDelta { day: "2026-11-03".into(), feature: "chat".into(), tier: "T1", calls: 2, ok: 2, ..Default::default() }).unwrap();
        let r = report(&c, 7, "2026-11-03", chrono::Utc::now(), &HashMap::new()).unwrap();
        assert_eq!(r.savings.skipped_calls, 6);
        assert_eq!(r.savings.tokens_saved, 1200, "4 × 300");
        assert_eq!(r.savings.unestimated_calls, 2, "chat 은 원격 표본이 없어 추정 불가");
        assert!(r.savings.cost_saved > 0.0);
        assert!((r.local_pct.unwrap() - 75.0).abs() < 1e-9, "(4+2)/(2+4+2)");
    }

    #[test]
    fn tidy_quality_counts_moves_corrections_and_undos_in_the_last_14_days_only() {
        let c = conn();
        let now = chrono::Utc::now();
        let ts = |d: i64| (now - chrono::Duration::days(d)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        for (i, d) in [1, 2, 3, 4, 20].iter().enumerate() {
            c.execute("INSERT INTO automation_journal(run_id, seq, kind, at) VALUES ('r', ?1, 'move_note', ?2)", params![i as i64, ts(*d)]).unwrap();
        }
        for (i, (k, d)) in [("override_move", 1), ("override_edit", 2), ("undo", 3), ("override_move", 30), ("run", 1)].iter().enumerate() {
            c.execute("INSERT INTO automation_events(id, at, kind) VALUES (?1, ?2, ?3)", params![format!("e{i}"), ts(*d), k]).unwrap();
        }
        let q = tidy_quality(&c, now).unwrap();
        assert_eq!((q.tidy_moves, q.corrections, q.undos), (4, 2, 1));
        assert!((q.correction_rate.unwrap() - 0.5).abs() < 1e-9);
        let empty = tidy_quality(&conn(), now).unwrap();
        assert!(empty.correction_rate.is_none(), "옮긴 게 없으면 비율 없음(0 으로 꾸미지 않는다)");
    }

    fn sample_finished(op: &str) -> super::super::call_log::CallLogEntry {
        serde_json::from_value(serde_json::json!({
            "ts": "2026-11-03T00:00:00.000Z", "id": "i", "op": op, "provider": "openai", "model": "gpt-4o-mini",
            "fallback_used": false, "attempts": 1, "prompt_bytes": 3, "duration_ms": 10, "outcome": "ok",
            "tokens_in": 40, "tokens_out": 2
        }))
        .unwrap()
    }

    #[test]
    fn a_finished_call_reaches_the_daily_table_through_the_shared_connection() {
        let mut c = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&mut c).unwrap();
        let shared: SharedDb = std::sync::Arc::new(parking_lot::Mutex::new(c));
        // 잠금을 쥔 채(복원 스왑·AI 대기 중인 커맨드 흉내) 기록해도 교착 없이 풀린 뒤에 쓴다.
        let held = shared.lock();
        let h1 = record_finished_call_into(shared.clone(), &sample_finished("generate"), "gpt-4o-mini").unwrap();
        let h2 = record_finished_call_into(shared.clone(), &sample_finished("generate"), "gpt-4o-mini").unwrap();
        drop(held);
        h1.join().unwrap();
        h2.join().unwrap();
        let (calls, tin): (i64, i64) = shared
            .lock()
            .query_row("SELECT calls, tokens_in FROM ai_usage_daily WHERE feature='generate' AND tier='T2'", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!((calls, tin), (2, 80));
    }

    // PLAN-2026-11-20 W2: 같은 지점(call_log::finish)에서 프로필 축 표에도 — 프로필이 있는 호출만.
    #[test]
    fn a_finished_call_with_a_profile_also_reaches_the_profile_table() {
        let mut c = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&mut c).unwrap();
        let shared: SharedDb = std::sync::Arc::new(parking_lot::Mutex::new(c));
        let mut with = sample_finished("chat");
        with.profile_id = Some("work".into());
        let mut failed = with.clone();
        failed.outcome = Some("error".into());
        for e in [&with, &failed, &sample_finished("chat")] {
            record_finished_call_into(shared.clone(), e, "gpt-4o-mini").unwrap().join().unwrap();
        }
        let conn = shared.lock();
        let row: (i64, i64, i64, i64, Option<i64>) = conn
            .query_row("SELECT calls, ok, err, tokens_in, ms_p50 FROM ai_usage_profile_daily WHERE profile_id='work' AND feature='chat'", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
            .unwrap();
        assert_eq!(row, (2, 1, 1, 80, Some(10)), "성공·실패 모두 센다(한도 규칙과 같다)");
        let rows: i64 = conn.query_row("SELECT COUNT(*) FROM ai_usage_profile_daily", [], |r| r.get(0)).unwrap();
        assert_eq!(rows, 1, "프로필 없는 호출은 프로필 표에 안 들어간다");
        let daily: i64 = conn.query_row("SELECT SUM(calls) FROM ai_usage_daily", [], |r| r.get(0)).unwrap();
        assert_eq!(daily, 3, "기존 표는 그대로 전부");
        assert_eq!(profile_calls_on(&conn, "work", &local_day()).unwrap(), 2);
    }

    #[test]
    fn profile_report_sums_today_and_the_window_and_ranks_features() {
        let c = conn();
        let add = |day: &str, profile: &str, feature: &str, calls: i64, ok: i64, ms: Option<i64>| {
            let d = UsageDelta { day: day.into(), feature: feature.into(), tier: "T2", calls, ok, err: calls - ok, tokens_in: calls * 10, tokens_out: calls, estimated_calls: 1, ms, ..Default::default() };
            upsert_profile_daily(&c, profile, &d).unwrap();
        };
        add("2026-11-21", "work", "chat", 4, 3, Some(100));
        add("2026-11-21", "work", "link:summary", 1, 1, None);
        add("2026-11-18", "work", "brain:classify", 6, 6, Some(300));
        add("2026-11-10", "work", "chat", 50, 50, Some(1)); // 창 밖
        add("2026-11-21", "other", "chat", 9, 9, Some(1)); // 다른 프로필
        let r = profile_report(&c, "work", 7, "2026-11-21", 20).unwrap();
        assert_eq!(r.today, UsageStat { calls: 5, ok: 4, err: 1, tokens_in: 50, tokens_out: 5, estimated_calls: 2, ms_p50: Some(100) });
        assert_eq!((r.window.calls, r.window.ok, r.window.ms_p50), (11, 10, Some(220)), "p50 = 호출 수 가중 평균(100×4+300×6)/10");
        assert_eq!(r.top_features.iter().map(|f| (f.feature.as_str(), f.calls)).collect::<Vec<_>>(), vec![("brain:classify", 6), ("chat", 4), ("link:summary", 1)]);
        assert_eq!(r.cap, 20);
        let empty = profile_report(&c, "nobody", 7, "2026-11-21", 0).unwrap();
        assert_eq!((empty.today, empty.top_features.len()), (UsageStat::default(), 0));
    }

    #[test]
    fn ai_model_prices_round_trips_through_settings_and_bad_shapes_are_rejected() {
        let mut c = conn();
        let one = |v: serde_json::Value| BTreeMap::from([("ai_model_prices".to_string(), v)]);
        let good = serde_json::json!({ "gpt-4o": { "in": 1, "out": 2.5 } });
        crate::repo::settings::set(&mut c, &one(good.clone())).unwrap();
        let back = crate::repo::settings::get_all(&c).unwrap().get("ai_model_prices").cloned();
        assert_eq!(back.as_ref(), Some(&good));
        assert_eq!(price_for("openai", "gpt-4o-2024", &parse_price_overrides(back.as_ref())), Some(Price { input: 1.0, output: 2.5 }));
        for bad in [
            serde_json::json!([]),
            serde_json::json!({ "": { "in": 1, "out": 1 } }),
            serde_json::json!({ "m": { "in": -1, "out": 1 } }),
            serde_json::json!({ "m": { "in": 1 } }),
            serde_json::json!({ "m": { "in": 1, "out": 1, "x": 0 } }),
        ] {
            assert!(crate::repo::settings::set(&mut c, &one(bad.clone())).is_err(), "{bad}");
        }
    }

    #[test]
    fn every_default_remote_model_has_a_builtin_price() {
        use crate::repo::ai::*;
        let none = HashMap::new();
        for (provider, model) in [
            ("openai", DEFAULT_OPENAI_MODEL),
            ("claude", DEFAULT_CLAUDE_MODEL),
            ("gemini", DEFAULT_GEMINI_MODEL),
            ("minimax", DEFAULT_MINIMAX_MODEL),
            ("openrouter", DEFAULT_OPENROUTER_MODEL),
        ] {
            assert!(price_for(provider, model, &none).is_some(), "{model} 단가 행 없음");
        }
    }

    #[test]
    fn delta_for_entry_uses_op_then_caller_and_the_answered_model() {
        let mut e = super::super::call_log::CallLogEntry {
            ts: String::new(),
            id: "x".into(),
            op: None,
            caller: Some("brain".into()),
            provider: "gemini".into(),
            model: "primary".into(),
            fallback_used: true,
            note_id: None,
            attempts: 2,
            http_status: None,
            duration_ms: Some(42),
            prompt_bytes: 0,
            response_bytes: None,
            outcome: Some("deadline".into()),
            error: None,
            prompt_head: None,
            response_head: None,
            request_id: None,
            discard_reason: None,
            tokens_in: Some(7),
            tokens_out: Some(3),
            tokens_estimated: true,
            profile_id: None,
        };
        let d = delta_for_entry(&e, "fallback", "2026-11-03".into());
        assert_eq!((d.feature.as_str(), d.model.as_str(), d.ok, d.err, d.estimated_calls), ("brain", "fallback", 0, 1, 1));
        e.op = Some("automation".into());
        assert_eq!(delta_for_entry(&e, "fallback", "d".into()).feature, "automation");
    }
}
