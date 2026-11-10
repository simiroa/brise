/**
 * 브리핑 창(#/briefing) 루트 — PLAN-2026-11-08-brief-tab W1.
 *
 * 브리핑 본문은 공용 `Brief` 컴포넌트로 추출되었으며, 이 컴포넌트는 보조 OS 창으로서의
 * 창 크롬(AuxWindowChrome), 창 전용 모드 이벤트(briefing-mode), 창 수명(숨김/포커스/remote-note-write dirty)
 * 을 호스팅한다.
 */
import { useEffect, useState } from "react";
import { AuxWindowChrome } from "../components/AuxWindowChrome";
import { WindowControls } from "../components/WindowControls";
import { t } from "../i18n/t";
import { listenMany } from "../lib/tauriListen";
import { bumpScheduleVersion } from "./scheduleVersion";
import { seedFoldersForColor } from "../stores/notes";
import { Brief, type BriefingMode } from "./Brief";
import "./briefing.css";

export { type BriefingMode, NARROW_QUERY } from "./Brief";

/** 새 창은 Rust 가 `?mode=recap` 으로 연다(briefing_window.rs). 그 밖은 아침 브리핑. */
function initialMode(): BriefingMode {
  return new URLSearchParams(window.location.search).get("mode") === "recap" ? "recap" : "morning";
}

export function BriefingWindowApp() {
  const [mode, setMode] = useState<BriefingMode>(initialMode);

  // 이 창은 트리를 안 싣는다 — 폴더 색(종일 칩·시간 칩)을 위해 폴더 목록만 한 번 채운다. ponytail: 창이 열려 있는 동안의 색 변경은 다음 열기부터(드묾).
  useEffect(() => {
    void seedFoldersForColor();
  }, []);

  // 창 전용 이벤트 처리:
  // - 이미 열린 창으로 온 모드 전환(briefing_window_open 의 mode 인자 → briefing-mode 이벤트)
  // - 보조 창은 닫히지 않고 숨는다: 숨어 있는 동안 본 창의 자동 저장마다 다시 읽지 않게 표시만 해 두고, 다시 보일 때 한 번 읽는다.
  useEffect(() => {
    let dirty = false;
    const onVisible = () => {
      if (document.hidden || !dirty) return;
      dirty = false;
      bumpScheduleVersion();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    const unlisten = listenMany([
      ["briefing-mode", (e: { payload: unknown }) => setMode(e.payload === "recap" ? "recap" : "morning")],
      // 본 창·폰·이 창 자신의 노트 쓰기(출처 무관) — 일정·알림을 다시 읽는다.
      [
        "remote-note-write",
        () => {
          if (document.hidden) dirty = true;
          else bumpScheduleVersion();
        },
      ],
    ]);
    return () => {
      unlisten();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, []);

  return (
    <AuxWindowChrome
      title={t("home.briefing_title")}
      closeTestId="briefing-window-close"
      controls={<WindowControls showClose={false} />}
    >
      <Brief host="window" mode={mode} />
    </AuxWindowChrome>
  );
}
