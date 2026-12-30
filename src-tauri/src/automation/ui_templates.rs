//! 화면 문장 틀 되읽기(PLAN-2026-11-17-brain-one-model R2) — 언제 메뉴가 쓰는 문장은 i18n 틀(`roles.ts_*` + 칸 라벨)로 만든다.
//! 파서가 **같은 틀을 거꾸로** 읽어, 메뉴가 쓴 글은 어느 화면 언어든 의도한 구조로 돌아온다(D1: en/fr 어순 문법 없이도 메뉴 글은 읽힌다).
//! 사용자가 손으로 친 글은 단어집 문법(`nl_parser::parse_when_line`)이 읽는다 — 이 틀은 그 앞에서 한 번 맞춰 볼 뿐이다.
//! 틀 SSOT = `src/i18n/<locale>/roles.json`(화면 생성기 `triggerModel.trigToks` 와 같은 파일). 틀을 바꾸면 `ui_lines_tests` 가 왕복을 다시 본다.
use regex::Regex;
use serde_json::Value;
use std::sync::OnceLock;

const ROLES_KO: &str = include_str!("../../../src/i18n/ko/roles.json");
const ROLES_EN: &str = include_str!("../../../src/i18n/en/roles.json");
const ROLES_FR: &str = include_str!("../../../src/i18n/fr/roles.json");

/// 틀에서 읽은 언제 줄 — `WhenParse` 의 칸으로 옮긴다.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct WhenTpl {
    /// 'time'|'interval'|'new'|'edit'|'tag'|'status'|'moved'|'count'|'done'|'ok'|'fail'|'manual'
    pub kind: String,
    /// 0=월 … 6=일
    pub days: Vec<usize>,
    pub times: Vec<String>,
    pub every: Option<u32>,
    pub quiet: Option<bool>,
    pub folder: Option<String>,
    pub delay: Option<u32>,
    pub count: Option<u32>,
    pub after: Option<String>,
    /// 칸·종류 낱말의 바이트 범위(색칠 — 칸마다 메뉴가 열린다). 줄 글의 빈칸이 정규형(한 칸)일 때만.
    pub spans: Vec<(usize, usize)>,
}

struct Roles {
    v: Value,
    shapes: Vec<(String, Regex, Vec<String>)>,
}

impl Roles {
    fn s(&self, k: &str) -> &str {
        self.v.get(k).and_then(Value::as_str).unwrap_or_default()
    }
}

fn norm(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 틀 한 개 → 정규식. 칸은 `(?P<칸>.+?)`, 글은 그대로(빈칸은 한 칸 이상 공백). 칸 값은 아래 칸 해석기가 다시 본다.
fn tpl_regex(tpl: &str, kind_label: &str) -> Option<(Regex, Vec<String>)> {
    let tpl = norm(&tpl.replace("{{kind}}", kind_label));
    let mut pat = String::from("^");
    let mut slots = vec![];
    for (i, part) in tpl.split("{{").enumerate() {
        let (slot, lit) = if i == 0 { ("", part) } else { part.split_once("}}")? };
        if !slot.is_empty() {
            // 시각 목록은 모양으로 — 앞 칸(요일)과 빈칸 하나로 붙어 있어 아무 글(.+?)로는 경계가 안 갈린다.
            let body = if slot == "times" { r"\d{1,2}:\d{2}(?:,\s*\d{1,2}:\d{2})*" } else { ".+?" };
            pat.push_str(&format!("(?P<{slot}>{body})"));
            slots.push(slot.to_string());
        }
        pat.push_str(&regex::escape(lit).replace(' ', r"\s+"));
    }
    pat.push('$');
    Regex::new(&pat).ok().map(|r| (r, slots))
}

const KINDS: &[&str] = &["time", "interval", "new", "edit", "tag", "status", "moved", "count", "done", "ok", "fail", "manual"];

fn shape_of(k: &str) -> &str {
    if matches!(k, "done" | "ok" | "fail") {
        "after"
    } else {
        k
    }
}

fn roles(locale: &str) -> &'static Roles {
    static KO: OnceLock<Roles> = OnceLock::new();
    static EN: OnceLock<Roles> = OnceLock::new();
    static FR: OnceLock<Roles> = OnceLock::new();
    let (cell, raw) = match locale {
        "en" => (&EN, ROLES_EN),
        "fr" => (&FR, ROLES_FR),
        _ => (&KO, ROLES_KO),
    };
    cell.get_or_init(|| {
        let v: Value = serde_json::from_str(raw).unwrap_or(Value::Null);
        let shapes = KINDS
            .iter()
            .filter_map(|k| {
                let tpl = v.get(format!("ts_{}", shape_of(k))).and_then(Value::as_str)?;
                let label = v.get(format!("tk_{k}")).and_then(Value::as_str)?;
                let (re, slots) = tpl_regex(tpl, label)?;
                Some((k.to_string(), re, slots))
            })
            .collect();
        Roles { v, shapes }
    })
}

/// "{{n}}" 하나를 품은 라벨 → 그 수. 라벨에 `{{n}}` 이 없으면 글이 라벨과 같을 때만(`one` 값).
fn num_of(label: &str, s: &str) -> Option<u32> {
    let (pre, post) = label.split_once("{{n}}")?;
    s.strip_prefix(pre.trim_start())?.strip_suffix(post.trim_end())?.trim().parse().ok()
}

fn name_of(label: &str, s: &str) -> Option<String> {
    let (pre, post) = label.split_once("{{name}}")?;
    let n = s.strip_prefix(pre)?.strip_suffix(post)?.trim();
    (!n.is_empty()).then(|| n.to_string())
}

fn days_of(r: &Roles, s: &str) -> Option<Vec<usize>> {
    let all: Vec<usize> = (0..7).collect();
    if s == r.s("td_all") {
        return Some(all);
    }
    if s == r.s("td_weekdays") {
        return Some(vec![0, 1, 2, 3, 4]);
    }
    if s == r.s("td_weekend") {
        return Some(vec![5, 6]);
    }
    let (pre, post) = r.s("td_weekly").split_once("{{days}}")?;
    let list = s.strip_prefix(pre)?.strip_suffix(post)?;
    let mut out = vec![];
    for d in list.split('·') {
        out.push((0..7).find(|i| r.s(&format!("d_{i}")) == d.trim())?);
    }
    (!out.is_empty()).then_some(out)
}

fn times_of(s: &str) -> Option<Vec<String>> {
    let re = Regex::new(r"^([01]?\d|2[0-3]):[0-5]\d$").ok()?;
    let out: Vec<String> = s.split(',').map(|t| t.trim().to_string()).collect();
    out.iter().all(|t| re.is_match(t)).then_some(out)
}

fn delay_of(r: &Roles, s: &str) -> Option<u32> {
    for (k, v) in [("t_delay_0", 0), ("t_delay_60", 60), ("t_delay_1440", 1440)] {
        if s == r.s(k) {
            return Some(v);
        }
    }
    num_of(r.s("t_delay_n"), s)
}

fn count_of(r: &Roles, s: &str, one: &str, many: &str) -> Option<u32> {
    if s == r.s(one) {
        return Some(1);
    }
    num_of(r.s(many), s)
}

/// 메뉴 문장이면 그 칸들(아니면 None — 단어집 문법이 읽는다).
pub fn match_when(text: &str, locale: &str) -> Option<WhenTpl> {
    let r = roles(locale);
    let exact = norm(text) == text;
    let text = norm(text);
    'shape: for (kind, re, slots) in &r.shapes {
        let Some(c) = re.captures(&text) else { continue };
        let mut w = WhenTpl { kind: kind.clone(), ..Default::default() };
        if exact {
            w.spans = slots.iter().filter_map(|s| c.name(s)).map(|m| (m.start(), m.end())).collect();
            let label = r.s(&format!("tk_{kind}"));
            if let Some(at) = (!label.is_empty()).then(|| text.find(label)).flatten() {
                w.spans.push((at, at + label.len()));
            }
            w.spans.sort();
        }
        for slot in slots {
            let v = c.name(slot).map(|m| m.as_str().trim()).unwrap_or_default();
            let ok = match slot.as_str() {
                "days" => days_of(r, v).map(|d| w.days = d).is_some(),
                "times" => times_of(v).map(|t| w.times = t).is_some(),
                "every" => count_of(r, v, "t_every_one", "t_every").map(|n| w.every = Some(n)).is_some(),
                "quiet" => {
                    w.quiet = if v == r.s("t_quiet_on") { Some(true) } else if v == r.s("t_quiet_off") { Some(false) } else { None };
                    w.quiet.is_some()
                }
                "folder" => {
                    w.folder = Some(v.to_string());
                    !v.is_empty()
                }
                "delay" => delay_of(r, v).map(|d| w.delay = Some(d)).is_some(),
                "count" => count_of(r, v, "t_count_one", "t_count").map(|n| w.count = Some(n)).is_some(),
                "after" => name_of(r.s("q_name"), v).map(|n| w.after = Some(n)).is_some(),
                _ => false,
            };
            if !ok {
                continue 'shape;
            }
        }
        return Some(w);
    }
    None
}

// ─── 단계 문장 틀(en·fr) ─────────────────────────────────────────────────────
// ko 단계 줄은 단어집 문법(`nl_parser::parse_step_line`)이 읽는다. en·fr 은 동사 끝 어순 문법이 아직 없어(D1 — 어순 문법 확장은 별도 웨이브)
// 화면 문장 틀(`roles.sent_*`)을 거꾸로 읽어 메뉴 글만큼은 읽힌다.

/// 단계 틀에서 읽은 칸 — 바이트 범위는 줄 글 기준(색칠용).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct StepTpl {
    pub kind: String,
    pub prev: bool,
    /// (이름 — 여럿이면 "a·b", 빈칸이면 "‹…›", 시작, 끝)
    pub folder: Option<(String, usize, usize)>,
    pub dest: Option<(String, usize, usize)>,
    pub cond: Option<(String, usize, usize)>,
    pub verb: (String, usize, usize),
    pub input: Option<(usize, usize)>,
}

/// (kind, 틀 키, 동사 라벨 키) — 화면 `actionModel.stepLineOf` 와 같은 표.
const STEP_SHAPES: &[(&str, &str, &str)] = &[
    ("move", "sent_move", "v_move"),
    ("move", "sent_move_prev", "v_move"),
    ("meta", "sent_meta", "v_meta"),
    ("meta", "sent_meta_prev", "v_meta"),
    ("tidy", "sent_tidy", "v_classify"),
    ("tidy", "sent_tidy_ai", "v_classify"),
    ("wiki", "sent_wiki", "v_wiki"),
    ("wiki", "sent_wiki_any", "v_wiki"),
    ("lint", "sent_check", "v_check"),
    ("report", "sent_report", "v_report"),
    ("report", "sent_report_any", "v_report"),
];

type Shapes = Vec<(String, Regex, Vec<String>)>;

fn step_shapes(locale: &str) -> &'static Shapes {
    static KO: OnceLock<Shapes> = OnceLock::new();
    static EN: OnceLock<Shapes> = OnceLock::new();
    static FR: OnceLock<Shapes> = OnceLock::new();
    let cell = match locale {
        "en" => &EN,
        "fr" => &FR,
        _ => &KO,
    };
    cell.get_or_init(|| {
        let r = roles(locale);
        let mut out = vec![];
        for (kind, key, verb) in STEP_SHAPES {
            let tpl = r.s(key).replace("{{action}}", "{{kind}}");
            // 조건 칸은 비면 글에서 빠진다 — 조건 있는 틀과 없는 틀 둘 다.
            for t in [tpl.clone(), tpl.replace("{{cond}}", "")] {
                if let Some((re, slots)) = tpl_regex(&t, r.s(verb)) {
                    out.push((kind.to_string(), re, slots));
                }
            }
        }
        out
    })
}

/// 폴더 칸 — 아는 폴더 이름(여럿이면 가운뎃점) 또는 빈칸.
fn folder_slot(v: &str, folders: &[String]) -> bool {
    (v.starts_with('‹') && v.ends_with('›')) || (!v.is_empty() && v.split('·').all(|n| folders.iter().any(|f| f == n)))
}

/// en·fr 메뉴 단계 문장이면 그 칸들(ko 와 틀 밖의 글은 None — 문법이 읽는다). `cond_ok` = 조건 칸 글을 조건 문법이 끝까지 읽는가.
pub fn match_step(text: &str, locale: &str, folders: &[String], cond_ok: &dyn Fn(&str) -> bool) -> Option<StepTpl> {
    if locale == "ko" {
        return None;
    }
    let r = roles(locale);
    let text_n = norm(text);
    if text_n != text {
        return None;
    }
    for (kind, re, slots) in step_shapes(locale) {
        let Some(c) = re.captures(text) else { continue };
        let mut st = StepTpl { kind: kind.clone(), ..Default::default() };
        let mut ok = true;
        for slot in slots {
            let Some(m) = c.name(slot) else {
                ok = false;
                break;
            };
            let (v, a, b) = (m.as_str().trim(), m.start(), m.end());
            ok = match slot.as_str() {
                "folder" => folder_slot(v, folders) && {
                    st.folder = Some((v.to_string(), a, b));
                    true
                },
                "dest" => folder_slot(v, folders) && {
                    st.dest = Some((v.to_string(), a, b));
                    true
                },
                "cond" => cond_ok(v) && {
                    st.cond = Some((v.to_string(), a, b));
                    true
                },
                "input" => {
                    st.input = Some((a, b));
                    st.prev = v == r.s("in_prev");
                    st.prev || v == r.s("in_all")
                }
                _ => false,
            };
            if !ok {
                break;
            }
        }
        if !ok {
            continue;
        }
        let label = STEP_SHAPES.iter().find(|(k, _, _)| k == kind).map(|(_, _, v)| r.s(v)).unwrap_or_default();
        let at = text.find(label).unwrap_or(0);
        st.verb = (label.to_string(), at, at + label.len());
        return Some(st);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_sentences_come_back_as_their_slots() {
        let w = match_when("매주 월·수 09:00, 18:00 되면", "ko").unwrap();
        assert_eq!((w.kind.as_str(), w.days, w.times), ("time", vec![0, 2], vec!["09:00".to_string(), "18:00".to_string()]));
        let w = match_when("받은편지함 폴더에 새 노트가 오면 다음 날", "ko").unwrap();
        assert_eq!((w.kind.as_str(), w.folder.as_deref(), w.delay), ("new", Some("받은편지함"), Some(1440)));
        let w = match_when("When “주간 정리” fails", "en").unwrap();
        assert_eq!((w.kind.as_str(), w.after.as_deref()), ("fail", Some("주간 정리")));
        // 틀 밖의 글은 단어집 문법 몫.
        assert!(match_when("매일 아침 9시에", "ko").is_none());
    }
}
