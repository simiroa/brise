//! 코드 다듬기 층 — AI 다듬기 **전에** 단어집·파서만으로 고칠 수 있는 것을 고친다(PLAN-2026-11-13 §5.2a).
//!
//! 실측(2026-11-14)에서 AI 에 맡기던 고침 대부분은 단어집에 이미 답이 있었다: 끝 안 보이는 말 빼기(`vague_words`),
//! 지원 안 하는 알림 바꾸기(`notify.unsupported_hints`), 넘겨짚은 시각(`assumed`), 연결 어미로 이은 줄 나누기(파서의 동사 위치),
//! 같은 폴더로 다시 옮기는 겹친 줄 빼기. 작은 모델은 이걸 칸으로 못 채워 거절되곤 했다 — 코드가 하면 매번 같고 비용 0.
//! 여기서 다 풀리면 AI 를 부르지 않는다(`needs_ai = false`). AI 는 코드가 못 읽은 줄(판독 불가·엉킨 문장)만 받는다.
//! 규칙: 문제(●)가 없는 줄은 손대지 않는다(겹친 줄 빼기만 예외 — 보존 검사의 drop 규칙과 같은 조건). 확인된 미등록 낱말이 있는 줄도
//! 그대로 둔다(다시 쓰면 그 말이 사라진다). ponytail: 한국어만(nl_slots 조립표와 같은 천장).
use super::nl_parser::{self, LineParseResult, StepParse};
use super::nl_slots::{self, StepSlots};
use crate::repo::automation::decisions::Decisions;
use crate::repo::automation::passed::NlSystemProblem;

#[derive(Debug, Clone, PartialEq)]
pub struct AutoFix {
    pub when: String,
    pub steps: Vec<String>,
    pub notify: String,
    /// (kind, why) — RefineChange 와 같은 갈래(split·drop·move·rewrite·assume)
    pub changes: Vec<(String, String)>,
}

const NEEDS_DEST: [&str; 3] = ["summarize", "report", "move"];

fn parse(role: &str, text: &str, folders: &[String], notes: &[String]) -> LineParseResult {
    nl_parser::parse_line(role, text, folders, notes, "ko")
}

/// "평일 아침마다" → "평일 09:00": 넘겨짚은 낱말을 값으로, 끝의 "마다" 는 뗀다. 넘겨짚은 게 없으면 None.
fn settle_when(text: &str, folders: &[String], notes: &[String]) -> Option<(String, Vec<String>)> {
    let w = parse("when", text, folders, notes).when?;
    w.trigger_kind.as_ref()?;
    if w.assumed.is_empty() {
        return None;
    }
    let mut out = text.trim().to_string();
    let mut why = vec![];
    for a in &w.assumed {
        out = out.replacen(&a.word, &a.value, 1);
        why.push(format!("'{}'을 {}로 잡았어요", a.word, a.value));
    }
    let out = out.trim_end_matches("마다").trim().to_string();
    // 바꾼 줄이 같은 갈래로 읽힐 때만(파서 재검증)
    let again = parse("when", &out, folders, notes).when?;
    (again.trigger_kind == w.trigger_kind && again.unknown.is_empty()).then_some((out, why))
}

/// 알림 줄/말 → 정규 알림 줄. 이미 채널로 읽히면 None, 지원 안 하는 채널(카톡 등)은 단어집 짝으로.
fn settle_notify(text: &str, folders: &[String], notes: &[String]) -> Option<(String, String)> {
    let n = parse("notify", text, folders, notes).notify?;
    if n.channel.is_some() {
        return None;
    }
    let lex = nl_parser::lexicon("ko");
    let mut hints: Vec<(&String, &String)> = lex.notify.unsupported_hints.iter().filter(|(k, _)| text.contains(k.as_str())).collect();
    hints.sort_by_key(|(k, _)| std::cmp::Reverse(k.chars().count()));
    let (word, to) = hints.first()?;
    let target = if to.ends_with('에') { to.to_string() } else { format!("{to}에") };
    let ch = parse("notify", &target, folders, notes).notify.and_then(|x| x.channel)?;
    let line = nl_slots::render_notify_ko(&ch)?.to_string();
    Some((line.clone(), format!("'{word}' 알림은 없어 '{line}'로 바꿨어요")))
}

/// "프로젝트별로" → 「프로젝트 이름으로」(Q-tag 프리셋 머리가 같을 때) · 프리셋에 없으면 None.
fn tag_basis(between: &str) -> Option<String> {
    let lex = nl_parser::lexicon("ko");
    let word = between.split_whitespace().find_map(|w| w.strip_suffix("별로"))?;
    let preset = lex.question_presets.items.get("Q-tag")?;
    preset
        .default_options
        .iter()
        .filter(|o| !o.ends_with('…') && *o != &preset.escape_option)
        .find(|o| o.split_whitespace().next() == Some(word))
        .map(|o| nl_parser::attach_josa(o, "으로/로"))
}

/// 한 줄(문제 ●가 있는 줄) → 정규형 줄들. 못 하면 None(원문 유지).
/// §5.2b 해석 기록대로 모호한 동사 줄을 읽는다("정리해줘" = 요약한다). 기록에 없으면 None.
fn fix_by_verb_record(sp: &StepParse, dec: &Decisions, folders: &[String], notes: &[String]) -> Option<(Vec<String>, Vec<(String, String)>)> {
    let word = sp.ambiguous_verb.as_ref().filter(|_| sp.verb.is_none())?;
    let verb = dec.verbs.get(word)?;
    let subj = sp.subject.as_ref()?;
    if !sp.conds.is_empty() || sp.unknown.iter().any(|u| !u.contains("폴더")) {
        return None;
    }
    let mut s = StepSlots {
        verb: verb.clone(),
        subject_kind: subj.kind.clone(),
        subject: subj.name.clone().filter(|_| matches!(subj.kind.as_str(), "folder" | "note")),
        scope: sp.scope_mode.clone().filter(|m| m != "all"),
        guide: sp.guide.clone().filter(|_| !sp.guide_is_folder),
        what: sp.instruction.clone().filter(|w| !sp.vague_words.iter().any(|v| w.contains(v.as_str()))),
        ..Default::default()
    };
    match &sp.dest {
        Some(d) => {
            s.dest_kind = Some(d.kind.clone());
            s.dest = d.name.clone().filter(|_| d.kind == "folder");
        }
        None if NEEDS_DEST.contains(&verb.as_str()) => s.dest_kind = Some("hole".into()),
        None => {}
    }
    let line = nl_slots::render_ko(&s)?;
    let p = parse("step", &line, folders, notes).step?;
    if p.verb.is_none() || !p.extra_verbs.is_empty() {
        return None;
    }
    let canonical = nl_parser::lexicon("ko").verbs.get(verb).map(|v| v.canonical.clone()).unwrap_or_default();
    Some((vec![line], vec![("rewrite".into(), format!("해석 기록대로 '{word}'를 '{canonical}'로 읽었어요"))]))
}

fn fix_line(line: &str, pr: &LineParseResult, sp: &StepParse, dec: &Decisions, folders: &[String], notes: &[String]) -> Option<(Vec<String>, Vec<(String, String)>)> {
    if sp.verb.is_none() {
        return fix_by_verb_record(sp, dec, folders, notes);
    }
    let first = sp.verb.as_ref()?;
    if !sp.conds.is_empty() || sp.guide_is_folder {
        return None;
    }
    // 대상 폴더가 없는 이름이면 빈칸(→ Q-folder). 그 밖의 미등록 낱말이 있으면 손대지 않는다.
    let unknown_folder = sp.subject.is_none() && sp.unknown.iter().any(|u| u.contains("폴더"));
    if sp.unknown.iter().any(|u| !u.contains("폴더")) || (sp.subject.is_none() && !unknown_folder) {
        return None;
    }
    let mut changes = vec![];
    // 동사들을 글 순서대로 — 위치는 파서 조각의 verb 구간
    let verb_pos: Vec<usize> = pr.segments.iter().filter(|s| s.kind == "verb").map(|s| s.from).collect();
    let mut verbs: Vec<&nl_parser::VerbMatch> = std::iter::once(first).chain(sp.extra_verbs.iter()).collect();
    if verb_pos.len() != verbs.len() {
        return None;
    }
    let mut order: Vec<usize> = (0..verbs.len()).collect();
    order.sort_by_key(|i| verb_pos[*i]);
    verbs = order.iter().map(|i| verbs[*i]).collect();
    let pos: Vec<usize> = order.iter().map(|i| verb_pos[*i]).collect();
    let seg_pos = |kind: &str| pr.segments.iter().find(|s| s.kind == kind).map(|s| s.from);
    // 조각(지침·지시) 은 그 뒤 첫 동사에 붙는다
    let owner = |at: Option<usize>| at.map(|a| pos.iter().position(|p| *p > a).unwrap_or(0));
    let guide_owner = owner(seg_pos("note").filter(|_| sp.guide.is_some()));
    let vague = |w: &str| sp.vague_words.iter().any(|v| w.contains(v.as_str()));
    // 지시 칸 거르기 — 대상이 없는 이름일 때 파서는 범위 말("새로 온")을 지시로 넣고, 동사구 조각("주제 노트에")도 들어온다(2026-11-14 실측).
    let lex = nl_parser::lexicon("ko");
    let mut scope_from_instr: Option<String> = None;
    let mut instr = sp.instruction.clone().filter(|w| !vague(w));
    if let Some(w) = instr.clone() {
        let mut rest = w.clone();
        for (mode, phrases) in [("new", &lex.scope.new_phrases), ("changed", &lex.scope.changed_phrases)] {
            if let Some(ph) = phrases.iter().filter(|p| rest.contains(p.as_str())).max_by_key(|p| p.chars().count()) {
                rest = rest.replacen(ph.as_str(), "", 1);
                scope_from_instr = Some(mode.to_string());
            }
        }
        rest = rest.replace("주제 노트에", "").replace("주제 노트를", "").replace("주제 노트", "");
        let rest = rest.split_whitespace().collect::<Vec<_>>().join(" ");
        // 폴더 이름·대상 낱말이 남으면 이 줄은 코드가 못 읽는 것 — 손대지 않는다(원문 유지)
        if ["노트", "폴더", "결과", "‹"].iter().any(|x| rest.contains(x)) || folders.iter().any(|f| !f.is_empty() && rest.contains(f.as_str())) {
            return None;
        }
        instr = (!rest.is_empty()).then_some(rest);
    }
    if sp.instruction.is_some() && instr.is_none() {
        changes.push(("rewrite".into(), format!("끝이 안 보이는 말('{}')을 뺐어요", sp.vague_words.join("·"))));
    }
    let instr_owner = owner(seg_pos("instr").filter(|_| instr.is_some()));
    let mut dest_left = sp.dest.clone();
    let mut out = vec![];
    for (k, v) in verbs.iter().enumerate() {
        let mut s = StepSlots { verb: v.id.clone(), subject_kind: "prev".into(), ..Default::default() };
        if k == 0 {
            // §5.2b 해석 기록에 있는 이름이면 그 폴더로("회의" 폴더 = 회의록)
            let recorded = unknown_folder
                .then(|| sp.unknown.iter().find_map(|u| u.split_once(" 폴더").map(|(n, _)| n.trim().to_string())))
                .flatten()
                .and_then(|n| dec.folders.get(&n).filter(|f| folders.contains(f)).map(|f| (n, f.clone())));
            match (&sp.subject, unknown_folder) {
                (_, true) if recorded.is_some() => {
                    let (name, to) = recorded.unwrap();
                    s.subject_kind = "folder".into();
                    s.subject = Some(to.clone());
                    s.scope = sp.scope_mode.clone().filter(|m| m != "all");
                    changes.push(("rewrite".into(), format!("해석 기록대로 「{name}」 폴더를 {to} 폴더로 읽었어요")));
                }
                (_, true) => {
                    s.subject_kind = "hole".into();
                    s.scope = scope_from_instr.clone();
                    changes.push(("rewrite".into(), "없는 폴더는 빈칸으로 두고 물어요".into()));
                }
                (Some(subj), _) => {
                    s.subject_kind = subj.kind.clone();
                    s.subject = subj.name.clone().filter(|_| matches!(subj.kind.as_str(), "folder" | "note"));
                    s.scope = sp.scope_mode.clone().filter(|m| m != "all").or(scope_from_instr.clone());
                }
                _ => return None,
            }
        }
        if guide_owner == Some(k) {
            s.guide = sp.guide.clone();
        }
        if instr_owner == Some(k) {
            s.what = instr.clone();
        } else if v.id == "meta" && k > 0 {
            let between = &line[line.char_indices().map(|(i, _)| i).find(|i| *i >= pos[k - 1]).unwrap_or(0)..pos[k].min(line.len())];
            s.what = tag_basis(between);
        }
        if NEEDS_DEST.contains(&v.id.as_str()) || v.id == "tidy" {
            match dest_left.take() {
                Some(d) => {
                    // 읽은 폴더에 다시 두면 되풀이 — 빈칸으로 두고 묻는다(Q-dest)
                    let loops = k == 0 && d.kind == "folder" && d.name.is_some() && d.name == s.subject && s.subject_kind == "folder";
                    if loops {
                        changes.push(("rewrite".into(), "읽은 폴더에 다시 두면 되풀이돼요 — 둘 곳을 물어요".into()));
                        s.dest_kind = Some("hole".into());
                    } else {
                        s.dest_kind = Some(d.kind.clone());
                        s.dest = d.name.clone().filter(|_| d.kind == "folder");
                    }
                }
                None if NEEDS_DEST.contains(&v.id.as_str()) => s.dest_kind = Some("hole".into()),
                None => {}
            }
        }
        out.push(nl_slots::render_ko(&s)?);
    }
    // 조립한 줄은 하나하나 한 동사로 읽혀야 한다
    for l in &out {
        let p = parse("step", l, folders, notes).step?;
        if p.verb.is_none() || !p.extra_verbs.is_empty() || p.has_connective {
            return None;
        }
    }
    if out.len() > 1 {
        changes.push(("split".into(), format!("한 줄에 일이 {}개라 줄을 나눴어요", out.len())));
    }
    Some((out, changes))
}

/// 카드 전체 코드 다듬기. `problems` = 입력 카드의 §3 검사 결과(줄 단위 ●/○).
pub fn autofix(when: &str, steps: &[String], notify: &str, problems: &[NlSystemProblem], dec: &Decisions, folders: &[String], notes: &[String]) -> AutoFix {
    let has_error = |line: &str| problems.iter().any(|p| p.line == line && p.level == "error");
    let mut fx = AutoFix { when: when.trim().to_string(), steps: vec![], notify: notify.trim().to_string(), changes: vec![] };
    let mut mixed_when: Option<String> = None;
    let mut mixed_notify: Option<String> = None;
    for (i, line) in steps.iter().enumerate() {
        let line = line.trim();
        let pr = parse("step", line, folders, notes);
        let Some(sp) = pr.step.as_ref() else {
            fx.steps.push(line.to_string());
            continue;
        };
        if has_error(&i.to_string()) {
            if let Some((lines, ch)) = fix_line(line, &pr, sp, dec, folders, notes) {
                mixed_when = mixed_when.or(sp.mixed_when.clone());
                mixed_notify = mixed_notify.or(sp.mixed_notify.clone());
                fx.steps.extend(lines);
                fx.changes.extend(ch);
                continue;
            }
        }
        fx.steps.push(line.to_string());
    }
    // 겹친 줄: 앞 줄이 둔 폴더로 이전 결과를 다시 옮기는 줄
    let dest_of = |l: &str| parse("step", l, folders, notes).step.and_then(|s| s.dest).filter(|d| d.kind == "folder").and_then(|d| d.name);
    let mut i = 1;
    while i < fx.steps.len() {
        let sp = parse("step", &fx.steps[i], folders, notes).step;
        let is_move_prev = sp.as_ref().is_some_and(|s| s.verb.as_ref().is_some_and(|v| v.id == "move") && s.subject.as_ref().is_some_and(|x| x.kind == "prev"));
        let d = dest_of(&fx.steps[i]);
        if is_move_prev && d.is_some() && d == dest_of(&fx.steps[i - 1]) {
            fx.changes.push(("drop".into(), format!("앞 줄이 이미 {} 폴더에 둬요 — 겹친 줄을 뺐어요", d.unwrap_or_default())));
            fx.steps.remove(i);
        } else {
            i += 1;
        }
    }
    // 단계에 섞인 '언제'·'알림' 말은 그 줄로(빈 줄일 때만)
    if fx.when.is_empty() {
        if let Some(w) = mixed_when {
            fx.changes.push(("move".into(), format!("'{w}'는 언제 줄로 옮겼어요")));
            fx.when = w;
        }
    }
    if let Some((w, why)) = settle_when(&fx.when, folders, notes) {
        fx.when = w;
        fx.changes.extend(why.into_iter().map(|y| ("assume".to_string(), y)));
    }
    if fx.notify.is_empty() {
        if let Some(n) = mixed_notify {
            match settle_notify(&n, folders, notes) {
                Some((line, why)) => {
                    fx.notify = line;
                    fx.changes.push(("move".into(), why));
                }
                None if parse("notify", &n, folders, notes).notify.is_some_and(|x| x.channel.is_some()) => {
                    fx.changes.push(("move".into(), format!("'{n}'는 알림 줄로 옮겼어요")));
                    fx.notify = n;
                }
                None => {}
            }
        }
    } else if let Some((line, why)) = settle_notify(&fx.notify, folders, notes) {
        fx.notify = line;
        fx.changes.push(("rewrite".into(), why));
    }
    fx
}
#[cfg(test)]
mod tests {
    use super::*;

    /// 불변식: 조각 [from, to) 는 원문에서 그 조각 글을 그대로 잘라 낸다 — 지침·둘 곳을 중간에서 떼어 낸 뒤에도(편집기 색·이 층의 줄 나누기가 이 값을 쓴다).
    #[test]
    fn segment_offsets_slice_their_text_from_the_raw_line() {
        let doc: serde_json::Value = serde_json::from_str(include_str!("../../../specs/brain/ai-tidy-cases.json")).unwrap();
        let f: Vec<String> = ["받은편지", "회의록", "자료", "기록", "위키", "규칙"].map(String::from).to_vec();
        let n: Vec<String> = ["요약 지침", "위키 쓰는 법", "주간 회의", "용어집"].map(String::from).to_vec();
        let mut bad = vec![];
        for c in doc["cases"].as_array().unwrap() {
            for side in ["input", "output"] {
                for l in c[side]["steps"].as_array().unwrap().iter().filter_map(|v| v.as_str()) {
                    for s in parse("step", l, &f, &n).segments {
                        if matches!(s.kind.as_str(), "verb" | "instr" | "folder" | "note") && l.get(s.from..s.to) != Some(s.text.as_str()) {
                            bad.push(format!("{l} :: {} {:?} @{}..{} = {:?}", s.kind, s.text, s.from, s.to, l.get(s.from..s.to)));
                        }
                    }
                }
            }
        }
        assert!(bad.is_empty(), "{}", bad.join("
"));
    }
}
