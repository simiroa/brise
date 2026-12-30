//! 왕복 불변식(PLAN-2026-11-17-brain-one-model R1) — **화면이 줄에 쓰는 글은 파서·변환이 의도한 구조로 다시 읽는다.**
//! 픽스처 `specs/fixtures/brain-ui-lines.json` = 생성기(`src/components/brain/uiLines.fixture.test.ts`)가 화면 코드로 뽑은 글 + 그 글을 쓴 메뉴 입력에서 계산한 의도.
//! 여기서는 글을 `parse_line` → `compile_when`/`compile_step` 에 넣어 의도를 다시 만들고 비교한다(파서 출력 전체가 아니라 의도 칸만).
//! `KNOWN_RED` = 아직 못 읽는 글(래칫) — 목록에 없는 경우는 초록이어야 하고, 목록에 있는 경우는 **빨강이어야** 한다(고쳐졌으면 목록에서 지운다).
use super::compile::{compile_step, compile_when, result_field, Vocab, WhenVocab};
use super::nl_parser::{parse_line, LineParseResult};
use serde_json::{json, Value};

const FIXTURE: &str = include_str!("../../../specs/fixtures/brain-ui-lines.json");

/// 아직 빨강인 경우(`locale:id`) — R2 에서 비웠다(2026-11-17). 새 화면 글이 못 읽히면 고치거나, 고칠 웨이브가 정해졌을 때만 여기 올린다.
const KNOWN_RED: &[&str] = &[];

struct Fx {
    folders: Vec<(String, String)>,
    names: Vec<String>,
    groups: Vec<(String, String)>,
    notes: Vec<String>,
}

fn fx(v: &Value) -> Fx {
    let pairs = |k: &str| -> Vec<(String, String)> { v[k].as_array().unwrap().iter().map(|f| (f["id"].as_str().unwrap().to_string(), f["name"].as_str().unwrap().to_string())).collect() };
    let folders = pairs("folders");
    Fx { names: folders.iter().map(|(_, n)| n.clone()).collect(), folders, groups: pairs("groups"), notes: v["notes"].as_array().unwrap().iter().map(|n| n.as_str().unwrap().to_string()).collect() }
}

fn sorted(v: Option<&Value>) -> Value {
    let mut a: Vec<String> = v.and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    a.sort();
    json!(a)
}

/// 언제 줄 — 의도(trigger_kind + trigger 칸) 와 변환 결과의 같은 칸.
fn check_when(f: &Fx, p: &LineParseResult, text: &str, intent: &Value) -> Result<(), String> {
    let w = p.when.as_ref().ok_or("when 없음")?;
    if !w.unknown.is_empty() {
        return Err(format!("모르는 말 {:?}", w.unknown));
    }
    if intent["holes"] == json!(true) && !p.segments.iter().any(|s| s.kind == "hole") {
        return Err("빈칸 못 읽음".into());
    }
    let (kind, trig) = compile_when("manual", &json!({}), "", text, Some(p), &WhenVocab { folders: &f.folders, groups: &f.groups }).ok_or("변환 없음")?;
    let mut bad = vec![];
    // 변환한 반복 트리거는 저장 규칙을 통과해야 한다(시작일 빠짐 = 검사 영구 실패, 2026-11-17 감사).
    if kind == "repeat" && crate::repo::automation::def::validate_repeat(&trig).is_err() {
        bad.push(format!("반복 트리거가 저장 규칙에 안 맞음 {trig}"));
    }
    if intent["trigger_kind"] != json!(kind) {
        bad.push(format!("trigger_kind {kind} ≠ {}", intent["trigger_kind"]));
    }
    for (k, want) in intent["trigger"].as_object().unwrap() {
        let got = match k.as_str() {
            "times" => sorted(trig.get(k)),
            _ => trig.get(k).cloned().unwrap_or(Value::Null),
        };
        let want = if k == "times" { sorted(Some(want)) } else { want.clone() };
        if got != want {
            bad.push(format!("{k} {got} ≠ {want}"));
        }
    }
    if bad.is_empty() {
        Ok(())
    } else {
        Err(bad.join(" · "))
    }
}

fn check_step(f: &Fx, p: &LineParseResult, locale: &str, text: &str, intent: &Value) -> Result<(), String> {
    let sp = p.step.as_ref().ok_or("step 없음")?;
    if let Some(w) = intent.get("forbid").and_then(Value::as_array).and_then(|a| a.iter().filter_map(Value::as_str).find(|w| text.contains(w))) {
        return Err(format!("자리표시 \"{w}\" 가 글에 들어감"));
    }
    let holes = !sp.holes.is_empty() || p.segments.iter().any(|s| s.kind == "hole");
    if intent["loose"] == json!(true) {
        // 동사만 — 대상 칸(노트 범위)은 이 시험의 어휘 밖.
        let v = sp.verb.as_ref().ok_or("동사 못 읽음")?;
        return if json!(v.kind) == intent["kind"] && sp.unknown.is_empty() { Ok(()) } else { Err(format!("kind {} / unknown {:?}", v.kind, sp.unknown)) };
    }
    if intent["holes"] == json!(true) {
        // 빈 칸 줄 — 자리표시가 글이 아니라 빈칸으로 읽혀야 한다(모르는 말 없이).
        return if holes && sp.unknown.is_empty() { Ok(()) } else { Err(format!("빈칸 못 읽음 holes={:?} unknown={:?}", sp.holes, sp.unknown)) };
    }
    if !sp.unknown.is_empty() || holes {
        return Err(format!("모르는 말 {:?} 빈칸 {:?}", sp.unknown, sp.holes));
    }
    let verb = sp.verb.as_ref().ok_or("동사 못 읽음")?;
    let resolve = |v: Option<&Value>| -> Vec<String> { v.and_then(|v| v.get("folders")).and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default() };
    let key = |n: &str| Some(n.to_string());
    let vocab = Vocab { folders: &f.folders, locale, resolve: &resolve, status_key: &key };
    let cols = compile_step(None, text, Some(p), &vocab, &|_| None);
    let mut bad = vec![];
    if json!(verb.kind) != intent["kind"] {
        bad.push(format!("kind {} ≠ {}", verb.kind, intent["kind"]));
    }
    let input = cols.input_source.clone().unwrap_or_else(|| "folder".into());
    if json!(input) != intent["input"] {
        bad.push(format!("input {input} ≠ {}", intent["input"]));
    }
    let folders = if input == "prev" { json!([]) } else { sorted(cols.scope.get("folders")) };
    if folders != sorted(Some(&intent["folders"])) {
        bad.push(format!("folders {folders} ≠ {}", intent["folders"]));
    }
    let dests = result_field(&cols.kind).map(|k| sorted(cols.result.get(k).and_then(|r| r.get("folders")))).unwrap_or(json!([]));
    if dests != sorted(Some(&intent["dests"])) {
        bad.push(format!("dests {dests} ≠ {}", intent["dests"]));
    }
    let conds = cols.scope.get("conds").cloned().unwrap_or(json!([]));
    if conds != intent["conds"] {
        bad.push(format!("conds {conds} ≠ {}", intent["conds"]));
    }
    if let Some(want) = intent.get("instruction") {
        if json!(cols.instruction) != *want {
            bad.push(format!("instruction {:?} ≠ {want}", cols.instruction));
        }
    }
    if bad.is_empty() {
        Ok(())
    } else {
        Err(bad.join(" · "))
    }
}

fn check_notify(p: &LineParseResult, intent: &Value) -> Result<(), String> {
    let n = p.notify.as_ref().ok_or("notify 없음")?;
    if json!(n.channel) != intent["channel"] {
        return Err(format!("channel {:?} ≠ {}", n.channel, intent["channel"]));
    }
    if !n.unknown.is_empty() {
        return Err(format!("모르는 말 {:?}", n.unknown));
    }
    // 알림 줄의 채널 말은 동사 색 — `when` 이면 화면이 언제(분홍)로 칠하고 메뉴가 엉뚱한 값을 짚는다(2026-11-17 감사).
    if let Some(s) = p.segments.iter().find(|s| s.kind == "when") {
        return Err(format!("알림 줄에 언제 조각 {:?}", s.text));
    }
    Ok(())
}

fn run_all() -> Vec<(String, String, Result<(), String>)> {
    let v: Value = serde_json::from_str(FIXTURE).unwrap();
    let f = fx(&v);
    v["cases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| {
            let (locale, role, text) = (c["locale"].as_str().unwrap(), c["role"].as_str().unwrap(), c["text"].as_str().unwrap());
            let p = parse_line(role, text, &f.names, &f.notes, locale);
            let r = match role {
                "when" => check_when(&f, &p, text, &c["intent"]),
                "notify" => check_notify(&p, &c["intent"]),
                _ => check_step(&f, &p, locale, text, &c["intent"]),
            };
            (format!("{locale}:{}", c["id"].as_str().unwrap()), text.to_string(), r)
        })
        .collect()
}

#[test]
fn ui_lines_parse_back_to_what_the_menu_meant() {
    let mut bad = vec![];
    let mut stale = vec![];
    for (id, text, r) in run_all() {
        let listed = KNOWN_RED.contains(&id.as_str());
        match (r, listed) {
            (Err(e), false) => bad.push(format!("{id} \"{text}\" — {e}")),
            (Ok(()), true) => stale.push(id),
            _ => {}
        }
    }
    assert!(bad.is_empty(), "화면 글을 의도대로 못 읽는다({}):\n{}", bad.len(), bad.join("\n"));
    assert!(stale.is_empty(), "KNOWN_RED 에서 지울 것(이제 초록): {stale:?}");
}

/// 한 번 쓰는 도구 — 빨강 목록을 뽑는다(`cargo test ui_lines_dump -- --ignored --nocapture`).
#[test]
#[ignore]
fn ui_lines_dump() {
    for (id, text, r) in run_all() {
        if let Err(e) = r {
            println!("RED {id}\t{text}\t{e}");
        }
    }
}
