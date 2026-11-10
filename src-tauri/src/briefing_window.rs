//! 브리핑 창(#/briefing). 생성·포커스·왜 OS 창인지는 `aux_window.rs` 참고. PLAN-2026-09-30-briefing.

use crate::aux_window::{ensure_standalone_window_at, AuxWindowSpec};
use tauri::{AppHandle, Emitter, Manager, Runtime};

pub const BRIEFING_LABEL: &str = "briefing";

/// 이미 열린 브리핑 창에 모드(morning | recap)를 알리는 이벤트 — `BriefingWindowApp` 이 듣는다.
pub const BRIEFING_MODE_EVENT: &str = "briefing-mode";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MainCloseAction {
    Hide,
    Exit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BriefCloseAction {
    HideOnly,
    HideAndExit,
}

/// 메인 창 X 클릭 시 판정:
/// 1. quit_requested(트레이 "종료")이면 무조건 Exit.
/// 2. close_to_tray 가 켜져 있으면 Hide.
/// 3. close_to_tray 가 꺼져 있어도 브리프 창이 보이면(brief_visible) Hide (브리프가 살아있는 동안 유지, D13).
/// 4. 둘 다 아니면 Exit.
pub fn decide_main_close(close_to_tray: bool, quit_requested: bool, brief_visible: bool) -> MainCloseAction {
    if quit_requested {
        MainCloseAction::Exit
    } else if close_to_tray || brief_visible {
        MainCloseAction::Hide
    } else {
        MainCloseAction::Exit
    }
}

/// 브리프 창 X/Esc 클릭 시 판정(진리표 — W12 리뷰 8):
/// 1. close_to_tray 가 켜져 있으면 HideOnly (트레이로 언제든 메인 복원 가능).
/// 2. 메인 창이 보이면(최소화 포함) HideOnly (메인이 아직 떠 있으므로 브리프만 숨김).
/// 3. **설정 창·분리 섹션 창 같은 다른 보이는 창이 있으면 HideOnly** — 그 창에서 작업 중인데 브리프를 닫았다고 앱이 통째로 꺼지면 안 된다(예전엔 안 봤다).
/// 4. 셋 다 아니면 HideAndExit (마지막 창 닫힘으로 전체 종료, D13) — 실제 종료는 `tray::request_quit`(메인 창 flush 확인 경로)로 간다.
pub fn decide_brief_close(close_to_tray: bool, main_visible: bool, other_window_visible: bool) -> BriefCloseAction {
    if close_to_tray || main_visible || other_window_visible {
        BriefCloseAction::HideOnly
    } else {
        BriefCloseAction::HideAndExit
    }
}

/// 브리프·메인·펫(상주 장식) 말고 화면에 보이는 창이 있나 — 설정·활동 이력·AI 이력·분리 섹션 창. 라벨을 고르는 순수 부분은 `counts_as_other_window`.
fn other_window_visible(app: &tauri::AppHandle) -> bool {
    app.webview_windows()
        .iter()
        .any(|(label, w)| counts_as_other_window(label) && w.is_visible().unwrap_or(false))
}

/// 종료 판정에서 "남아 있는 작업 창"으로 세는 라벨 — 메인·브리프(자기 자신)·펫 계열은 제외.
pub fn counts_as_other_window(label: &str) -> bool {
    label != "main" && label != BRIEFING_LABEL && !crate::pet_window::is_pet_label(label)
}

/// 최소화된 메인 창은 숨김이 아님(보임으로 판정).
pub fn is_main_visible<R: Runtime>(main_win: &tauri::WebviewWindow<R>) -> bool {
    main_win.is_visible().unwrap_or(false) || main_win.is_minimized().unwrap_or(false)
}

/// 브리프 창이 존재하고 화면에 보이는 상태인가.
pub fn is_briefing_window_visible<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.get_webview_window(BRIEFING_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

// 창 안 편집 모드(`?edit=1` · `briefing-edit` 이벤트)는 브리핑 재작성으로 없어졌다
// (PLAN-2026-10-19-briefing-rewrite §9.1) — 블록 격자 편집기 자체가 사라졌다.

const SPEC: AuxWindowSpec = AuxWindowSpec {
    label: BRIEFING_LABEL,
    title: "Brise — Briefing",
    url: "index.html#/briefing",
    width: 1100.0,
    height: 820.0,
    min_width: 360.0,
    min_height: 480.0,
};

/// 허용 모드는 "recap"(저녁 회고)뿐 — 그 밖(None·"morning"·모르는 값)은 아침 브리핑이다.
pub fn is_recap(mode: Option<&str>) -> bool {
    mode == Some("recap")
}

/// 새 창을 열 URL. 쿼리는 해시 **앞**(main.tsx 의 해시 라우트가 `#/briefing` 정확 일치라서).
/// 쿼리 값은 열거형(mode=recap)뿐이라 호출자 문자열이 URL 에 섞이지 않는다.
pub fn briefing_url(mode: Option<&str>) -> String {
    if is_recap(mode) {
        "index.html?mode=recap#/briefing".to_string()
    } else {
        SPEC.url.to_string()
    }
}

/// 이미 있으면 앞으로 가져온다(idempotent). 새 창은 URL 쿼리로, 이미 열린 창은 `briefing-mode`
/// 이벤트로 받는다(열린 창의 URL 은 바꾸지 않는다 — 새로고침이 된다).
/// 독립창 계약(D13): owner(main) 없이, 작업표시줄에 보이게(skip_taskbar(false)) 만든다.
pub fn ensure_briefing_window<R: Runtime>(app: &AppHandle<R>, mode: Option<&str>) -> tauri::Result<()> {
    if app.get_webview_window(BRIEFING_LABEL).is_some() {
        let m = if is_recap(mode) { "recap" } else { "morning" };
        // 실패해도 창은 앞으로 온다 — 모드만 그대로일 뿐이라 여는 것 자체를 막지 않는다.
        if let Err(e) = app.emit_to(BRIEFING_LABEL, BRIEFING_MODE_EVENT, m) {
            crate::diag::warn("briefing_window", "mode_emit_failed", &e.to_string());
        }
    }
    ensure_standalone_window_at(app, &SPEC, &briefing_url(mode))
}

/// 브리프 창 닫기(X·Esc·Alt+F4):
/// 1. 브리프 창을 숨긴다 (`w.hide()`).
/// 2. `decide_brief_close` 가 HideAndExit 면 **`tray::request_quit`** — 트레이 "종료"와 같은 길(본 창 미저장 편집 flush 확인 → exit_after_flush).
///    예전엔 여기서 `exit_after_flush` 를 직접 불러 본 창의 마지막 디바운스 편집을 건너뛰었다.
pub async fn close_briefing_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window(BRIEFING_LABEL) {
        let _ = w.hide();
    }
    let close_to_tray = crate::tray::close_to_tray_setting(app);
    let main_visible = app
        .get_webview_window("main")
        .map(|w| is_main_visible(&w))
        .unwrap_or(false);
    if decide_brief_close(close_to_tray, main_visible, other_window_visible(app)) == BriefCloseAction::HideAndExit {
        crate::tray::request_quit(app);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_recap_selects_the_recap_url() {
        assert_eq!(briefing_url(Some("recap")), "index.html?mode=recap#/briefing");
        // 모르는 mode 문자열(주입 시도 포함)은 URL 에 새지 않는다.
        for other in [None, Some("morning"), Some(""), Some("recap#/x"), Some("RECAP"), Some("x&edit=1")] {
            assert_eq!(briefing_url(other), "index.html#/briefing", "{other:?}");
        }
    }

    #[test]
    fn test_decide_main_close_quit_requested_always_exits() {
        // quit_requested (트레이 "종료")는 다른 조건과 무관하게 무조건 Exit
        assert_eq!(decide_main_close(true, true, true), MainCloseAction::Exit);
        assert_eq!(decide_main_close(true, true, false), MainCloseAction::Exit);
        assert_eq!(decide_main_close(false, true, true), MainCloseAction::Exit);
        assert_eq!(decide_main_close(false, true, false), MainCloseAction::Exit);
    }

    #[test]
    fn test_decide_main_close_normal_cases() {
        // close_to_tray 가 켜져 있으면 브리프 창 유무와 무관하게 Hide
        assert_eq!(decide_main_close(true, false, false), MainCloseAction::Hide);
        assert_eq!(decide_main_close(true, false, true), MainCloseAction::Hide);

        // close_to_tray 가 꺼져 있어도 브리프 창이 보이면 Hide (브리프가 살아있는 동안 앱 유지)
        assert_eq!(decide_main_close(false, false, true), MainCloseAction::Hide);

        // close_to_tray 가 꺼져 있고 브리프 창도 안 보이면 Exit
        assert_eq!(decide_main_close(false, false, false), MainCloseAction::Exit);
    }

    #[test]
    fn test_decide_brief_close_truth_table() {
        // (close_to_tray, main_visible, other_window_visible) → 전체 8칸. HideAndExit 는 세 값이 모두 false 일 때뿐이다.
        for ctt in [false, true] {
            for mv in [false, true] {
                for ow in [false, true] {
                    let want = if !ctt && !mv && !ow { BriefCloseAction::HideAndExit } else { BriefCloseAction::HideOnly };
                    assert_eq!(decide_brief_close(ctt, mv, ow), want, "ctt={ctt} mv={mv} ow={ow}");
                }
            }
        }
    }

    #[test]
    fn settings_or_detached_section_window_keeps_the_app_alive() {
        // 음성 테스트: 메인이 숨은 채 설정 창만 열려 있으면 브리프를 닫아도 종료하지 않는다.
        assert!(counts_as_other_window("settings"));
        assert!(counts_as_other_window("section-abc"));
        assert!(counts_as_other_window("activity"));
        assert_eq!(decide_brief_close(false, false, counts_as_other_window("settings")), BriefCloseAction::HideOnly);
        // 메인·브리프 자신·펫은 "다른 창"이 아니다.
        assert!(!counts_as_other_window("main"));
        assert!(!counts_as_other_window(BRIEFING_LABEL));
        assert!(!counts_as_other_window(crate::pet_window::PET_LABEL));
        assert_eq!(decide_brief_close(false, false, false), BriefCloseAction::HideAndExit);
    }
}
