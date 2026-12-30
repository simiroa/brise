// 불변성: 관련 노트 스코어링 (Wave 7 P30 + 신호 확장) — 백링크/사건날짜/공통첨부(신규, 가산)와
// 태그 중첩 가중치/연도 근접(기존, 하위 유지) 타이브레이크
// specs/tests/invariant-related.yaml 1:1
mod common;
use brise_lib::repo::{attachments, notes};

#[test]
fn tag_overlap_ranks_higher() {
    let mut ctx = common::setup();
    let source =
        notes::create(&mut ctx.conn, &ctx.folder_id, Some("Source".into()), Some(1000)).unwrap();
    notes::set_tags(
        &mut ctx.conn,
        &source.note.id,
        vec!["war".into(), "dynasty".into()],
    )
    .unwrap();

    // X: 태그 2개 공유 + 연도 원거리(year term = 0) → score = 2*10 + 0 = 20
    let x = notes::create(&mut ctx.conn, &ctx.folder_id, Some("X".into()), Some(1900)).unwrap();
    notes::set_tags(
        &mut ctx.conn,
        &x.note.id,
        vec!["war".into(), "dynasty".into()],
    )
    .unwrap();

    // Y: 태그 1개 공유 + 연도차 100(year term = 0) → score = 10. 연도 근접만으로는 후보가 못 되므로(아래
    // year_proximity_*) 태그 수가 다른 두 후보끼리 비교한다.
    let y = notes::create(&mut ctx.conn, &ctx.folder_id, Some("Y".into()), Some(900)).unwrap();
    notes::set_tags(&mut ctx.conn, &y.note.id, vec!["war".into(), "unrelated".into()]).unwrap();

    let related = notes::related(&ctx.conn, &source.note.id, 5).unwrap();
    let ids: Vec<&str> = related.iter().map(|n| n.id.as_str()).collect();
    assert_eq!(
        ids[0], x.note.id,
        "two shared tags (score 20) must outrank one (score 10)"
    );
    let x_pos = ids.iter().position(|&i| i == x.note.id).unwrap();
    let y_pos = ids.iter().position(|&i| i == y.note.id).unwrap();
    assert!(x_pos < y_pos);
}

#[test]
fn year_proximity_tiebreak() {
    let mut ctx = common::setup();
    let source =
        notes::create(&mut ctx.conn, &ctx.folder_id, Some("Source".into()), Some(2000)).unwrap();
    notes::set_tags(&mut ctx.conn, &source.note.id, vec!["war".into()]).unwrap();

    // 후보 자격은 강한 신호(역링크·공유 첨부·공유 태그)가 하나 이상 있을 때만(2026-12-14 W1a) — 날짜·연도는 순위 가산점이다.
    // A: 태그 1개 공유, 연도 완전 일치
    let a = notes::create(&mut ctx.conn, &ctx.folder_id, Some("A".into()), Some(2000)).unwrap();
    // B: 태그 1개 공유, 연도차 50 → 같은 태그 점수에서 더 먼 연도가 뒤로 간다.
    let b = notes::create(&mut ctx.conn, &ctx.folder_id, Some("B".into()), Some(1950)).unwrap();
    for id in [&a.note.id, &b.note.id] {
        notes::set_tags(&mut ctx.conn, id, vec!["war".into()]).unwrap();
    }
    // C: 같은 해지만 공유하는 것이 없다 → 후보가 아니다.
    let c = notes::create(&mut ctx.conn, &ctx.folder_id, Some("C".into()), Some(2000)).unwrap();

    let related = notes::related(&ctx.conn, &source.note.id, 5).unwrap();
    let ids: Vec<&str> = related.iter().map(|n| n.id.as_str()).collect();
    assert_eq!(
        ids[0], a.note.id,
        "with equal tag overlap, closer year must rank first"
    );
    assert!(!ids.contains(&c.note.id.as_str()), "year proximity alone must not make a candidate");
    let a_pos = ids.iter().position(|&i| i == a.note.id).unwrap();
    let b_pos = ids.iter().position(|&i| i == b.note.id).unwrap();
    assert!(a_pos < b_pos);
}

/// Bug fix regression: a note with zero shared tags AND a year far enough away that the
/// proximity term is also zero (score == 0) must NOT be returned, even if that means the
/// result list comes back shorter than `limit` (or empty). Before the HAVING cutoff, this
/// note would still be included just to pad out LIMIT, which is what made the "related notes"
/// list look arbitrary.
#[test]
fn unrelated_note_is_excluded() {
    let mut ctx = common::setup();
    let source =
        notes::create(&mut ctx.conn, &ctx.folder_id, Some("Source".into()), Some(1500)).unwrap();
    notes::set_tags(&mut ctx.conn, &source.note.id, vec!["war".into()]).unwrap();

    // Unrelated: no shared tags, and year_diff = 500 (>= 100) so the year term is also 0.
    // score = 0*10 + max(0, 10 - 500/10) = max(0, 10-50) = 0 → must be excluded entirely.
    let unrelated = notes::create(
        &mut ctx.conn,
        &ctx.folder_id,
        Some("Unrelated".into()),
        Some(2000),
    )
    .unwrap();
    notes::set_tags(&mut ctx.conn, &unrelated.note.id, vec!["cooking".into()]).unwrap();

    let related = notes::related(&ctx.conn, &source.note.id, 5).unwrap();
    let ids: Vec<&str> = related.iter().map(|n| n.id.as_str()).collect();
    assert!(
        !ids.contains(&unrelated.note.id.as_str()),
        "note with score 0 (no shared tags, year_diff >= 100) must not be padded into the result"
    );
    assert!(
        related.is_empty(),
        "with only one candidate note and it being unrelated, the result must be empty, not padded"
    );
}

/// New signals (backlink / same event date / shared attachment) are additive on top of the
/// existing tag/year tier, ranked as: backlink (top, 100) > event date match / shared attachment
/// (mid, 30 / 15) > tag overlap (existing, lower, 10 per tag). Each candidate below isolates one
/// signal, with year kept far from the source (diff >= 100, old year-proximity term = 0) except
/// where the signal being tested is the year/event-date match itself.
#[test]
fn new_signals_rank_above_existing_tag_tier() {
    let mut ctx = common::setup();
    let source =
        notes::create(&mut ctx.conn, &ctx.folder_id, Some("Source".into()), Some(1000)).unwrap();
    notes::set_tags(&mut ctx.conn, &source.note.id, vec!["war".into()]).unwrap();

    // TAGGY: existing lower tier only — 1 shared tag, year far away → score = 1*10 = 10.
    let taggy =
        notes::create(&mut ctx.conn, &ctx.folder_id, Some("Taggy".into()), Some(1900)).unwrap();
    notes::set_tags(&mut ctx.conn, &taggy.note.id, vec!["war".into()]).unwrap();

    // BACK: no tags, year far away, but mentions source via an internal-link attachment
    // (backlink) → score = 100 alone, must still outrank everything else here.
    let back =
        notes::create(&mut ctx.conn, &ctx.folder_id, Some("Back".into()), Some(1900)).unwrap();
    attachments::add_internal(&mut ctx.conn, &back.note.id, &source.note.id, "ref to source")
        .unwrap();

    // DATE: 1 shared tag (a date match alone is not a candidate, W1a) + exact same year at year-only
    // precision → event_date_match fires → score = 10 (tag) + 30 (event date) + 10 (year proximity) = 50.
    let date = notes::create(&mut ctx.conn, &ctx.folder_id, Some("Date".into()), Some(1000)).unwrap();
    notes::set_tags(&mut ctx.conn, &date.note.id, vec!["war".into()]).unwrap();

    // FILE: no tags, year far away, shares one attachment (identical bytes → identical
    // content_hash) with source → score = 15 (one shared attachment).
    let file =
        notes::create(&mut ctx.conn, &ctx.folder_id, Some("File".into()), Some(1900)).unwrap();
    let ext_dir = ctx.tmp.path().join("external");
    let shared_path = common::make_external_file(&ext_dir, "shared.txt", b"identical bytes");
    attachments::add_file(
        &mut ctx.conn,
        &ctx.data_dir,
        &source.note.id,
        shared_path.to_str().unwrap(),
    )
    .unwrap();
    attachments::add_file(
        &mut ctx.conn,
        &ctx.data_dir,
        &file.note.id,
        shared_path.to_str().unwrap(),
    )
    .unwrap();

    let related = notes::related(&ctx.conn, &source.note.id, 10).unwrap();
    let pos = |id: &str| related.iter().position(|n| n.id == id).unwrap();

    assert!(
        pos(&back.note.id) < pos(&date.note.id) && pos(&back.note.id) < pos(&file.note.id),
        "backlink (top tier, 100) must outrank the mid-tier signals"
    );
    assert!(
        pos(&date.note.id) < pos(&taggy.note.id) && pos(&file.note.id) < pos(&taggy.note.id),
        "mid-tier signals (event date match, shared attachment) must outrank the existing \
         lower-tier tag-overlap-only signal"
    );
}
