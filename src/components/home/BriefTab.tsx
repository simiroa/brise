/**
 * 대시보드의 브리프 탭 호스트(PLAN-2026-11-08-brief-tab W2) — 공용 `Brief` 를 `host="tab"` 으로 올린다.
 *
 * - 노트 열기: 메인 창 안이므로 emit("pet-open-note") 우회 없이 노트 스토어로 직접 연다(카드·축·인용은 `useOpenNote()` 로 받는다).
 * - `[` / `]` 하루 이동 단축키는 이 탭이 활성일 때만(`active`) — 다른 탭·에디터가 키를 뺏기지 않게.
 * - 데이터 교체(listenDataReplaced → reload)는 App.tsx 가 이미 등록하므로 Brief 가 중복 등록하지 않는다.
 */
import { useCallback } from "react";
import { Brief } from "../../briefing/Brief";
import { useNotesStore } from "../../stores/notes";
import { useUiStore } from "../../stores/ui";
import { useSettingsStore } from "../../stores/settings";
import { useNow } from "../../briefing/hooks/useNow";
import { briefModeFor } from "../../briefing/shouldShowBriefing";

export function BriefTab({ active }: { active: boolean }) {
  const onOpenNote = useCallback((noteId: string) => {
    void useNotesStore.getState().selectNote(noteId);
  }, []);
  // 저녁 회고 모드는 자동 표시와 같은 규칙으로 탭이 스스로 정한다(W11 N4) — 독립 창은 Rust 가 ?mode=recap 으로 연다.
  const now = useNow(60_000);
  const enabled = useSettingsStore((s) => s.briefingEnabled);
  const eveningEnabled = useSettingsStore((s) => s.briefingEveningEnabled);
  const eveningTime = useSettingsStore((s) => s.briefingEveningTime);
  const mode = briefModeFor(now, { enabled, eveningEnabled, eveningTime });
  // 달력 상세·D-day 표지가 보낸 "이 날로 열어라" 신호 — 보이는 동안에만 넘긴다(숨은 브리프는 N1 로 동결, 보이게 되면 받는다).
  const req = useUiStore((s) => s.briefPickDay);
  const onPickConsumed = useCallback(() => useUiStore.getState().clearBriefPickDay(), []);
  return <Brief host="tab" mode={mode} isActiveKeyGate={active} active={active} onOpenNote={onOpenNote} pickRequest={active ? req : null} onPickConsumed={onPickConsumed} />;
}
